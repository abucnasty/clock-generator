import { afterEach, describe, expect, it, vi } from "vitest";
import { automation_output_windows as outputs, mergeable_automation_period as period, mergeable_automation_row as config,
    mergeableAutomationWindows, separatedAutomationWindows } from "../../test-data/mergeable-automation-row";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { withoutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";
import { runAlternativeOf } from "../alternatives/alternatives-run-one";
import { runTightenSelectedTask, tightenSelectedInputOf } from "../alternatives/alternatives-tasks";
import { windowDeciderCount, windowMergeCostOf } from "../alternatives/alternatives-types";
import { combineClockAlternativeRuns } from "../search";
import { quiet } from "../generate-blueprint-test-helpers";
import { withMakerLog, type MakerLogEvent } from "../run-log/maker-log";
import * as signals from "../clock/clock-signals";
import * as copies from "../shared-lanes/copies-verdict";
import * as trial from "../trial/trial";
import * as checks from "../trial/trial-as-built";
import * as tightener from "../generate/tighten-verified-clock";
import { blueprintFileFor } from ".";
import { encodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import * as unclocked from "../plan/unclocked-run";
import * as generator from "../generate/generate-clock";
import * as trialLongRun from "../trial/trial-long-run";
import * as finalCheck from "../trial/selected-clock-check";

const cached_offset_clocks = new Map<string, ReturnType<typeof unclocked.clockFromWindows>>();
function clockWithOffset(offset: number, edge: "opening" | "closing" = "closing") {
    const key = `${offset}:${edge}`;
    let result = cached_offset_clocks.get(key);
    if (!result) {
        result = unclocked.clockFromWindows(config, mergeableAutomationWindows(offset, edge), period, quiet);
        cached_offset_clocks.set(key, result);
    }
    return result;
}

let cached_separated: ReturnType<typeof unclocked.clockFromWindows> | undefined;
function separatedClock() {
    cached_separated ??= unclocked.clockFromWindows(config, separatedAutomationWindows(), period, quiet);
    return cached_separated;
}

function listedRun(result: ReturnType<typeof clockWithOffset>, id = "merge-test", keep_merge_cost?: true) {
    return runAlternativeOf({ id, label: "Test clock", description: "", strategy: "time_study_windows", keep_merge_cost, run: () => result },
        config, quiet)!;
}

function list(result: ReturnType<typeof clockWithOffset>) {
    return combineClockAlternativeRuns([listedRun(result)], clock => clock.ranking, true).alternatives[0];
}

function countMergedWakeUps(baseline: ReturnType<typeof clockWithOffset>, delta = 0, raise_inserter_signals = false) {
    const wake_ups = baseline.stability_check.as_built!.wake_ups!;
    vi.spyOn(trialLongRun, "wakeUpsFromStartsOf").mockReturnValue(null);
    const verify = checks.verifiedCheck;
    vi.spyOn(checks, "verifiedCheck").mockImplementationOnce((kind, ...args) => {
        expect(kind).toBe("merge");
        const run = verify(kind, ...args);
        if (run === null) throw new Error("Expected the merged clock to finish its as-built check");
        const counters = run.check.counters;
        return { ...run, check: { ...run.check, wake_ups: { ...wake_ups, wake_ups_per_minute: wake_ups.wake_ups_per_minute + delta },
            ...(raise_inserter_signals && counters && { counters: { ...counters, inserters: counters.inserters.map(inserter =>
                inserter.inserter_id === "inserter:4" ? { ...inserter, switch_ons_per_minute: inserter.switch_ons_per_minute + 1000 } : inserter) } }),
        } };
    });
}

type ClockResult = ReturnType<typeof clockWithOffset>;
type TightenTask = NonNullable<ReturnType<typeof tightenSelectedInputOf>>;

function tightenTask(clock: ReturnType<typeof listedRun>["alternatives"][number], base: ClockResult, extra?: Partial<TightenTask>) {
    return { ...tightenSelectedInputOf(clock)!, ...extra, baseline_blueprint: encodeBlueprintFileBrowser(blueprintFileFor(base)) };
}

function runTighten(task: ReturnType<typeof tightenTask>, result: ClockResult, counters: NonNullable<ClockResult["stability_check"]["as_built"]>["counters"], uses_slice_three: boolean, selection: "task" | "selected" = "task") {
    vi.spyOn(tightener, "tightenInPasses").mockImplementationOnce(({ selected }, accept) =>
        accept(result, selection === "task" ? task : selected, counters, uses_slice_three));
    return runTightenSelectedTask(config, task, { logger: quiet });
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

    it("keeps a tightened clock unmerged where its steps are checked and the merged windows fall short", () => {
        const baseline = clockWithOffset(2);
        const [clock] = listedRun(baseline).alternatives;
        const checked_as = finalCheck.finishedClockOf(clock)!;
        // one wake-up more than it has, so that the clock itself counts as tightened
        const task = tightenTask(clock, baseline, { wake_ups: clock.assessment.wake_ups_per_minute! + 1 });
        const counters = baseline.stability_check.as_built!.counters!;
        const mergedBy = (answer: "holds" | "falls_short") => {
            const check = vi.spyOn(finalCheck, "checkFinishedClock").mockReturnValue({ answer } as ReturnType<typeof finalCheck.checkFinishedClock>);
            const run = runTighten({ ...task, checked_as }, baseline, counters, false)!;
            const checked = check.mock.calls.map(args => args[1]);
            check.mockRestore();
            return { merged: run.merged_windows?.[0], checked };
        };
        const { merged, checked } = mergedBy("holds");
        expect(merged?.deciders).toBe(2);
        expect(checked).toEqual([{ ...checked_as, clock_windows: merged!.result.clock_windows }]);
        expect(mergedBy("falls_short")).toMatchObject({ merged: undefined, checked });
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

    it("keeps the base merge when a four-tick opening delay separates two close groups", () => {
        const original = clockWithOffset(2);
        countMergedWakeUps(original);
        const run = listedRun(original);
        const merged = run.merged_windows?.[0];
        expect(merged?.deciders).toBe(2);
        const result = separatedClock();
        expect(listedRun(result).merged_windows).toBeUndefined();

        const task = tightenTask(run.alternatives[0], original, { merged_baseline: windowMergeCostOf(merged!) });
        const counters = original.stability_check.as_built!.counters!;
        const as_built = result.stability_check.as_built!;
        const tightened = { ...result, stability_check: { ...result.stability_check, as_built: {
            ...as_built, wake_ups: { ...as_built.wake_ups!, wake_ups_per_minute: task.wake_ups - 1 },
        } } };
        expect(runTighten(task, tightened, counters, false)?.alternatives[0].deciders).toBe(3);
        expect(runTighten(task, tightened, counters, true)).toBeNull();
    });

    it("ships the verified merge when generation refuses a Slice 3 cut that separates its deciders", () => {
        withoutBackwardScheduling();
        const original = clockWithOffset(2);
        const edited = separatedClock();
        const baseline = original.stability_check.as_built!;
        const { wake_ups } = baseline;
        const tightened = { ...edited, stability_check: { ...edited.stability_check, as_built: {
            ...edited.stability_check.as_built!, wake_ups: { ...wake_ups!, wake_ups_per_minute: wake_ups!.wake_ups_per_minute - 1 },
        } } };
        // Substitute the primary maker's windows and the confirmed cut. Generation still lists both, checks the
        // primary merge and decides which run ships.
        vi.spyOn(generator, "generateClockWithSwingBackoff").mockReturnValueOnce(original);
        countMergedWakeUps(original);
        const passes = vi.spyOn(tightener, "tightenInPasses").mockImplementationOnce(({ selected }, accept) => {
            expect(selected.clock_windows).toEqual(original.clock_windows);
            return accept(tightened, selected, baseline.counters, true);
        });
        const generated = generateClockAlternatives(config, { logger: quiet });
        expect(passes).toHaveBeenCalledOnce();
        expect(generated.alternatives[generated.selected_index]).toMatchObject({
            deciders: 2, result: { clock_windows: { "inserter:4": outputs } },
        });
    });

    it("requires a Slice 3 cut to save wake-ups even when every circuit count matches the base merge", () => {
        const original = clockWithOffset(2);
        countMergedWakeUps(original, -2);
        const run = listedRun(original);
        const merged = run.merged_windows![0];
        const merged_baseline = windowMergeCostOf(merged);
        const task = tightenTask(run.alternatives[0], original, { merged_baseline });
        expect(merged_baseline.wake_ups_per_minute).toBe(task.wake_ups - 2);
        const confirmed = (uses_slice_three: boolean) =>
            runTighten(task, merged.result, original.stability_check.as_built!.counters, uses_slice_three, "selected");
        const without_gate = confirmed(false);
        expect(without_gate?.alternatives[0]).toBeDefined();
        expect(windowMergeCostOf(without_gate!.alternatives[0])).toEqual(merged_baseline);
        expect(confirmed(true)).toBeNull();
    });

    it.each([
        "total signals", "planned inserter signals", "plain count", "export count",
    ])("applies the %s bound only to merges of Slice 3 clocks", metric => {
        const result = clockWithOffset(2);
        const original = listedRun(result).alternatives[0];
        const input = tightenTask(original, result, { wake_ups: original.assessment.wake_ups_per_minute! + 2 });
        const counters = result.stability_check.as_built!.counters!;
        vi.spyOn(trialLongRun, "wakeUpsFromStartsOf").mockReturnValue(null);
        vi.spyOn(signals, "signalsPerMinuteOf").mockImplementation((_, blueprint) =>
            metric === "total signals" && windowDeciderCount(blueprint) === 2 ? 101 : 100);
        if (metric === "plain count" || metric === "export count") {
            const rebuild = unclocked.rebuildWindowBlueprints;
            vi.spyOn(unclocked, "rebuildWindowBlueprints").mockImplementation((...args) => {
                const merged = rebuild(...args);
                if (merged === undefined) return undefined;
                const addCombinators = (blueprint: typeof merged.blueprint, limit: number) => ({
                    ...blueprint, entities: [...blueprint.entities, ...Array.from({ length: limit + 1 - blueprint.entities.length }, (_, i) => ({
                        name: "arithmetic-combinator" as const, entity_number: 1000 + i, position: { x: i, y: -10 },
                    }))],
                });
                const exported = merged.modulo_blueprint ?? merged.blueprint;
                return metric === "plain count"
                    ? { ...merged, modulo_blueprint: exported, blueprint: addCombinators(merged.blueprint, result.blueprint.entities.length) }
                    : { ...merged, modulo_blueprint: addCombinators(exported, (result.modulo_blueprint ?? result.blueprint).entities.length) };
            });
        }
        const runTightening = (uses_slice_three: boolean) => {
            countMergedWakeUps(result, -1, metric === "planned inserter signals");
            return runTighten(input, result, counters, uses_slice_three);
        };
        expect(runTightening(false)?.merged_windows?.[0].deciders).toBe(2);
        const refined = runTightening(true);
        expect(refined?.alternatives[0].deciders).toBe(3);
        expect(refined!.merged_windows).toBeUndefined();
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
            const recovered_after_ticks = args[1].schedule.inserter_combinators.length === 2 ? 2 * period : period;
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
        const verify = checks.verifiedCheck;
        let candidate_holds: boolean | undefined;
        const check = vi.spyOn(checks, "verifiedCheck").mockImplementationOnce(
            (kind, config, windows, cycle, logger, phases, report, ticks, passed, pickup_phases, detail, swings) => {
                expect(kind).toBe("merge");
                const run = verify(kind, config, windows, cycle, logger, phases, report, ticks, passed, pickup_phases, detail, swings);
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
