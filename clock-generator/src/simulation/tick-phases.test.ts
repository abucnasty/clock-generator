import { describe, expect, it } from "vitest";
import { Config, ConfigSchema } from "../config/schema";
import { TakerOrder } from "../crafting/taker-order";
import { SimulateStep } from "../crafting/runner/steps/simulate-step";
import { SimulationContext } from "../crafting/sequence/simulation-context";
import { Duration } from "../data-types/duration";
import { ObserverEvent, RULES_OUTSIDE_THE_TICK, SAME_TICK_RULES, SameTickRule, TICK_PHASES, TickPhaseRow, TickTracer } from "./tick-phases";
import { World } from "./world";
import { ContainerStorage } from "./components/container-storage";

/**
 * The order of a tick as this test knows it: a change of the phase table changes this copy in the same commit. Each
 * step with the method of the archetype that runs it and the observer event it tells, if any.
 */
const EXPECTED: readonly { name: string; entities: TickPhaseRow["entities"]; run_by: TickPhaseRow["run_by"]; steps: [string, string, ObserverEvent | null][] }[] = [
    { name: "tick", entities: null, run_by: "loop", steps: [["increment", "incrementTick", null]] },
    { name: "drills", entities: "drills", run_by: "loop",
        steps: [["control_rule", "controlRule", "status_change"], ["mining", "miningStep", null], ["tick_observers", "tickObservers", "tick"]] },
    { name: "inserters", entities: "inserters", run_by: "loop",
        steps: [["phase_rule", "phaseRule", "status_change"], ["phase_step", "phaseStep", null], ["tick_observers", "tickObservers", "tick"],
            ["shown_enabled", "endOfTick", null]] },
    { name: "machines", entities: "machines", run_by: "loop",
        steps: [["place_before", "placeResults", null], ["held_to_output", "putHeldProductsInOutput", null], ["status_rule", "statusRule", "status_change"],
            ["status_step", "statusStep", null], ["place_after", "placeResults", null], ["end_of_tick", "endOfTick", "tick"]] },
    { name: "after_tick", entities: null, run_by: "caller", steps: [["recorders", "record", "record"], ["stop_early", "stop_early", null]] },
];

/**
 * A drill into a car, a gear assembler fed from an infinity chest whose gears two inserters take into a recycler, which
 * places the plates it gives back into another car, the assembler fast enough for both takers: drills, the takers and the
 * feeders of one machine, a machine that places its results, containers.
 */
const BUILD: Config = ConfigSchema.parse({
    setpoint: { item: "iron-gear-wheel", items_per_second: 1, copies: 1 },
    machines: [
        { id: 1, recipe: "iron-gear-wheel", productivity: 0, crafting_speed: 30 },
        { id: 2, recipe: "iron-gear-wheel-recycling", productivity: 0, crafting_speed: 0.5, prototype: "recycler", result_target: { type: "chest", id: 2 } },
    ],
    inserters: [
        { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: ["iron-plate"],
            prototype: "stack-inserter", quality: "legendary", stack_size: 16 },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "machine", id: 2 }, filters: ["iron-gear-wheel"] },
        { id: 3, source: { type: "machine", id: 1 }, sink: { type: "machine", id: 2 }, filters: ["iron-gear-wheel"] },
    ],
    belts: [],
    chests: [
        { type: "infinity-chest", id: 1, item_filter: [{ item_name: "iron-plate", request_count: 100 }] },
        { type: "car", id: 2 },
        { type: "car", id: 3 },
    ],
    drills: { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: "iron-ore", speed_bonus: 0, productivity: 0,
        target: { type: "chest", id: 3 } }] },
}) as Config;

const TICKS = 600;

/** The entities of each phase in the order a tick runs them, written out rather than read from a World */
type EntityOrder = Record<NonNullable<TickPhaseRow["entities"]>, readonly string[]>;

/**
 * The orders of the build for each taker order: drills and machines in config order, the takers of machine 1 in the
 * taker order before its feeder. These literals are the only pin on the World's orders; the trace tests compare the
 * run with them, so a change of the World's order or of takers before feeders fails them.
 */
const ORDERS: readonly { taker_order: TakerOrder; order: EntityOrder }[] = [
    { taker_order: "descending", order: { drills: ["drill:1"], inserters: ["inserter:3", "inserter:2", "inserter:1"], machines: ["machine:1", "machine:2"] } },
    { taker_order: "ascending", order: { drills: ["drill:1"], inserters: ["inserter:2", "inserter:3", "inserter:1"], machines: ["machine:1", "machine:2"] } },
];

