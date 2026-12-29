import { describe, it, expect, vi } from "vitest";
import { type ClockAlternative, type ClockAlternativeRun } from "../alternatives/alternatives-types";
import { clockVerdictOf, type ClockAssessment } from "../assessment";
import { windowsRoundedTo } from "../installation";
import { findFailedClause, nearerWithoutWindows, searchesToRun, selectableAsStable, type RoundedClock, combineClockAlternativeRuns, rankingOf, nothingQualifies, type ClockRanking } from "./index";
import { noSearchCanBeat } from "./rank";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { type Config } from "../../config";
import * as laneCapacity from "../../config/lane-capacity-validator";
import { automationRow } from "../../test-data/automation-row";
import { checkedLanesOf } from "../shared-lanes/checked-lanes";
import type { DisturbanceTrialVerdict } from "../trial/disturbance-trial";
import { findTopologyOf } from "../run-log/find-topology";
import { productionScienceSharedPickup } from "../generate-blueprint-test-helpers";

type Ranked = ClockRanking & { id: string; qualification?: { qualifies: boolean } };
const result = { simulation_duration: { ticks: 240 } };

const clock = (id: string, ranking: Partial<ClockRanking> = {}): Ranked => ({
    id,
    meets_target_rate: true,
    rate_off_target: 0,
    holds_expected_output: true,
    wake_ups_per_minute: 100,
    window_count: 10,
    qualification: { qualifies: selectableAsStable({ meets_target_rate: true, ...ranking } as ClockRanking) },
    ...ranking,
});

const ten_a_second = { setpoint: { items_per_second: 10 } } as Config;
/** The ranking of the alternative with these fields, made with no deadlock risks unless the fields name some */
const rankingFrom = (fields: object, config: Config = ten_a_second, no_enable_windows = false) =>
    rankingOf({ result, deadlock_risks: [], ...fields } as unknown as Omit<ClockAlternative, "ranking">, config, no_enable_windows);

/** Each clock is a run of its own with windows of its own, unless it is given the signature of another */
const selectedOf = (clocks: Ranked[], signatures: Record<string, string> = {}): string => {
    const runs: ClockAlternativeRun<Ranked>[] = clocks.map(it => ({ signature: signatures[it.id] ?? it.id, alternatives: [it] }));
    const { alternatives, selected_index } = combineClockAlternativeRuns(runs, it => it);
    return alternatives[selected_index].id;
};

