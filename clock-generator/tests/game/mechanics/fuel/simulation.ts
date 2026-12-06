import { Machine, RecipeMetadata } from "../../../../src/entities";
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
const RECIPE_OF: Record<string, string> = { "stone-furnace": "iron-plate", "steel-furnace": "iron-plate", "captive-biter-spawner": "biter-egg", "biochamber": "bioflux", "burner-mining-drill": "iron-ore" };
/** What the probe puts in a machine each tick to keep it supplied, and where its products go (simulation.ts, probe.lua supply) */
const SUPPLY: Record<string, [string, number, number][]> = {
    "stone-furnace": [["iron-ore", 20, 30]], "steel-furnace": [["iron-ore", 20, 30]],
    "biochamber": [["yumako-mash", 60, 60], ["jelly", 60, 60]],
    "captive-biter-spawner": [],
};

/** The scenario's machine as a config: its prototype, speed, recipe and fuel (fuel-slot.test.ts) */
export function fuelMachineConfig(info: ScenarioInfo, spec: FuelCase) {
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
export function simulateMachine(info: ScenarioInfo, spec: FuelCase, ticks: number): SimRow[] {
    const output_item = RECIPE_OF[spec.entity];
    const supply = SUPPLY[spec.entity];
    const first: PartStep[] = [];
    if ((spec.count ?? 0) > 0) first.push({ set: { machine: MACHINE, item: spec.fuel, quantity: spec.count! } });
    if (spec.remaining_mj !== undefined && spec.remaining_mj > 0) first.push({ energy: { machine: MACHINE, remaining: spec.remaining_mj } });
    let taken = 0;
    let in_gap = false;
    const takenAt: number[] = [];
    const rows = tickWithProbe(fuelMachineConfig(info, spec), ticks, supply.map(([item]) => item), first, (t, seen) => {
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
export function simulateDrill(spec: FuelCase, ticks: number): SimRow[] {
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

/** The simulator's machine for a scenario: its prototype, recipe, crafting speed and fuel */
export function machineOf(info: ScenarioInfo, spec: FuelCase): Machine {
    return Machine.createMachine(1, {
        crafting_speed: info.crafting_speed!, productivity: 0, recipe: RecipeMetadata.fromRecipeName(RECIPE_OF[spec.entity]),
        prototype: spec.entity, fuel: spec.fuel,
    });
}

