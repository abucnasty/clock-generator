import {expect, test} from "vitest";
import {CELLS, GAME, SETTLED} from "./cases";
import {handOf, loadRecording, statusOf} from "./recording";
import {simulateCell} from "./simulation";

/** The simulator beside the recorded game, at the containers: every hand, and the state of every inserter that waits, row by row */
const game = loadRecording("waiting");

/** The rows in which the two series differ, a run of rows with the same difference once: at its first row */
const differences = (what: string, of_game: (number | string)[], simulated: (number | string)[], to: number): string[] => {
    const said = of_game.map((value, row) => row < SETTLED || row > to || value === simulated[row] ? "" : `${value} in the game, ${simulated[row]} in the simulator`);
    return said.flatMap((text, row) => text === "" || text === said[row - 1] ? [] : [`${what} from row ${row}: ${text}`]);
};

test.each(CELLS.filter(cell => !cell.belt))("$name: every hand and every state is the game's", cell => {
    const simulated = simulateCell(game, cell, GAME.end);
    expect(Object.entries(cell.arms).flatMap(([id, arm]) => [
        // the script that stops an inserter stops its hand on the spot. The simulator has a control only, which lets it finish
        ...differences(`${id}, hand`, handOf(game, cell.name, id), simulated[id].hands, arm.once ? arm.held! + 1 : GAME.end),
        // the state of one that the script holds is the script's
        ...arm.held ? [] : differences(`${id}, state`, statusOf(game, cell.name, id), simulated[id].states, GAME.end),
    ])).toEqual([]);
});
