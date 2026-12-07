import { describe, expect, test } from "vitest";
import { DrillStatusCode } from "../../../src/state/phase-codes";
import { type DrillRow, loadRecording, rowsOf, statusName } from "../../game/mechanics/drill-status/recording";
import { askCorePart, type PartDrill, type PartStep } from "../core-part";

/**
 * The states recorded for a drill in tests/game/mechanics/drill-status/recordings.test.ts asked of the core: the drill's
 * own tick (`drill_tick`, world/update.rs `World::run_drill`: the control rule, the mining, then its state tracker) with its
 * control set each tick and the probe's chest writes between ticks (`container_add`, `container_take`), and the states
 * its tracker recorded (`drill_states`). A burner mining drill's fuel is supplied (its buffer only:
 * SuppliedBurnerEnergy). The groups that read the game's status alone stay in that file.
 */
const stops = loadRecording("stops");
const machine = loadRecording("machine");
const WINDOWS = [[100, 300], [320, 500]];
const inside = (t: number, windows: number[][], delay = 0) => windows.some(([from, to]) => t >= from + delay && t < to + delay);
const CHEST_ORE = 48 * 50;
const DRILL = "drill:1", CHEST = "chest:1";

/** A drill on iron ore into a steel chest, or into an electric furnace (recordings.test.ts simulatedChestDrill) */
function configOf(entity: string, target: "chest" | "machine") {
    return {
        setpoint: { item: "iron-plate", items_per_second: 1, copies: 1 }, belts: [], inserters: [],
        machines: [{ id: 1, recipe: "iron-plate", crafting_speed: 1, productivity: 0, prototype: "electric-furnace" }],
        drills: { configs: [{ id: 1, type: entity, mined_item_name: "iron-ore", speed_bonus: 0, productivity: 0, target: { type: target, id: 1 } }] },
        chests: target === "chest" ? [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: "iron-ore" }] : [],
    };
}

/** The state of each tick 1 to `ticks` from the changes recorded: a tick the tracker has not recorded yet (the last) repeats the one before */
function statesOf(changes: { tick: number; state: string }[], ticks: number): string[] {
    const states: string[] = [];
    let next = 0, shown = "";
    for (let tick = 1; tick <= ticks; tick++) {
        while (next < changes.length && changes[next].tick <= tick) shown = changes[next++].state;
        states.push(shown);
    }
    return states;
}

interface Simulated { states: string[]; progress: number[]; out: number[]; last: PartDrill }

/** The drill ticked from 1 to `ticks` on the core; between two ticks `between` writes, as the probe does (recordings.test.ts simulate) */
function simulate(entity: string, room: number | null, ticks: number, enabled: (tick: number) => boolean,
    between: (tick: number) => PartStep[] = () => [], target: "chest" | "machine" = "chest"): Simulated {
    const read: PartStep = target === "chest" ? { container: { container: CHEST, item: "iron-ore" } } : { input: { machine: "machine:1", item: "iron-ore" } };
    const steps: PartStep[] = room === null ? [] : [{ container_add: { container: CHEST, item: "iron-ore", quantity: CHEST_ORE - room } }];
    const kinds: ("out" | "drill" | "none")[] = steps.map(() => "none");
    const push = (step: PartStep, kind: "out" | "drill" | "none") => { steps.push(step); kinds.push(kind); };
    for (let tick = 1; tick <= ticks; tick++) {
        for (const write of between(tick)) push(write, "none");
        // the probe reads the chest after what it does between two ticks, which the tick before has not seen
        if (tick > 1 && target === "chest") push(read, "out");
        push({ drill_tick: { drill: DRILL, tick, enabled: enabled(tick) } }, "drill");
        if (target === "machine") push(read, "out");
    }
    if (target === "chest") push(read, "out");
    push({ drill_states: { drill: DRILL } }, "none");
    const { answers } = askCorePart(configOf(entity, target), steps);
    const drills = answers.filter((_, k) => kinds[k] === "drill") as PartDrill[];
    const recorded = answers.at(-1) as { ticks: number[]; states: string[] };
    return {
        states: statesOf(recorded.ticks.map((tick, k) => ({ tick, state: recorded.states[k] })), ticks),
        progress: drills.map(drill => drill.progress),
        out: answers.filter((_, k) => kinds[k] === "out") as number[],
        last: drills.at(-1)!,
    };
}

const firstDropPulse = (rows: { out: number }[]) => rows.findIndex((row, index) => index > 0 && row.out > rows[index - 1].out) - 1;
const lateBlock = (drill: string, rows: { t: number }[], row: { t: number }, rowStatus: (row: { t: number }) => string) =>
    drill === "big" && rowStatus(row) === "working" && rowStatus(rows[row.t + 1]) === "waiting_for_space_in_destination";
const TYPE = { burner: "burner-mining-drill", electric: "electric-mining-drill", big: "big-mining-drill" };
/**
 * Core tick j is the recording's row j + LEAD: an electric drill moves its bar in its first tick, the game's first update
 * does not, so its tick j is row j + 1; a burner drill's first tick of mining fills its empty buffer and moves no bar, as
 * that row of the game does, so its tick j is row j (recordings.test.ts)
 */
