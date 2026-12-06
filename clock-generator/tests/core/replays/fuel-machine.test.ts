import { describe, expect, test } from "vitest";
import { CraftingStatus } from "../../../src/simulation/status-codes";
import { FUEL_RUNS, type FuelCase } from "../../game/mechanics/fuel/cases";
import { statusSpans, swaps } from "../../game/mechanics/fuel/checks";
import { type FuelRecording, loadRecording, rowsOf, scenarioOf, type ScenarioInfo } from "../../game/mechanics/fuel/recording";
import type { SimRow } from "../../game/mechanics/fuel/simulation";
import { askCorePart, type PartDrill, type PartMachine, type PartStep } from "../core-part";

/**
 * The burner machines of tests/game/mechanics/fuel/simulation.test.ts asked of the core: the machine's own tick
 * (`machine_tick`, world.rs `Machine::run_tick`: held products into the output, the status rule, a working machine's
 * work) with the probe's writes between ticks (`set`, `add`, `energy`), and the buffer, the burning item, the fuel slot,
 * the bar, the status and the output read before the probe acts (`machine`, `input`). The burner mining drill: its own
 * tick (`drill_tick`) with its buffer read (`drill`) and the probe's chest writes. The fuel slot's limit is in
 * fuel-slot.test.ts.
 */
const MACHINE = "machine:1";
const RECIPE_OF: Record<string, string> = { "stone-furnace": "iron-plate", "steel-furnace": "iron-plate", "captive-biter-spawner": "biter-egg", "biochamber": "bioflux" };
/** What the probe puts in a machine each tick to keep it supplied, and where its products go (simulation.ts, probe.lua supply) */
const SUPPLY: Record<string, [string, number, number][]> = {
    "stone-furnace": [["iron-ore", 20, 30]], "steel-furnace": [["iron-ore", 20, 30]],
    "biochamber": [["yumako-mash", 60, 60], ["jelly", 60, 60]],
    "captive-biter-spawner": [],
};

/** The scenario's machine as a config: its prototype, speed, recipe and fuel (fuel-slot.test.ts) */
function configOf(info: ScenarioInfo, spec: FuelCase) {
    const recipe = RECIPE_OF[spec.entity];
    return {
        setpoint: { item: recipe, items_per_second: 0.1, copies: 1 },
        machines: [{ id: 1, recipe, crafting_speed: info.crafting_speed!, productivity: 0, prototype: spec.entity, fuel: spec.fuel }],
        belts: [],
        chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: spec.fuel, request_count: 50 }] }],
        inserters: [{ id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: spec.inserter ?? "inserter", filters: [spec.fuel] }],
    };
}

/** What the core holds of the machine before the probe acts in a tick */
interface Seen { machine: PartMachine; held: Record<string, number> }

/**
 * A machine ticked on the core with a probe acting before each tick: the probe returns the writes of tick t from what the
 * machine holds then, and the rows are read after them. The writes are found ahead: a request reads every tick to the end
 * with no write; at the first tick the probe writes in, its writes join the steps and a new request reads on from there.
 */
function tickWithProbe(config: unknown, ticks: number, items: string[], first: PartStep[],
    probe: (t: number, seen: Seen) => PartStep[]): Seen[] {
    const reads = (): PartStep[] => [{ machine: { machine: MACHINE } }, ...items.map(item => ({ input: { machine: MACHINE, item } }))];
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
        for (let u = t; u <= ticks; u++) ahead.push(...reads(), { machine_tick: { machine: MACHINE } });
        const answers = askCorePart(config, [...committed, ...ahead]).answers.slice(committed.length);
        const from = t;
        let wrote = false;
        for (; t <= ticks; t++) {
            const at = (t - from) * (per + 1);
            const seen = seenOf(answers.slice(at, at + per));
            const writes = probe(t, seen);
            if (writes.length > 0) {
                // the writes of tick t, then its row read after them, and the tick
                const after = askCorePart(config, [...committed, ...writes, ...reads()]).answers.slice(committed.length + writes.length);
                committed.push(...writes, { machine_tick: { machine: MACHINE } });
                rows.push(seenOf(after));
                t++;
                wrote = true;
                break;
            }
            committed.push({ machine_tick: { machine: MACHINE } });
            rows.push(seen);
        }
        if (!wrote) break;
    }
    return rows;
}

