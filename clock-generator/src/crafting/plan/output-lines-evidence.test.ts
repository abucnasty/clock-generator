import { describe, expect, it } from "vitest";
import { expectedHandsOf, outputLinesEvidenceOf, plannedTerminalOf, type OutputLinesRouting } from "./core-output-lines";

const drain = { line: "drain/20/1", belt: 2, lane: 1 };
const end = { kind: "end", line: "drain/20/1" } as const;
const side_load = { kind: "side_load", sender: "11/1", receiver: "20/1" } as const;

/** The lines: drop line 10/1 side-loads onto 20/1, which feeds the drain; inserter 2 of copy 1 drops on 10/1, inserter 4 on 30/1 */
const section: OutputLinesRouting = {
    lines: [{ id: "10/1" }, { id: "20/1", feeds: "drain/20/1" }, { id: "drain/20/1", end: "loader" }, { id: "30/1", feeds: "drain/20/1" }],
    side_loads: [{ sender: "10/1", receiver: "20/1" }],
    splitters: [],
    drops: [{ inserter: 2, copy: 1, line: "10/1" }, { inserter: 4, copy: 1, line: "30/1" }],
    terminal_lanes: [{ line: "drain/20/1", belt: 2, lane: 1 }],
};

/** A stack of a hand: put, merged (null: not yet) and the terminal it reached at its merge */
const stack = (put: number, merged: number | null) => ({ put, merged, terminal: merged === null ? null : drain });
/** One hand of inserter 2 in copy 1 on line 10/1, as the core gives it: ticks, or null for what has not come */
const hand = (fields: { arrival: number; stacks: ReturnType<typeof stack>[]; last: number | null; blocked?: number; free_cadence?: boolean; queued?: number;
    held?: number; crossed: number | null; join?: unknown }) => ({
    inserter: 2, copy: 1, line: "10/1", blocked: null, free_cadence: false, queued: null, held: null, join: null, ...fields,
});

/** The core's member: the statuses, the window of its own run, and every hand of the drops on the lines */
const member = {
    statuses: [{ inserter: 2, copy: 1, status: "graph" }, { inserter: 4, copy: 1, status: "fallback", rule: "splitter-priority-none", reason: "No priority.", entity: 9 }],
    window: [0, 600],
    hands: [
        // free travel: placed by 13, its stacks merge at 30 with no hold
        hand({ arrival: 10, stacks: [stack(10, 28), stack(11, 29), stack(12, 30), stack(13, 30)], last: 13, crossed: 30 }),
        // its third put refused behind a queue at 104 (a queue refusal), its last stack down at 150
        hand({ arrival: 100, stacks: [stack(100, 120), stack(101, 121), stack(140, 148), stack(150, 150)], last: 150, blocked: 104, queued: 104, crossed: 150, join: end }),
        // its fourth put refused at 203 only by its own stacks moving off freely (free cadence): no wait
        hand({ arrival: 200, stacks: [stack(200, 220), stack(201, 221), stack(202, 222), stack(204, 224)], last: 204, blocked: 203, free_cadence: true, crossed: 224 }),
        // every put taken by 303; a stack held at the side load from 320 until its last merge at 410
        hand({ arrival: 300, stacks: [stack(300, 330), stack(301, 340), stack(302, 400), stack(303, 410)], last: 303, held: 320, crossed: 410, join: side_load }),
        // refused behind a queue at 452 and still in hand
        hand({ arrival: 450, stacks: [stack(450, null)], last: null, blocked: 452, queued: 452, crossed: null, join: end }),
    ],
};

