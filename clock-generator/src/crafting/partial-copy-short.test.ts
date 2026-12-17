import { describe, expect, it, vi } from "vitest";
import { automationRow } from "../../tests/configs/automation-row";
import type { Config } from "../config";
import type { LossOutcome } from "./disturbance-trial";
import { findClauseWithCopies, quiet } from "./generate-blueprint-test-helpers";
import { copiesDisturbanceTrial } from "./shared-lane-trial";

/**
 * FIO-6: a partial copy the core judges short after a loss. The core's rule is tested in Rust (partial_copy_tests.rs);
 * here the run on the copies is the core's, with the partial copy's judgment after a copper stop turned to short, so that
 * the TypeScript shows what it does with it: the verdict of the copies fails on it, and names it with its share.
 */
vi.mock("./shared-lane-model", async original => {
    const actual = await original<typeof import("./shared-lane-model")>();
    return {
        ...actual,
        lossOutcomeOnSharedLanes: (...args: Parameters<typeof actual.lossOutcomeOnSharedLanes>): LossOutcome => {
            const outcome = actual.lossOutcomeOnSharedLanes(...args);
            // the first run of the copper stop; its reruns that leave the short trial out (withEveryTrialCounted) are the core's
            if (outcome.loss.kind !== "supply" || args[6].skipped_trials !== undefined) return outcome;
            const [first] = outcome.trials;
            const short = { ...first, recovers: false, recovered_after_bins: null,
                copies: first.copies!.map(copy => copy.part === undefined ? copy : { ...copy, recovers: false, ends_in: copy.ends_in.map(items => items - 16) }) };
            return { ...outcome, recovers: false, recovered_after_bins: null, trials: [short] };
        },
    };
});

const windows: Record<string, { start: number; end: number }[]> = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [
    [`inserter:${2 * index + 1}`, [{ start: 1, end: 24 }]],
    [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]],
]).flat());

function row(): Config {
    const config = automationRow({ machines: 3, pitch: 9, copies: 1.5, copy_offset: { x: 27, y: 0 }, items_per_second: 120 });
    return { ...config, overrides: { terminal_swing_count: 1 }, inserters: config.inserters.map((inserter, index) => ({ id: index + 1, ...inserter })) };
}

describe("a partial copy that is not back at its share after a loss", () => {
    it("is judged and fails the copies: the copy is short, and its verdict names the trial", () => {
        const verdict = copiesDisturbanceTrial(row(), windows, 72, 96, quiet)!;
        expect(verdict.survives).toBe(false);
        expect(verdict.broken_by).toBe("copper plate stops arriving");
        expect(verdict.copies_not_judged).toBeUndefined();
        expect(verdict.short?.map(it => it.copy)).toEqual([2]);
        expect(verdict.partial_copies?.map(it => [it.copy, it.recovers, it.judged_at.expected_per_bin, it.evidence.loss, it.evidence.plan_index]))
            .toEqual([[2, false, 64, "supply:copper-plate", 0]]);
        // Find fails such a clock on `copies_recovery`: the copies do not survive
        expect(findClauseWithCopies(row(), verdict, 72)).toBe("copies_recovery");
    });
});