/** simulation.ts simulateMachine on the core: supply, taking products, the gap, the fuel put in, as the probe works it */
function simulateMachine(info: ScenarioInfo, spec: FuelCase, ticks: number): SimRow[] {
    const output_item = RECIPE_OF[spec.entity];
    const supply = SUPPLY[spec.entity];
    const first: PartStep[] = [];
    if ((spec.count ?? 0) > 0) first.push({ set: { machine: MACHINE, item: spec.fuel, quantity: spec.count! } });
    if (spec.remaining_mj !== undefined && spec.remaining_mj > 0) first.push({ energy: { machine: MACHINE, remaining: spec.remaining_mj } });
    let taken = 0;
    let in_gap = false;
    const takenAt: number[] = [];
    const rows = tickWithProbe(configOf(info, spec), ticks, supply.map(([item]) => item), first, (t, seen) => {
        const writes: PartStep[] = [];
        const held = { ...seen.held, [output_item]: seen.machine.output };
        const set = (item: string, quantity: number) => { writes.push({ set: { machine: MACHINE, item, quantity } }); held[item] = quantity; };
        const add = (item: string, quantity: number) => { writes.push({ add: { machine: MACHINE, item, quantity } }); held[item] += quantity; };
        const gap = spec.gap !== undefined && t >= spec.gap && t < (spec.gap_end ?? Infinity);
        if (gap && !in_gap) {
            in_gap = true;
            if (spec.gap_mode === "ingredients") for (const [item] of supply) set(item, 0);
            if (spec.gap_mode === "output") add(output_item, 100000);
        }
        if (!gap && in_gap) {
            in_gap = false;
            if (spec.gap_mode === "output") set(output_item, 0);
        }
        if (spec.mode === "work") {
            if (!(gap && spec.gap_mode === "ingredients")) {
                for (const [item, below, more] of supply) if (held[item] < below) add(item, more);
            }
            if (!(gap && spec.gap_mode === "output")) {
                if (held[output_item] >= 40) { taken += held[output_item]; set(output_item, 0); }
            }
        }
        if (spec.refuel?.[String(t)]) add(spec.fuel, spec.refuel_count ?? 1);
        takenAt[t] = taken;
        return writes;
    });
    return rows.map(({ machine }, t) => ({
        t, heat: machine.buffer! * 1e6, remaining: machine.remaining! * 1e6, fuel_count: machine.fuel!,
        progress: machine.progress, status: machine.status, output: takenAt[t] + machine.output, finished: machine.finished,
    }));
}

const DRILL = "drill:1", CHEST = "chest:1";
/** The ore the drill's buffer chest holds: 48 slots of 50 */
const CHEST_ORE = 48 * 50;

/** simulation.ts simulateDrill's build: a burner mining drill on iron ore into a buffer chest */
const DRILL_CONFIG = {
    setpoint: { item: "iron-gear-wheel", items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: "iron-gear-wheel", crafting_speed: 1, productivity: 0 }], belts: [], inserters: [],
    chests: [{ type: "buffer-chest", id: 1, storage_size: 48, item_filter: "iron-ore" }],
    drills: { configs: [{ id: 1, type: "burner-mining-drill", mined_item_name: "iron-ore", speed_bonus: 0, productivity: 0, target: { type: "chest", id: 1 } }] },
};

/**
 * simulation.ts simulateDrill on the core: the probe's writes to the chest before each tick (filled at an output gap,
 * emptied after it, its ore taken away at 1000), the drill switched off through a disabled gap, the row read after the
 * writes (`drill`, `container`), then the drill's own tick (`drill_tick`). The writes are found ahead as `tickWithProbe`
 * finds them.
 */
