import { rateDecimal } from "../config/setpoint-rate";
import { Config } from "../config";
import { compareBy } from "../common/compare-by";
import { ClockAlternative, ClockAlternativeRun } from "./alternatives";
import type { ClockAssessment } from "./trial";
import { SerializableClockWindows } from "./clock";
import { BlueprintGenerationResult } from "./plan/unclocked-run";
import { outputSwingRanking, qualifiesAtOutputWait, type OutputSwingPass } from "./output-swing-pass";
import type { CheckedLaneRow, CheckedLaneState, LaneNotCheckedReason } from "./checked-lanes";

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

/**
 * How a clock ranks, from its assessment and verdict, and the deadlock risks of its build. `no_enable_windows`: the clock's
 * controls switch nothing (`switchesNothing`), which the caller reads from its result.
 */
export function rankingOf(clock: Omit<ClockAlternative, "ranking">, config: Config, no_enable_windows: boolean): ClockRanking {
    const target = rateDecimal(config.setpoint.items_per_second);
    const rate_off_target = clock.assessment.items_per_second - target;
    // on a build with a deadlock risk the recovery verdict does not decide: see `meets_target_rate`
    const counts_as_holding = clock.deadlock_risks.length > 0 ? clock.verdict !== "unstable" : clock.verdict === "stable";
    const exact = Math.abs(rate_off_target) <= TARGET_RATE_TOLERANCE;
    // a rounded clock is judged by the rate it runs at on its own window cycle, which it was tried on
    const runs_fast = !exact && clock.rounded?.tried_on_its_window_cycle === true && rate_off_target > 0
        && roundedRateAllowed({ runs_fast: rate_off_target / target, within_machines: clock.rounded.within_machines })
        ? rate_off_target / target : undefined;
    const meets_target_rate = counts_as_holding && (exact || runs_fast !== undefined);
    // a clock rounded down that runs further over than a rounded clock may keeps the verdict of the exact window cycle, which
    // is not of the clock it is; a clock whose recovery could not be tried is not known to be stable
    const stable_above_target = !meets_target_rate && counts_as_holding && rate_off_target > TARGET_RATE_TOLERANCE
        && clock.rounded === undefined && (clock.deadlock_risks.length > 0 || !recoveryUntried(clock.assessment));
    const loss = clock.assessment.disturbance_trial;
    return {
        meets_target_rate,
        recovery_untried: meets_target_rate && clock.deadlock_risks.length === 0 && recoveryUntried(clock.assessment),
        ...(meets_target_rate && runs_fast !== undefined && { runs_fast }),
        ...(stable_above_target && { stable_above_target }),
        rate_off_target,
        holds_expected_output: clock.verdict !== "unstable",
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

export type FindFailedClause = "eligible_maker" | "enable_windows" | "target_rate" | "shared_lane_losses" | "stability"
    | "one_copy_recovery" | "output_wait" | "topology_unknown" | "checked_lane_missing" | "copies_recovery"
    | `checked_lane:${CheckedLaneState["kind"] | LaneNotCheckedReason["code"]}`;

function failedFindLaneRow(rows: CheckedLaneRow[]): FindFailedClause | undefined {
    // Every row needs a pass, including build facts that prevent a lane from being checked.
    const state = rows.find(row => row.state.kind !== "holds" && row.state.kind !== "rate_fits")?.state;
    if (state !== undefined) return `checked_lane:${"reason" in state ? state.reason.code : state.kind}`;
}

type FindListingClock = Pick<ClockAlternative, "ranking" | "qualification" | "judged_output_wait" | "verdict">;

/** Apply the same alias and verified window rules at every arrival, including shared runs. */
export function listedForFind<T extends FindListingClock>(runs: (ClockAlternativeRun<T> | null)[], pass?: OutputSwingPass) {
    return combineClockAlternativeRuns(runs, clock => outputSwingRanking(clock, pass), true,
        pass === undefined ? undefined : clock => qualifiesAtOutputWait(clock, pass.wait));
}

/** Only the fields needed to decide whether the worker should try the smaller study. */
export function findContextOf(runs: (ClockAlternativeRun<FindListingClock> | null)[], index: number) {
    const project = ({ ranking, qualification, judged_output_wait, verdict }: FindListingClock) =>
        ({ ranking, qualification, judged_output_wait, verdict });
    const compact = (run: ClockAlternativeRun<FindListingClock>): ClockAlternativeRun<FindListingClock> => ({
        signature: run.signature, alternatives: run.alternatives.map(project), also: run.also?.map(compact),
        merged_windows: run.merged_windows && Object.fromEntries(Object.entries(run.merged_windows).map(([i, clock]) => [i, project(clock)])),
    });
    return { index, runs: runs.map(run => run && compact(run)) };
}

export function derivedQualifies(context: ReturnType<typeof findContextOf> | undefined, run: ClockAlternativeRun | null, pass?: OutputSwingPass) {
    const runs = context?.runs.slice() ?? [];
    runs[context?.index ?? 0] = run;
    return recommendationOf(listedForFind(runs, pass)) !== null;
}

/** The first Find check this candidate fails on its judged configuration, or undefined when it qualifies for Find. */
export function findFailedClause(
    clock: FindCandidate,
    topology_of: FindTopology | (() => FindTopology),
    pass?: Pick<OutputSwingPass, "wait">,
): FindFailedClause | undefined {
    const { ranking, assessment } = clock;
    if (!canRecommendClock(clock.id)) return "eligible_maker";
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
}

export function findQualification(clock: FindCandidate, topology: FindTopology | (() => FindTopology), pass?: OutputSwingPass): FindQualification {
    const failed_clause = findFailedClause(clock, topology, pass);
    const labels = (clock.checked_lanes?.rows ?? []).flatMap(row =>
        (row.state.kind === "holds" || row.state.kind === "rate_fits") && row.copy_spacing_assumed !== undefined ? ["copy spacing assumed"] : []);
    if (clock.assessment.disturbance_trial?.on_copies?.copy_membership_assumed) labels.push("copy membership assumed");
    return { qualifies: failed_clause === undefined, ...(failed_clause !== undefined && { failed_clause }), labels: [...new Set(labels)] };
}

export function recommendationOf<T>({ alternatives, order }: { alternatives: T[]; order: number[] }): number | null {
    return order.find(index => (alternatives[index] as { qualification?: FindQualification }).qualification?.qualifies) ?? null;
}

/** Check the listed exports, including shared windows and verified replacements. */
export function nothingQualifies<T>(runs: (ClockAlternativeRun<T> | null)[], rankingOf: (alternative: T) => ClockRanking): boolean {
    return recommendationOf(combineClockAlternativeRuns(runs, rankingOf, true)) === null;
}

/** Only the counted legacy winner can set the cut, and only if its export qualifies. */
export function confirmationIncumbent<T extends { id: string; label: string; qualification?: FindQualification }>(
    runs: (ClockAlternativeRun<T> | null)[], rankingOf: (alternative: T) => ClockRanking,
): StableClockOnOffer | undefined {
    const listed = combineClockAlternativeRuns(runs, rankingOf, true);
    return listed.alternatives[listed.selected_index]?.qualification?.qualifies ? stableClockOnOffer(runs, rankingOf) : undefined;
}

/**
 * What the selection minimises among clocks of the same rank: wake-ups a minute (goal 2). Null where they were not
 * counted. The one place the selection and the targeted searches read a clock's cost from.
 */
export function clockCost(ranking: Pick<ClockRanking, "wake_ups_per_minute">): number | null {
    return ranking.wake_ups_per_minute;
}

/** A cost as the selection compares it: to a thousandth, less than that being the rounding of a division */
export function costKey(ranking: Pick<ClockRanking, "wake_ups_per_minute">): number {
    const cost = clockCost(ranking);
    return cost === null ? Infinity : Math.round(cost * 1000);
}

/**
 * Signals a minute as the selection compares them, after the wake-ups: to a thousandth, as `costKey` compares those and for
 * the same reason. Not counted (null), or absent from a ranking kept from before the key, ranks after any count.
 */
export function signalsKey(ranking: Pick<ClockRanking, "signals_per_minute">): number {
    const signals = ranking.signals_per_minute;
    return signals === null || signals === undefined ? Infinity : Math.round(signals * 1000);
}

/**
 * The rule behind the skip of the searches at 0 wakeups: no search can have fewer wakeups than a selected clock of 0.
 * After the tier, the selection compares wakeups a minute (to a thousandth, as `costKey` compares), signals a minute,
 * elapsed recovery, the saved recovery fallback, window cycle length and window count. A search can at best tie a clock
 * of 0 wakeups on the first of those keys. It could still win on signals, recovery, window cycle length or window count. Lifting
 * the skip on all 86 record jobs found no such clock, before the signals were a key (0 new; 1 duplicate of the selected
 * clock), but that is a measure, not part of the rule. The rule is not a cost skip; it holds only while the ranking puts
 * wakeups first among these keys. A cost not counted (null) is not 0.
 */
export function noSearchCanBeat(ranking: Pick<ClockRanking, "wake_ups_per_minute">): boolean {
    return costKey(ranking) <= 0;
}

/**
 * The searches run where a clock made without one can already be selected as stable, in the order listed: the two that
 * found a clock with fewer wake-ups on a sample (measured on every sample as built and with backed-up belts, the four
 * searches run on every one: observed windows on 8 of 106 jobs, shifted swings on 3; uneven output swings and full-hand
 * output on none, while costing 61% of the searches' builds). The others run only where no clock made without a search
 * can be selected as stable, or where the config asks for every search (`overrides.search_for_fewer_wake_ups`).
 */
export const SEARCHES_THAT_CAN_IMPROVE: readonly string[] = ["derived", "shifted-swings"];

/**
 * The longest window cycle of the primary clock on which those searches still run past a stable clock: every improvement
 * measured was on a window cycle of at most 432 ticks, and a search's builds grow with the window cycle (the window cycles of 672 to 1,728
 * ticks held most of their cost), as the 2,400-tick limit of observed windows also bounds it
 */
export const IMPROVING_SEARCH_MAX_WINDOW_CYCLE_TICKS = 480;

/**
 * The searches to run once the clocks made without one are in: every one where none of them can be selected as stable
 * (`nothingQualifies`); else those of SEARCHES_THAT_CAN_IMPROVE, where the clock the selection ends on so far has a cost
 * above 0 (`noSearchCanBeat`: none can beat a clock of no wakeups) and the primary window cycle is at most
 * IMPROVING_SEARCH_MAX_WINDOW_CYCLE_TICKS; else none.
 */
export function searchesToRun<T, S extends { id: string }>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    searches: readonly S[],
    primary_window_cycle_ticks: number,
): S[] {
    if (nothingQualifies(runs, rankingOf)) {
        return [...searches];
    }
    const { alternatives, selected_index } = combineClockAlternativeRuns(runs, rankingOf);
    const selected = alternatives[selected_index];
    if (selected === undefined || noSearchCanBeat(rankingOf(selected)) || primary_window_cycle_ticks > IMPROVING_SEARCH_MAX_WINDOW_CYCLE_TICKS) {
        return [];
    }
    return searches.filter(search => SEARCHES_THAT_CAN_IMPROVE.includes(search.id));
}

/** A stable clock on offer: what the confirmation cut of a search compares its clocks with (confirmation-cut.ts) */
export interface StableClockOnOffer {
    id: string;
    label: string;
    wake_ups_per_minute: number;
}

/**
 * The stable clock on offer in `runs`: the clock the selection ends on, where it can be selected as stable and its wake-ups
 * were counted. Undefined otherwise: then no cut is sound. Taken once, when a stage of searches starts (Node's generation and
 * the site's coordinator alike), so that what a search is compared with does not depend on the order its stage runs in, nor on
 * how many workers run it.
 */
export function stableClockOnOffer<T extends { id: string; label: string }>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
): StableClockOnOffer | undefined {
    const { alternatives, selected_index } = combineClockAlternativeRuns(runs, rankingOf);
    const selected = alternatives[selected_index];
    if (selected === undefined) return undefined;
    const ranking = rankingOf(selected);
    const cost = clockCost(ranking);
    if (!selectableAsStable(ranking) || cost === null || !Number.isFinite(cost)) return undefined;
    return { id: selected.id, label: selected.label, wake_ups_per_minute: cost };
}

