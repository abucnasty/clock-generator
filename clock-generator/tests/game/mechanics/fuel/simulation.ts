import { type ItemQuality, type ItemRef, itemRef as fixtureItem } from '../../../../src/data/item-ref';
import type { FuelCase } from "./cases";
import type { ScenarioInfo } from "./recording";
import { askCorePart, type PartDrill, type PartMachine, type PartStep } from "../../../core/core-part";

/** What the recording logs of a tick, as the simulator holds it: the columns the checks compare */
export interface SimRow {
    t: number;
    /** J */
    heat: number;
    /** J */
    remaining: number;
    fuel_count: number;
    progress: number;
    /** A machine's CraftingStatus, a drill's DrillStatusCode */
    status: number;
    /** Items made, taken away or in the output */
    output: number;
    finished: number;
}

const MACHINE = "machine:1";
/** The recipe of a scenario that names none */
const RECIPE_OF: Record<string, string> = { "stone-furnace": "iron-plate", "steel-furnace": "iron-plate", "captive-biter-spawner": "biter-egg", "biochamber": "bioflux", "burner-mining-drill": "iron-ore" };
/** What the probe puts in a machine each tick to keep it supplied, by recipe: [item, below, how many] (probe.lua supply) */
const SUPPLY: Record<string, [string, number, number][]> = {
    "iron-plate": [["iron-ore", 20, 30]],
    "bioflux": [["yumako-mash", 60, 60], ["jelly", 60, 60]],
    "nutrients-from-yumako-mash": [["yumako-mash", 20, 20]],
    "biter-egg": [],
};
/** The fuel the scenario gives the machine: its quality is the slot's, or in a feed from a chest the first stack's */
const fuelOf = (spec: FuelCase): ItemRef => fixtureItem(spec.fuel, spec.mode === "feed" ? spec.chest?.[0].quality as ItemQuality | undefined : undefined);
const recipeOf = (spec: FuelCase): string => spec.recipe ?? RECIPE_OF[spec.entity];
/** The recipe's product, which has the recipe's name but for the nutrients */
const productOf = (spec: FuelCase): string => recipeOf(spec) === "nutrients-from-yumako-mash" ? "nutrients" : recipeOf(spec);
/** A share as the percentage a config holds, to its fourth decimal */
const percent = (share: number): number => Math.round(share * 1e6) / 1e4;

/**
 * The scenario's machine as a config: its prototype, speed, recipe and fuel, and the productivity and the effect on energy
 * usage that the game reported (fuel-slot.test.ts). `hand` is the hand size of the fuel inserter, where the run set one.
 */
export function fuelMachineConfig(info: ScenarioInfo, spec: FuelCase, hand?: number) {
    return {
        setpoint: { item: fixtureItem(productOf(spec)), items_per_second: 0.1, copies: 1 },
        machines: [{
            id: 1, recipe: { name: recipeOf(spec), quality: 'normal' as const }, crafting_speed: info.crafting_speed!, productivity: percent(info.productivity_bonus ?? 0),
            prototype: spec.entity, fuel: fuelOf(spec), energy_consumption_bonus: percent(info.effects?.consumption ?? 0),
        }],
        belts: [],
        chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: fuelOf(spec), request_count: 50 }] }],
        inserters: [{ id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: spec.inserter ?? "inserter", quality: 'normal' as const, filters: [fuelOf(spec)], ...(hand !== undefined && { stack_size: hand }) }],
    };
}

/** What the core holds of the machine before the probe acts in a tick */
interface Seen { machine: PartMachine; held: Record<string, number> }

/** The ticks one request reads ahead: the probe writes often, and what is read past its next write is read again */
const READ_AHEAD = 200;

/**
 * A machine ticked on the core with a probe acting before each tick: the probe returns the writes of tick t from what the
 * machine holds then, and the rows are read after them. The writes are found ahead: a request reads the ticks of
 * READ_AHEAD with no write; at the first tick the probe writes in, its writes join the steps and a new request reads on
 * from there. A probe that answers null ends the run after the row of its tick.
 */