function idOf(world: World, entities: TickPhaseRow["entities"], index: number): string {
    switch (entities) {
        case "drills": return world.drills[index].drill_state.entity_id.id;
        case "inserters": return world.inserters[index].inserter_state.entity_id.id;
        case "machines": return world.machines[index].machine_state.entity_id.id;
        case null: return "-";
    }
}

/** The steps of an inserter's update, which the update list runs for the inserters on it only (simulation/inserter-scheduling.ts) */
const UPDATE_STEPS = ["phase_rule", "phase_step"];

/**
 * Every step of `ticks` ticks as the table orders them, as "tick phase entity step"; `method` names the step by its method.
 * The inserters' update steps are left out: the update list runs them for the inserters on it, in its order (`updatesOf`).
 */
function expectedSteps(order: EntityOrder, ticks: number, method: boolean): string[] {
    const steps: string[] = [];
    for (let tick = 1; tick <= ticks; tick++) {
        TICK_PHASES.forEach((row, phase) => {
            for (const id of row.entities === null ? ["-"] : order[row.entities]) {
                for (const step of row.steps) {
                    if (row.name === "inserters" && UPDATE_STEPS.includes(step.name)) continue;
                    const name = method ? EXPECTED[phase].steps[step.step][1] : step.name;
                    steps.push(`${tick} ${row.name} ${id} ${name}`);
                }
            }
        });
    }
    return steps;
}

/**
 * The run's steps without the inserters' updates, and those updates: in each tick the inserters on the update list, each once
 * through its phase rule and then its phase step, before any other step of the inserters phase. `malformed` holds the lines
 * of a run that part from that.
 */
function updatesOf(run: readonly string[], method: boolean): { rest: string[]; updates: string[]; malformed: string[] } {
    const [rule, step] = UPDATE_STEPS.map((name, index) => method ? EXPECTED[2].steps[index][1] : name);
    const rest: string[] = [];
    const updates: string[] = [];
    const malformed: string[] = [];
    const updated = new Set<string>();
    let pending: string | null = null;
    let last_tick = 0;
    for (const line of run) {
        const [tick, phase, id, name] = line.split(" ");
        if (Number(tick) !== last_tick) {
            last_tick = Number(tick);
            updated.clear();
        }
        if (phase === "inserters" && (name === rule || name === step)) {
            const expected_name: string = pending === null ? rule : step;
            if (name !== expected_name || (pending !== null && pending !== id) || (pending === null && updated.has(id))) malformed.push(line);
            if (name === rule) updated.add(id);
            pending = name === rule ? id : null;
            updates.push(line);
            continue;
        }
        if (pending !== null) malformed.push(`${line} after a phase rule with no phase step`);
        pending = null;
        rest.push(line);
    }
    return { rest, updates, malformed };
}

/** Where two lists of steps first part, with a few steps either side; null where they agree */
function firstDifference(actual: readonly string[], expected: readonly string[]): object | null {
    const at = expected.findIndex((step, index) => actual[index] !== step);
    if (at === -1 && actual.length === expected.length) return null;
    const from = Math.max(0, (at === -1 ? expected.length : at) - 3);
    return { at, actual: actual.slice(from, from + 8), expected: expected.slice(from, from + 8) };
}

/** An observer's event in a traced run, beside the steps: what `told` holds besides them */
const EVENT = "event:";

/**
 * A run of the build with a tracer, and with every step method of every archetype recording its calls. The tracer is
 * told an index into the run's own World, which this names through a second World built the same way; the calls name
 * the archetype that was called, so they show the run's order whatever World it ran. Every archetype has an observer
 * of both its events and the run a recorder: `told` holds the tracer's steps with the events told between them.
 */
