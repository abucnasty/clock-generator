import { describe, expect, it } from "vitest";
import { combineClockAlternativeRuns, confirmationIncumbent, findQualification, nothingQualifies, recommendationOf, searchesToRun, stableClockOnOffer } from "./search";
import type { ClockAlternative } from "./alternatives/alternatives-types";

const topology = { modelled: [], shared: [], copies_trials_enabled: true };
const searches = [{ id: "derived" }, { id: "extra" }];
function candidate(id: string, cost: number | null, holds: boolean, recovery: boolean) {
    const clock = { id, label: id, ranking: { meets_target_rate: holds, wake_ups_per_minute: cost, rate_off_target: 0, window_count: 1, holds_expected_output: true },
        verdict: recovery ? "stable" : "no recovery", assessment: { holds, disturbance_trial: { survives: recovery } } } as ClockAlternative;
    return { ...clock, qualification: findQualification(clock, topology) };
}
type Candidate = ReturnType<typeof candidate>;
const rank = (clock: Candidate) => clock.ranking;
const run = (clock: Candidate) => ({ alternatives: [clock], signature: clock.id });

describe("live Find gates", () => {
    it.each([
        [10, true, true, true], [10, true, false, true], [null, true, true, false],
        [null, true, false, false], [10, false, false, false],
    ] as const)("cost %s, holds %s, recovery %s, counted incumbent %s", (cost, holds, recovery, counted) => {
        const runs = [run(candidate("primary", cost, holds, recovery))];
        expect(stableClockOnOffer(runs, rank) !== undefined).toBe(counted);
        expect(nothingQualifies(runs, rank)).toBe(!recovery);
        expect(searchesToRun(runs, rank, searches, 600)).toEqual(recovery ? [] : searches);
        expect(confirmationIncumbent(runs, rank) !== undefined).toBe(counted && recovery);
        expect(recommendationOf(combineClockAlternativeRuns(runs, rank))).toBe(recovery ? 0 : null);
    });

    it("uses the qualified shared listing even when legacy selection is cheaper", () => {
        const runs = [{ ...run(candidate("cheap", 1, true, false)), also: [run(candidate("shared", 12, true, true))] }];
        const ranked = combineClockAlternativeRuns(runs, rank);
        expect(ranked.selected_index).toBe(0);
        expect(recommendationOf(ranked)).toBe(1);
        expect(nothingQualifies(runs, rank)).toBe(false);
        expect(confirmationIncumbent(runs, rank)).toBeUndefined();
    });

    it("carries the partial copy membership assumption", () => {
        const original = candidate("primary", 10, true, true);
        const clock = { ...original, assessment: { ...original.assessment, disturbance_trial: {
            ...original.assessment.disturbance_trial, on_copies: { copy_membership_assumed: true },
        } } } as ClockAlternative;
        expect(findQualification(clock, topology).labels).toEqual(["copy membership assumed"]);
    });

    it("uses the verified export and keeps passing lane labels", () => {
        const original = candidate("primary", 10, true, true);
        const labelled = { ...original, checked_lanes: { rows: [{ state: { kind: "holds" }, copy_spacing_assumed: { step_tiles: 9 } }] } } as unknown as ClockAlternative;
        expect(findQualification(labelled, topology).labels).toEqual(["copy spacing assumed"]);
        const failed = { ...original, assessment: { ...original.assessment, shared_lane_losses: [{}] } } as ClockAlternative;
        const replacement = { ...failed, qualification: findQualification(failed, topology) };
        expect(replacement.qualification.failed_clause).toBe("shared_lane_losses");
        const runs = [{ ...run(original), merged_windows: { 0: replacement } }];
        expect(nothingQualifies(runs, rank)).toBe(true);
        expect(recommendationOf(combineClockAlternativeRuns(runs, rank, true))).toBeNull();
    });
});

it("explains deferred searches with the Find verdict", async () => {
    const { loadConfigFromFile } = await import("../config/loader");
    const { config_paths } = await import("../config/config-paths");
    const { generateClockAlternatives } = await import("./alternatives/alternatives");
    const { quiet } = await import("./generate-blueprint-test-helpers");
    const messages: string[] = [];
    generateClockAlternatives(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK),
        { logger: { ...quiet, log: message => messages.push(message) } });
    expect(messages.find(message => message.startsWith("Not searched"))).toContain("qualifies for Find");
});

it("hashes compact reasons like the same portable text", async () => {
    const { reasonId } = await import("../state/reason-table");
    const { valueKeyOf } = await import("./alternatives/staged");
    const { toPortable } = await import("./sequence/compact-history");
    reasonId("earlier job");
    const history = { total_duration_ticks: 1, entities: [{ columns: { reason: Uint32Array.of(reasonId("changed state")) } }] };
    expect(valueKeyOf({ serializable_state_transition_history: history })).toBe(valueKeyOf({
        serializable_state_transition_history: toPortable(history as unknown as Parameters<typeof toPortable>[0]),
    }));
});

it("lists verified shared windows on primary and combines earlier aliases before the smaller trial", async () => {
    const { listedForFind, findContextOf } = await import("./search");
    const { derivedQualifies } = await import("./search/rank");
    const blocked = candidate("primary", 4, true, false);
    const original = candidate("shared", 8, true, false);
    const verified = candidate("shared", 7, true, true);
    const primary = { ...run(blocked), also: [{ ...run(original), merged_windows: { 0: verified } }] };
    expect(listedForFind([primary]).alternatives).toEqual([blocked, verified]);
    const earlier = findContextOf([run(original), null], 1);
    expect(derivedQualifies(earlier, run(verified))).toBe(false);
    expect(derivedQualifies(findContextOf([null, run(original)], 0), run(verified))).toBe(true);
});
