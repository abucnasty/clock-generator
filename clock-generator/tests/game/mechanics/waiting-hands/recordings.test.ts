import {describe, expect, test} from "vitest";
import {COPIES, HANDS, type BeltCase} from "./cases";
import {atBelt, atContainer, craftOf, loadRecording, setupFaults, splitAt, type HandsRecording} from "./recording";

/**
 * The retained games of inserters that sleep with an empty or part full hand (waiting-hands.game.test.ts, probe.lua), read
 * offline. Row t is the state before the game's update of tick t. See README.md.
 */
const hands = loadRecording("hands"), copies = loadRecording("copies");
const early = HANDS.belts.filter(({what}) => what.endsWith("-early")), belts = HANDS.belts.filter(cell => !early.includes(cell));

test.each([[HANDS, hands], [COPIES, copies]])("$name: every cell is set up as it is meant to be", (run, recording) => {
    expect(recording.info.checks).toEqual([]);
    expect(recording.info.game_version).toBe("2.1.24");
    expect([recording.first, recording.last]).toEqual([0, run.end]);
    expect(recording.info.cells.map(({name}) => name)).toEqual([...run.containers, ...run.belts].map(({name}) => name));
    expect(setupFaults(recording, {...run, belts: run.belts.filter(cell => !early.includes(cell))})).toEqual([]);
});

describe("at a container", () => {
    const AT_CONTAINER: Record<string, "V" | "W"> = {
        "items-always-on": "V", "items-off-60-on-80": "V", "items-off-60-on-81": "V", "items-off-60-on-82": "V",
        "items-off-35-on-80": "V", "items-off-35-on-81": "W", "items-off-35-on-82": "V",
        "room-always-on": "V", "room-off-60-on-80": "W", "room-off-60-on-81": "V", "room-off-60-on-82": "V",
        "room-off-35-on-80": "W", "room-off-35-on-81": "W", "room-off-35-on-82": "V", part: "V",
    };
    test.each(["chest", "wagon"])("%s: who gets the last item or the last place", kind => {
        const found = HANDS.containers.filter(({what}) => what.startsWith(kind)).map(cell => [cell.what.slice(kind.length + 1), atContainer(hands, cell)]);
        expect(Object.fromEntries(found)).toEqual(AT_CONTAINER);
    });
});

describe("at a belt", () => {
    /** The cells that are not counted, with the reason */
    const split = (recording: HandsRecording, cells: BeltCase[]) => cells.flatMap(cell => {
        const why = splitAt(recording, cell);
        return why === undefined ? [] : [[cell.what, why]];
    });
    /** Who gets the plate, or the room for one, and which of P and Q gets theirs, in the cells that are counted */
    const winners = (recording: HandsRecording, cells: BeltCase[]) => cells.filter(cell => splitAt(recording, cell) === undefined).map((cell): [string, string] => {
        const {first, pair} = atBelt(recording, cell);
        return [cell.what, pair === undefined ? first : `${first}, ${pair}`];
    });

    test("the game has split a line in three cells of the first game, which are not counted", () => {
        expect(split(hands, belts)).toEqual([["part-alone", "lane 1 is split in front of W in row 440"],
            ["off-before-run-alone", "lane 1 is split in front of W in row 463"], ["off-no-run-m-first", "lane 2 is split in front of W in row 447"]]);
    });

    test("the first game: who gets the plate, or the room for one", () => {
        expect(Object.fromEntries(winners(hands, belts))).toEqual({
            "empty-runs-0": "W", "empty-runs-1": "W", "empty-runs-2": "V", "empty-runs-8": "V", "empty-still": "W", "empty-never-slept": "V",
            "empty-stopped": "W", "empty-alone": "W", "empty-stopped-alone": "W",
            "part-runs-8": "V", "part-still": "W", "part-stopped": "W", "part-stopped-alone": "W",
            "off-before-run-m-first": "W, Q", "off-before-run-n-first": "W, Q", "off-no-run-n-first": "V, Q", "off-taken-m-first": "W, Q", "off-taken-n-first": "W, Q",
        });
    });

    test("the second game: all counted copies of a build have the same winner", () => {
        const found: Record<string, string[]> = {};
        for (const [what, winner] of winners(copies, COPIES.belts)) (found[what.split(" ")[0]] ??= []).push(winner);
        const summary = Object.fromEntries(Object.entries(found).map(([what, all]) => [what, [[...new Set(all)].join(" or "), all.length]]));
        expect(summary).toEqual({
            "empty-still": ["W", 8], "empty-stopped": ["W", 8], "empty-stopped-alone": ["W", 7],
            "part-runs-8": ["V", 7], "part-still": ["W", 7], "part-alone": ["W", 6],
            "off-before-run-alone": ["W, Q", 5], "off-before-run-m-first": ["W, Q", 7], "off-before-run-n-first": ["W, Q", 7],
            "off-no-run-m-first": ["V, Q", 5], "off-no-run-n-first": ["V, Q", 8], "off-taken-m-first": ["W, Q", 7], "off-taken-n-first": ["W, Q", 7],
        });
        expect(split(copies, COPIES.belts)).toHaveLength(15);
    });

    test("a machine starts its craft in the tick of the cables, so the cells whose cables come a tick earlier are not counted", () => {
        expect(early.map(cell => craftOf(hands, cell.name, "M") - cell.craft)).toEqual(early.map(() => -1));
    });
});