function tracedRun(taker_order: TakerOrder) {
    const context = SimulationContext.fromConfig(BUILD);
    context.competing_takers_order = taker_order;
    const world = World.of(context);
    const traced: string[] = [];
    const called: string[] = [];
    const told: string[] = [];
    const now = () => context.tick_provider.getCurrentTick();
    const tracer: TickTracer = {
        step(phase, entity, step) {
            const row = TICK_PHASES[phase];
            const line = `${now()} ${row.name} ${idOf(world, row.entities, entity)} ${row.steps.find(it => it.step === step)?.name}`;
            traced.push(line);
            told.push(line);
        },
    };
    for (const row of EXPECTED) {
        if (row.entities === null) continue;
        world[row.entities].forEach((archetype, index) => {
            const at = `${row.name} ${idOf(world, row.entities, index)}`;
            archetype.observers.add({
                onStatusChange: () => { told.push(`${now()} ${at} ${EVENT}${ObserverEvent.STATUS_CHANGE}`); },
                onTick: () => { told.push(`${now()} ${at} ${EVENT}${ObserverEvent.TICK}`); },
            });
            const methods = archetype as unknown as Record<string, () => void>;
            for (const name of new Set(row.steps.map(([, method]) => method))) {
                const original = methods[name].bind(archetype);
                methods[name] = () => {
                    called.push(`${now()} ${row.name} ${idOf(world, row.entities, index)} ${name}`);
                    original();
                };
            }
        });
    }
    const increment = context.tick_provider.incrementTick.bind(context.tick_provider);
    context.tick_provider.incrementTick = () => {
        increment();
        called.push(`${now()} tick - incrementTick`);
    };
    new SimulateStep(context, Duration.ofTicks(TICKS),
        [{ record() { called.push(`${now()} after_tick - record`); told.push(`${now()} after_tick - ${EVENT}${ObserverEvent.RECORD}`); } }],
        () => { called.push(`${now()} after_tick - stop_early`); return false; },
        tracer,
    ).execute();
    return { context, world, traced, called, told };
}

describe("the phase table", () => {
    it("has the phases and steps of its copy in this test, each step's code its place in its phase", () => {
        expect(TICK_PHASES.map(row => ({ name: row.name, entities: row.entities, run_by: row.run_by, steps: row.steps.map(step => [step.name, step.tells]) })))
            .toEqual(EXPECTED.map(row => ({ name: row.name, entities: row.entities, run_by: row.run_by, steps: row.steps.map(([name, , tells]) => [name, tells]) })));
        TICK_PHASES.forEach((row, phase) => {
            expect(row.phase).toBe(phase);
            expect(row.steps.map(step => step.step)).toEqual(row.steps.map((_, index) => index));
        });
    });

    // Only that every rule is named somewhere: which step upholds which rule is checked by review, not by a run
    it("names every same-tick rule at a step or an order of entities, or as outside the tick", () => {
        const named = new Set<SameTickRule>([...RULES_OUTSIDE_THE_TICK,
            ...TICK_PHASES.flatMap(row => [...row.order_upholds, ...row.steps.flatMap(step => step.upholds)])]);
        expect([...named].sort((a, b) => a - b)).toEqual(Object.keys(SAME_TICK_RULES).map(Number));
    });
});