/** Runs an applicable region search when asked, or when the selected clock has no stable, counted cost. */
export function regionSearchIsNeeded<T extends { id: string; label: string }>(
    runs: (ClockAlternativeRun<T> | null)[], rankingOf: (alternative: T) => ClockRanking, search_deeper: boolean,
): boolean {
    return search_deeper || stableClockOnOffer(runs, rankingOf) === undefined;
}

/**
 * The windows an alternative is ranked by, between clocks equal on the keys before them: those it has without the windows of
 * the inserters of a loop, which only reduce idle checks and must never count against a clock, so its windows rank as
 * they would with those inserters always enabled.
 */
export function rankingWindowCount(
    inserter_window_count: number,
    clock_windows: SerializableClockWindows,
    loop_windows: BlueprintGenerationResult["loop_windows"],
): number {
    if (loop_windows === undefined) {
        return inserter_window_count;
    }
    const with_loop_windows = loop_windows.inserter_ids.reduce((sum, id) => sum + (clock_windows[id]?.length ?? 0), 0);
    return inserter_window_count - with_loop_windows + loop_windows.window_count_without_loop_windows;
}

/**
 * Lists runs in order, skipping duplicates, and selects one. The alternatives that meet the target rate (goal 1) come
 * first: those at exactly the target rate and tried, then those rounded down to whole ticks that run at most 0.1% fast
 * and were tried, then those whose recovery could not be tried; then the fewest wake-ups a
 * minute (goal 2); then the fewest signals a minute; then the fewest ticks to get back from a loss; then the shorter
 * window cycle and the fewest windows. Of equals the first listed is selected.
 *
 * Where none meets the target rate, those stable above it come first (`stable_above_target`), the nearest to it
 * first: the build then runs at least at what was asked, on a clock that holds and recovers. Where none is either, the
 * clocks with enable windows come first, and the clocks with none after them (`windowsFirstKey`): a clock with no
 * enable windows is no clock, as the build runs unclocked. Of each, the one whose rate is nearest to the target comes
 * first, above or below: the build then runs as near to what was asked as any clock on offer gets it. Of two equally near,
 * the one that holds its expected output from the generator's start comes before one that does not. The rest of the
 * order only parts clocks at the same rate.
 *
 * `order` is every alternative in that order, as indexes into `alternatives`: the selected one first, then the one it
 * would select from the rest, and so on, of equals the first listed first. It is an order and not a score: the keys are
 * compared one after the other and never added. Preferred clocks come first, when a caller supplies a preference.
 */