describe("the output lines' evidence read over a window", () => {
    it("gives the statuses as the core gives them, the window it is read over, and no misses judged without a run without the lines", () => {
        const read = outputLinesEvidenceOf(member, [0, 120]);
        expect(read.statuses).toEqual(member.statuses);
        expect(read.window).toEqual([0, 120]);
        expect(read.misses).toBeNull();
    });

    it("gives a wait open at the first cutoff and recovered at the later one, from its queue refusal", () => {
        expect(outputLinesEvidenceOf(member, [0, 120], { section }).waits).toEqual([
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 104, recovery: "open", join: end },
        ]);
        expect(outputLinesEvidenceOf(member, [0, 200], { section }).waits).toEqual([
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 104, recovery: 150, join: end },
        ]);
    });

    it("gives no wait for a refusal at free cadence, a hand held at a merge as a wait from the hold to its last merge, and an open wait", () => {
        const waits = outputLinesEvidenceOf(member, [0, 500], { section }).waits;
        expect(waits).toEqual([
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 104, recovery: 150, join: end },
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 320, recovery: 410, join: side_load },
            { inserter: 2, copy: 1, line: "10/1", belt: 2, lane: 1, start: 452, recovery: "open", join: end },
        ]);
        expect(outputLinesEvidenceOf(member, [0, 400], { section }).waits[1].recovery).toBe("open");
    });

    it("counts a hand crossed at its last merge, a hand in free travel apart (not crossed), and a held hand not crossed by the end in neither", () => {
        // by 20: the free hand is placed (13) and on its way by free travel alone: not crossed, at its planned terminal
        expect(outputLinesEvidenceOf(member, [0, 20], { section }).deliveries).toEqual([{ ...drain, crossed: 0, free_travel: 1 }]);
        // by 400: the held hand (placed at 303) has not made its merge: neither crossed nor in free travel
        expect(outputLinesEvidenceOf(member, [0, 400], { section }).deliveries).toEqual([{ ...drain, crossed: 3, free_travel: 0 }]);
        expect(outputLinesEvidenceOf(member, [0, 500], { section }).deliveries).toEqual([{ ...drain, crossed: 4, free_travel: 0 }]);
        // a hand that met a queue at its crossing: the one started at 100 and crossed at 150 counts, as the verdict counts it;
        // a hand that met no queue only where it started in the window (200, not 10)
        expect(outputLinesEvidenceOf(member, [150, 500], { section }).deliveries).toEqual([{ ...drain, crossed: 3, free_travel: 0 }]);
        expect(outputLinesEvidenceOf(member, [151, 500], { section }).deliveries).toEqual([{ ...drain, crossed: 2, free_travel: 0 }]);
    });

    it("expects the hands of the plan's transfers routed by the lines, with no observed hand read", () => {
        // 1 item a second in hands of 4 over 600 ticks: 2.5 hands of inserter 2; inserter 4 falls back and is not routed
        const rateOf = () => ({ items_per_second: 1, hand: 4 });
        expect([...expectedHandsOf(section, member.statuses as never, [0, 600], rateOf)]).toEqual([["drain/20/1", 2.5]]);
        const empty = { ...member, hands: [] };
        expect(outputLinesEvidenceOf(empty, [0, 600], { section, rateOf }).deliveries).toEqual([{ ...drain, expected: 2.5, crossed: 0, free_travel: 0 }]);
    });

    it("fills the misses of the keys judged missed with each key's own first wait in the window, never another inserter's", () => {
        const misses = outputLinesEvidenceOf(member, [0, 500], { section, missed: [{ inserter: 2, copy: 1 }, { inserter: 4, copy: 1 }] }).misses;
        expect(misses).toEqual([{ inserter: 2, copy: 1, belt: 2, lane: 1, join: end, tick: 104 }, { inserter: 4, copy: 1, belt: 2, lane: 1, join: null, tick: null }]);
        expect(outputLinesEvidenceOf(member, [0, 500], { section, missed: [] }).misses).toEqual([]);
    });
});

describe("the planned terminal of a drop line", () => {
    it("follows feeds, side loads and a splitter's output priority in the same lane", () => {
        const split: OutputLinesRouting = {
            lines: [{ id: "a" }, { id: "in-l" }, { id: "in-r" }, { id: "other-l" }, { id: "other-r" }, { id: "out-l-l", end: "loader" }, { id: "out-l-r", end: "loader" },
                { id: "out-r-l", end: "loader" }, { id: "out-r-r", end: "loader" }],
            side_loads: [{ sender: "a", receiver: "in-r" }],
            splitters: [{ inputs: { left: ["in-l", "in-r"], right: ["other-l", "other-r"] }, outputs: { left: ["out-l-l", "out-l-r"], right: ["out-r-l", "out-r-r"] },
                output_priority: "right" }],
            drops: [],
        };
        expect(plannedTerminalOf(split, "a")).toBe("out-r-r");
        expect(plannedTerminalOf(split, "other-l")).toBe("out-r-l");
    });
});

describe("a hand crossing a splitter between two ends of a ladder", () => {
    it("reads at the first end of the longer run's member as the member of a run stopped there", () => {
        const out = { line: "out", belt: 2, lane: 1 };
        const crossing = { inserter: 2, copy: 1, line: "10/1", arrival: 10, last: 12, blocked: null, free_cadence: false, queued: null, held: 14, join: side_load };
        // the run stopped at 20: placed, held at the splitter, no merge yet
        const stopped = { statuses: member.statuses, window: [0, 20], hands: [{ ...crossing, stacks: [{ put: 10, merged: null, terminal: null }, { put: 12, merged: null, terminal: null }], crossed: null }] };
        // the run on to 100: both stacks cross the splitter at 30 and 31 onto the output line's end
        const longer = { statuses: member.statuses, window: [0, 100], hands: [{ ...crossing, stacks: [{ put: 10, merged: 30, terminal: out }, { put: 12, merged: 31, terminal: out }], crossed: 31 }] };
        expect(outputLinesEvidenceOf(longer, [0, 20])).toEqual(outputLinesEvidenceOf(stopped, [0, 20]));
        expect(outputLinesEvidenceOf(longer, [0, 100]).deliveries).toEqual([{ ...out, crossed: 1, free_travel: 0 }]);
    });
});
