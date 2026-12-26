import {describe, expect, test} from "vitest";
import {CELLS, FILLER_LAST_CELLS, FILLERS, SMALL_HOLD, SMALL_HOLD_CELLS, type FillerCell} from "./cases";
import {countOf, loadRecording, rowsOf, takesOf} from "./recording";
import {simulateCell, type SimulatedRow} from "./simulation";

/** The simulator beside the recorded game, for the containers it can run: its rows are the game's from the taker's start on */
const first_game = loadRecording("fillers"), second_game = loadRecording("filler-last"), small_hold = loadRecording("small-hold");
const of = (name: string) => /^(two|three)-/.test(name) ? small_hold : name.endsWith("-filler-last") ? second_game : first_game;
const cellOf = (name: string) => [...CELLS, ...FILLER_LAST_CELLS, ...SMALL_HOLD_CELLS].find(cell => cell.name === name)!;
/** The takers start here; before it the simulator's drills mine their first ore a tick sooner than the game's */
const FROM = 60;

function gameRows(cell: FillerCell): SimulatedRow[] {
    const ore = rowsOf(of(cell.name), cell.name, "contents").map(contents => countOf(contents, "iron-ore"));
    const series = (kinds: string[], name: string) => cell.parts.filter(part => kinds.includes(part.kind)).map(part => ({id: part.id, rows: rowsOf(of(cell.name), cell.name, `${part.id}.${name}`)}));
    const hands = series(["filler", "taker"], "hand"), bars = series(["drill"], "progress");
    return ore.map((count, t) => ({ore: count, hands: Object.fromEntries(hands.map(({id, rows}) => [id, Number(String(rows[t]).split("=")[1] ?? 0)])),
        bars: Object.fromEntries(bars.map(({id, rows}) => [id, Number(rows[t])]))}));
}
const rounded = (row: SimulatedRow): SimulatedRow => ({...row, bars: Object.fromEntries(Object.entries(row.bars).map(([id, bar]) => [id, Math.round(bar * 1e6) / 1e6]))});
const simulated = (cell: FillerCell) => simulateCell(cell, of(cell.name).last).map(rounded);
const firstDifference = (game: SimulatedRow[], rows: SimulatedRow[]) => game.findIndex((row, t) => t >= FROM && JSON.stringify(row) !== JSON.stringify(rows[t]));
/** The rows in which a value differs from the row before */
const moves = (values: number[]) => values.flatMap((value, t) => t > FROM && value !== values[t - 1] ? [t] : []);

describe("several drills at one container: the longest in sleep fills first, and at the start the last built", () => {
    test.each(["chest-east-last", "chest-west-last", "car-south-last", "car-west-last"])("%s: from row 60 on every row is the game's, and the two drills run empty by turns", name => {
        const cell = cellOf(name), rows = simulated(cell);
        expect(rows).toHaveLength(FILLERS.end + 1);
        expect(firstDifference(gameRows(cell), rows)).toBe(-1);
        const [first, last] = cell.parts.filter(part => part.kind === "drill").map(part => part.id);
        expect([first, last].map(id => moves(rows.map(row => row.bars[id])))).toEqual([[253, 453], [157, 357]]);
    });

    test.each(["two-east-last", "two-west-last", "three-east-last", "three-top-last"])("%s: from row 60 on every row is the game's, also after a take that empties two drills", name => {
        const cell = cellOf(name), rows = simulated(cell);
        expect(rows).toHaveLength(SMALL_HOLD.end + 1);
        expect(firstDifference(gameRows(cell), rows)).toBe(-1);
    });
});

describe("a drill and an inserter at one steel chest: the build order changes nothing, in the game and in the simulator", () => {
    /** The items the filling inserter drops from the taker's start on */
    const dropped = (rows: SimulatedRow[]) => rows.reduce((sum, row, t) => t > FROM ? sum + Math.max(0, rows[t - 1].hands.ore - row.hands.ore) : sum, 0);

    test.each(["chest-drill-first", "chest-drill-last", "chest-filler-last"])("%s: from row 60 on every row is the game's: the drill fills in the tick of the take, the inserter once the drill is empty", name => {
        const cell = cellOf(name), game = gameRows(cell), rows = simulated(cell);
        expect(takesOf(of(name), name, ["iron-ore"])).toHaveLength(17);
        expect(firstDifference(game, rows)).toBe(-1);
        expect([dropped(rows), moves(rows.map(row => row.bars.west))]).toEqual([9, [349]]);
    });
});

test.each(CELLS.filter(cell => cell.container === "rocket-silo"))("$name: the simulator refuses a drill into a silo", cell => {
    expect(() => simulateCell(cell, 1)).toThrow("a machine or a drill placing into a rocket silo (not ported)");
});
