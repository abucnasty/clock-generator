import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as rank from "../rank";
import type { ClockRanking } from "../verification/eligibility";
import type { ClockAlternativeRun } from "../../alternatives/alternatives-types";
import { qualifiesAtOutputWait } from "../../generate/output-swing-pass";
import { currentRunBackend, installRunBackend } from "../../plan/run-backend";
import { GENERATOR } from "../../../generator";
import type { PreferenceModel } from "./ordinary";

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

// Load inside the test so the predecessor can still execute the existing combiner witnesses.
const load = () => vi.importActual<typeof import("./ordinary")>("./ordinary");

const evidence = (patch: Partial<ClockRanking> = {}): ClockRanking => Object.freeze({
    meets_target_rate: true, holds_expected_output: true, rate_off_target: 0,
    wake_ups_per_minute: 10, signals_per_minute: 3, window_count: 2, ...patch,
});
const miss = { meets_target_rate: false };
const row = (label: string, patch: Partial<ClockRanking> = {}, qualifies = true, wait = 1) => Object.freeze({
    id: "same-maker", label, ranking: evidence(patch), verdict: "stable", judged_output_wait: wait,
    qualification: Object.freeze({ qualifies, labels: [] as string[] }),
});
type Row = ReturnType<typeof row>;
const rankingOf = (clock: Row) => clock.ranking;