function simulateDrill(spec: FuelCase, ticks: number): SimRow[] {
    const reads: PartStep[] = [{ drill: { drill: DRILL } }, { container: { container: CHEST, item: "iron-ore" } }];
    const gapAt = (t: number) => spec.gap !== undefined && t >= spec.gap && t < (spec.gap_end ?? Infinity);
    const tickOf = (t: number): PartStep => ({ drill_tick: { drill: DRILL, tick: t + 1, enabled: !(gapAt(t) && spec.gap_mode === "disabled") } });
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
                if (spec.gap_mode === "output") { writes.push({ container_add: { container: CHEST, item: "iron-ore", quantity: CHEST_ORE - ore } }); ore = CHEST_ORE; }
            }
            if (!gap && in_gap) {
                in_gap = false;
                if (spec.gap_mode === "output") { writes.push({ container_take: { container: CHEST, item: "iron-ore", quantity: ore } }); ore = 0; }
            }
            if (spec.mode === "work" && !(gap && spec.gap_mode === "output") && ore >= 1000) {
                writes.push({ container_take: { container: CHEST, item: "iron-ore", quantity: ore } });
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

const TOLERANCE = 0.01;
/** Where the core's rows differ from the game's, as text: the ticks and the columns (simulation.test.ts) */
function differences(recording: FuelRecording, name: string, sim: SimRow[], columns: ("heat" | "remaining" | "fuel_count" | "progress" | "output")[]): string[] {
    const found: string[] = [];
    rowsOf(recording, name).forEach((game, k) => {
        const row = sim[k];
        for (const column of columns) {
            if (column === "progress" && game.progress === 1) {
                if (Math.min(Math.abs(row.progress - 1), Math.abs(row.progress)) > 1e-6) found.push(`t=${k} progress: game 1, core ${row.progress}`);
                continue;
            }
            if (Math.abs(game[column] - row[column]) > (column === "progress" ? 1e-6 : TOLERANCE)) found.push(`t=${k} ${column}: game ${game[column]}, core ${row[column]}`);
        }
    });
    return found.slice(0, 3);
}

const steady = loadRecording("steady");
const stops = loadRecording("stops");
const run = (name: string) => FUEL_RUNS.find(it => it.name === name)!;
const caseOf = (name: string, scenario: string): FuelCase => run(name).scenarios.find(it => it.name === scenario)!;

describe("the buffer and the top-up, every tick of a machine at work, on the core", () => {
    test.each(steady.info.scenarios.filter(it => it.entity !== "burner-mining-drill").map(it => it.name))("steady %s", name => {
        const sim = simulateMachine(scenarioOf(steady, name), caseOf("steady", name), run("steady").ticks);
        expect(differences(steady, name, sim, ["heat", "remaining", "fuel_count", "progress"])).toEqual([]);
        if (!name.startsWith("biochamber")) {
            expect(Math.abs(rowsOf(steady, name)[run("steady").ticks].finished - sim[run("steady").ticks].finished)).toBeLessThanOrEqual(1);
        }
    });
});

describe("a machine with nothing to work on, stopped, or out of fuel, on the core", () => {
    test.each(["stone-idle", "spawner-full-output", "stone-runout", "steel-runout", "spawner-runout", "biochamber-runout"])("stops %s", name => {
        const sim = simulateMachine(scenarioOf(stops, name), caseOf("stops", name), run("stops").ticks);
        expect(differences(stops, name, sim, ["heat", "remaining", "fuel_count", "progress"])).toEqual([]);
    });

    test.each(["stone-no-ingredients", "steel-no-ingredients", "stone-full-output", "steel-full-output", "biochamber-no-ingredients"])("stops %s, the fuel burned as in the game", name => {
        const info = scenarioOf(stops, name);
        const sim = simulateMachine(info, caseOf("stops", name), run("stops").ticks);
        const game = rowsOf(stops, name);
        const left = (row: { heat: number; remaining: number; fuel_count: number }) => row.heat + row.remaining + row.fuel_count * info.fuel_value;
        const burned_out = game.findIndex(row => row.t > 0 && left(row) < TOLERANCE);
        const until = burned_out < 0 ? game.length : burned_out - 1;
        const [span] = statusSpans(stops, game, name.endsWith("full-output") ? "full_output" : name.startsWith("biochamber") ? "full_output" : "no_ingredients").filter(([from]) => from > 300);
        expect(span[0]).toBeLessThan(until);
        expect(sim.slice(0, until).map((row, k) => left(row) - left(game[k])).findIndex(it => Math.abs(it) > TOLERANCE)).toBe(-1);
        const same = sim.slice(0, until).map((row, k) => [Math.abs(row.heat - game[k].heat) < TOLERANCE, row.fuel_count === game[k].fuel_count].every(Boolean) ? "" : `t=${k}`).filter(Boolean);
        expect(same.length).toBeLessThanOrEqual(swaps(game).length);
    });

    test.each(["stone-runout", "steel-runout", "spawner-runout", "biochamber-runout"])("%s reports no fuel from the tick the buffer is spent until it is refuelled, give or take a tick", name => {
        const spec = caseOf("stops", name);
        const sim = simulateMachine(scenarioOf(stops, name), spec, run("stops").ticks);
        const [game] = statusSpans(stops, rowsOf(stops, name), "no_fuel");
        const first = sim.find(row => row.status === CraftingStatus.NO_FUEL)!.t;
        const last = [...sim].reverse().find(row => row.t < Number(Object.keys(spec.refuel!)[0]) + 1 && row.status === CraftingStatus.NO_FUEL)!.t;
        expect(Math.abs(first - game[0])).toBeLessThanOrEqual(1);
        expect(Math.abs(last - game[1])).toBeLessThanOrEqual(1);
    });

    test("the spawner goes on when its output is full: it keeps working through 100 eggs, and loses the extra", () => {
        const sim = simulateMachine(scenarioOf(stops, "spawner-full-output"), caseOf("stops", "spawner-full-output"), run("stops").ticks);
        expect(new Set(sim.slice(1).map(row => row.status))).toEqual(new Set([CraftingStatus.WORKING]));
        expect(sim[sim.length - 1].finished).toBe(rowsOf(stops, "spawner-full-output")[3000].finished);
    });

    test("a furnace that takes an ore every 240 ticks starts and stops each time and burns 100 J a plate more than the work", () => {
        const spec = caseOf("stops", "furnace-fed-by-drill");
        const steps: PartStep[] = [{ set: { machine: MACHINE, item: "coal", quantity: 3 } }];
        for (let t = 0; t < 1500; t++) {
            if (t % 240 === 10) steps.push({ add: { machine: MACHINE, item: "iron-ore", quantity: 1 } });
            steps.push({ machine: { machine: MACHINE } }, { machine_tick: { machine: MACHINE } });
        }
        const remaining = (askCorePart(configOf(scenarioOf(stops, "furnace-fed-by-drill"), spec), steps).answers
            .filter(answer => answer !== null) as PartMachine[]).map(machine => machine.remaining! * 1e6);
        const burned = remaining[10 + 240 * 4 + 200] - remaining[10 + 240 * 3 + 200];
        expect(burned).toBeCloseTo(-(192 * 1500 + 100), 1);
    });
});

describe("a burner mining drill, on the core", () => {
    test.each(["drill-coal", "drill-wood"])("steady %s: the first tick fills the buffer, then it mines and burns a tick of energy in each tick", name => {
        const sim = simulateDrill(caseOf("steady", name), run("steady").ticks);
        expect(differences(steady, name, sim, ["heat", "progress", "output"])).toEqual([]);
    });

    test("held back by a full chest it waits with a full buffer and burns nothing, and works a whole tick when there is room", () => {
        const sim = simulateDrill(caseOf("stops", "drill-full-chest"), run("stops").ticks);
        expect(differences(stops, "drill-full-chest", sim, ["heat", "progress", "output"])).toEqual([]);
    });

    test("switched off it keeps a full buffer and its bar, and loses no 1/15 of a tick when it is switched on", () => {
        const sim = simulateDrill(caseOf("stops", "drill-disabled"), run("stops").ticks);
        expect(differences(stops, "drill-disabled", sim, ["heat", "progress", "output"])).toEqual([]);
    });
});