export function combineClockAlternativeRuns<T>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    use_merged_windows = false,
    preferred?: (alternative: T) => boolean,
): { alternatives: T[]; selected_index: number; order: number[] } {
    const seen = new Set<string>();
    const alternatives: T[] = [];
    const merged = use_merged_windows ? new Map<number, T>() : undefined;
    const list = (run: ClockAlternativeRun<T> | null): void => {
        if (run && !seen.has(run.signature)) {
            seen.add(run.signature);
            const offset = alternatives.length;
            alternatives.push(...run.alternatives);
            if (merged !== undefined && run.merged_windows !== undefined) {
                const replacements = run.merged_windows;
                run.alternatives.forEach((_, index) => {
                    const replacement = replacements[index];
                    if (replacement !== undefined) merged.set(offset + index, replacement);
                });
            }
            // the same clock with shared windows follows it
            run.also?.forEach(list);
        }
    };
    runs.forEach(list);
    const rank = (clock: T, index: number) => ({ index, ranking: rankingOf(clock), preference: preferred?.(clock) ? 0 : 1 });
    const compare = (a: ReturnType<typeof rank>, b: ReturnType<typeof rank>) =>
        a.preference - b.preference || byRank(a.ranking, b.ranking) || a.index - b.index;
    const ranked = alternatives.map(rank).sort(compare);
    if (merged !== undefined && merged.size > 0) {
        // Tightening has already chosen the winner. Keep other merges only when they leave that choice first.
        const first = ranked[0];
        const winner = rank(merged.get(first.index) ?? alternatives[first.index], first.index);
        for (const [place, original] of ranked.entries()) {
            const replacement = merged.get(original.index);
            if (replacement === undefined) continue;
            const candidate = rank(replacement, original.index);
            if (candidate.index !== winner.index && compare(candidate, winner) < 0) continue;
            alternatives[original.index] = replacement;
            ranked[place] = candidate;
        }
        ranked.sort(compare);
    }
    const order = ranked.map(row => row.index);
    return { alternatives, selected_index: order[0] ?? 0, order };
}

