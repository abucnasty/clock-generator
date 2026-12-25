import { rateDecimal } from "../../../config/setpoint-rate";
import type { Config } from "../../../config";
import type { ClockAlternative } from "../../alternatives/alternatives-types";
import type { ClockAssessment } from "../../assessment";
import type { CheckedLaneRow, CheckedLaneState, LaneNotCheckedReason } from "../../shared-lanes/checked-lanes-types";
import { qualifiesAtOutputWait, type OutputSwingPass } from "../../generate/output-swing-pass";

/**
 * What the selection compares between two alternatives, in this order (see `combineClockAlternativeRuns`), worked out
 * from a clock's assessment and the build's deadlock risks by `rankingOf`.
 */
export interface ClockRanking {
    /**
     * Goal 1: the clock is stable and runs the build at the target rate. A clock whose window cycle is rounded down to whole
     * ticks meets it when it runs at most 0.1% fast and within what the machines can make, tried on its own window cycle
     * (`runs_fast`; GOALS.md, goal 1).
     * On a build with a deadlock risk a clock that holds its expected output at the target rate meets it, whether it
     * gets back from every backpressure loss or not: the trials do not see the deadlock, so what they say of the
     * clocks of such a build does not decide which is selected (GOALS.md, "Two inserters that bring the same item").
     */
    meets_target_rate: boolean;
    /**
     * The clock meets the target rate and its backpressure losses could not be tried on it (the assessment's
     * `disturbance_trial_not_tried` says why): whether it gets back is not known. It ranks below every clock that meets
     * the target rate and was tried, and above every clock that does not meet it, those tried and not getting back
     * included. False on a build with a deadlock risk, where the trials do not decide. The engine always sets it; a
     * ranking kept from before it (a stored result) lacks it, which reads as false.
     */
    recovery_untried?: boolean;
    /**
     * Set when the clock meets the target rate as a clock rounded down to whole ticks: how much faster than the target
     * it runs, as a share (0.0002 for 0.02%), at most `ROUNDED_CLOCK_MAX_FAST`. It ranks below every clock that meets
     * the target rate exactly and was tried, and above every other.
     */
    runs_fast?: number;
    /**
 * Set when the clock does not meet the target rate and is stable above it: it holds its expected output, gets back
 * from every backpressure loss (on a build with a deadlock risk: holds it) and runs over the target, at its exact
 * window cycle. Where no clock meets the target rate, these come first, the nearest to it first: a stable clock over the
 * target is selected before an unstable one nearer to it, and never one under it (Thaeln's
 * cell 07: a stable clock 2.3% over before an unstable one 0.2% under).
 */
    stable_above_target?: boolean;
    /**
     * Items per second the clock is above the target rate; negative when it is short of it. Where no clock meets
     * the target rate and none is stable above it, the one nearest to it is selected.
     */
    rate_off_target: number;
    /**
     * The clock holds its expected output from the start the generator gives it: its verdict is not "unstable". Where
     * no clock meets the target rate and two are equally near it, the one that holds comes first: a clock that only
     * fails to get back from a loss is nearer to goal 1 than one that drifts from a clean start (GOALS.md, "Wake-ups").
     */
    holds_expected_output: boolean;
    /** Null when they were not counted, which ranks after any count */
    wake_ups_per_minute: number | null;
    /**
 * The signals a minute the clock's window deciders send (`ClockAssessment.signals_per_minute`, the figure the list of
 * clocks shows for one copy). Of clocks equal on wake-ups the one with fewer comes first (abucnasty:
 * "if wakeups per minute are tied, then the one with less signals per minute should win"). Null where they were not
 * counted, and absent from a ranking kept from before it; either ranks after any count.
 */
    signals_per_minute?: number | null;
    /**
 * The most window cycles the clock took to be back at its expected output over its backpressure loss trials
 * (`DisturbanceTrialVerdict.recovered_after_window_cycles`); null where it was not tried or does not get back, and absent
 * from a ranking kept from. Kept for display and for comparing rankings without elapsed recovery.
 */
    recovery_window_cycles?: number | null;
    /** Elapsed ticks to recover, null where there is no usable recovery result. Older rankings lack this field. */
    recovery_ticks?: number | null;
    /** The window cycle of the clock that was judged. Older rankings lack this field. */
    window_cycle_ticks?: number;
    window_count: number;
    /**
     * Set when the clock has no enable windows: its controls switch nothing (`switchesNothing`), so every inserter and drill
     * stays enabled, as in the unclocked run. Where no clock meets the target rate and none is stable above it, it comes after
     * every clock with enable windows (`windowsFirstKey`). Absent from a clock with windows, and from a ranking kept from
     * before it, which reads as false.
     */
    no_enable_windows?: true;
}

