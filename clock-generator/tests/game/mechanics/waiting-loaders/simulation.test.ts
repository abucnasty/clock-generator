import {expect, test} from "vitest";
import {CELLS, LOADERS, TAKE} from "./cases";
import {loadRecording, rowsOf} from "./recording";
import {ORDER, ORDER_CELLS} from "./order-cases";
import {orderRows} from "./order-recording";
import {simulateCell, simulateRows, type SimulatedRow} from "./simulation";

/** The simulator beside the recorded game. The differences are held here: a change of either side fails. */
const recording = loadRecording("loaders");
const gameRows = (cell: string): SimulatedRow[] => rowsOf(recording, cell).map(({contents, loader, taker}) => ({contents, loader: loader.hand, taker: taker.hand}));

/** One that waits is asleep in both, and the take or drop it waits for wakes it for the next tick, in either build order. */
test.each(CELLS)("$name: every row from the first take on is the game's", cell => {
    const game = gameRows(cell.name), simulated = simulateCell(cell, LOADERS.end);
    expect(game.length).toBe(LOADERS.end + 1);
    expect(game.findIndex((row, t) => t > TAKE && JSON.stringify(row) !== JSON.stringify(simulated[t]))).toBe(-1);
});

/** Several inserters that wait at one container: all wake, and the one longest asleep acts first, before those that never slept. */
const order = loadRecording("order");

const compared = (name: string) => {
    const cell = ORDER_CELLS.find(it => it.name === name)!, game = orderRows(order, cell);
    // the row of the first take or drop
    return {game, simulated: simulateRows(cell, ORDER.end), event: game.findIndex(row => row[0] !== game[0][0])};
};

test.each(ORDER_CELLS.filter(cell => !cell.drill))("several inserters: $name", ({name}) => {
    const {game, simulated, event} = compared(name);
    expect(event).toBeGreaterThan(0);
    expect(game.findIndex((row, t) => t >= event - 1 && JSON.stringify(row) !== JSON.stringify(simulated[t]))).toBe(-1);
});

test.each(ORDER_CELLS.filter(cell => cell.drill))("$name: the simulator's drill drops a tick before the game's, and the taker acts a tick after the drop in both", ({name}) => {
    const {game, simulated, event} = compared(name);
    expect([game[event], game[event + 1]]).toEqual([[1, 0], [0, 1]]);
    for (let t = event; t < ORDER.end; t++) expect(simulated[t - 1], `row ${t}`).toEqual(game[t]);
});
