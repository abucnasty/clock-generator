import {expect, test} from "vitest";
import {CELLS, LOADERS, TAKE} from "./cases";
import {loadRecording, rowsOf} from "./recording";
import {ORDER, ORDER_CELLS} from "./order-cases";
import {orderRows} from "./order-recording";
import {simulateCell, simulateRows, type SimulatedRow} from "./simulation";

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

/**
 * Several inserters that wait at one container. The simulator takes them in the order of their ids alone, the last built
 * first, and one that waits answers in the same tick. The first row that differs is that of the first take or drop. The
 * drill's first ore is a row earlier than in the game, and the hand has it already.
 */
const FIRST_ORDER_DIFFERENCE: Record<string, [row: number, game: number[], simulated: number[]] | undefined> = {
    "full-arrival": [61, [2384, 10, 10, 10, 16], [2400, 10, 4, 0, 16]],
    "full-released": [61, [2384, 10, 10, 10, 16], [2400, 10, 4, 0, 16]],
    "full-two-empty": [61, [2384, 8, 8, 8, 16], [2400, 8, 0, 0, 16]],
    "empty-arrival": [65, [16, 0, 0, 0, 0], [0, 0, 6, 10, 0]],
    "empty-released": [65, [16, 0, 0, 0, 0], [0, 0, 6, 10, 0]],
    "empty-two-full": [65, [16, 0, 0, 0, 0], [0, 0, 8, 8, 0]],
    "awake-built-last": [12, [2384, 16, 4, 16], [2400, 0, 4, 16]],
    "awake-built-first": [12, [2384, 4, 16, 16], [2400, 4, 0, 16]],
    "place-afterwards": [27, [2384, 14, 4, 16], [2398, 0, 4, 16]],
    "switched-loader-first": [25, [2384, 16, 16], [2400, 0, 16]],
    // the loader was built last: it acts first in both
    "switched-loader-last": undefined,
    "released-loader-first": [25, [2384, 16, 16], [2400, 0, 16]],
    "wagon-full-arrival": [61, [1984, 10, 10, 10, 16], [2000, 10, 4, 0, 16]],
    "car-empty-arrival": [65, [16, 0, 0, 0, 0], [0, 0, 6, 10, 0]],
    "drill-first": [72, [0, 0], [0, 1]],
    "drill-last": [72, [0, 0], [0, 1]],
};
const order = loadRecording("order");

test.each(ORDER_CELLS)("several inserters: $name", cell => {
    const game = orderRows(order, cell), simulated = simulateRows(cell, ORDER.end), event = game.findIndex(row => row[0] !== game[0][0]);
    const first = game.findIndex((row, t) => t >= event - 1 && JSON.stringify(row) !== JSON.stringify(simulated[t]));
    expect(first === -1 ? undefined : [first, game[first], simulated[first]]).toEqual(FIRST_ORDER_DIFFERENCE[cell.name]);
});
