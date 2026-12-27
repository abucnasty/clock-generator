import {describe, expect, test} from "vitest";
import {CELLS, FILLER_LAST_CELLS, FILLERS, SMALL_HOLD, SMALL_HOLD_CELLS, type FillerCell} from "./cases";
import {countOf, loadRecording, rowsOf, takesOf} from "./recording";
import {itemsOf, simulateCell, type SimulatedRow} from "./simulation";

/** The simulator beside the recorded game, for the containers it can run: its rows are the game's from the taker's start on */
const first_game = loadRecording("fillers"), second_game = loadRecording("filler-last"), small_hold = loadRecording("small-hold");
const of = (name: string) => /^(two|three)-/.test(name) ? small_hold : name.endsWith("-filler-last") ? second_game : first_game;
const cellOf = (name: string) => [...CELLS, ...FILLER_LAST_CELLS, ...SMALL_HOLD_CELLS].find(cell => cell.name === name)!;
/** The takers start here; before it the simulator's drills mine their first ore a tick sooner than the game's */
const FROM = 60;

function gameRows(cell: FillerCell): SimulatedRow[] {
    const contents = rowsOf(of(cell.name), cell.name, "contents"), items = itemsOf(cell);
    const series = (kinds: string[], name: string) => cell.parts.filter(part => kinds.includes(part.kind)).map(part => ({id: part.id, rows: rowsOf(of(cell.name), cell.name, `${part.id}.${name}`)}));
    const hands = series(["filler", "taker"], "hand"), bars = series(["drill"], "progress");
    return contents.map((now, t) => ({contents: Object.fromEntries(items.map(item => [item, countOf(now, item)])), hands: Object.fromEntries(hands.map(({id, rows}) => [id, String(rows[t])])),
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
    const inHand = (row: SimulatedRow) => countOf(row.hands.ore, "iron-ore");
    const dropped = (rows: SimulatedRow[]) => rows.reduce((sum, row, t) => t > FROM ? sum + Math.max(0, inHand(rows[t - 1]) - inHand(row)) : sum, 0);

    test.each(["chest-drill-first", "chest-drill-last", "chest-filler-last"])("%s: from row 60 on every row is the game's: the drill fills in the tick of the take, the inserter once the drill is empty", name => {
        const cell = cellOf(name), game = gameRows(cell), rows = simulated(cell);
        expect(takesOf(of(name), name, ["iron-ore"])).toHaveLength(17);
        expect(firstDifference(game, rows)).toBe(-1);
        expect([dropped(rows), moves(rows.map(row => row.bars.west))]).toEqual([9, [349]]);
    });
});

/**
 * A silo starts empty, so its rows are compared from the first one on. The simulator's drill mines its first ore a tick
 * sooner than the game's, which has no mining target in the tick it is built in (docs/drills.md, "The first tick").
 * Everything at these silos follows the first drop, so the whole run is this one tick early.
 */
const EARLY = 1;

describe("two fillers at one silo that starts empty: every row is the game's, a tick early", () => {
    test.each(["silo-copper-last", "silo-iron-last", "silo-drill-first", "silo-drill-last", "silo-filler-last"])("%s", name => {
        const cell = cellOf(name), game = gameRows(cell).slice(EARLY), rows = simulated(cell).slice(0, -EARLY);
        expect(rows).toHaveLength(460);
        expect(rows.findIndex((row, t) => JSON.stringify(row) !== JSON.stringify(game[t]))).toBe(-1);
        // both kinds of items came in, so that the rows compare the room the two share
        expect(itemsOf(cell).filter(item => moves(rows.map(row => row.contents[item])).length === 0)).toEqual([]);
    });
});