/** Items per second an alternative may be off the target rate by and still meet it (over all copies) */
export const TARGET_RATE_TOLERANCE = 1e-6;

/**
 * The share of the target rate a clock rounded down to whole ticks may run above it and still meet goal 1 (decided
 * an iron gear wheel build at 9.97 a second: its 2,888-tick clock of a 2,888.666-tick window cycle runs 0.02% fast, and held and recovered in
 * the game)
 */
export const ROUNDED_CLOCK_MAX_FAST = 0.001;

/** A clock of a window cycle that is not a whole number of ticks, exported rounded down to whole ticks */
export interface RoundedClock {
    /** The ticks its blueprint counts: the window cycle rounded down */
    window_cycle_ticks: number;
    /** How much faster than the target it runs, as a share: 0.0002 for 0.02% */
    runs_fast: number;
    /** Its rate is at most what the machines that make the target item can make together */
    within_machines: boolean;
    /**
     * Its verdict is of its own window cycle: the clock-only check and the loss trials ran on the clock of whole ticks. Only
     * a clock that can meet goal 1 (`ROUNDED_CLOCK_MAX_FAST`, `within_machines`) is tried so; another keeps the verdict
     * of the exact window cycle, which its rate keeps from meeting the target.
     */
    tried_on_its_window_cycle: boolean;
}

/** Whether a rounded clock's rate is one that meets the target: at most `ROUNDED_CLOCK_MAX_FAST` fast, within the machines */
export function roundedRateAllowed(rounded: Pick<RoundedClock, "runs_fast" | "within_machines">): boolean {
    return rounded.within_machines && rounded.runs_fast > 0 && rounded.runs_fast <= ROUNDED_CLOCK_MAX_FAST + 1e-12;
}

type Judged = Omit<ClockAlternative, "ranking">;

/** Keep the small projection used on every ranking independent of optional trial tracing. */
export function rateFactsOf(clock: Judged, config: Config) {
    const target = rateDecimal(config.setpoint.items_per_second);
    return {
        target, rate_off_target: clock.assessment.items_per_second - target,
        verdict: clock.verdict, deadlock: clock.deadlock_risks.length > 0,
        recovery_untried: recoveryUntried(clock.assessment),
        rounded: clock.rounded && { ...clock.rounded },
    };
}

export function eligibilityOf(facts: ReturnType<typeof rateFactsOf>): Pick<ClockRanking,
    "meets_target_rate" | "recovery_untried" | "runs_fast" | "stable_above_target" | "rate_off_target" | "holds_expected_output"> {
    const { target, rate_off_target, verdict, deadlock, recovery_untried, rounded } = facts;
    const counts_as_holding = deadlock ? verdict !== "unstable" : verdict === "stable";
    const exact = Math.abs(rate_off_target) <= TARGET_RATE_TOLERANCE;
    const runs_fast = !exact && rounded?.tried_on_its_window_cycle === true && rate_off_target > 0
        && roundedRateAllowed({ runs_fast: rate_off_target / target, within_machines: rounded.within_machines })
        ? rate_off_target / target : undefined;
    const meets_target_rate = counts_as_holding && (exact || runs_fast !== undefined);
    const stable_above_target = !meets_target_rate && counts_as_holding && rate_off_target > TARGET_RATE_TOLERANCE
        && rounded === undefined && (deadlock || !recovery_untried);
    return {
        meets_target_rate,
        recovery_untried: meets_target_rate && !deadlock && recovery_untried,
        ...(meets_target_rate && runs_fast !== undefined && { runs_fast }),
        ...(stable_above_target && { stable_above_target }),
        rate_off_target,
        holds_expected_output: verdict !== "unstable",
    };
}