describe("qualifiesForFind", () => {
    const qualifies = (candidate: Parameters<typeof findFailedClause>[0], topology: Parameters<typeof findFailedClause>[1]) =>
        findFailedClause(candidate, topology) === undefined;
    const qualifiesForFind = (candidate: Parameters<typeof findFailedClause>[0], config: Config) => qualifies(candidate, findTopologyOf(config));
    const shared = automationRow({ machines: 9, pitch: 9 });
    const independent = { ...shared, belts: [], inserters: [], setpoint: { ...shared.setpoint, copies: 3 } };
    const recovery: DisturbanceTrialVerdict = { survives: true, broken_by: [], recovered_after_window_cycles: 2 };
    const copies = { survives: true, lanes: ["1/1", "1/2"], expected_output_items: 288, recovered_after_window_cycles: 2 };
    /** The checked lanes of a config that held, judged on the lanes its copies trial ran on */
    const judgedLanes = (config: Config, copies_trial: typeof copies) => checkedLanesOf({ config, holds: true,
        judged_config: { judged_config_sha256: "0".repeat(64) }, window_cycle_ticks: 72, copies_trial,
        judged: { simulated: true, fast_check_passes: true, longer_run: false, losses: [], lanes: copies_trial.lanes } });
    const lanes = judgedLanes(shared, copies);
    const candidate = (disturbance_trial: DisturbanceTrialVerdict): Pick<ClockAlternative, "id" | "ranking" | "verdict" | "assessment" | "checked_lanes"> => ({
        id: "takt_batches_observed",
        ranking: clock("takt_batches_observed", { wake_ups_per_minute: null }),
        verdict: disturbance_trial.survives ? "stable" : "no recovery",
        assessment: { holds: true, items_per_second: 2, wake_ups_per_minute: null, disturbance_trial, start_dependence: null },
        ...(lanes !== null && { checked_lanes: lanes }),
    });

    it("rejects Utility 120's no-recovery case even when legacy ranking accepts it", () => {
        const utility = candidate({ ...recovery, survives: false, on_copies: { ...copies, survives: false } });
        expect(selectableAsStable(utility.ranking)).toBe(true);
        expect(qualifiesForFind(utility, shared)).toBe(false);
    });

    it("rejects the copies trial fallback that preserves a stable verdict", () => {
        const fallback = candidate({ ...recovery, on_copies: { ...copies, lanes: [], not_tried: "no run" } });
        expect(qualifiesForFind(fallback, shared)).toBe(false);
        expect(qualifiesForFind(candidate({ ...recovery, on_copies: { ...copies, not_tried: "" } }), shared)).toBe(false);
        expect(qualifiesForFind(candidate({ ...recovery, on_copies: { ...copies, copies_not_judged: [2] } }), shared)).toBe(false);
    });

    it("requires copies recovery for a shared lane even on one copy", () => {
        expect(shared.setpoint.copies).toBe(1);
        expect(qualifiesForFind(candidate(recovery), shared)).toBe(false);
        expect(qualifiesForFind(candidate({ ...recovery, on_copies: copies }), shared)).toBe(true);
    });

    it("accepts independent copies after complete one-copy recovery", () => {
        const without_lanes = { ...candidate(recovery), checked_lanes: undefined };
        expect(qualifiesForFind(without_lanes, independent)).toBe(true);
        expect(qualifiesForFind({ ...without_lanes, assessment: { ...without_lanes.assessment,
            disturbance_trial: { ...recovery, not_tried: ["supply interruption"] } } }, independent)).toBe(false);
    });

    it("requires known topology and enabled copies trials where applicable", () => {
        const holding = candidate({ ...recovery, on_copies: copies });
        expect(qualifies(holding, "unknown")).toBe(false);
        expect(qualifiesForFind(holding, { ...shared, overrides: { ...shared.overrides, disturbance_trials_on_copies: false } })).toBe(false);
    });

    it("rejects build-fact skips and other incomplete checks on any lane", () => {
        if (lanes === null) throw new Error("Expected checked lanes");
        const holding = candidate({ ...recovery, on_copies: copies });
        const topology = findTopologyOf(shared);
        if (topology === "unknown") throw new Error("Expected a modelled lane");
        const withRow = (belt_id: number, state: typeof lanes.rows[number]["state"]) => ({ ...holding,
            checked_lanes: { ...lanes, rows: [{ ...lanes.rows[0], belt_id, state }, ...lanes.rows] } });
        const build_fact = { kind: "not_checked", reason: { code: "taker_spacing_unknown" } } as const;
        expect(findFailedClause(withRow(99, build_fact), topology)).toBe("checked_lane:taker_spacing_unknown");
        expect(qualifies(withRow(topology.modelled[0].belt_id, build_fact), topology)).toBe(false);
        expect(qualifies(withRow(99, { kind: "not_checked", reason: { code: "lane_not_in_model" } }), topology)).toBe(false);
        expect(qualifies(withRow(99, { kind: "not_checked", reason: { code: "drops_more_than_lane_carries", data: { copies: 2 } } }), topology)).toBe(false);
    });

    function judgedCandidate(config: Config) {
        const topology = findTopologyOf(config);
        if (topology === "unknown") throw new Error("Expected modelled lanes");
        const lane_keys = topology.modelled.map(({ belt_id, lane }) => `${belt_id}/${lane}`);
        const on_copies = { ...copies, lanes: lane_keys };
        const checked_lanes = judgedLanes(config, on_copies);
        if (checked_lanes === null) throw new Error("Expected checked lanes");
        return { topology, clock: { ...candidate({ ...recovery, on_copies }), checked_lanes } };
    }

    /** The config with belt `belt` shared by every copy again: what the sample says when it states no sharing */
    const sharedBelt = (belt: number) => (config: Config): Config => ({ ...config, belts: config.belts.map(it => it.id !== belt ? it
        : { ...it, lanes: it.lanes.map(({ sharing: _sharing, ...lane }) => lane) as typeof it.lanes }) });

    // Automation 120's belt 1 is a feed line inside each copy, stated per copy (FIO-7): the shape is kept here with the belt
    // shared again, which is what the sample stated before
    it.each([
        [config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER, 1, sharedBelt(1)],
        [config_paths.PRODUCTION_SCIENCE_120_TWO_BELTS, 2, productionScienceSharedPickup],
    ] as const)("rejects an unchecked drop at %s without output routing", async (path, belt, configure) => {
        const config = configure(await loadConfigFromFile(path));
        const { clock, topology } = judgedCandidate(config);
        expect(clock.checked_lanes.rows).toContainEqual(expect.objectContaining({ belt_id: belt,
            state: { kind: "not_checked", reason: { code: "build_drops_onto_belt" } } }));
        expect(findFailedClause(clock, topology)).toBe("checked_lane:build_drops_onto_belt");
    });

    it("has no row for Automation 120's belt 1, which each copy has a feed line of its own on, so it does not fail on that drop", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
        const { clock, topology } = judgedCandidate(config);
        expect(clock.checked_lanes.rows.filter(row => row.belt_id === 1)).toEqual([]);
        expect(findFailedClause(clock, topology)).not.toBe("checked_lane:build_drops_onto_belt");
    });

    it("rejects Utility 320 if calculating output load fails even when all six shared pickup lanes held", async () => {
        const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
        const normal = judgedCandidate(config);
        expect(findFailedClause(normal.clock, normal.topology)).toBe("checked_lane:drops_more_than_lane_carries");
        const load = vi.spyOn(laneCapacity, "laneLoadsWithSides").mockImplementationOnce(() => { throw new Error("load calculation failed"); });
        try {
            const { clock, topology } = judgedCandidate(config);
            expect(load).toHaveBeenCalled();
            expect(topology.modelled).toHaveLength(6);
            expect(clock.checked_lanes.rows.filter(row => row.state.kind === "holds")).toHaveLength(6);
            expect(findFailedClause(clock, topology)).toBe("checked_lane:drop_rate_unknown");
        } finally {
            load.mockRestore();
        }
    });

    it("rejects EM 240 when the judged lanes hold and the normal load calculation gives no output rate", async () => {
        const { clock, topology } = judgedCandidate(await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED));
        expect(clock.checked_lanes.rows.some(row => row.state.kind === "holds")).toBe(true);
        expect(findFailedClause(clock, topology)).toBe("checked_lane:drop_rate_unknown");
    });
});