function tickWithProbe(config: unknown, ticks: number, items: string[], first: PartStep[],
    probe: (t: number, seen: Seen) => PartStep[] | null, tickOf: (t: number) => PartStep): Seen[] {
    const reads = (): PartStep[] => [{ machine: { machine: MACHINE } }, ...items.map(item => ({ input: { machine: MACHINE, item: fixtureItem(item) } }))];
    const seenOf = (answers: unknown[]): Seen => ({
        machine: answers[0] as PartMachine,
        held: Object.fromEntries(items.map((item, k) => [item, answers[1 + k] as number])),
    });
    const per = 1 + items.length;
    const committed: PartStep[] = [...first];
    const rows: Seen[] = [];
    let t = 0;
    while (t <= ticks) {
        const ahead: PartStep[] = [];
        const until = Math.min(ticks, t + READ_AHEAD - 1);
        for (let u = t; u <= until; u++) ahead.push(...reads(), tickOf(u));
        const answers = askCorePart(config, [...committed, ...ahead]).answers.slice(committed.length);
        const from = t;
        for (let wrote = false; t <= until && !wrote; t++) {
            const at = (t - from) * (per + 1);
            const seen = seenOf(answers.slice(at, at + per));
            const writes = probe(t, seen);
            if (writes === null) return [...rows, seen];
            wrote = writes.length > 0;
            // the writes of tick t, then its row read after them, and the tick
            rows.push(wrote ? seenOf(askCorePart(config, [...committed, ...writes, ...reads()]).answers.slice(committed.length + writes.length)) : seen);
            committed.push(...writes, tickOf(t));
        }
    }
    return rows;
}

/**
 * The tick in which the arm of a feed begins its first pickup. The simulator's stands over the chest from the start, and
 * the game's stands where the probe built it: it has its first hand at t=9 (inserter), t=4 (fast inserter) or t=2 (stack inserter).
 */
const ARM_STARTS: Record<string, number> = { "inserter": 8, "fast-inserter": 3, "stack-inserter": 1 };

/**
 * simulation.ts simulateMachine on the core: supply, taking products, the gap, the fuel put in, as the probe works it.
 * Fuel that spoils in the slot is taken out here, in the tick the game takes it out: the simulator spoils nothing.
 * A machine that makes its own fuel has one stock of it for the core's `set`, so its products cannot be taken away:
 * the rows end with the tick in which the probe takes them. `hand` is the hand of the inserter of a feed, which
 * runs from ARM_STARTS on; the machine alone ticks before.
 */
export function simulateMachine(info: ScenarioInfo, spec: FuelCase, ticks: number, hand?: number): SimRow[] {
    const output_item = productOf(spec);
    const own_fuel = output_item === spec.fuel;
    const supply = SUPPLY[recipeOf(spec)];
    const arm_starts = hand === undefined ? Infinity : ARM_STARTS[spec.inserter ?? "inserter"];
    const first: PartStep[] = [];
    if ((spec.count ?? 0) > 0) first.push({ set: { machine: MACHINE, item: fixtureItem(spec.fuel), quantity: spec.count! } });
    if (spec.remaining_mj !== undefined && spec.remaining_mj > 0) first.push({ energy: { machine: MACHINE, remaining: spec.remaining_mj } });
    let taken = 0;
    let in_gap = false;
    const taken_at: number[] = [];
    const rows = tickWithProbe(fuelMachineConfig(info, spec, hand), ticks, supply.map(([item]) => item), first, (t, seen) => {
        const writes: PartStep[] = [];
        taken_at[t] = taken;
        const held = { ...seen.held, [output_item]: seen.machine.output };
        const set = (item: string, quantity: number) => { writes.push({ set: { machine: MACHINE, item: fixtureItem(item), quantity } }); held[item] = quantity; };
        const add = (item: string, quantity: number) => { writes.push({ add: { machine: MACHINE, item: fixtureItem(item), quantity } }); held[item] += quantity; };
        const gap = spec.gap !== undefined && t >= spec.gap && t < (spec.gap_end ?? Infinity);
        if (gap && !in_gap) {
            in_gap = true;
            if (spec.gap_mode === "ingredients") for (const [item] of supply) set(item, 0);
            if (spec.gap_mode === "output") {
                writes.push({ output_insert: { machine: MACHINE, item: fixtureItem(output_item), quantity: 100000 } });
                held[output_item] += 100000;
            }
        }
        if (!gap && in_gap) {
            in_gap = false;
            if (spec.gap_mode === "output") {
                if (own_fuel) return null;
                set(output_item, 0);
            }
        }
        if (spec.mode === "work" || spec.mode === "feed") {
            if (!(gap && spec.gap_mode === "ingredients")) {
                for (const [item, below, more] of supply) if (held[item] < below) add(item, more);
            }
            if (!(gap && spec.gap_mode === "output")) {
                if (held[output_item] >= 40) {
                    if (own_fuel) return null;
                    taken_at[t] = taken += held[output_item];
                    set(output_item, 0);
                }
            }
        }
        if (spec.refuel?.[String(t)]) add(spec.fuel, spec.refuel_count ?? 1);
        for (const action of spec.actions ?? []) {
            if (action.act === "spoil_slot" && action.t + action.ticks + 1 === t) set(spec.fuel, 0);
            if (action.act === "insert" && action.t === t) add(action.name, action.count ?? 1);
        }
        return writes;
    }, t => t >= arm_starts ? { tick: {} } : { machine_tick: { machine: MACHINE } });
    return rows.map(({ machine }, t) => ({
        t, heat: machine.buffer! * 1e6, remaining: machine.remaining! * 1e6, fuel_count: machine.fuel!,
        progress: machine.progress, status: machine.status, output: taken_at[t] + machine.output, finished: machine.finished,
    }));
}