/**
 * How a clock ranks, from its assessment and verdict, and the deadlock risks of its build. `no_enable_windows`: the clock's
 * controls switch nothing (`switchesNothing`), which the caller reads from its result.
 */
export function rankingOf(clock: Omit<ClockAlternative, "ranking">, config: Config, no_enable_windows: boolean): ClockRanking {
    const loss = clock.assessment.disturbance_trial;
    return {
        ...eligibilityOf(rateFactsOf(clock, config)),
        wake_ups_per_minute: clock.assessment.wake_ups_per_minute,
        signals_per_minute: clock.assessment.signals_per_minute ?? null,
        recovery_window_cycles: loss?.recovered_after_window_cycles ?? null,
        recovery_ticks: loss?.recovered_after_window_cycles != null ? loss.recovered_after_ticks : null,
        window_cycle_ticks: clock.rounded?.tried_on_its_window_cycle === true
            ? clock.rounded.window_cycle_ticks : clock.result.simulation_duration.ticks,
        window_count: clock.ranking_window_count,
        ...(no_enable_windows && { no_enable_windows }),
    };
}

/** The clock holds its expected output and its backpressure losses could not be tried on it */
export function recoveryUntried(assessment: Pick<ClockAssessment, "holds" | "disturbance_trial" | "disturbance_trial_not_tried">): boolean {
    return assessment.holds && assessment.disturbance_trial === null && assessment.disturbance_trial_not_tried !== undefined;
}

/**
 * A clock the selection can end on as stable: it meets goal 1 at exactly the target rate, and its recovery was tried. Such a clock comes before every clock that is not (see
 * `combineClockAlternativeRuns`), so once one is on offer the selected clock is one of them, whatever else is made. A
 * clock rounded down that meets goal 1 is not one: the searches still look for an exact one.
 */
export function selectableAsStable(ranking: ClockRanking): boolean {
    return ranking.meets_target_rate && !ranking.recovery_untried && ranking.runs_fast === undefined;
}

type FindLane = { belt_id: number; lane: number };
export type FindTopology = { modelled: FindLane[]; shared: FindLane[]; copies_trials_enabled: boolean } | "unknown";
type FindCandidate = Pick<ClockAlternative, "id" | "ranking" | "verdict" | "assessment" | "checked_lanes" | "judged_output_wait">;

export type FindFailedClause = "enable_windows" | "target_rate" | "shared_lane_losses" | "stability"
    | "one_copy_recovery" | "output_wait" | "topology_unknown" | "checked_lane_missing" | "copies_recovery"
    | `checked_lane:${CheckedLaneState["kind"] | LaneNotCheckedReason["code"]}`;

function failedFindLaneRow(rows: CheckedLaneRow[]): FindFailedClause | undefined {
    // Every row needs a pass, including build facts that prevent a lane from being checked.
    const state = rows.find(row => row.state.kind !== "holds" && row.state.kind !== "rate_fits")?.state;
    if (state !== undefined) return `checked_lane:${"reason" in state ? state.reason.code : state.kind}`;
}