describe("combineClockAlternativeRuns", () => {
    it("lists the runs made with shared windows after the run, once, and ranks them with the rest", () => {
        const shared = (id: string, ranking: Partial<ClockRanking>, signature: string): ClockAlternativeRun<Ranked> => ({ signature, alternatives: [clock(id, ranking)] });
        const runs: ClockAlternativeRun<Ranked>[] = [
            { signature: "a", alternatives: [clock("a", { wake_ups_per_minute: 80 })], also: [shared("a-shared", { wake_ups_per_minute: 20 }, "a-shared")] },
            // the same clock again, with its shared one: listed once
            { signature: "a", alternatives: [clock("a-again")], also: [shared("a-shared-again", {}, "a-shared")] },
            { signature: "b", alternatives: [clock("b", { wake_ups_per_minute: 50 })] },
        ];
        const { alternatives, selected_index } = combineClockAlternativeRuns(runs, it => it);
        expect(alternatives.map(it => it.id)).toEqual(["a", "a-shared", "b"]);
        expect(alternatives[selected_index].id).toBe("a-shared");
    });

    it("picks between a clock and its shared one as between any two: the one that keeps the rate and recovers, then the fewest wake-ups, not the fewest deciders", () => {
        const pair = (separate: Partial<ClockRanking>, shared: Partial<ClockRanking>): string => {
            const runs: ClockAlternativeRun<Ranked>[] = [
                { signature: "a", alternatives: [clock("a", separate)], also: [{ signature: "a-shared", alternatives: [clock("a-shared", shared)] }] },
            ];
            const { alternatives, selected_index } = combineClockAlternativeRuns(runs, it => it);
            return alternatives[selected_index].id;
        };
        // shared windows keep some inserters enabled longer, so they wake more: the separate clock stays selected
        expect(pair({ wake_ups_per_minute: 840 }, { wake_ups_per_minute: 1490 })).toBe("a");
        // where the separate windows do not keep the rate and recover, the shared clock is selected whatever its wake-ups
        expect(pair({ wake_ups_per_minute: 40, meets_target_rate: false }, { wake_ups_per_minute: 70 })).toBe("a-shared");
    });

    it("keeps the clock chosen for tightening when a different clock saves enough wake-ups to win", () => {
        const selected = clock("selected", { wake_ups_per_minute: 40 });
        const challenger = clock("challenger", { wake_ups_per_minute: 50 });
        const third = clock("third", { wake_ups_per_minute: 100 });
        const selected_merged = { ...selected, wake_ups_per_minute: 30 };
        const third_merged = { ...third, wake_ups_per_minute: 35 };
        const run = {
            signature: "clocks",
            alternatives: [challenger, selected, third],
            merged_windows: {
                0: { ...challenger, wake_ups_per_minute: 30 },
                1: selected_merged,
                2: third_merged,
            },
        };

        const final = combineClockAlternativeRuns([run], clock => clock, true);

        expect(final.alternatives).toEqual([challenger, selected_merged, third_merged]);
        expect(final.order).toEqual([1, 2, 0]);
        expect(final.selected_index).toBe(1);
    });

    it("selects the clock with the fewest wake-ups among those that meet the target rate", () => {
        expect(selectedOf([
            clock("first", { wake_ups_per_minute: 80 }),
            clock("more-windows", { wake_ups_per_minute: 30, window_count: 25 }),
            clock("off-target", { wake_ups_per_minute: 0, meets_target_rate: false }),
        ])).toBe("more-windows");
    });

    // the time a pickup from a flowing lane takes is the simulation's, so no clock ranks behind another for the belt it takes from
    it("gives a clock's ranking no key for the belt its windows take from", () => {
        const ranking = (verdict: "stable" | "unstable", belt: "moving" | "backed_up") => rankingFrom({ verdict,
            assessment: { items_per_second: 10, wake_ups_per_minute: 30, holds: verdict === "stable", disturbance_trial: {} },
            ranking_window_count: 4, belt: { kind: belt } });
        expect(ranking("stable", "moving")).toEqual(ranking("stable", "backed_up"));
        expect(Object.keys(ranking("stable", "moving")).sort()).toEqual(["holds_expected_output", "meets_target_rate", "rate_off_target",
            "recovery_ticks", "recovery_untried", "recovery_window_cycles", "signals_per_minute", "wake_ups_per_minute", "window_count", "window_cycle_ticks"]);
    });

    // the list of clocks shows each clock's signals a minute from its assessment: the ranking reads the same figure
    it("ranks a clock by the signals a minute of its assessment, null where they were not counted", () => {
        const ranking = (signals_per_minute: number | null | undefined) => rankingFrom({ verdict: "stable",
            assessment: { items_per_second: 10, wake_ups_per_minute: 30, holds: true, disturbance_trial: {},
                ...(signals_per_minute !== undefined && { signals_per_minute }) },
            ranking_window_count: 4 });
        expect(ranking(138.4).signals_per_minute).toBe(138.4);
        expect(ranking(null).signals_per_minute).toBeNull();
        expect(ranking(undefined).signals_per_minute).toBeNull();
    });

    // a build with Pitch Pickups of 1 swing and Takt Batches of 2 swings, both at 452 wakeups a minute: 138 signals a
    // minute against 100, where the 1-swing clock recovered in 6 window cycles against 10
    it("selects, of clocks equal on wake-ups, the one with fewer signals a minute, before the window cycles to recover", () => {
        expect(selectedOf([
            clock("more-signals", { wake_ups_per_minute: 452, signals_per_minute: 138, recovery_window_cycles: 6, window_count: 4 }),
            clock("fewer-signals", { wake_ups_per_minute: 452, signals_per_minute: 100, recovery_window_cycles: 10, window_count: 8 }),
        ])).toBe("fewer-signals");
    });

    it("does not let fewer signals overturn fewer wake-ups", () => {
        expect(selectedOf([
            clock("fewer-signals", { wake_ups_per_minute: 452.002, signals_per_minute: 10 }),
            clock("fewer-wake-ups", { wake_ups_per_minute: 452, signals_per_minute: 900 }),
        ])).toBe("fewer-wake-ups");
    });

    it("prefers 480 recovery ticks over 720 even when that takes more window cycles", () => {
        const short = { ...clock("short", { signals_per_minute: 30, recovery_window_cycles: 2 }), recovery_ticks: 480, window_cycle_ticks: 240 };
        const long = { ...clock("long", { signals_per_minute: 30, recovery_window_cycles: 1 }), recovery_ticks: 720, window_cycle_ticks: 720 };
        expect(selectedOf([short, long])).toBe("short");
        expect(selectedOf([long, short])).toBe("short");
        expect(selectedOf([short, { ...long, recovery_ticks: 360 }])).toBe("long");
        expect(selectedOf([short, { ...long, wake_ups_per_minute: 90 }])).toBe("long");
        expect(selectedOf([short, { ...long, signals_per_minute: 29 }])).toBe("long");
    });

    it("prefers the shorter period before window count when elapsed recovery ties", () => {
        const short = { ...clock("short", { window_count: 6, recovery_window_cycles: 3 }), recovery_ticks: 720, window_cycle_ticks: 240 };
        const long = { ...clock("long", { window_count: 2, recovery_window_cycles: 1 }), recovery_ticks: 720, window_cycle_ticks: 720 };
        expect(selectedOf([long, short])).toBe("short");
        const no_windows = { ...short, no_enable_windows: true as const, meets_target_rate: false };
        const pick = { ...long, meets_target_rate: false };
        expect(nearerWithoutWindows([no_windows, pick], 1)).toBe(true);
    });

    it("orders legacy cycle counts separately from elapsed ticks", () => {
        const legacy_soon = clock("legacy-soon", { recovery_window_cycles: 1 });
        const legacy_late = clock("legacy-late", { recovery_window_cycles: 3 });
        const measured = { ...clock("measured", { recovery_window_cycles: 2 }), recovery_ticks: 480, window_cycle_ticks: 240 };
        const runs = [legacy_late, legacy_soon, measured].map(it => ({ signature: it.id, alternatives: [it] }));
        const { order } = combineClockAlternativeRuns(runs, it => it);
        expect(order.map(index => runs[index].signature)).toEqual(["measured", "legacy-soon", "legacy-late"]);
    });

    it("compares the signals to a thousandth, as the wake-ups", () => {
        expect(selectedOf([
            clock("first", { signals_per_minute: 100.0004, recovery_window_cycles: 9 }),
            clock("sooner", { signals_per_minute: 100, recovery_window_cycles: 3 }),
        ])).toBe("sooner");
    });

    it("ranks a clock whose signals were not counted after one whose were, and as one with none where neither was", () => {
        expect(selectedOf([
            clock("not-counted", { signals_per_minute: null, recovery_window_cycles: 1, window_count: 1 }),
            clock("counted", { signals_per_minute: 5000, recovery_window_cycles: 30, window_count: 30 }),
        ])).toBe("counted");
        // a ranking kept from before the signals ranked has no figure: it ranks as one not counted
        expect(selectedOf([
            clock("kept", { recovery_window_cycles: 1 }),
            clock("counted", { signals_per_minute: 5000, recovery_window_cycles: 30 }),
        ])).toBe("counted");
        expect(selectedOf([
            clock("kept-slow", { recovery_window_cycles: 30 }),
            clock("not-counted-sooner", { signals_per_minute: null, recovery_window_cycles: 2 }),
        ])).toBe("not-counted-sooner");
    });

    it("leaves a tie on wake-ups and signals to the window cycles to recover, then the windows, then the first listed", () => {
        expect(selectedOf([
            clock("slow", { signals_per_minute: 100, recovery_window_cycles: 10, window_count: 2 }),
            clock("sooner", { signals_per_minute: 100.0004, recovery_window_cycles: 6, window_count: 9 }),
        ])).toBe("sooner");
        expect(selectedOf([
            clock("more-windows", { signals_per_minute: 100, recovery_window_cycles: 6, window_count: 9 }),
            clock("fewer-windows", { signals_per_minute: 100, recovery_window_cycles: 6, window_count: 2 }),
        ])).toBe("fewer-windows");
        expect(selectedOf([
            clock("first", { signals_per_minute: 100, recovery_window_cycles: 6, window_count: 2 }),
            clock("second", { signals_per_minute: 100, recovery_window_cycles: 6, window_count: 2 }),
        ])).toBe("first");
    });

    it("selects the fewest windows among clocks with the same wake-ups, and the first listed among equals", () => {
        expect(selectedOf([
            clock("first", { window_count: 12 }),
            clock("fewer-windows", { window_count: 9, wake_ups_per_minute: 100.0004 }),
            clock("same", { window_count: 9 }),
        ])).toBe("fewer-windows");
    });

    it("ranks a clock whose wake-ups were not counted after one whose were", () => {
        expect(selectedOf([
            clock("not-counted", { wake_ups_per_minute: null, window_count: 1 }),
            clock("counted", { wake_ups_per_minute: 500 }),
        ])).toBe("counted");
    });

    it("selects the first listed when no clock meets the target rate and the windows are the same", () => {
        expect(selectedOf([
            clock("first", { meets_target_rate: false }),
            clock("second", { meets_target_rate: false }),
        ])).toBe("first");
    });

    // the processing unit sample with a belt export: no clock holds 40 a second, and the one with the fewest windows
    // made 18.4 where another made 34.3
    it("selects the clock nearest to the target rate when none meets it, whatever its windows and its belt", () => {
        expect(selectedOf([
            clock("fewest-windows", { meets_target_rate: false, rate_off_target: -21.64, window_count: 5 }),
            clock("nearest", { meets_target_rate: false, rate_off_target: -5.69, window_count: 40 }),
            clock("between", { meets_target_rate: false, rate_off_target: -8.57, window_count: 60 }),
        ])).toBe("nearest");
    });

    // the metallurgic science sample: the full-hand subtick clock holds 45 a second and does not get back from a loss
    // of tungsten ore; the plain 1-swing clock at the same rate fails the long run, with fewer wake-ups
    it("selects, of two clocks equally near a target rate no clock meets, the one that holds its expected output", () => {
        expect(selectedOf([
            clock("drifts", { meets_target_rate: false, rate_off_target: 0, holds_expected_output: false, wake_ups_per_minute: 30 }),
            clock("holds", { meets_target_rate: false, rate_off_target: 0, wake_ups_per_minute: 80 }),
        ])).toBe("holds");
    });

    it("does not look at whether a clock holds while another is nearer to the target rate", () => {
        expect(selectedOf([
            clock("holds-far", { meets_target_rate: false, rate_off_target: -5 }),
            clock("drifts-near", { meets_target_rate: false, rate_off_target: -1, holds_expected_output: false }),
        ])).toBe("drifts-near");
    });

    it("counts a rate above the target as far off as one below it", () => {
        expect(selectedOf([
            clock("over", { meets_target_rate: false, rate_off_target: 3 }),
            clock("under", { meets_target_rate: false, rate_off_target: -2 }),
        ])).toBe("under");
    });

    // Thaeln's cell 07: no clock holds 80.42 a second; the stable observed windows clock runs 2.3% over it, an unstable
    // clock of 6 output swings 0.2% under it
    it("selects a stable clock over the target rate before an unstable one nearer to it, the nearest of them first", () => {
        expect(selectedOf([
            clock("unstable-near", { meets_target_rate: false, rate_off_target: -0.18, holds_expected_output: false, wake_ups_per_minute: 49 }),
            clock("stable-far-over", { meets_target_rate: false, stable_above_target: true, rate_off_target: 4, wake_ups_per_minute: 100 }),
            clock("stable-over", { meets_target_rate: false, stable_above_target: true, rate_off_target: 1.87, wake_ups_per_minute: 420 }),
        ])).toBe("stable-over");
    });

    it("selects a clock that meets the target rate before one stable over it", () => {
        expect(selectedOf([
            clock("stable-over", { meets_target_rate: false, stable_above_target: true, rate_off_target: 0.5, wake_ups_per_minute: 1 }),
            clock("untried", { recovery_untried: true, wake_ups_per_minute: 900 }),
        ])).toBe("untried");
    });

    // the container wagons: even hands and the batched clock both at 0 wake-ups; even hands is back from a loss sooner
    it("selects, of clocks equal on wake-ups, the one that gets back from a loss in fewer periods, before the fewest windows", () => {
        expect(selectedOf([
            clock("slow", { wake_ups_per_minute: 0, recovery_window_cycles: 33, window_count: 2 }),
            clock("fast", { wake_ups_per_minute: 0, recovery_window_cycles: 3, window_count: 9 }),
        ])).toBe("fast");
        expect(selectedOf([
            clock("untried", { wake_ups_per_minute: 0, recovery_window_cycles: null, window_count: 2 }),
            clock("tried", { wake_ups_per_minute: 0, recovery_window_cycles: 40, window_count: 9 }),
        ])).toBe("tried");
        expect(selectedOf([
            clock("fewer-wake-ups", { wake_ups_per_minute: 10, recovery_window_cycles: 40 }),
            clock("sooner", { wake_ups_per_minute: 11, recovery_window_cycles: 1 }),
        ])).toBe("fewer-wake-ups");
    });

    it("does not look at how near a clock is to the target rate while one meets it", () => {
        expect(selectedOf([
            clock("meets", { wake_ups_per_minute: 500 }),
            clock("near", { meets_target_rate: false, rate_off_target: 0.01, wake_ups_per_minute: 0 }),
        ])).toBe("meets");
    });

    it("lists runs with the same windows once", () => {
        const runs: ClockAlternativeRun<Ranked>[] = [
            { signature: "a", alternatives: [clock("first")] },
            { signature: "a", alternatives: [clock("duplicate", { wake_ups_per_minute: 0 })] },
        ];
        const { alternatives, selected_index } = combineClockAlternativeRuns([...runs, null], it => it);
        expect(alternatives.map(it => it.id)).toEqual(["first"]);
        expect(selected_index).toBe(0);
    });
});

