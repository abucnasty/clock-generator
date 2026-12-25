import {describe, expect, test} from "vitest";
import {CELLS, LOADERS, SETUP, TAKE} from "./cases";
import {drops, loadRecording, rowsOf, setupFaults, takes} from "./recording";

/**
 * The retained game of a loader and a taker at one container (loaders.game.test.ts, probe.lua), and the check of its setup,
 * read offline: in which tick the one that waits acts after the other. Row t is the state before the game's update of tick t.
 * See README.md.
 */
const game = loadRecording("loaders"), setup = loadRecording("setup");
const rows = (cell: string) => rowsOf(game, cell);
/** The first row that shows a take of the taker */
const TAKEN = TAKE + 1;
const every = (step: number, from: number) => Array.from({length: Math.floor((LOADERS.end - from) / step) + 1}, (_, k) => from + k * step);
const ORDERS = ["taker", "loader"];
const both = (name: string) => ORDERS.map(last => `${name}-${last}-last`);
/** Every cell whose container starts full and whose two hands carry 16: a take leaves room for one hand of the loader */
const FULL_HANDS = CELLS.filter(cell => cell.contents > 0 && cell.loader.stack === 16 && cell.taker.stack === 16).map(cell => cell.name);

test.each([[SETUP, setup], [LOADERS, game]])("$name: every hand is where its cell wants it", (run, recording) => {
    expect(recording.info.checks).toEqual([]);
    expect(recording.info.game_version).toBe("2.1.24");
    expect([recording.first, recording.last]).toEqual([0, run.end]);
    expect(recording.info.cells.map(cell => cell.name)).toEqual(CELLS.map(cell => cell.name));
    for (const [k, {name, arms}] of recording.info.cells.entries()) {
        expect(arms.loader.unit > arms.taker.unit ? "loader" : "taker", name).toBe(CELLS[k].last);
        expect([arms.loader.stack, arms.taker.stack], name).toEqual([CELLS[k].loader.stack, CELLS[k].taker.stack]);
    }
    expect(CELLS.flatMap(cell => setupFaults(rowsOf(recording, cell.name), cell, run))).toEqual([]);
});

describe("a loader that waits with a full hand over a full container drops one tick after the take", () => {
    test.each([...both("chest"), ...both("chest-hand-4"), ...both("car"), "wagon-loader-last", "silo-loader-last", "fast-loader-last"])("%s", name => {
        const cell = rows(name);
        expect(takes(cell, "taker")[0]).toBe(TAKEN);
        expect(drops(cell, "loader")[0]).toBe(TAKEN + 1);
        // the take wakes it: it works for the row between
        expect(cell.slice(TAKEN - 1, TAKEN + 1).map(row => row.loader.status)).toEqual(["waiting_for_space_in_destination", "working"]);
    });
});

test.each(both("chest-hand-4"))("%s: a part of the hand goes in at each take, a tick late each time, until the hand is empty", name => {
    const cell = rows(name);
    expect(takes(cell, "taker")).toEqual(every(8, TAKEN));
    expect([61, 62, 69, 70, 77, 78, 85, 86].map(t => cell[t].loader.hand)).toEqual([16, 12, 12, 8, 8, 4, 4, 0]);
    expect(drops(cell, "loader").slice(0, 4)).toEqual([62, 70, 78, 86]);
});

test.each(FULL_HANDS)("%s: from the second take on the loader waits with an empty hand and takes its next one a tick after the take", name => {
    const cell = rows(name);
    expect(takes(cell, "taker")).toEqual(every(8, TAKEN));
    expect(takes(cell, "loader")).toEqual(every(8, TAKEN + 9));
    expect(drops(cell, "loader").slice(1)).toEqual(every(8, TAKEN + 13));
});

test.each(both("empty-chest"))("%s: a taker that waits at an empty chest takes one tick after the drop", name => {
    const cell = rows(name);
    expect(drops(cell, "loader")).toEqual(every(8, 64));
    expect(takes(cell, "taker")).toEqual(every(8, 65));
});

describe("when the loader comes shortly before the first take or after it, or is switched on then", () => {
    // [the taker built last, the loader built last]: the row in which the loader's hand has dropped
    test.each([
        ["arrives-before", 62, 62],
        ["arrives-in", 61, 62],
        ["arrives-after-1", 62, 62],
        ["arrives-after-2", 63, 63],
        ["switched-early", 62, 62],
        ["switched-before", 62, 62],
        ["switched-in", 61, 62],
    ])("%s", (name, taker_last, loader_last) => {
        expect(both(name).map(cell => [takes(rows(cell), "taker")[0], drops(rows(cell), "loader")[0]])).toEqual([[TAKEN, taker_last], [TAKEN, loader_last]]);
    });
});

test("the build order changes a row only where the loader comes, or is switched on, in the tick of the take", () => {
    const names = [...new Set(CELLS.map(cell => cell.name.replace(/-(taker|loader)-last$/, "")))].filter(name => both(name).every(cell => cell in game.cells));
    const seen = (cell: string) => rows(cell).slice(TAKE).map(({contents, loader, taker}) => JSON.stringify([contents, loader.hand, taker.hand]));
    const changed = names.flatMap(name => {
        const [one, other] = both(name).map(seen), at = one.flatMap((row, k) => row === other[k] ? [] : [TAKE + k]);
        return at.length > 0 ? [[name, at]] : [];
    });
    expect(names).toHaveLength(11);
    expect(changed).toEqual([["arrives-in", [TAKEN]], ["switched-in", [TAKEN]]]);
});
