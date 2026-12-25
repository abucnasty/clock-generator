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
    test.each(["chest-east-last", "chest-west-last", "car-south-last", "car-west-last"])("%s: the game fills in the tick of the take, the simulator a tick later", name => {
        const cell = cellOf(name), game = gameRows(cell), rows = simulated(cell), full = cell.contents![0][1];
        expect(firstDifference(game, rows)).toBe(61);
        expect([game[61].ore, rows[61].ore, rows[62].ore]).toEqual([full, full - 16, full]);
        // the takes themselves come at the same ticks
        expect(rows.map(row => row.hands.taker)).toEqual(game.map(row => row.hands.taker));
    });

    test.each(["chest-east-last", "chest-west-last", "car-south-last", "car-west-last"])("%s: in the game both drills run empty by turns, in the simulator only the first in its config", name => {
        const cell = cellOf(name), game = gameRows(cell), rows = simulated(cell);
        const [first, last] = cell.parts.filter(part => part.kind === "drill").map(part => part.id);
        const emptied = (from: SimulatedRow[], id: string) => moves(from.map(row => row.bars[id]));
        expect([emptied(game, first), emptied(game, last)]).toEqual([[253, 453], [157, 357]]);
        expect([emptied(rows, first), emptied(rows, last)]).toEqual([[158, 262, 366], []]);
    });
});

describe("a drill and an inserter at one steel chest: the build order changes nothing in the game and the hand's drops in the simulator", () => {
    /** The items the filling inserter drops from the taker's start on */
    const dropped = (rows: SimulatedRow[]) => rows.reduce((sum, row, t) => t > FROM ? sum + Math.max(0, rows[t - 1].hands.ore - row.hands.ore) : sum, 0);
    const drillEmptied = (rows: SimulatedRow[]) => moves(rows.map(row => row.bars.west));

    test.each(["chest-drill-first", "chest-drill-last", "chest-filler-last"])("%s: at the first take the drill fills in both, in the simulator a tick later", name => {
        const cell = cellOf(name), game = gameRows(cell), rows = simulated(cell);
        expect(firstDifference(game, rows)).toBe(61);
        expect([game[61], rows[61], game[62], rows[62]].map(row => [row.ore, row.hands.ore])).toEqual([[2400, 16], [2384, 16], [2400, 16], [2400, 16]]);
        expect([dropped(game), drillEmptied(game)]).toEqual([9, [349]]);
    });

    test.each(["chest-drill-first", "chest-drill-last"])("%s: the simulator's inserter drops in the tick of the second take, where the game's drill fills", name => {
        const cell = cellOf(name), game = gameRows(cell), rows = simulated(cell);
        expect(takesOf(of(name), name, ["iron-ore"])[1].row).toBe(85);
        expect([game[85], rows[85]].map(row => [row.ore, row.hands.ore])).toEqual([[2400, 16], [2400, 0]]);
        // 8 hands in 17 takes, and its drill never runs empty
        expect([dropped(rows), drillEmptied(rows)]).toEqual([128, []]);
    });

    test("chest-filler-last: the simulator's inserter never drops, and its drill fills the room that the game's inserter gets at take 13", () => {
        const cell = cellOf("chest-filler-last"), game = gameRows(cell), rows = simulated(cell);
        expect([dropped(rows), drillEmptied(rows)]).toEqual([0, [350]]);
        expect([game[350], rows[351]].map(row => [row.ore, row.hands.ore])).toEqual([[2400, 7], [2400, 16]]);
    });
});

test.each(CELLS.filter(cell => cell.container === "rocket-silo"))("$name: the simulator refuses a drill into a silo", cell => {
    expect(() => simulateCell(cell, 1)).toThrow("a machine or a drill placing into a rocket silo (not ported)");
});
