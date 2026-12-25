import {describe, expect, test} from "vitest";
import {CELLS} from "./cases";
import {CONTROLS, ORDER, ORDER_CELLS, ORDER_SETUP, orderCell, type OrderCell} from "./order-cases";
import {orderRows, orderSetupFaults} from "./order-recording";
import {GAME, rowsByRule, type Rule} from "./order-rule";
import {loadRecording, rowsOf, seriesOf, statusOf, type LoaderRecording} from "./recording";

/**
 * The retained game of several inserters that wait at one container (loaders.game.test.ts, probe.lua), read offline: who acts
 * first, how many wake, and where a woken, a switched and a released one stand. Row t is the state before the game's update of
 * tick t, written as contents, then the hands in the order the inserters are built. See README.md.
 */
const game = loadRecording("order"), setup = loadRecording("order-setup"), loaders = loadRecording("loaders");
const cellOf = (name: string) => ORDER_CELLS.find(cell => cell.name === name)!;
const rows = (name: string) => orderRows(game, cellOf(name)).map(row => row.join("/"));

test.each([[ORDER_SETUP, setup], [ORDER, game]])("$name: every hand is where its cell wants it", (run, recording) => {
    expect(recording.info.checks).toEqual([]);
    expect(recording.info.game_version).toBe("2.1.24");
    expect([recording.first, recording.last]).toEqual([0, run.end]);
    expect(recording.info.cells.map(cell => cell.name)).toEqual(run.cells.map(cell => cell.name));
    expect(orderSetupFaults(recording, run)).toEqual([]);
});

test.each(CONTROLS)("%s is the same as in the game of loaders.json.zst, in every row", name => {
    for (const recording of [setup, game]) {
        const [one, other] = [recording, loaders].map(from => rowsOf(from, name).slice(0, recording.last + 1).map(row => JSON.stringify(row)));
        expect(one.findIndex((row, t) => row !== other[t])).toBe(-1);
    }
});

/** The rows that a rule gets wrong, for each cell with any: how many, and the first one */
function wrong(recording: LoaderRecording, cells: OrderCell[], rule: Rule): Record<string, [count: number, first: number]> {
    return Object.fromEntries(cells.flatMap(cell => {
        const expected = rowsByRule(cell, rule, recording.last).map(row => row.join("/"));
        const at = orderRows(recording, cell).flatMap((row, t) => row.join("/") === expected[t] ? [] : [t]);
        return at.length > 0 ? [[cell.name, [at.length, at[0]]]] : [];
    }));
}
const INSERTERS = ORDER_CELLS.filter(cell => cell.drill === undefined);

describe("whoever joins the inserters that are awake joins at the front, of several woken ones the longest asleep first", () => {
    test("that gives every row of every cell without a drill, here and in the game of one loader and one taker", () => {
        expect(INSERTERS).toHaveLength(14);
        expect(wrong(game, INSERTERS, GAME)).toEqual({});
        expect(wrong(loaders, CELLS.map(orderCell), GAME)).toEqual({});
    });

    const everywhere = Object.fromEntries(INSERTERS.map(cell => [cell.name, expect.anything()]));
    const without = (...names: string[]) => Object.fromEntries(Object.entries(everywhere).filter(([name]) => !names.includes(name)));
    const RELEASED = "released-loader-first", AWAKE = ["awake-built-last", "awake-built-first", "place-afterwards"], SWITCHED = ["switched-loader-first", "switched-loader-last"];
    test.each<[string, Partial<Rule>, object]>([
        ["the last asleep first", {first: "last asleep"}, without(...AWAKE, ...SWITCHED, RELEASED)],
        ["a tie to the last built", {first: "longest asleep, a tie to the last built"}, {"full-two-empty": [7, 74]}],
        ["a tie to the first built", {first: "longest asleep, a tie to the first built"}, {"full-released": [15, 78], "full-two-empty": [8, 90], "empty-released": [11, 82]}],
        ["only one wakes", {wakes: "one"}, without(...SWITCHED, RELEASED)],
        ["only those wake that find room or items", {wakes: "served"}, {"full-released": [15, 78], "empty-released": [11, 82]}],
        ["they join at the back", {joins: "back"}, without(RELEASED)],
        ["they join where they were built", {joins: "as built"}, without("awake-built-first", "switched-loader-last", RELEASED)],
        ["a released one stays where it is", {set_free: "stays"}, {[RELEASED]: [1, 25]}],
    ])("not: %s", (_, other, cells) => {
        expect(wrong(game, INSERTERS, {...GAME, ...other})).toEqual(cells);
    });
});

test.each([
    ["full-arrival", 62, "2400/0/10/4/16"],
    ["wagon-full-arrival", 62, "2000/0/10/4/16"],
    ["full-released", 62, "2400/10/0/4/16"],
    ["empty-arrival", 66, "0/10/0/6/0"],
    ["car-empty-arrival", 66, "0/10/0/6/0"],
    ["empty-released", 66, "0/0/10/6/0"],
    // two that emptied in one tick fell asleep in it: then they act in the order in which they acted
    ["full-two-empty", 74, "2400/8/0/8/0"],
    // a woken one acts before one that never waited, whichever was built last
    ["awake-built-last", 13, "2400/0/4/16"],
    ["awake-built-first", 13, "2400/4/0/16"],
    // and keeps that place: both come back to the container in tick 35
    ["place-afterwards", 36, "2400/12/4/16"],
    // switched on, or set free: it finds the container full before the taker that was built last takes
    ["switched-loader-first", 25, "2384/16/16"],
    ["released-loader-first", 25, "2384/16/16"],
])("%s: row %i is %s", (name, row, expected) => {
    expect(rows(name)[row]).toBe(expected);
});

test.each(["full-arrival", "full-released", "full-two-empty", "wagon-full-arrival"])("%s: the take wakes all three, also the one that finds no room", name => {
    const statuses = (row: number) => ["fast", "mid", "slow", "a", "b", "c"].filter(id => id in cellOf(name).arms).map(id => statusOf(game, name, id)[row]);
    expect(statuses(60)).toEqual(Array(3).fill("waiting_for_space_in_destination"));
    expect(statuses(61)).toEqual(Array(3).fill("working"));
});

describe.each(["drill-first", "drill-last"])("%s: a taker asleep at an empty chest", name => {
    test("takes one tick after the drill's drop, with an empty hand and with an ore in it", () => {
        const changes = rows(name).flatMap((row, t, all) => t > 0 && row === all[t - 1] ? [] : [[t, row]]);
        expect(changes).toEqual([[0, "0/0"], [73, "1/0"], [74, "0/1"], [77, "1/1"], [78, "0/2"]]);
    });

    test("waits for items from row 2 on, and for more with a part of its hand", () => {
        const statuses = statusOf(game, name, "taker"), changes = statuses.flatMap((status, t) => t > 0 && status === statuses[t - 1] ? [] : [[t, status]]);
        expect(changes).toEqual([[0, "no_power"], [1, "working"], [2, "waiting_for_source_items"], [74, "waiting_for_more_items"],
            [77, "working"], [78, "waiting_for_more_items"]]);
    });

    test("the drill makes its first ore in tick 71 and drops it in tick 72", () => {
        const bar = seriesOf(game, name, "drill.progress");
        expect(bar.findIndex((value, t) => t > 0 && value < bar[t - 1])).toBe(72);
    });
});
