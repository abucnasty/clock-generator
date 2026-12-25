import {describe, expect, test} from "vitest";
import {CraftingStatus} from "../../../state/phase-codes";
import type {FuelCase} from "./cases";
import {DETAIL_RUNS} from "./detail-cases";
import {type DetailRow, detailRowsOf, type FuelRecording, loadRecording, scenarioOf, statusName} from "./recording";
import {simulateDrill, simulateMachine, type SimRow} from "./simulation";

/**
 * The simulator beside the game in every tick of the detailed burner runs (detail-cases.ts): the buffer, the burning
 * item, the fuel slot, the bar, the crafts and the status. The expected values are the recordings'. Where the simulator
 * does something else, DIFFERENCES holds what each of the two does and in which ticks, so that a change of either fails.
 */

/** The cases the simulator has no counterpart for, and what it lacks */
const NOT_COMPARED: Record<string, string> = {
    "spoiling biochamber-feed-slot": "fuel does not spoil, and here an inserter brings new fuel after it",
    "spoiling spawner-feed-slot": "fuel does not spoil, and here an inserter brings new fuel after it",
    "spoiling biochamber-feed-hand": "fuel does not spoil in an inserter's hand",
    "spoiling spawner-feed-hand": "fuel does not spoil in an inserter's hand",
    "fuels-and-circuits stone-hand-wood": "a machine has one fuel, and the inserter brings another",
    "fuels-and-circuits drill-hand-wood": "a drill has no fuel slot, and the inserter brings another fuel",
    "fuels-and-circuits stone-mixed-chest": "a machine has one fuel, and the chest holds two",
    "fuels-and-circuits stone-hand-holds-wood": "a machine has one fuel, and the inserter brings another",
    "fuels-and-circuits drill-hand-holds-wood": "a drill has no fuel slot, and the inserter brings another fuel",
    "fuels-and-circuits biochamber-hand-holds-normal": "a machine has one fuel, and the slot holds another quality of it",
    "fuels-and-circuits biochamber-legendary-feed": "a machine has one fuel, and the inserter brings another quality of it",
    "fuels-and-circuits circuit-stone": "a crafting machine has no switch",
    "fuels-and-circuits circuit-steel": "a crafting machine has no switch",
    "fuels-and-circuits circuit-biochamber": "a crafting machine has no switch",
    "fuels-and-circuits circuit-spawner": "a crafting machine has no switch",
    "spoiling spawner-slot-disabled": "a crafting machine has no switch",
};

/**
 * The last tick compared, where it is not the run's last. The biochambers make the nutrients they burn, and the replay
 * cannot take products away from them (simulation.ts): they are compared until the probe does. The drill's fuel is
 * supplied without limit in the simulator, and in the game it runs out: a test of its own shows what follows.
 */
const COMPARED_TO: Record<string, number> = {
    "exact biochamber-restart-ingredients": 841,
    "exact biochamber-restart-output": 600,
    "exact biochamber-fraction-restart-ingredients": 162,
    "exact biochamber-fraction-restart-output": 162,
    "exact drill-two-ores": 480,
};

type Status = "working" | "no_fuel" | "full_output" | "item_ingredient_shortage";
const at = (from: number, to: number) => from === to ? `t=${from}` : `t=${from}..${to}`;
const differs = (column: string, from: number, to: number, game: string | number, simulator: string | number) =>
    `${column} ${at(from, to)}: game ${game}, simulator ${simulator}`;
/** One tick in which the statuses differ: they begin and end a tick apart */
const status = (t: number, game: Status, simulator: Status) => differs("status", t, t, game, simulator);
/** Before its first tick the simulator's machine has not looked at its ingredients */
const START = status(0, "working", "item_ingredient_shortage");

/** The craft whose last tick is paid by what rounding leaves in the buffer: the game finishes it, the simulator stays short of it */
const lastCraft = (from: number, to: number, [game, simulator]: [string, string], finished: [number, number]) =>
    [differs("progress", from, to, game, simulator), differs("finished", from, to, ...finished)];
/** The finished craft that the full output holds back: the game keeps the bar at 1, the simulator counts the craft at once */
const heldCraft = (from: number, to: number, finished: [number, number]) =>
    [differs("progress", from, to, 1, 0), differs("finished", from, to, ...finished)];