const DRILL = "drill:1", CHEST = "chest:1";
/** The ore the drill's buffer chest holds: 48 slots of 50 */
const CHEST_ORE = 48 * 50;

/** simulation.ts simulateDrill's build: a burner mining drill on iron ore into a buffer chest */
const DRILL_CONFIG = {
    setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }], belts: [], inserters: [],
    chests: [{ type: "buffer-chest", id: 1, storage_size: 48, item_filter: fixtureItem("iron-ore") }],
    drills: { configs: [{ id: 1, type: "burner-mining-drill", mined_item_name: fixtureItem("iron-ore"), speed_bonus: 0, productivity: 0, target: { type: "chest", id: 1 } }] },
};

/**
 * Whether a drill is switched off in tick `t`. A script switches it at once and a circuit two ticks after its signal
 * changes. A drill that is wired from the start works in tick 0 and is off in tick 1, before the first signal arrives.
 */
function switchedOff(spec: FuelCase, t: number): boolean {
    if (!spec.circuit) return spec.gap_mode === "disabled" && t >= spec.gap! && t < (spec.gap_end ?? Infinity);
    const signals = spec.actions!.filter(action => action.act === "signal").filter(action => action.t + 2 <= t);
    return t === 1 || signals.at(-1)?.on === false;
}

/**
 * simulation.ts simulateDrill on the core: the probe's writes to the chest before each tick (filled at an output gap,
 * emptied after it, its ore taken away at 1000), the drill switched off by a script or a circuit, the row read after the
 * writes (`drill`, `container`), then the drill's own tick (`drill_tick`). The writes are found ahead as `tickWithProbe`
 * finds them.
 */
export function simulateDrill(spec: FuelCase, ticks: number): SimRow[] {
    const reads: PartStep[] = [{ drill: { drill: DRILL } }, { container: { container: CHEST, item: { name: "iron-ore", quality: "normal" } } }];
    const gapAt = (t: number) => spec.gap !== undefined && t >= spec.gap && t < (spec.gap_end ?? Infinity);
    const tickOf = (t: number): PartStep => ({ drill_tick: { drill: DRILL, tick: t + 1, enabled: !switchedOff(spec, t) } });
    const committed: PartStep[] = [];
    const rows: SimRow[] = [];
    let taken = 0, in_gap = false, t = 0;
    const rowOf = (answers: unknown[]): SimRow => {
        const drill = answers[0] as PartDrill, ore = answers[1] as number;
        return { t, heat: drill.buffer! * 1e6, remaining: 0, fuel_count: 0, progress: drill.progress, status: drill.status, output: taken + ore, finished: 0 };
    };
    while (t <= ticks) {
        const ahead: PartStep[] = [];
        for (let u = t; u <= ticks; u++) ahead.push(...reads, tickOf(u));
        const answers = askCorePart(DRILL_CONFIG, [...committed, ...ahead]).answers.slice(committed.length);
        const from = t;
        let wrote = false;
        for (; t <= ticks; t++) {
            const at = (t - from) * (reads.length + 1);
            let ore = answers[at + 1] as number;
            const writes: PartStep[] = [];
            const gap = gapAt(t);
            if (gap && !in_gap) {
                in_gap = true;
                if (spec.gap_mode === "output") { writes.push({ container_add: { container: CHEST, item: { name: "iron-ore", quality: "normal" }, quantity: CHEST_ORE - ore } }); ore = CHEST_ORE; }
            }
            if (!gap && in_gap) {
                in_gap = false;
                if (spec.gap_mode === "output") { writes.push({ container_take: { container: CHEST, item: { name: "iron-ore", quality: "normal" }, quantity: ore } }); ore = 0; }
            }
            if (spec.mode === "work" && !(gap && spec.gap_mode === "output") && ore >= 1000) {
                writes.push({ container_take: { container: CHEST, item: { name: "iron-ore", quality: "normal" }, quantity: ore } });
                taken += ore;
            }
            if (writes.length > 0) {
                const after = askCorePart(DRILL_CONFIG, [...committed, ...writes, ...reads]).answers.slice(committed.length + writes.length);
                committed.push(...writes, tickOf(t));
                rows.push(rowOf(after));
                t++;
                wrote = true;
                break;
            }
            committed.push(tickOf(t));
            rows.push(rowOf(answers.slice(at, at + reads.length)));
        }
        if (!wrote) break;
    }
    return rows;
}

