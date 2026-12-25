import {describe, expect, test} from "vitest";
import {CELLS, FILLER_LAST_CELLS, FILLERS, type FillerCell} from "./cases";
import {countOf, loadRecording, rowsOf, takesOf} from "./recording";
import {simulateCell, type SimulatedRow} from "./simulation";

/** The simulator beside the recorded game, for the containers it can run. The differences are held here: a change of either side fails. */
const first_game = loadRecording("fillers"), second_game = loadRecording("filler-last");
const of = (name: string) => name.endsWith("-filler-last") ? second_game : first_game;
const cellOf = (name: string) => [...CELLS, ...FILLER_LAST_CELLS].find(cell => cell.name === name)!;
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
const simulated = (cell: FillerCell) => simulateCell(cell, FILLERS.end).map(rounded);
const firstDifference = (game: SimulatedRow[], rows: SimulatedRow[]) => game.findIndex((row, t) => t >= FROM && JSON.stringify(row) !== JSON.stringify(rows[t]));
/** The rows in which a value differs from the row before */
const moves = (values: number[]) => values.flatMap((value, t) => t > FROM && value !== values[t - 1] ? [t] : []);

describe("two drills at one container", () => {
    test.each(["chest-east-last", "chest-west-last", "car-south-last", "car-west-last"])("%s: the ore and the hands are the game's in every row, so the drills fill in the tick of the take", name => {
        const cell = cellOf(name), without_bars = (rows: SimulatedRow[]) => rows.map(row => ({...row, bars: {}}));
        expect(firstDifference(without_bars(gameRows(cell)), without_bars(simulated(cell)))).toBe(-1);
    });

    test.each(["chest-east-last", "chest-west-last", "car-south-last", "car-west-last"])("%s: in the game both drills run empty by turns, in the simulator only the first in its config", name => {
        const cell = cellOf(name), game = gameRows(cell), rows = simulated(cell);
        const [first, last] = cell.parts.filter(part => part.kind === "drill").map(part => part.id);
        const emptied = (from: SimulatedRow[], id: string) => moves(from.map(row => row.bars[id]));
        expect([emptied(game, first), emptied(game, last)]).toEqual([[253, 453], [157, 357]]);
        expect([emptied(rows, first), emptied(rows, last)]).toEqual([[157, 261, 365], []]);
    });
});

describe("a drill and an inserter at one steel chest: the build order changes nothing, in the game and in the simulator", () => {
    /** The items the filling inserter drops from the taker's start on */
    const dropped = (rows: SimulatedRow[]) => rows.reduce((sum, row, t) => t > FROM ? sum + Math.max(0, rows[t - 1].hands.ore - row.hands.ore) : sum, 0);

    test.each(["chest-drill-first", "chest-drill-last", "chest-filler-last"])("%s: every row is the game's: the drill fills in the tick of the take, the inserter once the drill is empty", name => {
        const cell = cellOf(name), game = gameRows(cell), rows = simulated(cell);
        expect(takesOf(of(name), name, ["iron-ore"])).toHaveLength(17);
        expect(firstDifference(game, rows)).toBe(-1);
        expect([dropped(rows), moves(rows.map(row => row.bars.west))]).toEqual([9, [349]]);
    });
});

test.each(CELLS.filter(cell => cell.container === "rocket-silo"))("$name: the simulator refuses a drill into a silo", cell => {
    expect(() => simulateCell(cell, 1)).toThrow("a machine or a drill placing into a rocket silo (not ported)");
});