/** The first Find check this candidate fails on its judged configuration, or undefined when it qualifies for Find. */
export function findFailedClause(
    clock: FindCandidate,
    topology_of: FindTopology | (() => FindTopology),
    pass?: Pick<OutputSwingPass, "wait">,
): FindFailedClause | undefined {
    const { ranking, assessment } = clock;
    if (ranking.no_enable_windows) return "enable_windows";
    if (!ranking.meets_target_rate || ranking.runs_fast !== undefined) return "target_rate";
    if ((assessment.shared_lane_losses?.length ?? 0) > 0) return "shared_lane_losses";
    if (!assessment.holds || clock.verdict === "unstable") return "stability";
    const recovery = assessment.disturbance_trial;
    if (clock.verdict !== "stable" || recovery?.survives !== true
        || recovery.not_tried !== undefined || assessment.disturbance_trial_not_tried !== undefined) return "one_copy_recovery";
    if (pass !== undefined && !qualifiesAtOutputWait(clock, pass.wait)) return "output_wait";
    const topology = typeof topology_of === "function" ? topology_of() : topology_of;
    if (topology === "unknown") return "topology_unknown";
    const rows = clock.checked_lanes?.rows ?? [];
    const lane_failure = failedFindLaneRow(rows);
    if (lane_failure !== undefined) return lane_failure;
    if (!topology.shared.every(lane => rows.some(row => row.belt_id === lane.belt_id && row.lane === lane.lane))) {
        return "checked_lane_missing";
    }
    if (topology.modelled.length === 0) return;

    const copies = recovery.on_copies;
    if (!topology.copies_trials_enabled
        || copies?.survives !== true || copies.not_tried !== undefined || (copies.copies_not_judged?.length ?? 0) > 0
        || !topology.modelled.every(lane => copies.lanes.includes(`${lane.belt_id}/${lane.lane}`))) {
        return "copies_recovery";
    }
}

export interface FindQualification {
    qualifies: boolean;
    failed_clause?: FindFailedClause;
    labels: string[];
    /** Only the losses are left to try: it qualifies once it recovers, on the copies on each of these lanes too */
    if_it_recovers?: { lanes: string[] };
}

/** The clock as the search counts on it before its losses are tried: every other clause of Find passes */
export function expectedToQualify(qualification: FindQualification | undefined): boolean {
    return qualification?.qualifies === true || qualification?.if_it_recovers !== undefined;
}

export function findQualification(clock: FindCandidate, topology: FindTopology | (() => FindTopology), pass?: OutputSwingPass): FindQualification {
    const failed_clause = findFailedClause(clock, topology, pass);
    const labels = (clock.checked_lanes?.rows ?? []).flatMap(row =>
        (row.state.kind === "holds" || row.state.kind === "rate_fits") && row.copy_spacing_assumed !== undefined ? ["copy spacing assumed"] : []);
    if (clock.assessment.disturbance_trial?.on_copies?.copy_membership_assumed) labels.push("copy membership assumed");
    const lanes = clock.assessment.recovery_not_checked === true ? lanesLeftToTry(clock, topology, pass) : undefined;
    return { ...(lanes !== undefined && { if_it_recovers: { lanes } }), qualifies: failed_clause === undefined, ...(failed_clause !== undefined && { failed_clause }), labels: [...new Set(labels)] };
}

/** The lanes the copies share that the losses of a clock are still to be tried on, or undefined where another clause fails */
function lanesLeftToTry(clock: FindCandidate, topology_of: FindTopology | (() => FindTopology), pass?: OutputSwingPass): string[] | undefined {
    const topology = typeof topology_of === "function" ? topology_of() : topology_of;
    if (topology === "unknown") return undefined;
    const lanes = topology.modelled.map(lane => `${lane.belt_id}/${lane.lane}`);
    const recovered = { survives: true, on_copies: { survives: true, lanes } } as NonNullable<FindCandidate["assessment"]["disturbance_trial"]>;
    return findFailedClause({ ...clock, assessment: { ...clock.assessment, disturbance_trial: recovered } }, topology, pass) === undefined ? lanes : undefined;
}