describe("the order of combineClockAlternativeRuns", () => {
    /** The ids from first to last in the order, each clock a run of its own, and the selected id */
    const ordered = (runs: (ClockAlternativeRun<Ranked> | null)[]) => {
        const { alternatives, selected_index, order } = combineClockAlternativeRuns(runs, it => it);
        return { ids: order.map(index => alternatives[index].id), selected: alternatives[selected_index]?.id };
    };
    const orderOf = (clocks: Ranked[]) => ordered(clocks.map(it => ({ signature: it.id, alternatives: [it] })));

    it.each<[string, Ranked[], string[]]>([
        ["by the tier first: exact and tried, rounded, recovery not tried, stable over the setpoint, the rest", [
            clock("rest", { meets_target_rate: false, rate_off_target: -0.001, wake_ups_per_minute: 0 }),
            clock("stable-over", { meets_target_rate: false, stable_above_target: true, rate_off_target: 2, wake_ups_per_minute: 1 }),
            clock("untried", { recovery_untried: true, wake_ups_per_minute: 2 }),
            clock("rounded", { runs_fast: 0.0002, wake_ups_per_minute: 3 }),
            clock("exact", { wake_ups_per_minute: 900 }),
        ], ["exact", "rounded", "untried", "stable-over", "rest"]],
        ["then the distance from the setpoint, to a thousandth, above as far as below", [
            clock("far", { meets_target_rate: false, rate_off_target: -3 }),
            clock("over", { meets_target_rate: false, rate_off_target: 2 }),
            clock("near", { meets_target_rate: false, rate_off_target: 0.4 }),
            clock("near-too", { meets_target_rate: false, rate_off_target: -0.4004 }),
        ], ["near", "near-too", "over", "far"]],
        ["then whether it holds its output", [
            clock("drifts", { meets_target_rate: false, holds_expected_output: false, wake_ups_per_minute: 1 }),
            clock("holds", { meets_target_rate: false, wake_ups_per_minute: 80 }),
        ], ["holds", "drifts"]],
        ["then the wakeups to a thousandth, a count before none", [
            clock("not-counted", { wake_ups_per_minute: null, window_count: 1 }),
            clock("more", { wake_ups_per_minute: 12 }),
            clock("fewer", { wake_ups_per_minute: 8, window_count: 30 }),
            clock("fewer-too", { wake_ups_per_minute: 8.0004, window_count: 20 }),
        ], ["fewer-too", "fewer", "more", "not-counted"]],
        ["then the signals a minute to a thousandth, a count before none", [
            clock("not-counted", { signals_per_minute: null, recovery_window_cycles: 1, window_count: 1 }),
            clock("more", { signals_per_minute: 138, recovery_window_cycles: 6 }),
            clock("fewer", { signals_per_minute: 100, recovery_window_cycles: 10, window_count: 30 }),
            clock("fewer-too", { signals_per_minute: 100.0004, recovery_window_cycles: 10, window_count: 20 }),
        ], ["fewer-too", "fewer", "more", "not-counted"]],
        ["then the window cycles to recover after a stop, a count before none", [
            clock("untimed", { wake_ups_per_minute: 0, recovery_window_cycles: null, window_count: 1 }),
            clock("slow", { wake_ups_per_minute: 0, recovery_window_cycles: 33, window_count: 2 }),
            clock("fast", { wake_ups_per_minute: 0, recovery_window_cycles: 3, window_count: 9 }),
        ], ["fast", "slow", "untimed"]],
        ["then the enable windows", [
            clock("more-windows", { window_count: 12 }),
            clock("fewer-windows", { window_count: 9 }),
        ], ["fewer-windows", "more-windows"]],
        ["and the made order where they tie on every key", [
            clock("first"), clock("second", { wake_ups_per_minute: 100.0004 }), clock("third"),
        ], ["first", "second", "third"]],
    ])("orders %s", (_, clocks, ids) => {
        const { ids: order, selected } = orderOf(clocks);
        expect(order).toEqual(ids);
        // the first in the order is the selected clock
        expect(selected).toBe(ids[0]);
    });

    it("orders every clock of the combined runs once, a run of shared windows and a deeper search's run among them", () => {
        const runs: (ClockAlternativeRun<Ranked> | null)[] = [
            { signature: "a", alternatives: [clock("a", { wake_ups_per_minute: 80 })], also: [{ signature: "a-shared", alternatives: [clock("a-shared", { wake_ups_per_minute: 60 })] }] },
            null,
            { signature: "a", alternatives: [clock("a-again", { wake_ups_per_minute: 0 })] },
            { signature: "b", alternatives: [clock("b", { wake_ups_per_minute: 50 }), clock("b-rounded", { runs_fast: 0.0002, wake_ups_per_minute: 1 })] },
        ];
        expect(ordered(runs)).toEqual({ ids: ["b", "a-shared", "a", "b-rounded"], selected: "b" });
        // a deeper search adds a run: the positions are of all the clocks together, not of each run
        const deeper = [...runs, { signature: "c", alternatives: [clock("c", { wake_ups_per_minute: 55 })] }];
        expect(ordered(deeper)).toEqual({ ids: ["b", "c", "a-shared", "a", "b-rounded"], selected: "b" });
    });

    it("is empty with no clock", () => {
        expect(combineClockAlternativeRuns<Ranked>([null], it => it)).toEqual({ alternatives: [], selected_index: 0, order: [] });
    });
});