const LEADS = { burner: 0, electric: 1, big: 1 };
const FIRST_ROW = 5;

describe.each(["burner", "electric", "big"] as const)("the state the core records for a %s mining drill", drill => {
    const LEAD = LEADS[drill];
    test("switched off by a circuit condition it is disabled_by_control_behavior in the game's ticks, and mines as the bar of the game does", () => {
        const rows = rowsOf(stops, `${drill}-circuit`);
        const ticks = 601 - LEAD;
        const run = simulate(TYPE[drill], null, ticks, tick => tick >= 2 && !inside(tick + LEAD - 3, WINDOWS));
        for (let tick = FIRST_ROW - LEAD; tick <= ticks - 2; tick++) {
            const row = rows[tick + LEAD];
            expect(run.states[tick - 1] === "disabled_by_control_behavior", `tick ${tick}`).toBe(statusName(stops, row) === "disabled_by_control_behavior");
            expect(run.progress[tick - 1], `bar at tick ${tick}`).toBeCloseTo(row.progress, 5);
        }
    });

    test("a drill disabled in the same ticks shows the state the game shows for a circuit, where the game's script shows disabled_by_script", () => {
        const rows = rowsOf(stops, `${drill}-script`);
        const ticks = 601 - LEAD;
        const run = simulate(TYPE[drill], null, ticks, tick => !inside(tick + LEAD - 1, WINDOWS));
        for (let tick = FIRST_ROW - LEAD; tick <= ticks - 2; tick++) {
            const row = rows[tick + LEAD];
            expect(run.states[tick - 1] === "disabled_by_control_behavior", `tick ${tick}`).toBe(statusName(stops, row) === "disabled_by_script");
            expect(run.progress[tick - 1], `bar at tick ${tick}`).toBeCloseTo(row.progress, 5);
        }
    });

    test("with room for two ore it shows waiting_for_space_in_destination from the third ore, which it holds without room to drop it", () => {
        const rows = rowsOf(stops, `${drill}-chest-room`);
        const ticks = 1501 - LEAD;
        const run = simulate(TYPE[drill], 2, ticks, () => true);
        const pulse = firstDropPulse(rows);
        for (let tick = FIRST_ROW - LEAD; tick <= ticks - 2; tick++) {
            const row = rows[tick + LEAD];
            if (row.t !== pulse && !lateBlock(drill, rows, row, it => statusName(stops, it as DrillRow))) expect(run.states[tick - 1], `tick ${tick}`).toBe(statusName(stops, row));
            expect(run.out[tick - 1], `ore at tick ${tick}`).toBe(row.out);
        }
        expect(new Set(run.states)).toEqual(new Set(["working", "waiting_for_space_in_destination"]));
    });

    test("into a chest that is filled and emptied of 100 ore it shows waiting from the ore it cannot drop until room is made", () => {
        const rows = rowsOf(stops, `${drill}-chest-full`);
        const ticks = 1501 - LEAD;
        // the probe fills the chest after row 300 and takes 100 ore after row 800: the fill is what the chest lacks then,
        // read from the core's chest by a run to the tick before
        const before = simulate(TYPE[drill], null, 300 - LEAD, () => true).out.at(-1)!;
        const run = simulate(TYPE[drill], null, ticks, () => true, tick => {
            if (tick + LEAD === 301) return [{ container_add: { container: CHEST, item: "iron-ore", quantity: CHEST_ORE - before } }];
            if (tick + LEAD === 801) return [{ container_take: { container: CHEST, item: "iron-ore", quantity: 100 } }];
            return [];
        });
        const pulse = firstDropPulse(rows);
        for (let tick = FIRST_ROW - LEAD; tick <= ticks - 2; tick++) {
            const row = rows[tick + LEAD];
            if (row.t === pulse || row.t === 800 || lateBlock(drill, rows, row, it => statusName(stops, it as DrillRow))) continue;
            expect(run.states[tick - 1], `tick ${tick}`).toBe(statusName(stops, row));
            expect(run.out[tick - 1], `ore at tick ${tick}`).toBe(row.out);
        }
    });
});

test("into a furnace that cannot craft a big drill stops at 114 ore and shows waiting for space from then on, tick by tick as the game does", () => {
    const rows = rowsOf(machine, "big-machine");
    const ticks = 3000;
    const run = simulate(TYPE.big, null, ticks, () => true, () => [], "machine");
    const pulse = firstDropPulse(rows);
    for (let tick = FIRST_ROW - LEADS.big; tick <= ticks - 2; tick++) {
        const row = rows[tick + LEADS.big];
        expect(run.out[tick - 1], `ore at tick ${tick}`).toBe(row.out);
        if (row.t === pulse || lateBlock("big", rows, row, it => statusName(machine, it as DrillRow))) continue;
        expect(run.states[tick - 1], `tick ${tick}`).toBe(statusName(machine, row));
    }
    expect(run.out.at(-1)).toBe(114);
    expect(run.last.status).toBe(DrillStatusCode.WORKING);
});