export interface ListedClockRun<T extends { id: string } = { id: string }> {
    alternatives: readonly T[];
    also?: readonly ListedClockRun<T>[];
}

/** Whether any listed clock ID in `candidate` (including its `also` runs) already appears in `runs` (including their `also` runs). */
export function hasListedIdCollision<T extends { id: string }>(
    runs: readonly (ListedClockRun<T> | null)[],
    candidate: ListedClockRun<T> | null,
): boolean {
    if (candidate === null) return false;
    const listed = new Set<string>();
    const collect = (run: ListedClockRun<T> | null): void => {
        if (run === null) return;
        for (const clock of run.alternatives) listed.add(clock.id);
        run.also?.forEach(collect);
    };
    runs.forEach(collect);
    const collides = (run: ListedClockRun<T>): boolean =>
        run.alternatives.some(clock => listed.has(clock.id)) || (run.also?.some(collides) ?? false);
    return collides(candidate);
}

/**
 * The tier: a clock that meets goal 1 at exactly the target rate and was tried first; a rounded clock meets goal 1 a little
 * fast, after the exact ones; a clock whose recovery could not be tried is not known to meet it, after those that are; then
 * the stable clocks over the target, before the rest
 */
export function tierKey(ranking: ClockRanking): number {
    return ranking.meets_target_rate ? (ranking.recovery_untried ? 2 : ranking.runs_fast !== undefined ? 1 : 0)
        : ranking.stable_above_target === true ? 3 : 4;
}

