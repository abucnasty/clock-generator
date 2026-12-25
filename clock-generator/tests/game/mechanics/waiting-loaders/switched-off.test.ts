import {expect, test} from "vitest";
import {loadRecording, seriesOf, statusOf} from "./recording";
import {SWITCHED_OFF} from "./switched-off-cases";
import {switchedOffFaults} from "./switched-off-recording";

/**
 * The retained game of a loader that a circuit switches off while a part of its hand is left (loaders.game.test.ts,
 * probe.lua), read offline: whether later takes wake it. See README.md.
 */
const game = loadRecording("switched-off");

test("each loader is switched off in the row its cell wants, with 8 items left or before it drops 8, and stays off", () => {
    expect(game.info.checks).toEqual([]);
    expect(game.info.game_version).toBe("2.1.24");
    expect([game.first, game.last]).toEqual([0, SWITCHED_OFF.end]);
    expect(game.info.cells.map(cell => cell.name)).toEqual(SWITCHED_OFF.cells.map(cell => cell.name));
    expect(switchedOffFaults(game, SWITCHED_OFF)).toEqual([]);
});

test.each(SWITCHED_OFF.cells)("$name: it drops a tick after each of the two takes", ({name, contents, arms}) => {
    const [inside, loader, small, big] = ["contents", "loader.hand", "small.hand", "big.hand"].map(series => seriesOf(game, name, series));
    const full = contents + 8, row = (t: number) => [inside[t] - full, loader[t], small[t], big[t]];
    // a loader that looks in every tick would drop in the tick of the take, in rows 68 and 77
    expect([13, 67, 68, 69, 76, 77, 78, 84].map(row)).toEqual([[0, 8, 0, 0], [0, 8, 0, 0], [-4, 8, 4, 0], [0, 4, 4, 0], [0, 4, 4, 0], [-16, 4, 4, 16], [-12, 0, 4, 16], [-12, 0, 4, 0]]);
    const status = statusOf(game, name, "loader");
    expect([68, 77].map(t => status[t])).toEqual(Array(2).fill(arms.loader.switched ? "disabled_by_control_behavior" : "working"));
});