/** What the simulator does otherwise than the game, by run and case; a case that is not named here is the same in every tick */
const DIFFERENCES: Record<string, string[]> = {
    ...Object.fromEntries(DETAIL_RUNS.find(run => run.name === "modules")!.scenarios.map(spec => [`modules ${spec.name}`, [START]])),

    "modules-stops floor-no-ingredients": [START, status(722, "full_output", "working")],
    "modules-stops floor-full-output": [START, status(721, "full_output", "working"), status(900, "working", "full_output")],
    "modules-stops floor-runout": [START, status(301, "no_fuel", "working"), status(500, "working", "no_fuel")],
    "modules-stops beacons-3-no-ingredients": [START, status(602, "full_output", "working")],
    "modules-stops beacons-3-full-output": [...heldCraft(602, 900, [17, 18]), START, status(602, "full_output", "working"), status(900, "working", "full_output")],
    "modules-stops beacons-3-runout": [START, status(9, "no_fuel", "working"), status(500, "working", "no_fuel"), status(563, "no_fuel", "working")],
    "modules-stops high-no-ingredients": [START, status(604, "full_output", "working")],
    "modules-stops high-full-output": [...heldCraft(604, 900, [46, 47]), START, status(604, "full_output", "working"), status(900, "working", "full_output")],
    "modules-stops high-runout": [START, status(6, "no_fuel", "working"), status(500, "working", "no_fuel"), status(536, "no_fuel", "working")],

    // an empty machine that waits for its first fuel
    ...Object.fromEntries(["modules-feed-hand-1", "modules-feed-hand-4"].flatMap(name => DETAIL_RUNS.find(run => run.name === name)!.scenarios
        .map(spec => [`${name} ${spec.name}`, [status(0, "no_fuel", "item_ingredient_shortage")]]))),

    "spoiling biochamber-fresh": [START],
    "spoiling biochamber-half": [START],
    "spoiling biochamber-nearly": [START],
    "spoiling biochamber-while-burning": [START],
    "spoiling biochamber-slot-working": [...lastCraft(982, 1300, ["6e-15", "1 - 3e-15"], [6, 5]), START, status(500, "working", "no_fuel")],
    "spoiling biochamber-slot-idle": [status(400, "working", "item_ingredient_shortage"), status(521, "no_fuel", "working"), status(700, "working", "no_fuel")],
    "spoiling biochamber-slot-run-out": [status(0, "no_fuel", "item_ingredient_shortage"), status(50, "item_ingredient_shortage", "no_fuel"),
        status(111, "no_fuel", "item_ingredient_shortage"), status(700, "working", "no_fuel")],
    "spoiling biochamber-fresh-on-old": [START],
    "spoiling biochamber-feed-on-old": [START],
    "spoiling spawner-half": [START],
    "spoiling spawner-while-burning": [START],
    "spoiling spawner-slot-working": [START, status(301, "no_fuel", "working"), status(500, "working", "no_fuel")],
    "spoiling spawner-fresh-on-old": [START],

    "exact biochamber-two-crafts": [...lastCraft(242, 900, ["5e-15", "1 - 2e-15"], [3, 2]), START],
    "exact biochamber-two-crafts-refuelled": [...lastCraft(242, 400, ["5e-15", "1 - 2e-15"], [3, 2]), START, status(400, "working", "no_fuel")],
    "exact biochamber-four-crafts": [...lastCraft(722, 900, ["7e-15", "1 - 7e-15"], [6, 5]), START],
    "exact stone-three-crafts": [status(577, "no_fuel", "working")],
    "exact steel-three-crafts": [status(289, "no_fuel", "working")],
    "exact stone-one-craft-refuelled": [status(193, "no_fuel", "working"), status(400, "working", "no_fuel")],
    "exact spawner-one-craft": [START],
    "exact drill-two-ores": [differs("heat", 480, 480, 2500, 2666.667)],
    "exact stone-restart-ingredients": [status(386, "item_ingredient_shortage", "working")],
    "exact steel-restart-ingredients": [status(386, "item_ingredient_shortage", "working")],
    "exact biochamber-restart-ingredients": [START, status(362, "full_output", "working")],
    "exact biochamber-fraction-restart-ingredients": [START],
    "exact stone-restart-output": [...heldCraft(386, 600, [1, 2]), status(386, "full_output", "working"), status(600, "working", "full_output")],
    "exact steel-restart-output": [...heldCraft(386, 600, [3, 4]), status(386, "full_output", "working"), status(600, "working", "full_output")],
    "exact biochamber-restart-output": [...heldCraft(362, 600, [3, 4]), START, status(362, "full_output", "working"), status(600, "working", "full_output")],
    "exact biochamber-fraction-restart-output": [START],

    "fuels-and-circuits biochamber-legendary": [...lastCraft(722, 1200, ["7e-15", "1 - 7e-15"], [6, 5]), START],
    "fuels-and-circuits biochamber-uncommon": [...lastCraft(722, 1200, ["7e-15", "1 - 7e-15"], [6, 5]), START],
    "fuels-and-circuits spawner-legendary": [START],
};

/** [the column, the game's value, the simulator's, how far apart rounding puts them] */
type Column = [string, (row: DetailRow) => number | string, (row: SimRow) => number | string, number];
const JOULES = 1e-6, BAR = 1e-9;
const status_names = Object.fromEntries(Object.entries(CraftingStatus).map(([name, code]) => [code, name.toLowerCase()]));