describe.each(ORDERS)("a traced run with the takers $taker_order", ({ taker_order, order }) => {
    const run = tracedRun(taker_order);

    it("builds the World in the table's orders: drills and machines in config order, takers before feeders", () => {
        const { world } = run;
        expect(world.drills.map(it => it.drill_state.entity_id.id)).toEqual(order.drills);
        expect(world.machines.map(it => it.machine_state.entity_id.id)).toEqual(order.machines);
        expect(world.containers.map(it => it.entity_id.id)).toEqual(["chest:1", "chest:2", "chest:3"]);
        expect(world.belts).toEqual([]);
        expect(world.inserters.map(it => it.inserter_state.entity_id.id)).toEqual(order.inserters);
        world.inserters.forEach((taker, before) => world.inserters.forEach((feeder, after) => {
            if (taker.inserter_state.inserter.source.entity_id.id === feeder.inserter_state.inserter.sink.entity_id.id) {
                expect(before).toBeLessThan(after);
            }
        }));
    });

    it("runs every step of every entity in the order of the table, as the tracer is told", () => {
        const { rest, malformed } = updatesOf(run.traced, false);
        expect(malformed).toEqual([]);
        expect(firstDifference(rest, expectedSteps(order, TICKS, false))).toBeNull();
    });

    it("runs every step of every entity in the order of the table, as the archetypes are called", () => {
        const { rest, malformed } = updatesOf(run.called, true);
        expect(malformed).toEqual([]);
        expect(firstDifference(rest, expectedSteps(order, TICKS, true))).toBeNull();
    });

    it("updates the inserters on the update list: each at most once a tick, only inserters of the build, and every one in some tick", () => {
        const { updates } = updatesOf(run.traced, false);
        const updated = new Set(updates.map(line => line.split(" ")[2]));
        expect([...updated].every(id => order.inserters.includes(id))).toBe(true);
        expect([...updated].sort()).toEqual([...order.inserters].sort());
    });

    it("tells observers only inside the steps that name their event: each entity's tick once a tick, a change in its status rule", () => {
        const misplaced: string[] = [];
        const counts = new Map<string, number>();
        let step = "";
        for (const line of run.told) {
            if (!line.includes(EVENT)) {
                step = line;
                continue;
            }
            const [tick, phase, entity, told] = line.split(" ");
            const event = told.slice(EVENT.length);
            const [step_tick, step_phase, step_entity, step_name] = step.split(" ");
            const row = TICK_PHASES.find(it => it.name === step_phase);
            if (tick !== step_tick || phase !== step_phase || entity !== step_entity || row?.steps.find(it => it.name === step_name)?.tells !== event) {
                misplaced.push(`${line} after ${step}`);
            }
            counts.set(`${phase} ${event}`, (counts.get(`${phase} ${event}`) ?? 0) + 1);
        }
        expect(misplaced).toEqual([]);
        for (const phase of ["drills", "inserters", "machines"] as const) {
            expect(counts.get(`${phase} ${ObserverEvent.TICK}`)).toBe(TICKS * order[phase].length);
        }
        expect(counts.get(`after_tick ${ObserverEvent.RECORD}`)).toBe(TICKS);
        // the drill is always enabled: only the inserters and the machines change status in this build
        expect(counts.get(`inserters ${ObserverEvent.STATUS_CHANGE}`)).toBeGreaterThan(0);
        expect(counts.get(`machines ${ObserverEvent.STATUS_CHANGE}`)).toBeGreaterThan(0);
    });

    it("is a run in which every kind of step does something: mining, both takers, placing, a status change", () => {
        const states = run.context.state_registry.getAllStates();
        const car = (id: string) => states.filter(ContainerStorage.is).find(it => it.entity_id.id === id)!;
        expect(car("chest:3").getCurrentQuantity("iron-ore")).toBeGreaterThan(0);
        expect(car("chest:2").getCurrentQuantity("iron-plate")).toBeGreaterThan(0);
        for (const taker of run.world.inserters.slice(0, 2)) {
            expect(taker.inserter_state.items_picked_up).toBeGreaterThan(0);
        }
        // both machines start short of ingredients, so a craft means a change of status
        for (const machine of run.world.machines) {
            expect(machine.machine_state.craftCount).toBeGreaterThan(0);
        }
    });
});

describe("the takers of one machine in a tick where both take", () => {
    /** The update list a run of the build starts with, and the items each of the takers 2 and 3 has picked up after each tick */
    function takes(taker_order?: TakerOrder): { list: string[]; picked: [number, number][] } {
        const context = SimulationContext.fromConfig(BUILD);
        if (taker_order !== undefined) context.competing_takers_order = taker_order;
        const list = context.inserterScheduling().state().active_order.slice();
        const takers = [2, 3].map(id => context.inserters.find(it => it.inserter_state.entity_id.number === id)!);
        const picked: [number, number][] = [];
        new SimulateStep(context, Duration.ofTicks(TICKS),
            [{ record() { picked.push([takers[0].inserter_state.items_picked_up, takers[1].inserter_state.items_picked_up]); } }],
        ).execute();
        return { list, picked };
    }

    it("starts the update list as today for the default order: the highest config id first", () => {
        expect(takes().list).toEqual(["inserter:3", "inserter:2", "inserter:1"]);
        expect(takes("descending")).toEqual(takes());
    });

    it("starts the update list with the takers in the declared order, each ahead of the inserter that feeds their machine", () => {
        expect(takes("ascending").list).toEqual(["inserter:2", "inserter:3", "inserter:1"]);
    });

    it("lets the taker the declared order puts first take first, so the runs of the two orders part", () => {
        const descending = takes("descending").picked;
        const ascending = takes("ascending").picked;
        const at = descending.findIndex((counts, tick) => counts[0] !== ascending[tick][0] || counts[1] !== ascending[tick][1]);
        expect(at).toBeGreaterThanOrEqual(0);
        // in the first tick the runs part, the taker served first has taken more than it has under the other order
        expect(descending[at][1]).toBeGreaterThan(ascending[at][1]);
        expect(ascending[at][0]).toBeGreaterThan(descending[at][0]);
    });
});