// the car paste at 80.78/s: a clock whose losses could not be tried (its window cycle has no whole-tick repeat) was taken as
// stable and beat every clock that was tried (U11)
describe("a clock whose recovery could not be tried", () => {
    const untried = (id: string, ranking: Partial<ClockRanking> = {}) => clock(id, { recovery_untried: true, ...ranking });
    const noRecovery = (id: string, ranking: Partial<ClockRanking> = {}) => clock(id, { meets_target_rate: false, ...ranking });

    it("ranks below a clock tried and getting back, whatever their wake-ups", () => {
        expect(selectedOf([untried("untried", { wake_ups_per_minute: 1 }), clock("recovers", { wake_ups_per_minute: 900 })])).toBe("recovers");
        expect(selectedOf([clock("recovers", { wake_ups_per_minute: 900 }), untried("untried", { wake_ups_per_minute: 1 })])).toBe("recovers");
    });

    it("ranks above a clock tried and not getting back at the target rate, whatever their wake-ups", () => {
        expect(selectedOf([noRecovery("no-recovery", { wake_ups_per_minute: 1 }), untried("untried", { wake_ups_per_minute: 900 })])).toBe("untried");
        expect(selectedOf([untried("untried", { wake_ups_per_minute: 900 }), noRecovery("no-recovery", { wake_ups_per_minute: 1 })])).toBe("untried");
    });

    it("is ranked among clocks like it by their wake-ups", () => {
        expect(selectedOf([untried("more", { wake_ups_per_minute: 500 }), untried("fewer", { wake_ups_per_minute: 50 }),
            noRecovery("no-recovery", { wake_ups_per_minute: 0 })])).toBe("fewer");
    });

    it("leaves the searches to run: it is not a clock the selection can end on as stable", () => {
        expect(nothingQualifies([{ signature: "one", alternatives: [untried("untried")] }], it => it)).toBe(true);
        expect(nothingQualifies([{ signature: "one", alternatives: [untried("untried"), clock("recovers")] }], it => it)).toBe(false);
    });

    const config = { setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 80 } } as Config;
    const assessment = (overrides: Partial<ClockAssessment>): ClockAssessment =>
        ({ holds: true, disturbance_trial: null, items_per_second: 80, wake_ups_per_minute: 200, start_dependence: null, ...overrides });
    const ranked = (overrides: Partial<ClockAssessment>, deadlock = false): ClockRanking => {
        const clock_assessment = assessment(overrides);
        return rankingFrom({ assessment: clock_assessment, verdict: clockVerdictOf(clock_assessment), ranking_window_count: 4,
            deadlock_risks: deadlock ? [{}] : [] }, config);
    };
    const NOT_TRIED = "A clock of 47.537 ticks does not repeat in whole ticks, so its output cannot be counted by the period";

    it("is a clock that holds the target rate with no loss verdict and the reason the trials did not run", () => {
        expect(clockVerdictOf(assessment({ disturbance_trial_not_tried: NOT_TRIED }))).toBe("stable");
        expect(ranked({ disturbance_trial_not_tried: NOT_TRIED })).toMatchObject({ meets_target_rate: true, recovery_untried: true });
        expect(ranked({ disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 3 } }))
            .toMatchObject({ meets_target_rate: true, recovery_untried: false });
        expect(ranked({ holds: false })).toMatchObject({ meets_target_rate: false, recovery_untried: false });
    });

    it("is not one off the target rate, which ranks by its rate, nor one on a build with a deadlock risk, where the trials do not decide", () => {
        expect(ranked({ disturbance_trial_not_tried: NOT_TRIED, items_per_second: 81.7 })).toMatchObject({ meets_target_rate: false, recovery_untried: false });
        expect(ranked({ disturbance_trial_not_tried: NOT_TRIED }, true)).toMatchObject({ meets_target_rate: true, recovery_untried: false });
    });

    it("is not stable above the target rate, which needs its recovery tried and passed, or on a build with a deadlock risk its output held", () => {
        const recovers = { survives: true, broken_by: [], recovered_after_window_cycles: 3 };
        expect(ranked({ disturbance_trial: recovers, items_per_second: 81.7 }).stable_above_target).toBe(true);
        expect(ranked({ disturbance_trial_not_tried: NOT_TRIED, items_per_second: 81.7 }).stable_above_target).toBeUndefined();
        expect(ranked({ disturbance_trial: { ...recovers, survives: false, broken_by: ["coal stops arriving"] }, items_per_second: 81.7 }).stable_above_target).toBeUndefined();
        expect(ranked({ holds: false, items_per_second: 81.7 }).stable_above_target).toBeUndefined();
        expect(ranked({ disturbance_trial_not_tried: NOT_TRIED, items_per_second: 81.7 }, true).stable_above_target).toBe(true);
    });
});

