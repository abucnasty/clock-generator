import {expect, test} from "vitest";
import {CELLS, LOADERS, TAKE} from "./cases";
import {loadRecording, rowsOf} from "./recording";
import {simulateCell, type SimulatedRow} from "./simulation";

/** The simulator beside the recorded game. The differences are held here: a change of either side fails. */
const recording = loadRecording("loaders");
const gameRows = (cell: string): SimulatedRow[] => rowsOf(recording, cell).map(({contents, loader, taker}) => ({contents, loader: loader.hand, taker: taker.hand}));

/**
 * The first row that differs. In the simulator the inserter with the lower id, the one built first, acts last in a tick. When
 * it is the one that waits, it answers in the same tick, and the game's a tick later.
 */
const FIRST_DIFFERENCE: Record<string, number> = {
    "chest-taker-last": 61, "chest-hand-4-taker-last": 61, "car-taker-last": 61, "empty-chest-loader-last": 64,
    "arrives-before-taker-last": 61, "switched-early-taker-last": 61, "switched-before-taker-last": 61,
    // equal at the first take, where the loader is not asleep yet, or not there. At the second one it waits with an empty hand
    "arrives-in-taker-last": 69, "arrives-after-1-taker-last": 69, "arrives-after-2-taker-last": 69, "switched-in-taker-last": 69,
};

test("every cell named here is one of the game's", () => {
    expect(Object.keys(FIRST_DIFFERENCE).filter(name => !CELLS.some(cell => cell.name === name))).toEqual([]);
});

test.each(CELLS)("$name", cell => {
    const game = gameRows(cell.name), simulated = simulateCell(cell, LOADERS.end);
    const first = game.findIndex((row, t) => t > TAKE && JSON.stringify(row) !== JSON.stringify(simulated[t]));
    expect(first === -1 ? undefined : first).toBe(FIRST_DIFFERENCE[cell.name]);
    if (first === -1) return;
    // the one that waits has acted already in the simulator, and in the game a row later
    const waiting = cell.contents === 0 ? "taker" : "loader";
    expect(game[first][waiting]).toBe(game[first - 1][waiting]);
    expect(simulated[first][waiting]).not.toBe(simulated[first - 1][waiting]);
    expect(game[first + 1][waiting]).toBe(simulated[first][waiting]);
});
