import {expect, test} from "vitest";
import {CELLS, LOADERS} from "./cases";
import {ORDER, ORDER_CELLS, orderCell, type OrderCell} from "./order-cases";
import {orderRows} from "./order-recording";
import {loadRecording, statusOf} from "./recording";
import {simulateOrder} from "./simulation";

/**
 * The state shown for every inserter of every cell beside the game's status, by name and row by row, from the row before
 * the first take or drop on. The hands alone do not tell a wrong state, and the wakeups are counted from the states.
 */
const recordings = {loaders: loadRecording("loaders"), order: loadRecording("order")};
const inserters = (cell: OrderCell) => cell.built.filter(id => id !== "drill");
const ON = "working", OFF = "disabled_by_control_behavior", SPACE = "waiting_for_space_in_destination";

interface Difference {id: string; row: number; game: string; simulated: string; hand: number}

/** `late`: how many rows after the simulator's the game's are */
function differencesOf(run: keyof typeof recordings, cell: OrderCell, end: number, late = 0): Difference[] {
    const recording = recordings[run], game = orderRows(recording, cell), {states, rows} = simulateOrder(cell, end);
    const from = game.findIndex(row => row[0] !== game[0][0]) - 1;
    expect(from).toBeGreaterThan(0);
    return inserters(cell).flatMap((id, k) => statusOf(recording, cell.name, id).flatMap((status, row) => {
        const simulated = states[row - late]?.[k];
        return row < from + late || status === simulated ? [] : [{id, row, game: status, simulated, hand: rows[row - late][k + 1]}];
    }));
}

/** The row in which a control opens: the step that opens it is read before the update that enables the inserter */
const opens = (cell: OrderCell, {id, row, game, simulated}: Difference) =>
    game === ON && simulated === OFF && [cell.arms[id].held, cell.arms[id].switched?.on].includes(row);

/**
 * An empty hand that comes back from a full car, wagon or silo works and then waits for source items in the game. The
 * simulator shows it waiting for space all the way: that rule was read at machines.
 */
const comesBack = (cell: OrderCell, {id, simulated, hand}: Difference) =>
    cell.container !== "steel-chest" && cell.contents > 0 && cell.arms[id].role === "load" && hand === 0 && simulated === SPACE;

const cells = [...CELLS.map(cell => ["loaders", orderCell(cell), LOADERS.end] as const), ...ORDER_CELLS.map(cell => ["order", cell, ORDER.end] as const)];

test.each(cells.filter(([, {drill}]) => !drill).map(([run, cell, end]) => ({name: cell.name, run, cell, end})))("$name: every state is the game's", ({run, cell, end}) => {
    const differences = differencesOf(run, cell, end).filter(it => !opens(cell, it));
    expect(differences.filter(it => !comesBack(cell, it))).toEqual([]);
    expect(differences.length > 0).toBe(cell.container !== "steel-chest" && cell.contents > 0);
});

test.each(ORDER_CELLS.filter(({drill}) => drill))("$name: every state is the game's a tick later, as the drill's drop is", cell => {
    expect(differencesOf("order", cell, ORDER.end, 1)).toEqual([]);
});