// an iron gear wheel build at 9.97 a second: the 2,888-tick clock of a 2,888.666-tick window cycle runs 0.02% fast, and held and recovered in the game
describe("a clock rounded down to whole ticks", () => {
    const rounded = (id: string, ranking: Partial<ClockRanking> = {}) => clock(id, { runs_fast: 0.0002, ...ranking });

    it("ranks below a clock that meets the target rate exactly, whatever their wake-ups", () => {
        expect(selectedOf([rounded("rounded", { wake_ups_per_minute: 1 }), clock("exact", { wake_ups_per_minute: 900 })])).toBe("exact");
    });

    it("ranks above a clock whose recovery could not be tried and one that does not meet the target rate", () => {
        expect(selectedOf([clock("untried", { recovery_untried: true, wake_ups_per_minute: 1 }), rounded("rounded", { wake_ups_per_minute: 900 })])).toBe("rounded");
        expect(selectedOf([clock("no-recovery", { meets_target_rate: false, wake_ups_per_minute: 0 }), rounded("rounded", { wake_ups_per_minute: 900 })])).toBe("rounded");
    });

    it("leaves the searches to run for a clock of exactly the target rate", () => {
        expect(nothingQualifies([{ signature: "one", alternatives: [rounded("rounded")] }], it => it)).toBe(true);
    });

    const config = { setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 9.97 } } as Config;
    const ranked = (items_per_second: number, rounded_clock: Partial<RoundedClock> | undefined) => {
        const assessment: ClockAssessment = { holds: true, items_per_second, wake_ups_per_minute: 13.4, start_dependence: null,
            disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 2 } };
        return rankingFrom({ assessment, verdict: clockVerdictOf(assessment), ranking_window_count: 4,
            ...(rounded_clock && { rounded: { window_cycle_ticks: 2888, runs_fast: items_per_second / 9.97 - 1, within_machines: true, tried_on_its_window_cycle: true, ...rounded_clock } }),
        }, config);
    };
    const fast = 480 * 60 / 2888;

    it("meets the target rate at most 0.1% fast, within the machines, tried on its own period, and says how fast", () => {
        expect(ranked(fast, {})).toMatchObject({ meets_target_rate: true, runs_fast: expect.closeTo(0.00023, 5) });
        expect(ranked(9.97 * 1.000999, {})).toMatchObject({ meets_target_rate: true });
    });

    it("does not meet it more than 0.1% fast, beyond the machines, untried on its own period, or as an exact clock off the rate", () => {
        expect(ranked(9.97 * 1.0011, {})).toMatchObject({ meets_target_rate: false });
        expect(ranked(fast, { within_machines: false })).toMatchObject({ meets_target_rate: false });
        expect(ranked(fast, { tried_on_its_window_cycle: false })).toMatchObject({ meets_target_rate: false });
        expect(ranked(fast, undefined)).toMatchObject({ meets_target_rate: false });
        expect(ranked(fast, undefined).runs_fast).toBeUndefined();
        expect(ranked(9.97, undefined)).toMatchObject({ meets_target_rate: true });
        expect(ranked(9.97, undefined).runs_fast).toBeUndefined();
    });

    it("is stable above the target rate only as a clock of its exact period, never rounded", () => {
        expect(ranked(9.97 * 1.02, undefined)).toMatchObject({ meets_target_rate: false, stable_above_target: true });
        expect(ranked(9.97 * 1.0011, {}).stable_above_target).toBeUndefined();
        expect(ranked(9.97, undefined).stable_above_target).toBeUndefined();
        expect(ranked(9.97 * 0.98, undefined).stable_above_target).toBeUndefined();
    });

    it("runs on its windows rounded as its blueprint counts them", () => {
        expect(windowsRoundedTo({ "inserter:1": [{ start: 0, end: 30 }, { start: 2870, end: 2888 }, { start: 2888, end: 2888 }] }, 2888))
            .toEqual({ "inserter:1": [{ start: 0, end: 30 }, { start: 2870, end: 2887 }] });
    });
});

