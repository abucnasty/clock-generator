import { afterEach, describe, expect, it, vi } from "vitest";
import { automationRow } from "../../tests/configs/automation-row";
import { runAlternativeOf, windowDeciderCount } from "./alternatives";
import { combineClockAlternativeRuns, SHORT_PERIOD_CLOCK_ID } from "./rank";
import { quiet } from "./generate-blueprint-test-helpers";
import { withMakerLog, type MakerLogEvent } from "./maker-log";
import * as signals from "./clock-signals";
import * as copies from "./copies-verdict";
import * as trial from "./trial";

const base = automationRow({ machines: 3, pitch: 9, copies: 2, copy_offset: { x: 27, y: 0 }, items_per_second: 160 });
const config = {
    ...base,
    inserters: base.inserters.map((inserter, index) => index === 4
        ? { ...inserter, overrides: { enable_control: { mode: "ALWAYS" as const } } } : inserter),
    overrides: { ...base.overrides, terminal_swing_count: 6 },
};
const period = 216;
const inputs = [1, 73, 145].map(start => ({ start, end: start + 23 }));
const outputs = [0, 36, 72, 108, 144, 180].map(start => ({ start, end: start + 3 }));

function clockWithOffset(offset: number, edge: "opening" | "closing" = "closing") {
    const shared = edge === "opening" ? outputs.map(({ start, end }) => ({ start, end: end + 2 })) : outputs;
    const shifted = shared.map(({ start, end }) => edge === "opening" ? { start: start + offset, end } : { start, end: end + offset });
    return trial.clockFromWindows(config, {
        "inserter:1": inputs, "inserter:3": inputs, "inserter:2": shared, "inserter:6": shared, "inserter:4": shifted,
    }, period, quiet);
}

function listedRun(result: ReturnType<typeof clockWithOffset>, id = "merge-test", keep_merge_cost?: true) {
    return runAlternativeOf({ id, label: "Test clock", description: "", strategy: "time_study_windows", keep_merge_cost, run: () => result },
        config, quiet)!;
}

function list(result: ReturnType<typeof clockWithOffset>) {
    return combineClockAlternativeRuns([listedRun(result)], clock => clock.ranking, true).alternatives[0];
}

function countMergedWakeUps(baseline: ReturnType<typeof clockWithOffset>, delta = 0) {
    const wake_ups = baseline.stability_check.as_built!.wake_ups!;
    vi.spyOn(trial, "wakeUpsFromStartsOf").mockReturnValue(null);
    const runAsBuiltCheck = trial.runAsBuiltCheck;
    vi.spyOn(trial, "runAsBuiltCheck").mockImplementationOnce((...args) => {
        const run = runAsBuiltCheck(...args);
        if (run === null) throw new Error("Expected the merged clock to finish its as-built check");
        return { ...run, check: { ...run.check, wake_ups: { ...wake_ups, wake_ups_per_minute: wake_ups.wake_ups_per_minute + delta } } };
    });
}