const machineColumns = (recording: FuelRecording): Column[] => [
    ["heat", row => row.heat, row => row.heat, JOULES],
    ["remaining", row => row.remaining, row => row.remaining, JOULES],
    ["slot", row => row.slot_count, row => row.fuel_count, 0],
    ["progress", row => row.progress, row => row.progress, BAR],
    ["finished", row => row.finished, row => row.finished, 0],
    // a furnace, which has no recipe set, names a shortage otherwise
    ["status", row => statusName(recording, row).replace(/^no_ingredients$/, "item_ingredient_shortage"), row => status_names[row.status], 0],
];
/** The simulator's drill has neither the fuel nor the game's status while it holds an ore */
const drill_columns: Column[] = [
    ["heat", row => row.heat, row => row.heat, JOULES],
    ["progress", row => row.progress, row => row.progress, BAR],
    ["output", row => row.output, row => row.output, 0],
];

/** A value as DIFFERENCES writes it: how short of 1 a bar is, or a number in 7 digits */
function shown(value: number | string): string {
    if (typeof value === "string") return value;
    if (value < 1 && 1 - value < BAR) return `1 - ${(1 - value).toPrecision(1)}`;
    return Math.abs(value) < BAR && value !== 0 ? value.toPrecision(1) : String(Number(value.toPrecision(7)));
}

/** The ticks in which a column differs, one entry for each run of ticks with the same two values */
function differences(game: DetailRow[], simulator: SimRow[], columns: Column[]): string[] {
    return columns.flatMap(([name, gameValue, simulatorValue, tolerance]) => {
        const spans: {from: number; to: number; values: [string, string]}[] = [];
        simulator.forEach((row, t) => {
            const a = gameValue(game[t]), b = simulatorValue(row);
            if (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= tolerance : a === b) return;
            const values: [string, string] = [shown(a), shown(b)], last = spans.at(-1);
            if (last?.to === t - 1 && last.values.join() === values.join()) last.to = t;
            else spans.push({from: t, to: t, values});
        });
        return spans.map(({from, to, values}) => differs(name, from, to, ...values));
    });
}

function simulated(recording: FuelRecording, spec: FuelCase, ticks: number, game: DetailRow[]): SimRow[] {
    if (spec.entity === "burner-mining-drill") return simulateDrill(spec, ticks);
    const hand = spec.mode.startsWith("feed") ? Math.max(...game.map(row => row.hand)) : undefined;
    return simulateMachine(scenarioOf(recording, spec.name), spec, ticks, hand);
}

const every_case = DETAIL_RUNS.flatMap(run => run.scenarios.map(spec => `${run.name} ${spec.name}`));

test("every name in the lists is a case, and a case that is not compared has no differences", () => {
    for (const list of [NOT_COMPARED, COMPARED_TO, DIFFERENCES]) expect(Object.keys(list).filter(name => !every_case.includes(name))).toEqual([]);
    expect(Object.keys(NOT_COMPARED).filter(name => name in DIFFERENCES)).toEqual([]);
    expect([every_case.length, Object.keys(NOT_COMPARED).length]).toEqual([106, 16]);
});

describe.each(DETAIL_RUNS)("$name: the simulator does in every tick what the game did, but for the differences named here", run => {
    const recording = loadRecording(run.name);
    test.each(run.scenarios.filter(spec => !(`${run.name} ${spec.name}` in NOT_COMPARED)))("$name", spec => {
        const name = `${run.name} ${spec.name}`, game = detailRowsOf(recording, spec.name);
        const until = COMPARED_TO[name] ?? run.ticks;
        const rows = simulated(recording, spec, run.ticks, game);
        const drill = spec.entity === "burner-mining-drill";
        // a replay that ends early ends where COMPARED_TO says
        expect(rows.length).toBe(drill ? run.ticks + 1 : until + 1);
        expect(differences(game, rows.slice(0, until + 1), drill ? drill_columns : machineColumns(recording))).toEqual(DIFFERENCES[name] ?? []);
    });
});

test("exact drill-two-ores: a drill without fuel stops in the game and mines on in the simulator", () => {
    const recording = loadRecording("exact");
    const game = detailRowsOf(recording, "drill-two-ores");
    const rows = simulateDrill(DETAIL_RUNS.find(run => run.name === "exact")!.scenarios.find(spec => spec.name === "drill-two-ores")!, 900);
    for (const row of game.slice(481)) expect([statusName(recording, row), row.heat, row.output]).toEqual(["no_fuel", 0, 1]);
    for (const row of rows.slice(481)) expect(row.heat).toBeCloseTo(2500 * 16 / 15, 6);
    expect(rows[900].output).toBe(3);
});
