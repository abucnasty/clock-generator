import { describe, expect, it } from "vitest";
import { automationRow } from "../../test-data/automation-row";
import type { Config } from "../../config";
import { findClauseWithCopies, quiet } from "../generate-blueprint-test-helpers";
import { copiesDisturbanceTrial } from "./shared-lane-trial";

/**
 * FIO-6: a partial copy that is not back at its share after a loss, on the core's own run (no mock). Three automation
 * science assemblers a copy at 1.5 copies, the copies 29 tiles apart, the input belt's lanes with an infinite end: each
 * input takes in ticks 1 to 50, each output swings twice a window cycle of 72 ticks, 32 items; one copy makes 96. The
 * partial copy holds inserters 1 to 4 (2 of the 3 output inserters: 2/3 of a copy, 64 a window cycle). After copper
 * stops arriving and comes back, copy 1 is back and the partial copy settles below its share.
 */
const windows: Record<string, { start: number; end: number }[]> = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [
    [`inserter:${2 * index + 1}`, [{ start: 1, end: 50 }]],
    [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]],
]).flat());

function row(): Config {
    const config = automationRow({ machines: 3, pitch: 9, copies: 1.5, copy_offset: { x: 29, y: 0 }, items_per_second: 120,
        input: { belt: "turbo-transport-belt", lane_end: "infinite" } });
    return { ...config, overrides: { terminal_swing_count: 1 }, inserters: config.inserters.map((inserter, index) => ({ id: index + 1, ...inserter })) };
}

describe("a partial copy that is not back at its share after a loss", () => {
    it("is judged and fails the copies: the partial copy is short of its share, the full copy is back", () => {
        const verdict = copiesDisturbanceTrial(row(), windows, 72, 96, quiet)!;
        expect(verdict.survives).toBe(false);
        expect(verdict.broken_by).toBe("copper plate stops arriving");
        expect(verdict.copies_not_judged).toBeUndefined();
        expect(verdict.short?.map(it => it.copy)).toEqual([2]);
        // it settles below 64 in some window cycles of the repeat, and never above it
        const ends = verdict.short![0].items_per_window_cycle;
        expect(Math.min(...ends)).toBeLessThan(64);
        expect(Math.max(...ends)).toBe(64);
        expect(verdict.partial_copies).toEqual([{
            copy: 2,
            members: [{ lane: "1/1", takers: ["inserter:1", "inserter:3"] }, { lane: "1/2", takers: ["inserter:1", "inserter:3"] }],
            judged_at: { outputs: ["inserter:2", "inserter:4"], expected_per_bin: 64,
                shares: [{ branch: "output", sink: "belt:2", product: "automation-science-pack", arms: ["inserter:2", "inserter:4"], share: 2 / 3, per_bin: 64 }] },
            recovers: false,
            evidence: { copies_run: 1, loss: "supply:copper-plate", plan_index: 15, proven: true },
        }]);
        // the sentence names the partial copy's share, not one copy's output
        expect(verdict.text).toMatch(/^Copper plate stops arriving at the entry of the copper plate lane, which the 1\.5 copies share, and comes back\. Copy 2 from the entry, the partial copy, ends at [0-9, and]+ a period, where its share makes 64\. One copy makes 96\.$/);
        // Find fails such a clock on `copies_recovery`: the copies do not survive
        expect(findClauseWithCopies(row(), verdict, 72)).toBe("copies_recovery");
    });

    it("fails the copies with the inserter array reversed too: copy 2 alone is short, judged at 64", () => {
        const config = row();
        const reversed = { ...config, inserters: [...config.inserters].reverse() };
        expect(reversed.inserters.map(inserter => inserter.id)).toEqual([6, 5, 4, 3, 2, 1]);
        const verdict = copiesDisturbanceTrial(reversed, windows, 72, 96, quiet)!;
        expect(verdict.survives).toBe(false);
        expect(verdict.broken_by).toBe("copper plate stops arriving");
        expect(verdict.copies_not_judged).toBeUndefined();
        expect(verdict.short?.map(it => it.copy)).toEqual([2]);
        expect(Math.min(...verdict.short![0].items_per_window_cycle)).toBeLessThan(64);
        expect(verdict.partial_copies).toMatchObject([{
            copy: 2,
            members: [{ lane: "1/1", takers: ["inserter:1", "inserter:3"] }, { lane: "1/2", takers: ["inserter:1", "inserter:3"] }],
            judged_at: { outputs: ["inserter:2", "inserter:4"], expected_per_bin: 64, shares: [{ share: 2 / 3, per_bin: 64 }] },
            recovers: false,
            evidence: { loss: "supply:copper-plate" },
        }]);
    });
});
