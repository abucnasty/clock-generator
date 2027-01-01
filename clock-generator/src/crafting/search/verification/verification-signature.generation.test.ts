import {afterEach, describe, expect, it, vi} from "vitest";
import {config_paths} from "../../../config/config-paths";
import {loadConfigFromFile} from "../../../config/loader";
import {generateClockAlternatives} from "../../alternatives/alternatives";
import {quiet} from "../../generate-blueprint-test-helpers";
import * as trial from "../../trial/trial";
import * as planning from "../../plan/unclocked-run";
import {combineClockAlternativeRuns} from "../index";
import {windowCycleClocksOf} from "../../candidates/coordinated-sources-parts";
import { leaveOutBackwardScheduling } from "../../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

const signature = (asked: Parameters<typeof trial.disturbanceTrialKey>[0], result: Parameters<typeof trial.disturbanceTrialKey>[1]) => {
    const stability = result.stability_check;
    const as_built = "as_built" in stability && stability.as_built !== null && typeof stability.as_built === "object"
        ? Object.fromEntries(Object.entries(stability.as_built).filter(([key]) => key !== "output_reason"))
        : undefined;
    return JSON.stringify([trial.disturbanceTrialKey(asked, result), as_built]);
};
/** Windows by inserter, in one text whatever the order of the inserters */
const windowsKey = (windows: Record<string, { start: number; end: number }[]>) =>
    JSON.stringify(Object.entries(windows).sort(([a], [b]) => a.localeCompare(b)).map(([id, ranges]) => [id, ranges.map(range => [range.start, range.end])]));
afterEach(() => vi.restoreAllMocks());

describe("request-local duplicate verification", () => {
    it.each([
        // asked again while the primary windows are chosen, and again by later steps: all six of copper cable are windows made by arithmetic or shaped against ghost wakeups
        { build: "COPPER_CABLE_FAST", repeats: 6, by: "chosen" },
        // asked again by Coordinated Sources, for the clocks it composes around
        { build: "STONE_BRICK_120_DRILL_DIRECT_INSERT", repeats: 3, by: "kept" },
    ] as const)("assesses a matching clock of $build only once and still supplies a valid run for dependency checks", async ({ build, repeats, by }) => {
        const sample = await loadConfigFromFile(config_paths[build]);
        // both builds reach 0 wakeups without Coordinated Sources, which runs then only where the build asks for it
        const config = { ...sample, overrides: { ...sample.overrides, search_for_fewer_wake_ups: true } };
        const recovery = vi.spyOn(trial, "disturbanceTrialVerdictOf");
        const generated = generateClockAlternatives(config, {logger: quiet});
        const keys = recovery.mock.calls.map(([asked, result]) => signature(asked, result));
        expect(keys.length).toBeGreaterThan(1);
        // the clocks of the windows made by arithmetic and of the windows shaped against ghost wakeups are tried while the primary
        // windows are chosen (generate-clock.ts), before the alternative is assessed; the run memo serves the second ask, so
        // theirs are the keys asked twice
        const repeated = keys.filter((key, index) => keys.indexOf(key) !== index);
        const chosen = recovery.mock.calls.filter(([, result]) => ("window_maker" in result && result.window_maker === "arithmetic") || ("ghost_wakeup_windows" in result && result.ghost_wakeup_windows !== undefined))
            .map(([asked, result]) => signature(asked, result));
        // Coordinated Sources keeps the clock it composes around on each window cycle here (the recommended clock, and the next
        // best-ranked stable clock on a shorter window cycle), and judges it with the copies before it refuses: it asks for its trials
        // on one copy again, under the listing's key, and the run memo serves them
        const listed = generated.alternatives.filter(it => it.id !== "coordinated_sources");
        const { order } = combineClockAlternativeRuns([{ signature: "listed", alternatives: listed }], it => it.ranking);
        const centres = windowCycleClocksOf(listed.map(it => ({ name: it.id, alternative_id: it.id, verdict: it.verdict,
            window_cycle_ticks: it.result.simulation_duration.ticks, windows: it.result.clock_windows })), order.map(index => listed[index].id));
        expect(centres).toHaveLength(2);
        const centre_windows = new Set(centres.map(it => windowsKey(it.windows)));
        const kept = recovery.mock.calls.filter(([, result]) => centre_windows.has(windowsKey(result.clock_windows)))
            .map(([asked, result]) => signature(asked, result));
        expect(repeated).toHaveLength(repeats);
        expect({ chosen, kept }[by]).toEqual(expect.arrayContaining(repeated));
        // Batched swings is selected although the 2-swing clock of copper cable recovers in 1 window cycle rather than 2. Sharing the
        // verification must preserve that choice.
        const other = generated.alternatives.find(clock => clock.maker === "swings-2")!;
        const selected = generated.alternatives[generated.selected_index];
        expect([selected.maker, selected.verdict, other.verdict]).toEqual(["planned-belt-slack", "stable", "stable"]);
        if (build === "COPPER_CABLE_FAST") expect([selected.ranking.recovery_window_cycles, other.ranking.recovery_window_cycles]).toEqual([2, 1]);
        // A later request must make its own checks, rather than inherit a verdict from this generation.
        const first_count = recovery.mock.calls.length;
        generateClockAlternatives(config, {logger: quiet});
        expect(recovery.mock.calls.length).toBe(first_count * 2);
    });

    // the two small builds repeat no clock with the room for one more hand inside its windows, and select none that recovers slower for fewer wake-ups
    it("assesses a clock of logistic science with the room inside its windows only once, and keeps the selection by wake-ups", async () => {
        const config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        const recovery = vi.spyOn(trial, "disturbanceTrialVerdictOf");
        const planned = vi.spyOn(planning, "clockOfPlan");
        const generated = generateClockAlternatives(config, {logger: quiet});
        // laneHandRoomTicks gives each belt pickup of the sample the room, so the windows of the planning run are tried with the room
        // inside them (clockOfPlan, lane_hand_room "inside") while the primary windows are chosen, and again as the alternative
        const inside = new Set(planned.mock.calls.flatMap(([, room], index) => {
            if (room?.lane_hand_room !== "inside") return [];
            const made: planning.PlannedClock = planned.mock.results[index].value;
            return [windowsKey(Object.fromEntries(Array.from(made.windows, ([id, ranges]) =>
                [id, ranges.map(range => ({start: range.start_inclusive, end: range.end_inclusive}))])))];
        }));
        const asked = recovery.mock.calls.map(([build, result]) => ({ key: signature(build, result), inside: inside.has(windowsKey(result.clock_windows)) }));
        const repeated = asked.filter(({ key }, index) => asked.findIndex(it => it.key === key) !== index);
        // one of them is a clock next to Coordinated Sources: the step checks it as the search does, and its listing asks again
        expect(repeated).toHaveLength(6);
        expect(repeated.some(it => it.inside)).toBe(true);
        // batched swings is selected on its fewer wake-ups although swings-1 recovers in 2 window cycles rather than 3
        const other = generated.alternatives.find(clock => clock.maker === "swings-1")!;
        const selected = generated.alternatives[generated.selected_index];
        expect([selected.maker, selected.verdict, other.verdict]).toEqual(["planned-belt-slack", "stable", "unstable"]);
        expect([selected.ranking.recovery_window_cycles, other.ranking.recovery_window_cycles]).toEqual([3, 2]);
        expect(selected.ranking.wake_ups_per_minute).toBeLessThan(other.ranking.wake_ups_per_minute!);
    });
});
