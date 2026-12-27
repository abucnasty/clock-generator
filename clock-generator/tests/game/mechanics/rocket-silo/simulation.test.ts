import {describe, expect, test} from "vitest";
import {CELLS, LAUNCH, type SiloCell} from "./cases";
import {at, countOf, loadRecording} from "./recording";
import {simulateCell, type SimulatedRow} from "./simulation";

/**
 * The simulator beside the recorded launch. It knows a rocket silo as a chest that is always open and launches nothing, so
 * the expected differences are held here: a change of either side fails.
 */
const recording = loadRecording("launch");
const cellOf = (name: string) => CELLS.find(cell => cell.name === name)!;
const PREPARED = LAUNCH.log_from, LAST = LAUNCH.second - 1;
/** The cells are compared once the hands put in by script have come to rest */
const FROM = PREPARED + 20;

const gameRow = (cell: SiloCell, t: number): SimulatedRow => ({
    hands: (cell.inserters ?? []).map((_, k) => String(at(recording, cell.name, `i${k + 1}.hand`, t))), cargo: String(at(recording, cell.name, "cargo", t))});

function differences(cell: SiloCell, order?: number): {t: number; game: SimulatedRow; simulated: SimulatedRow}[] {
    return simulateCell(cell, PREPARED, LAST, order).map((simulated, k) => ({t: PREPARED + k, game: gameRow(cell, PREPARED + k), simulated}))
        .filter(({t, game, simulated}) => t >= FROM && JSON.stringify(game) !== JSON.stringify(simulated));
}

/**
 * The first row that differs with the cargo left as it is, and with the cargo taken out by hand at the order: then only
 * the new hands differ, which the game refuses until 933. `simulated` and `game` are the plates in all hands and the cargo there.
 */
const COMPARED: Record<string, {as_it_is: number; emptied: number; game: [number, number]; simulated: [number, number]}> = {
    "full-one": {as_it_is: 0, emptied: 5, game: [0, 16], simulated: [16, 16]},
    "full-nine": {as_it_is: 0, emptied: 5, game: [0, 144], simulated: [144, 144]},
    "full-empty-hand": {as_it_is: 0, emptied: 1, game: [0, 0], simulated: [16, 0]},
    "half-loading": {as_it_is: 0, emptied: 1, game: [48, 16], simulated: [80, 16]},
    "take-late": {as_it_is: 0, emptied: 5, game: [0, 16], simulated: [16, 16]},
    "partly-loaded": {as_it_is: 0, emptied: 4, game: [48, 32], simulated: [64, 32]},
    "freed-chest": {as_it_is: 801, emptied: 801, game: [0, 0], simulated: [16, 0]},
    "freed-belt": {as_it_is: 801, emptied: 801, game: [0, 0], simulated: [4, 0]},
    "crafting-loader": {as_it_is: 0, emptied: 1, game: [0, 0], simulated: [16, 0]},
};
const total = ({hands, cargo}: SimulatedRow): [number, number] => [hands.reduce((sum, hand) => sum + Number(hand.split("=")[1] ?? 0), 0),
    countOf(cargo, "iron-plate") + countOf(cargo, "copper-plate")];

describe("cells the simulator can run", () => {
    test.each(Object.keys(COMPARED))("%s: equal in every row up to the order, then the simulator goes on loading", name => {
        const expected = COMPARED[name];
        expect(differences(cellOf(name))[0].t).toBe(expected.as_it_is);
        const [first] = differences(cellOf(name), 0);
        expect(first.t).toBe(expected.emptied);
        expect({game: total(first.game), simulated: total(first.simulated)}).toEqual({game: expected.game, simulated: expected.simulated});
    });

    test("a loader that starts at 933 loads as the simulator's does at the order", () => {
        const cell = cellOf("crafting-loader"), rows = simulateCell(cell, PREPARED, 800, 0);
        // 60 hands: 960 plates
        for (let t = 1; t <= 480; t++) expect(gameRow(cell, 933 + t), `row ${933 + t}`).toEqual(rows[t - PREPARED]);
    });

    test("take-out: a loader at a full cargo drops a tick after a taker makes room, equal in every row up to the order", () => {
        const cell = cellOf("take-out");
        // the row of the take, and the loader's drop in the next
        expect(gameRow(cell, -59)).toEqual({hands: ["iron-plate=16", "iron-plate=16"], cargo: "iron-plate=984"});
        expect(gameRow(cell, -58)).toEqual({hands: ["", "iron-plate=16"], cargo: "iron-plate=1000"});
        expect(differences(cell)[0].t).toBe(0);
    });

    test("drill-waiting: with the cargo taken out by hand at the order, every row is the game's until the second order", () => {
        const cell = cellOf("drill-waiting");
        expect(differences(cell)[0].t).toBe(0);
        expect(differences(cell, 0)).toEqual([]);
        // the whole room was filled again, an ore every 2.35 ticks, and the drill waits
        expect([1, 933, LAST].map(t => gameRow(cell, t).cargo)).toEqual(["iron-ore=1", "iron-ore=397", "iron-ore=500"]);
    });

    test("drill-dropping: from the drill's start until the script changes the cargo every row is the game's", () => {
        // the drill starts at -60, and the simulator's first row comes two ticks after it starts
        const cell = cellOf("drill-dropping"), from = cell.drill!.release! + 2, rows = simulateCell(cell, from, -2);
        expect(rows).toEqual(rows.map((_, k) => gameRow(cell, from + k)));
        expect(rows.at(-1)!.cargo).toBe("iron-ore=23");
    });
});

describe("cells the simulator refuses or cannot stand in for", () => {
    test.each([
        ["belt-loading", "This belt pickup into rocket cargo is not supported"],
        ["belt-empty-hand", "This belt pickup into rocket cargo is not supported"],
        ["belt-full", "This belt pickup into rocket cargo is not supported"],
        ["ingredient-room", "into a rocket silo's input slots (not ported)"],
        ["ingredient-full", "into a rocket silo's input slots (not ported)"],
    ])("%s: %s", (name, reason) => {
        expect(() => simulateCell(cellOf(name), PREPARED, FROM)).toThrow(reason);
    });

    test("take-only: a silo that nothing loads gives its taker nothing", () => {
        const rows = simulateCell(cellOf("take-only"), PREPARED, -1);
        expect(rows.every(({hands}) => hands[0] === "")).toBe(true);
        expect(at(recording, "take-only", "i1.hand", -59)).toBe("iron-plate=16");
    });
});