/**
 * In the last tier (`tierKey` 4), a clock with no enable windows after every clock with them; nothing in the other tiers,
 * where a clock with no windows keeps its place
 */
export function windowsFirstKey(ranking: ClockRanking): number {
    return ranking.no_enable_windows === true && tierKey(ranking) === 4 ? 1 : 0;
}

/** How far the rate is from the target, above or below, to a thousandth of an item a second, as the wake-ups; none for a clock that meets it */
export function distanceFromSetpointKey(ranking: ClockRanking): number {
    return ranking.meets_target_rate ? 0 : Math.round(Math.abs(ranking.rate_off_target) * 1000);
}

/** A clock that holds its expected output before one that does not, where it does not meet the target rate */
export function holdsOutputKey(ranking: ClockRanking): number {
    return ranking.meets_target_rate || ranking.holds_expected_output ? 0 : 1;
}

/** Of equals on wake-ups and signals, the one that gets back from a loss sooner; one not tried or not getting back last */
export function recoveryKey(ranking: ClockRanking): number {
    return ranking.recovery_ticks ?? Infinity;
}

/** Compare cycle counts among saved rankings that lack elapsed ticks. */
export function legacyRecoveryKey(ranking: ClockRanking): number {
    return ranking.recovery_ticks === undefined ? ranking.recovery_window_cycles ?? Infinity : Infinity;
}

/** Of clocks with equal costs and recovery, the shorter window cycle comes first. */
export function periodKey(ranking: ClockRanking): number {
    return ranking.window_cycle_ticks ?? Infinity;
}

/** The fewest windows, as `rankingWindowCount` counts them */
export function windowsKey(ranking: ClockRanking): number {
    return ranking.window_count;
}

/**
 * The selection's order, top to bottom, as the Rank help of the site states it: the tier, in the last tier the clocks with
 * enable windows before those with none (`windowsFirstKey`), the distance from the setpoint, holding the expected output,
 * the wake-ups to a thousandth (`costKey`: less than that is the rounding of a division, not a difference between two
 * clocks), the signals to a thousandth (`signalsKey`), elapsed recovery, the saved recovery fallback, the period, and the
 * windows. The keys are compared one after the other and never added.
 */
const after_tier = [distanceFromSetpointKey, holdsOutputKey, costKey, signalsKey, recoveryKey, legacyRecoveryKey, periodKey, windowsKey];
export const byRank = compareBy<ClockRanking>(tierKey, windowsFirstKey, ...after_tier);

/** The same order without `windowsFirstKey`: what the selection would be if a clock with no enable windows were not put last */
const byRankWithoutWindowsFirst = compareBy<ClockRanking>(tierKey, ...after_tier);

/**
 * Whether the clock at `selected_index` of `rankings` (listed in order, as the selection lists them) has enable windows, is in
 * the last tier, and comes after a clock with no enable windows in the order without `windowsFirstKey`: it is then selected
 * only because that clock has no windows, so it is the nearest of the clocks with windows and not of all clocks. Of equals
 * the first listed comes first, as in the selection.
 */
export function nearerWithoutWindows(rankings: readonly ClockRanking[], selected_index: number): boolean {
    const selected = rankings[selected_index];
    if (selected === undefined || selected.no_enable_windows === true || tierKey(selected) !== 4) {
        return false;
    }
    return rankings.some((other, index) => index !== selected_index && other.no_enable_windows === true
        && (byRankWithoutWindowsFirst(other, selected) < 0 || (byRankWithoutWindowsFirst(other, selected) === 0 && index < selected_index)));
}
export const SMALLER_TIME_STUDY_MAKER = "time_study_smaller";
export const SHORT_PERIOD_CLOCK_ID = "short_period";
const RECOMMEND_SHORT_PERIOD_CLOCKS = false;

/** A listed ordinary clock has enable windows, regardless of its verdict. */
export function isListedOrdinaryClock(clock: Pick<ClockAlternative, "id"> & {
    ranking: Pick<ClockRanking, "no_enable_windows">;
}): boolean {
    return clock.id !== SHORT_PERIOD_CLOCK_ID && !clock.ranking.no_enable_windows;
}

export function canRecommendClock(id: string | undefined): boolean {
    return RECOMMEND_SHORT_PERIOD_CLOCKS || id !== SHORT_PERIOD_CLOCK_ID;
}
