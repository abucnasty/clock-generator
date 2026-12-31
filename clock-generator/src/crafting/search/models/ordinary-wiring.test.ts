import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as rank from "../rank";
import type { ClockRanking } from "../verification/eligibility";
import { currentRunBackend, installRunBackend } from "../../plan/run-backend";
import { ordinaryModel, type PreferenceModel } from "./ordinary";

const forbidden = vi.hoisted(() => vi.fn(() => { throw new Error("unexpected execution during ranking"); }));
vi.mock("../../trial/trial-core", () => ({ runClockOnBuild: forbidden }));
vi.mock("../../trial/trial-long-run", () => ({
    simulateClockOnly: forbidden, clockFromWindows: forbidden, disturbanceTrialOf: forbidden,
}));
vi.mock("../../trial/trial", () => ({
    simulateClockOnly: forbidden, clockFromWindows: forbidden, disturbanceTrialOf: forbidden,
}));
let previous: ReturnType<typeof currentRunBackend>;
beforeEach(() => {
    previous = currentRunBackend();
    forbidden.mockClear();
    installRunBackend({ core: { run: forbidden } });
});
afterEach(() => {
    installRunBackend(previous);
    expect(forbidden).not.toHaveBeenCalled();
});

const evidence = (patch: Partial<ClockRanking> = {}): ClockRanking => Object.freeze({
    meets_target_rate: true, holds_expected_output: true, rate_off_target: 0,
    wake_ups_per_minute: 10, signals_per_minute: 3, window_count: 2, ...patch,
});
const row = (label: string, patch: Partial<ClockRanking> = {}, qualifies = true, wait = 1) => Object.freeze({
    id: "same-maker", label, ranking: evidence(patch), verdict: "stable", judged_output_wait: wait,
    qualification: Object.freeze({ qualifies, labels: [] as string[] }),
});
type Row = ReturnType<typeof row>;
const rankingOf = (clock: Row) => clock.ranking;

describe("per-search model wiring", () => {
    it("uses the injected model for both sorts and the merge guard without changing defaults", () => {
        expect(rank).toHaveProperty("combineWithModel");
        const ordinary = ordinaryModel(rank);
        const reverse: PreferenceModel<"testSignals"> = {
            version: "test",
            compare(a, b) {
                const decision = ordinary.compare(a, b);
                if (decision.reason === "tie") return { order: 0, reason: "tie" };
                expect(decision.reason).toBe("signals");
                return { order: -decision.order, reason: "testSignals" };
            },
        };
        const a = row("a", {}, false);
        const b = row("b", { signals_per_minute: 2 });
        const c = row("c", { signals_per_minute: 1 }, false);
        const overtakes = row("merged c", { signals_per_minute: 3 }, false);
        const better = row("merged a", { signals_per_minute: 4 }, false);
        const displaces = row("merged b", { signals_per_minute: 5 });
        const runs = [{ signature: "s", alternatives: [a, b, c], merged_windows: { 0: better, 1: displaces, 2: overtakes } }];
        const listed = rank.combineWithModel(reverse, runs, rankingOf, true);
        expect(listed.alternatives).toEqual([better, b, overtakes]);
        expect(listed.order).toEqual([0, 2, 1]);
        expect(listed.selected_index).toBe(0);
        expect(listed.ranking_model).toBe(reverse.version);
        expect(listed.recommendation).toBe(1);
        expect(listed.reasons).toEqual(["testSignals", "testSignals"]);
        expect(rank.recommendationOf(listed)).toBe(1);
        expect(rank.combineClockAlternativeRuns(runs, rankingOf))
            .toEqual({ alternatives: [a, b, c], selected_index: 2, order: [2, 1, 0] });

        const diagnostics = [{ signature: "diagnostics", alternatives: [a, c] }];
        const preferred = rank.combineWithModel(reverse, diagnostics, rankingOf, false, clock => clock === c);
        expect(preferred.order).toEqual([1, 0]);
        expect(preferred.reasons).toEqual(["preferredWait"]);
        expect(preferred.selected_index).toBe(1);
        expect(preferred.recommendation).toBeNull();
        expect(rank.combineWithModel(reverse, [], rankingOf)).toEqual({
            alternatives: [], order: [], selected_index: 0, ranking_model: reverse.version, recommendation: null, reasons: [],
        });
    });
});
