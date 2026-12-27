import { describe, expect, test } from "vitest";
import { hasNearStacks, movedLane } from "./close-stacks";
import { JoinModel } from "./join-model";

describe("a lane with stacks nearer than a gap", () => {
    // the rule of tests/game/mechanics/belt-drop-timing/lane.ts (`movedAtEnd`), which its tests hold against the recordings
    test("widens the near gaps behind a front that leaves, stops or goes on", () => {
        expect(movedLane([21, 53], "leaves", [])).toEqual([42]);
        expect(movedLane([21, 53], "stops", [])).toEqual([0, 53]);
        expect(movedLane([0, 53, 200], "stops", [])).toEqual([0, 64, 168]);
        expect(movedLane([0, 53, 100], "stops", [])).toEqual([0, 53, 100]);
        expect(movedLane([100, 140, 300], "free", [])).toEqual([68, 132, 268]);
    });

    // the whole lane in two ticks after each other of the full log of joins-turbo (tests/game/mechanics/belt-drop-timing), on lanes the game held as one line
    test.each([
        ["bend-left-facing-onto-against-own-dense", 993, [0, 64, 113, 178, 564], [0, 64, 128, 192, 532]],
        ["bend-left-behind-onto-along-both-dense", 952, [0, 64, 128, 192, 230, 305, 682, 754], [0, 64, 128, 192, 256, 320, 650, 722]],
        ["bend-left-behind-onto-against-own-dense", 1111, [0, 64, 128, 192, 201, 287, 522], [0, 64, 128, 192, 233, 297, 490]],
        ["bend-right-beside-onto-along-long", 1613, [0, 64, 103, 175, 655], [0, 64, 128, 192, 623]],
    ])("lets every wide gap further back pay for a near one, as recorded: %s, tick %i", (_cell, _tick, places, after) => {
        expect(movedLane(places, "stops", [])).toEqual(after);
    });

    test("widens a near gap by no more than the gaps further back close", () => {
        expect(movedLane([0, 66, 107], "stops", [])).toEqual([0, 64, 107]);
        expect(movedLane([0, 40, 120], "stops", [])).toEqual([0, 56, 120]);
    });

    test("shares one step among the near gaps of a piece, the front one first", () => {
        expect(movedLane([100, 144, 300, 330], "free", [])).toEqual([68, 132, 268, 310]);
    });

    test("widens them only within a piece", () => {
        expect(movedLane([0, 53, 200], "stops", [40])).toEqual([0, 53, 168]);
        expect(movedLane([200, 240, 400], "stops", [220])).toEqual([168, 232, 368]);
        expect(hasNearStacks([0, 53, 200], [40])).toBe(false);
        expect(hasNearStacks([0, 53, 200], [128])).toBe(true);
    });

    test("moves with no stack before the first cut, and with none at all", () => {
        for (const front of ["free", "stops"] as const) {
            expect(movedLane([], front, [128])).toEqual([]);
            expect(movedLane([200, 240], front, [128])).toEqual([168, 232]);
        }
    });

    // no recording shows a near stack behind one that a loader takes, so that tick is as without the rule for near stacks
    test("lets the stack behind one that a loader takes move line by line", () => {
        const put_ons = (...positions: number[]) => positions.map(position => ({ line: "a", position, time: "before-movement" as const }));
        const open = new JoinModel({ lines: [{ id: "a", length: 400, end: "loader" }] });
        open.tick({ put_ons: put_ons(40, 76, 200) });
        expect(open.positionsOn("a")).toEqual([44, 168]);

        // a shut loader that opens takes its front stack at the end of the tick
        const opening = new JoinModel({ lines: [{ id: "a", length: 400, end: "shut" }] });
        opening.changeEnd({ line: "a", end: "loader" });
        opening.tick({ put_ons: put_ons(0, 53, 200) });
        expect(opening.positionsOn("a")).toEqual([53, 168]);
    });

    test("leaves the next feeder of a line to move when the lane before it in the order moves by its pieces", () => {
        const model = new JoinModel({
            lines: [{ id: "end", length: 256, end: "shut" }, { id: "a", length: 256, feeds: "end" }, { id: "b", length: 256, feeds: "end" }, { id: "sender", length: 106 }],
            side_loads: [{ sender: "sender", receiver: "a", entity: "belt", lane: "downstream" }],
        });
        model.tick({ put_ons: [["sender", 21], ["sender", 54], ["b", 160]].map(([line, position]) => ({ line: line as string, position: position as number, time: "before-movement" })) });
        expect(model.positionsOn("b")).toEqual([128]);
        expect(model.positionsOn("a")).toEqual([56]);
        expect(model.positionsOn("sender")).toEqual([43]);
    });
});
