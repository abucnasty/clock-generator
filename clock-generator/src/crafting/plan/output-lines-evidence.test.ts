import { describe, expect, it } from "vitest";
import { outputLinesEvidenceOf } from "./core-result";

const drain = { line: "drain/20/1", belt: 2, lane: 1 };
const end = { kind: "end", line: "drain/20/1" } as const;
const sideLoad = { kind: "side_load", sender: "11/1", receiver: "20/1" } as const;
/** One hand of inserter 2 in copy 1 on line 10/1, as the core gives it: ticks, or null for what has not come */
const hand = (fields: { arrival: number; last: number | null; blocked?: number; held?: number; crossed: number | null; join?: unknown }) => ({
    inserter: 2, copy: 1, line: "10/1", terminal: drain, stacks: 4, blocked: null, held: null, join: null, ...fields,
});

/** The core's member: the statuses, the window of its own run, and every hand of the drops on the lines */
const member = {
    statuses: [{ inserter: 2, copy: 1, status: "graph" }, { inserter: 4, copy: 1, status: "fallback", rule: "splitter-priority-none", reason: "No priority.", entity: 9 }],
    window: [0, 600],
    hands: [
        // free travel: placed at 13, its stacks cross at 30 with no hold
        hand({ arrival: 10, last: 13, crossed: 30 }),
        // its third put refused at 104, its last stack down at 150
        hand({ arrival: 100, blocked: 104, last: 150, crossed: 150, join: end }),
        // slower than a free hand, with no refused put and no hold: no wait
        hand({ arrival: 200, last: 260, crossed: 260 }),
        // every put taken by 303; a stack held at the side load from 320 until its last merge at 410
        hand({ arrival: 300, last: 303, held: 320, crossed: 410, join: sideLoad }),
        // refused at 452 and still in hand
        hand({ arrival: 450, blocked: 452, last: null, crossed: null, join: end }),
    ],
};

describe("the output lines' evidence read over a window", () => {
    it("gives the statuses as the core gives them, and the window it is read over", () => {
        const read = outputLinesEvidenceOf(member, [0, 120]);
        expect(read.statuses).toEqual(member.statuses);
        expect(read.window).toEqual([0, 120]);
        expect(read.misses).toEqual([]);
    });

    it("gives a wait open at the first cutoff and recovered at the later one, from its refused put", () => {
        expect(outputLinesEvidenceOf(member, [0, 120]).waits).toEqual([
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 104, recovery: "open", join: end },
        ]);
        expect(outputLinesEvidenceOf(member, [0, 200]).waits).toEqual([
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 104, recovery: 150, join: end },
        ]);
    });

    it("gives a hand held at a merge after every put was taken as a wait from the hold to its last merge, and an open wait still in hand", () => {
        const waits = outputLinesEvidenceOf(member, [0, 500]).waits;
        expect(waits).toEqual([
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 104, recovery: 150, join: end },
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 320, recovery: 410, join: sideLoad },
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 452, recovery: "open", join: end },
        ]);
        expect(outputLinesEvidenceOf(member, [0, 400]).waits[1].recovery).toBe("open");
    });

    it("counts a hand crossed at its last merge, a free hand at its placement, and a held hand not crossed by the end short", () => {
        const expected = new Map([["drain/20/1", 6]]);
        // by 20: the free hand is placed (13) and crosses later only by free travel
        expect(outputLinesEvidenceOf(member, [0, 20], expected).deliveries).toEqual([{ ...drain, expected: 6, crossed: 1 }]);
        // by 400: the held hand (placed at 303) has not made its merge: short
        expect(outputLinesEvidenceOf(member, [0, 400], expected).deliveries).toEqual([{ ...drain, expected: 6, crossed: 3 }]);
        expect(outputLinesEvidenceOf(member, [0, 500]).deliveries).toEqual([{ ...drain, crossed: 4 }]);
        // only the hands started in the window
        expect(outputLinesEvidenceOf(member, [150, 500]).deliveries).toEqual([{ ...drain, crossed: 2 }]);
    });
});