describe("merging close enable windows", () => {
    afterEach(() => vi.restoreAllMocks());
    it("shares one decider at two ticks and rechecks recovery on the copies", () => {
        const baseline = clockWithOffset(2);
        expect(windowDeciderCount(baseline.blueprint)).toBe(3);
        const events: MakerLogEvent[] = [];
        const { original, merged } = withMakerLog(event => events.push(event), () => {
            const run = listedRun(baseline);
            const rank = (clock: typeof run.alternatives[number]) => clock.ranking;
            const original = combineClockAlternativeRuns([run], rank).alternatives[0];
            const merged = combineClockAlternativeRuns([run], rank, true).alternatives[0];
            return { original, merged };
        }, {}, ({ merged }) => [merged]);
        expect(original.result.clock_windows).toEqual(baseline.clock_windows);
        expect(merged.deciders).toBe(2);
        expect(events.find(event => event.event === "seconds")).toMatchObject({
            clocks: [{ id: merged.id, holds: true, seconds: expect.any(Number) }],
        });
        expect(merged.result.schedule.inserter_combinators.map(group => [...group.inserter_ids].sort())).toContainEqual([2, 4, 6]);
        expect(merged.result.schedule.inserter_combinators.flatMap(group => group.inserter_ids)).not.toContain(5);
        expect(merged.result.always_on_reasons).toEqual(baseline.always_on_reasons);
        expect(merged.result.clock_windows["inserter:4"]).toEqual(outputs);
        expect(merged.assessment.items_per_second).toBe(160);
        expect(merged.assessment.disturbance_trial?.on_copies).toMatchObject({ survives: true });
        expect(merged.assessment.wake_ups_per_minute).toBeLessThanOrEqual(baseline.stability_check.as_built!.wake_ups!.wake_ups_per_minute);
    });

    it("keeps the assessed blueprint when a short clock has mergeable windows", () => {
        const baseline = clockWithOffset(2);
        expect(listedRun(baseline).merged_windows?.[0].deciders).toBe(2);

        const short = listedRun(baseline, SHORT_PERIOD_CLOCK_ID);

        expect(short.merged_windows).toBeUndefined();
        expect(short.alternatives[0]).toMatchObject({ id: SHORT_PERIOD_CLOCK_ID, verdict: "stable" });
        expect(short.alternatives[0].result.blueprint).toBe(baseline.blueprint);
    });

    it("intersects windows whose opening edges are two ticks apart", () => {
        const baseline = clockWithOffset(2, "opening");
        expect(windowDeciderCount(baseline.blueprint)).toBe(3);

        const merged = list(baseline);

        expect(merged.deciders).toBe(2);
        expect(merged.result.clock_windows["inserter:2"]).toEqual(baseline.clock_windows["inserter:4"]);
        expect(merged.result.clock_windows["inserter:4"]).toEqual(baseline.clock_windows["inserter:4"]);
    });

    it("rejects a merge with more signals at equal wake-ups", () => {
        const baseline = clockWithOffset(2);
        countMergedWakeUps(baseline);
        const counted = vi.spyOn(signals, "signalsPerMinuteOf")
            .mockImplementation((_, blueprint) => windowDeciderCount(blueprint) === 2 ? 101 : 100);

        const listed = list(baseline);

        expect(counted.mock.results.map(result => result.value)).toEqual([100, 101]);
        expect(listed.deciders).toBe(3);
        expect(listed.ranking.signals_per_minute).toBe(100);
    });

    it("refuses more signals on a refined clock even when joining deciders saves wake-ups", () => {
        const baseline = clockWithOffset(2);
        vi.spyOn(signals, "signalsPerMinuteOf")
            .mockImplementation((_, blueprint) => windowDeciderCount(blueprint) === 2 ? 101 : 100);

        countMergedWakeUps(baseline, -1);
        expect(listedRun(baseline).merged_windows?.[0]).toMatchObject({ deciders: 2 });

        countMergedWakeUps(baseline, -1);
        expect(listedRun(baseline, "merge-test", true).merged_windows).toBeUndefined();
    });

    it("rejects a merge with slower recovery at equal wake-ups and signals", () => {
        const baseline = clockWithOffset(2);
        countMergedWakeUps(baseline);
        const verdictOf = trial.disturbanceTrialVerdictOf;
        vi.spyOn(signals, "signalsPerMinuteOf").mockReturnValue(100);
        const recoveries: number[] = [];
        vi.spyOn(trial, "disturbanceTrialVerdictOf").mockImplementation((...args) => {
            const verdict = verdictOf(...args);
            const loss = verdict.disturbance_trial;
            if (loss?.survives !== true) return verdict;
            const recovered_after_ticks = windowDeciderCount(args[1].blueprint) === 2 ? 2 * period : period;
            recoveries.push(recovered_after_ticks);
            return { ...verdict, disturbance_trial: { ...loss, recovered_after_ticks } };
        });

        const listed = list(baseline);

        expect(recoveries).toEqual([period, 2 * period]);
        expect(listed.deciders).toBe(3);
        expect(listed.ranking.recovery_ticks).toBe(period);
    });

    it("keeps separate deciders at three ticks", () => {
        const baseline = clockWithOffset(3);
        const listed = list(baseline);
        expect(listed.verdict).toBe("stable");
        expect(listed.deciders).toBe(3);
        expect(listed.result.clock_windows).toEqual(baseline.clock_windows);
    });

    it("keeps the original when the merged clock wakes inserters more often", () => {
        const baseline = clockWithOffset(2);
        const before = baseline.stability_check.as_built!.wake_ups!.wake_ups_per_minute;
        const runAsBuiltCheck = trial.runAsBuiltCheck;
        let candidate_holds: boolean | undefined;
        const check = vi.spyOn(trial, "runAsBuiltCheck").mockImplementationOnce(
            (config, windows, cycle, logger, phases, report, ticks, passed, pickup_phases, detail, swings) => {
                const run = runAsBuiltCheck(config, windows, cycle, logger, phases, report, ticks, passed, pickup_phases, detail, swings);
                candidate_holds = run.check.holds;
                return { ...run, check: { ...run.check, wake_ups: { ...run.check.wake_ups!, wake_ups_per_minute: before + 1 } } };
            });
        const listed = list(baseline);
        expect(check).toHaveBeenCalledOnce();
        expect(candidate_holds).toBe(true);
        expect(listed.deciders).toBe(3);
        expect(listed.result.clock_windows).toEqual(baseline.clock_windows);
    });

    it("keeps the original when the merged clock fails a loss trial on the copies", () => {
        const baseline = clockWithOffset(2);
        const verdictWithCopies = copies.verdictWithCopies;
        const replaced = vi.fn();
        vi.spyOn(copies, "verdictWithCopies").mockImplementation((...args) => {
            const verdict = verdictWithCopies(...args);
            if (args[0].windows["inserter:2"] !== args[0].windows["inserter:4"]) return verdict;
            if (verdict.copies_trial === null) return verdict;
            replaced(verdict.copies_trial.survives);
            return { ...verdict, holds: false, copies_trial: { ...verdict.copies_trial!, survives: false,
                broken_by: "Supply stops", recovered_after_window_cycles: null } };
        });
        const listed = list(baseline);
        expect(replaced).toHaveBeenCalledExactlyOnceWith(true);
        expect(listed.deciders).toBe(3);
        expect(listed.result.clock_windows).toEqual(baseline.clock_windows);
        expect(listed.assessment.disturbance_trial?.on_copies?.survives).toBe(true);
    });
});