describe("nothingQualifies", () => {
    const needed = (clocks: (Ranked | null)[]): boolean =>
        nothingQualifies(clocks.map(it => it && { signature: it.id, alternatives: [it] }), it => it);

    it("is not, once a clock made without a search meets the target rate", () => {
        expect(needed([clock("unstable", { meets_target_rate: false }), null, clock("stable", { wake_ups_per_minute: 900 })])).toBe(false);
    });

    it("is, when no clock made without a search meets the target rate", () => {
        expect(needed([clock("unstable", { meets_target_rate: false }), clock("no-recovery", { meets_target_rate: false })])).toBe(true);
    });

    it("is, when every clock made without a search failed", () => {
        expect(needed([null, null])).toBe(true);
    });

    // the subtick clock of a window cycle of part ticks and the same clock rounded come from one run
    it("looks at every clock of a run", () => {
        const subtick = clock("subtick");
        const rounded = clock("rounded", { meets_target_rate: false, rate_off_target: 0.2 });
        expect(nothingQualifies([{ signature: "one", alternatives: [rounded, subtick] }], it => it)).toBe(false);
    });

    it("counts the clock made with shared windows as on offer: no search is needed where it can be selected as stable", () => {
        const separate = clock("separate", { meets_target_rate: false });
        expect(nothingQualifies([{ signature: "one", alternatives: [separate] }], it => it)).toBe(true);
        expect(nothingQualifies([{ signature: "one", alternatives: [separate], also: [{ signature: "one-shared", alternatives: [clock("shared")] }] }], it => it)).toBe(false);
    });
});

describe("searchesToRun", () => {
    const SEARCHES = [{ id: "derived" }, { id: "uneven-output" }, { id: "shifted-swings" }, { id: "full-hand" }];
    const toRun = (clocks: Ranked[], window_cycle_ticks: number) =>
        searchesToRun(clocks.map(it => ({ signature: it.id, alternatives: [it] })), it => it, SEARCHES, window_cycle_ticks).map(it => it.id);

    it("runs every search where no clock made without one can be selected as stable", () => {
        expect(toRun([clock("unstable", { meets_target_rate: false })], 5000)).toEqual(["derived", "uneven-output", "shifted-swings", "full-hand"]);
    });

    it("runs the two that can improve on a stable clock with wake-ups on a period of at most 480 ticks, and Pitch Pickups on any period", () => {
        expect(toRun([clock("stable", { wake_ups_per_minute: 197.5 })], 144)).toEqual(["derived", "shifted-swings", "full-hand"]);
        expect(toRun([clock("stable", { wake_ups_per_minute: 197.5 })], 480)).toEqual(["derived", "shifted-swings", "full-hand"]);
        expect(toRun([clock("stable", { wake_ups_per_minute: 197.5 })], 481)).toEqual(["full-hand"]);
        // a window cycle whose wake-ups the long run cannot count: no clock can show fewer, so Pitch Pickups does not run either
        expect(searchesToRun([{ signature: "stable", alternatives: [clock("stable", { wake_ups_per_minute: 197.5 })] }], it => it,
            [{ id: "derived" }, { id: "full-hand", wake_ups_uncounted: true as const }], 120_000).map(it => it.id)).toEqual([]);
    });

    it("runs none past a stable clock of no wake-ups", () => {
        expect(toRun([clock("stable", { wake_ups_per_minute: 0 })], 144)).toEqual([]);
        expect(toRun([clock("stable", { wake_ups_per_minute: 0.0004 })], 144)).toEqual([]);
    });

    it("judges the clock the selection ends on so far, not another stable one", () => {
        expect(toRun([clock("more", { wake_ups_per_minute: 30 }), clock("none", { wake_ups_per_minute: 0 })], 144)).toEqual([]);
    });
});