describe("ordinary preference on fixed evidence", () => {
    const pairs: [string, Partial<ClockRanking>, Partial<ClockRanking>][] = [
        ["tier", {}, { runs_fast: 0.0001, wake_ups_per_minute: 0 }],
        ["tier", { runs_fast: 0.001 }, { recovery_untried: true }],
        ["tier", { recovery_untried: true }, { ...miss, stable_above_target: true }],
        ["tier", { ...miss, stable_above_target: true, rate_off_target: 1 }, miss],
        ["windowsFirst", { ...miss, rate_off_target: 1 }, { ...miss, no_enable_windows: true }],
        ["distance", { ...miss, rate_off_target: -0.1004, holds_expected_output: false }, { ...miss, rate_off_target: 0.1006 }],
        ["holds", { ...miss, rate_off_target: -0.1004 }, { ...miss, rate_off_target: 0.1, holds_expected_output: false }],
        ["wakes", { signals_per_minute: 99 }, { wake_ups_per_minute: 10.0006 }],
        ["wakes", {}, { wake_ups_per_minute: null }],
        ["signals", { wake_ups_per_minute: 10.0004 }, { signals_per_minute: 3.0006, recovery_ticks: 1 }],
        ["signals", {}, { signals_per_minute: null }],
        ["recovery", { recovery_ticks: 480, recovery_window_cycles: 4 }, { recovery_ticks: 720, recovery_window_cycles: 2 }],
        ["legacyRecovery", { recovery_window_cycles: 2 }, { recovery_window_cycles: 3 }],
        ["legacyRecovery", { recovery_window_cycles: 2 }, { recovery_ticks: null, recovery_window_cycles: 1 }],
        ["period", { recovery_ticks: 60, recovery_window_cycles: 2, window_cycle_ticks: 30 },
            { recovery_ticks: 60, recovery_window_cycles: 1, window_cycle_ticks: 60, window_count: 1 }],
        ["period", { window_cycle_ticks: 1 }, {}],
        ["tier", { runs_fast: 0.001 }, { recovery_untried: true, runs_fast: 0.001 }],
        ["windows", { signals_per_minute: 3.0004 }, { window_count: 3 }],
    ];
    it.each(pairs)("preserves the first differing key %s", async (key, left, right) => {
        const { ordinaryModel, compareRank } = await load();
        const model = ordinaryModel(rank);
        const a = evidence(left), b = evidence(right);
        expect(compareRank(rank, model, a, b)).toEqual({ order: -1, reason: key });
        expect(compareRank(rank, model, b, a)).toEqual({ order: 1, reason: key });
        expect(rank.byRank(a, b)).toBe(-1);
    });

    it("keeps equal infinities tied and skips windowsFirst only for the diagnostic comparison", async () => {
        const { ordinaryModel, compareRank } = await load();
        const model = ordinaryModel(rank);
        expect(compareRank(rank, model, evidence({ signals_per_minute: null }), evidence({ signals_per_minute: undefined })))
            .toEqual({ order: 0, reason: "tie" });
        expect(compareRank(rank, model, evidence({ ...miss, no_enable_windows: true }), evidence({ ...miss, rate_off_target: 1 }), false))
            .toEqual({ order: -1, reason: "distance" });
    });

    it("keeps aliases suppressed, shared occurrences distinct and the tightened winner first after re-sort", () => {
        const winner = row("winner", { wake_ups_per_minute: 4 });
        const shared = row("shared", { wake_ups_per_minute: 8 });
        const other = row("other", { wake_ups_per_minute: 9 });
        const merged = row("merged", { wake_ups_per_minute: 3 });
        const kept = row("kept", { wake_ups_per_minute: 6 });
        const runs: ClockAlternativeRun<Row>[] = [
            { signature: "main", alternatives: [winner], merged_windows: { 0: merged },
                also: [{ signature: "shared", alternatives: [shared], merged_windows: { 0: row("displaces", { wake_ups_per_minute: 2 }) } }] },
            { signature: "shared", alternatives: [row("alias")] },
            { signature: "other", alternatives: [other], merged_windows: { 0: kept } },
        ];
        const listed = rank.combineClockAlternativeRuns(runs, rankingOf, true);
        expect(listed.alternatives).toEqual([merged, shared, kept]);
        expect(listed.alternatives[1]).toBe(shared);
        expect(listed.order).toEqual([0, 2, 1]);
        expect(rank.recommendationOf(listed)).toBe(0);
        expect(rank.confirmationIncumbent(runs, rankingOf)).toEqual({ id: winner.id, label: winner.label, wake_ups_per_minute: 4 });
    });

    it("separates preferred wait, listing ties, displayed diagnostic and qualification", () => {
        const late = row("late", { wake_ups_per_minute: 0 }, false, 2);
        const first = row("z", {}, false), next = row("a", {}, false);
        const runs = [{ signature: "one", alternatives: [late, first, next] }];
        const listed = rank.combineClockAlternativeRuns(runs, rankingOf, true, clock => qualifiesAtOutputWait(clock, 1));
        expect(listed.alternatives).toEqual([late, first, next]);
        expect(listed.order).toEqual([1, 2, 0]);
        expect(listed.selected_index).toBe(1);
        expect(rank.recommendationOf(listed)).toBeNull();
        expect(rank.confirmationIncumbent(runs, rankingOf)).toBeUndefined();
    });

    it("keeps distance and holding status outside the model even for off-target clocks", async () => {
        const { compareRank } = await load();
        const model = { version: "test", compare: forbidden };
        for (const stable_above_target of [true, false]) {
            const group = { ...miss, stable_above_target, rate_off_target: 1 };
            const nearer = evidence({ ...group, holds_expected_output: false });
            const farther = evidence({ ...group, rate_off_target: 2, wake_ups_per_minute: 0 });
            expect(compareRank(rank, model, nearer, farther)).toEqual({ order: -1, reason: "distance" });
            expect(compareRank(rank, model, nearer, evidence(group))).toEqual({ order: 1, reason: "holds" });
        }
    });

    it("allows custom reasons only inside the group and preserves window-neutral tiers", async () => {
        const { compareRank } = await load();
        const model: PreferenceModel<"custom"> = {
            version: "test", compare: () => ({ order: 1, reason: "custom" }),
        };
        for (const group of [{}, { ...miss, stable_above_target: true }]) {
            expect(compareRank(rank, model, evidence({ ...group, no_enable_windows: true }), evidence(group)))
                .toEqual({ order: 1, reason: "custom" });
        }
    });

    it("exposes one typed semantic model identity independent of the app version", async () => {
        const { RANKING_MODEL, isKnownRankingModel, ordinaryModel } = await load();
        expect(Object.isFrozen(RANKING_MODEL)).toBe(true);
        expect(RANKING_MODEL).toEqual({
            name: "Axiom 1.0",
            short_name: "axiom-1-0",
            version: "1.0.0",
            id: "axiom-1-0@1.0.0",
        });
        expect(RANKING_MODEL.version).not.toBe(GENERATOR.version);
        expect(ordinaryModel(rank).version).toBe(RANKING_MODEL.id);
        expect(isKnownRankingModel(RANKING_MODEL.id)).toBe(true);
        for (const unknown of ["ordinary-v1", RANKING_MODEL.short_name, "", undefined, null, "other@1.0.0", `${RANKING_MODEL.short_name}@2.0.0`]) {
            expect(isKnownRankingModel(unknown)).toBe(false);
        }
    });

    it("holds the exact total order of a fixed set of rankings for the published model version", async () => {
        const { ordinaryModel, compareListed } = await load();
        const model = ordinaryModel(rank);
        const entry = (name: string, patch: Partial<ClockRanking>, preference = 0, index = 0) =>
            Object.freeze({ name, ranking: evidence(patch), preference, index });
        const expected = [
            entry("preferred-exact-fast-wakes", { wake_ups_per_minute: 5, signals_per_minute: 2, recovery_ticks: 120, window_cycle_ticks: 60, window_count: 1 }, 0, 1),
            entry("preferred-exact-tie-first-listed", { wake_ups_per_minute: 10.0004, signals_per_minute: 3.0004, recovery_ticks: 240, window_cycle_ticks: 120, window_count: 2 }, 0, 2),
            entry("preferred-exact-tie-second-listed", { wake_ups_per_minute: 10, signals_per_minute: 3, recovery_ticks: 240, window_cycle_ticks: 120, window_count: 2 }, 0, 5),
            entry("preferred-exact-more-windows", { wake_ups_per_minute: 10, signals_per_minute: 3, recovery_ticks: 240, window_cycle_ticks: 120, window_count: 3 }, 0, 3),
            entry("preferred-exact-longer-period", { wake_ups_per_minute: 10, signals_per_minute: 3, recovery_ticks: 240, window_cycle_ticks: 180, window_count: 1 }, 0, 4),
            entry("preferred-exact-missing-period", { wake_ups_per_minute: 10, signals_per_minute: 3, recovery_ticks: 240, window_count: 1 }, 0, 6),
            entry("preferred-exact-slower-recovery", { wake_ups_per_minute: 10, signals_per_minute: 3, recovery_ticks: 360, window_cycle_ticks: 60, window_count: 1 }, 0, 7),
            entry("preferred-exact-legacy-recovery-2", { wake_ups_per_minute: 10, signals_per_minute: 3, recovery_window_cycles: 2, window_cycle_ticks: 60, window_count: 1 }, 0, 9),
            entry("preferred-exact-legacy-recovery-3", { wake_ups_per_minute: 10, signals_per_minute: 3, recovery_window_cycles: 3, window_cycle_ticks: 60, window_count: 1 }, 0, 10),
            entry("preferred-exact-null-recovery", { wake_ups_per_minute: 10, signals_per_minute: 3, recovery_ticks: null, recovery_window_cycles: 1, window_cycle_ticks: 60, window_count: 1 }, 0, 8),
            entry("preferred-exact-more-signals", { wake_ups_per_minute: 10, signals_per_minute: 3.0006, recovery_ticks: 1, window_cycle_ticks: 1, window_count: 1 }, 0, 11),
            entry("preferred-exact-uncounted-signals", { wake_ups_per_minute: 10, signals_per_minute: null, recovery_ticks: 1, window_cycle_ticks: 1, window_count: 1 }, 0, 12),
            entry("preferred-exact-uncounted-wakes", { wake_ups_per_minute: null, signals_per_minute: 0, recovery_ticks: 1, window_cycle_ticks: 1, window_count: 1 }, 0, 13),
            entry("preferred-rounded-tier-1", { runs_fast: 0.0005, wake_ups_per_minute: 0, signals_per_minute: 0 }, 0, 14),
            entry("preferred-untried-tier-2", { recovery_untried: true, wake_ups_per_minute: 0, signals_per_minute: 0 }, 0, 15),
            entry("preferred-above-target-tier-3-near", { ...miss, stable_above_target: true, rate_off_target: 0.5, wake_ups_per_minute: 50 }, 0, 16),
            entry("preferred-above-target-tier-3-far", { ...miss, stable_above_target: true, rate_off_target: 1.0, wake_ups_per_minute: 0 }, 0, 17),
            entry("preferred-tier-4-with-windows-near-holds", { ...miss, rate_off_target: -0.2, holds_expected_output: true }, 0, 18),
            entry("preferred-tier-4-with-windows-near-unstable", { ...miss, rate_off_target: 0.2, holds_expected_output: false }, 0, 19),
            entry("preferred-tier-4-with-windows-far", { ...miss, rate_off_target: 0.5, holds_expected_output: true }, 0, 20),
            entry("preferred-tier-4-no-enable-windows", { ...miss, no_enable_windows: true, rate_off_target: 0.01, holds_expected_output: true }, 0, 21),
            entry("non-preferred-wait-exact", { wake_ups_per_minute: 0, signals_per_minute: 0 }, 1, 0),
        ];
        // Reverse and interleave to prove sorting recovers the exact published order.
        const shuffled = [...expected.filter((_, i) => i % 2 === 1).reverse(), ...expected.filter((_, i) => i % 2 === 0).reverse()];
        const sorted = [...shuffled].sort((a, b) => compareListed(rank, model, a, b).order);
        expect(sorted.map(item => item.name)).toEqual(expected.map(item => item.name));
    });

    it("rescoring changes only a comparable signal tie-break, independently of labels and other attempts", async () => {
        const { ordinaryModel, compareRank, compareListed, RANKING_MODEL } = await load();
        const ordinary = ordinaryModel(rank);
        const independent = ordinaryModel(rank);
        expect(Object.isFrozen(ordinary)).toBe(true);
        expect(ordinary.version).toBe(RANKING_MODEL.id);
        expect(independent).not.toBe(ordinary);
        const compare = vi.fn<PreferenceModel["compare"]>((a, b) => {
            const decision = ordinary.compare(a, b);
            return decision.reason === "signals" ? ordinary.compare(b, a) : decision;
        });
        const reverse = { version: "test", compare };
        const fixed = Object.freeze([3, 2, 2].map((signals, index) => Object.freeze({
            ...row(String(index), { signals_per_minute: signals }, index !== 0),
            proposal: Object.freeze([index, 12]), proof: Object.freeze({ starts: 112 }),
            events: Object.freeze({ wakes: 10, signals }), index, preference: 0,
        })));
        const before = JSON.stringify(fixed);
        const order = (model: PreferenceModel, rows = fixed) =>
            [...rows].sort((a, b) => compareListed(rank, model, a, b).order).map(r => r.index);
        expect(order(ordinary)).toEqual([1, 2, 0]);
        expect(order(reverse)).toEqual([0, 1, 2]);
        expect(order(independent)).toEqual([1, 2, 0]);
        expect(order(ordinary)).toEqual([1, 2, 0]);
        expect(order(ordinary, fixed.map(r => ({ ...r, label: "renamed" })))).toEqual([1, 2, 0]);
        expect(compareListed(rank, reverse, fixed[1], fixed[2])).toEqual({ order: -1, reason: "listing" });
        expect(compareListed(rank, reverse, fixed[1], fixed[1])).toEqual({ order: 0, reason: "tie" });
        expect(compareListed(rank, reverse, { ...fixed[2], index: 5 }, fixed[1]))
            .toEqual({ order: 1, reason: "listing" });
        compare.mockClear();
        expect(compareListed(rank, reverse, fixed[1], { ...fixed[0], preference: 1 }))
            .toEqual({ order: -1, reason: "preferredWait" });
        expect(compareListed(rank, reverse, { ...fixed[0], preference: 1 }, fixed[1]).reason).toBe("preferredWait");
        expect(compareRank(rank, reverse, evidence(), evidence(miss)).reason).toBe("tier");
        expect(compare).not.toHaveBeenCalled();
        expect(JSON.stringify(fixed)).toBe(before);
        expect(forbidden).not.toHaveBeenCalled();
    });
});