describe("noSearchCanBeat", () => {
    it("holds for a cost of no wakeups, also one that rounds to none at a thousandth", () => {
        expect(noSearchCanBeat({ wake_ups_per_minute: 0 })).toBe(true);
        expect(noSearchCanBeat({ wake_ups_per_minute: 0.0004 })).toBe(true);
    });

    it("does not hold for any cost a thousandth or more, nor for a cost not counted", () => {
        expect(noSearchCanBeat({ wake_ups_per_minute: 0.001 })).toBe(false);
        expect(noSearchCanBeat({ wake_ups_per_minute: 197.5 })).toBe(false);
        expect(noSearchCanBeat({ wake_ups_per_minute: null })).toBe(false);
    });

    // the rule reads wakeups alone: the windows and the window cycles to get back from a loss of the selected clock do not enter
    it("is the condition that ends the searches, whatever the other keys of the selected clock", () => {
        const SEARCHES = [{ id: "derived" }, { id: "shifted-swings" }];
        const toRun = (selected: Ranked) => searchesToRun([{ signature: selected.id, alternatives: [selected] }], it => it, SEARCHES, 144).map(it => it.id);
        expect(toRun(clock("none", { wake_ups_per_minute: 0, window_count: 40 }))).toEqual([]);
        expect(toRun(clock("some", { wake_ups_per_minute: 0.001, window_count: 1 }))).toEqual(["derived", "shifted-swings"]);
    });
});

// A clock with no enable windows (every inserter and drill enabled all the time) makes what the build makes unclocked:
// where no clock meets the target rate and none is stable above it, it comes after every clock with enable windows.
describe("a clock with no enable windows", () => {
    const noWindows = (id: string, ranking: Partial<ClockRanking>) => clock(id, { no_enable_windows: true, ...ranking });
    const off_target = { meets_target_rate: false, holds_expected_output: false, wake_ups_per_minute: null };

    it("comes after a clock with enable windows where neither meets the target rate nor is stable above it, however near it is", () => {
        const nearer = noWindows("no-windows", { ...off_target, rate_off_target: 1.66 });
        const windowed = clock("windows", { ...off_target, rate_off_target: -21.92 });
        expect(selectedOf([nearer, windowed])).toBe("windows");
        expect(selectedOf([windowed, nearer])).toBe("windows");
        const { alternatives, order } = combineClockAlternativeRuns([{ signature: "one", alternatives: [nearer, windowed] }], it => it);
        expect(order.map(at => alternatives[at].id)).toEqual(["windows", "no-windows"]);
    });

    it("is marked in its ranking only when it has no enable windows", () => {
        const ranking = (no_enable_windows: boolean) => rankingFrom({ verdict: "unstable",
            assessment: { items_per_second: 11.66, wake_ups_per_minute: null, holds: false, disturbance_trial: null },
            ranking_window_count: 0 }, ten_a_second, no_enable_windows);
        expect(ranking(true).no_enable_windows).toBe(true);
        expect(Object.keys(ranking(false))).not.toContain("no_enable_windows");
    });

    // control: the rule acts only where no clock meets the target rate and none is stable above it
    it("that meets the target rate is ranked by its wake-ups, as any clock that meets it", () => {
        const fewer = noWindows("no-windows", { wake_ups_per_minute: 10 });
        const more = clock("windows", { wake_ups_per_minute: 20 });
        expect(selectedOf([more, fewer])).toBe("no-windows");
        expect(selectedOf([fewer, more])).toBe("no-windows");
        expect(selectedOf([noWindows("no-windows", { wake_ups_per_minute: 30 }), more])).toBe("windows");
    });

    // control: a ranking kept before the field was carried reads as a clock with enable windows
    it("is not read into a stored ranking without the field, which keeps today's order", () => {
        const stored = (id: string, rate_off_target: number) => clock(id, { ...off_target, rate_off_target });
        expect(selectedOf([stored("far", -21.92), stored("near", 1.66)])).toBe("near");
        const ranking = rankingFrom({ verdict: "stable", ranking_window_count: 4,
            assessment: { items_per_second: 10, wake_ups_per_minute: 30, holds: true, disturbance_trial: {} } });
        expect("no_enable_windows" in ranking).toBe(false);
    });

    // control: a stable clock over the target keeps its place, nearest first, with or without enable windows
    it("that is stable above the target comes before a stable clock with enable windows further over it", () => {
        const stable_over = { meets_target_rate: false, stable_above_target: true, holds_expected_output: true };
        const nearer = noWindows("no-windows", { ...stable_over, rate_off_target: 1.66 });
        const further = clock("windows", { ...stable_over, rate_off_target: 5 });
        expect(selectedOf([further, nearer])).toBe("no-windows");
        expect(selectedOf([nearer, further])).toBe("no-windows");
        // the clock with windows further over is not selected only because the other has none, whichever is taken as selected
        expect(nearerWithoutWindows([nearer, further], 0)).toBe(false);
        expect(nearerWithoutWindows([nearer, further], 1)).toBe(false);
    });

    it("is told nearer than the selected clock with enable windows only where it would come first without the rule", () => {
        const pick = clock("windows", { ...off_target, rate_off_target: -2 });
        expect(nearerWithoutWindows([noWindows("nearer", { ...off_target, rate_off_target: 1 }), pick], 1)).toBe(true);
        expect(nearerWithoutWindows([noWindows("further", { ...off_target, rate_off_target: 3 }), pick], 1)).toBe(false);
        // at the same distance: the one that holds its output comes first, then of equals the first listed
        expect(nearerWithoutWindows([noWindows("holds", { ...off_target, rate_off_target: 2, holds_expected_output: true }), pick], 1)).toBe(true);
        expect(nearerWithoutWindows([noWindows("equal", { ...off_target, rate_off_target: 2 }), pick], 1)).toBe(true);
        expect(nearerWithoutWindows([pick, noWindows("equal", { ...off_target, rate_off_target: 2 })], 0)).toBe(false);
        // a clock with windows nearer, and a selected clock with no windows, are not the case
        expect(nearerWithoutWindows([clock("other", { ...off_target, rate_off_target: 1 }), pick], 1)).toBe(false);
        expect(nearerWithoutWindows([noWindows("selected", { ...off_target, rate_off_target: 3 }), noWindows("nearer", { ...off_target, rate_off_target: 1 })], 0)).toBe(false);
        // where a clock meets the target rate, the rule does not act
        expect(nearerWithoutWindows([noWindows("nearer", { ...off_target, rate_off_target: 1 }), clock("meets")], 1)).toBe(false);
    });
});
