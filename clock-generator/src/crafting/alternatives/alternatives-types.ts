import { openOrdinaryModel, rankWithModel, ClockRanking, RoundedClock, type PreferenceModel, type FindQualification, type findContextOf, type PrismClockCounts, type PrismClockEstimate } from '../search';
import { sameItem } from '../../data/item-ref';
import { qualifiesAtOutputWait, swingCountAllowed, userForcedTerminalSwingCount, type JudgedOutputWait, type OutputSwingPass } from '../generate/output-swing-pass';
import type { TargetCounts, Config } from '../../config';
import type { FactorioBlueprint } from '../../blueprints/blueprint';
import type { InserterCounters } from '../wake-ups/inserter-counters';
import { decimalOf } from '../../entities/traits/ratio';
import { machinesInOrder, traitsOf } from '../../entities/traits/traits-of';
import type { Logger } from '../../common/logger';
import type { SharedItemDeadlockRisk } from '../explain/deadlock-risk';
import type { ClockInsight } from '../explain/insights-core';
import type { ClockBelt } from '../clock/clock';
import { MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS } from '../plan/clock-window-cycle-limit';
import { graphOf } from '../plan/feasibility/assert-feasible';
import { buildViewOf, destroyedPerSecondOf, destroyersOf } from '../plan/feasibility/demand';
import type { SecondaryPlanningCount } from '../candidates/round-robin-polling-primitive-policy';
import type { CheckedGroupedPart, CoordinatedSourcesPart, WiderCompositionRun } from '../candidates/coordinated-sources-parts';
import type { BlueprintGenerationResult, GenerateClockOptions } from '../plan/unclocked-run-types';
import { CodedError, reasonOf } from '../run-log/maker-log';
import type { TightenSelectedInput, WindowMergeCost } from '../generate/tighten-selected-task';
import { deciderGroupsOf, keepsDeciderGroups, primaryExportBlueprint, windowDecidersOf } from '../installation';
import { inserterSignalsOf } from '../generate/tighten-verified-clock';
import { TargetProductionRate } from '../generate/target-production-rate';
import { isNotChecked, aggregateRecoveryCoverage, type ClockAssessment, type ClockSharedLaneLoss, type ClockVerdict, type RecoveryFailure, type ReturnWitness } from '../assessment';
import type { ClockStrategy, DefinitionSettings, DefinitionStrategyId, StrategyId, StrategyRef } from '../clock/clock-strategy';
import type { MachineDrillFallbackFailure } from '../clock/enable-control-router';
import { catalogRowOf, fixedTuningMethodOf, routerRowOf, settingChipsOf, strategyRowOf } from '../clock/strategy-catalog';
import { type ExploredClocks, isExplored } from './explore';
import type { NotMadeClock, WhyNotStable } from '../explain/why-not-stable';
import type { BuildRegions } from '../graph/build-regions';
import { currentRegionScope } from '../candidates/region-lift';
import { BuildLane, CheckedLanes, localFeedsOf, type LocalFeedEntry } from '../shared-lanes/checked-lanes-types';
import type { ProductRate } from './product-status';

export interface ClockAlternative {
    qualification?: FindQualification;
    /** Derived from the clock's strategy and settings (`alternativeIdOf`), such as takt_batches_observed or round_robin_polling_per_hand */
    id: string;
    /** The slot that made the clock, as its id was before it was derived: planned-belt-slack, swings-6, planned-belt-slack-subtick */
    maker: string;
    label: string;
    description: string;
    /** Total decider windows across inserters, as exported; fewer means more batched swings */
    inserter_window_count: number;
    /** The decider combinators that switch inserters and drills on and off in the exported blueprint, the clock's own not counted */
    deciders: number;
    /** The windows the selection compares last: `inserter_window_count` without the windows of the output feeders */
    ranking_window_count: number;
    /** What the trial of the clock on its build found: holds, survives backpressure loss, rate, wake-ups */
    assessment: ClockAssessment;
    /** The one word for the clock, read off the assessment: stable, no recovery, or unstable */
    verdict: ClockVerdict;
    judged_output_wait?: JudgedOutputWait;
    /** How the clock ranks against the others (see rank.ts); the selection compares these, in order */
    ranking: ClockRanking;
    /**
     * The deadlock risks of the build, the same for every clock of it (see deadlock-risk.ts): two inserters that bring
     * the same item to a machine, one of which brings another item too. Empty for a build without one.
     */
    deadlock_risks: SharedItemDeadlockRisk[];
    /** The belt the clock is made for; null when no inserter with windows picks up from a belt */
    belt: ClockBelt | null;
    /** What the simulation found that is worth explaining about the build and this clock */
    insights: ClockInsight[];
    /** Which Enable Control Strategy the clock follows, its tuning method and settings, and its router, as ids (see clock-strategy.ts) */
    strategy: ClockStrategy;
    /** Strategy of the windows kept alongside a Coordinated Sources clock. */
    beside_sources?: StrategyRef;
    /** For a clock of a window cycle that is not whole, exported rounded down to whole ticks: how it runs against the target */
    rounded?: RoundedClock;
    /**
     * What was checked on each lane the copies share (checked-lanes.ts): the rows, the line, and for a clock that is not
     * stable on a shared lane the parts of its cause; absent for a build of one copy
     */
    checked_lanes?: CheckedLanes;
    /** Decoded return witnesses for each proved row of `assessment.proof_ledger`, keyed by `clock` and `ledger_index`. */
    return_witnesses?: ReturnWitness[];
    /** For each loss it does not recover from, the state of its inserters and machines in the first trial that failed; absent where it recovers. No verdict, page or record reads it. */
    recovery_failures?: RecoveryFailure[];
    /**
     * The sentences of the description on a loss on the lanes its copies share, word for word as the description has them
     * after a space ("It is not stable on a lane its copies share. ..."), so that a page that shows the parts of the cause
     * can leave them out; absent where the description has none
     */
    shared_lane_loss_note?: string;
    /** Prism 1.0 counts over the same starts as Axiom and exported clock wiring; null when required counts are missing. */
    prism_counts?: PrismClockCounts | null;
    /** Prism 1.0 cost estimate in ns per tick for one copy; null when counts are missing. */
    prism_estimate?: PrismClockEstimate | null;
    /** Each product and the rate the clock makes of it, for all copies, only where the build states more than one (product-rates.ts) */
    products?: ProductRate[];
    result: BlueprintGenerationResult;
}



export interface FindNote {
    slot: { id: string; index: number };
    pass: number | null;
    ticks: number | null;
    clock: string;
    labels: string[];
}

export interface ClockAlternativesResult {
    /** Ranking model identifier that ordered the clocks and chose the recommendation. */
    ranking_model: string;
    recommendation?: number | null;
    find_note?: FindNote | null;
    output_swing_skipped?: number[];
    alternatives: ClockAlternative[];
    /**
     * The best alternative by its ranking: the one with the fewest wake-ups among those that meet the target rate,
     * or the one nearest to the target rate when none meets it
     */
    selected_index: number;
    /**
     * Every alternative in the selection's order, as indexes into `alternatives`: `selected_index` first, of equals the
     * first listed first (combineClockAlternativeRuns). A position, not a score.
     */
    order: number[];
    /**
     * The labels of the searches that were not run, because a clock made without one can be selected as stable and
     * they were not among those that can still improve on it (see `searchesToRun`); empty when all ran.
     * `overrides.search_for_fewer_wake_ups` runs them for every build.
     */
    skipped_searches: string[];
    /**
     * At least one clock was returned and all returned clocks have actual sampled-start outcomes.
     * `start_dependence_note` distinguishes not requested, unavailable and actual sample counts.
     */
    start_dependence_checked: boolean;
    /** What the generator says of start dependence for the build: that it was not checked, or how many clocks depend on the start */
    start_dependence_note: string;
    /** The alternatives that could not be made, each with the generator's reason, in the order they were tried */
    not_made: NotMadeClock[];
    /** Why the selected clock does not meet goal 1, in one of its causes (see whyNotStable); null when it is stable */
    why_not_stable: WhyNotStable | null;
    /** The clocks of the explored strategies and whether the best of them beats the selected clock; set only when `explore_strategies` asks for it */
    explored?: ExploredClocks;
    /** Every lane of the build, once: its item, role, end and where the end comes from, sharing and supply (checked-lanes.ts) */
    lanes?: BuildLane[];
    /**
     * The lanes each copy has its own of that the build drops onto and takes from, whose local delivery is not checked
     * (`localFeedsOf`, checked-lanes.ts): beside the rows, never one; absent where there are none
     */
    local_feeds?: LocalFeedEntry[];
}


/** `local_feeds` of a result where the build has any (`localFeedsOf`); none where they cannot be read, the error logged: they change no clock */
export function localFeedsField(config: Config, logger: Logger): { local_feeds?: LocalFeedEntry[] } {
    let local_feeds: LocalFeedEntry[];
    try {
        local_feeds = localFeedsOf(config);
    } catch (error) {
        logger.error(`The local feeds of the build could not be read: ${error instanceof Error ? error.message : String(error)}`);
        return {};
    }
    return local_feeds.length === 0 ? {} : { local_feeds };
}


/** The alternatives one generation run exports (a subtick and a rounded clock for a fractional window cycle) */
export interface ClockAlternativeRun<T = ClockAlternative> {
    /** Runs with the same clock, physical assumptions and checked behavior are duplicates; only the first is listed */
    signature: string;
    alternatives: T[];
    /** Verified replacements by alternative index, applied after the other makers and tightening finish. */
    merged_windows?: Readonly<Record<number, T>>;
    /** Runs of the same clock made with shared windows (see `SHARED_WINDOWS_NOTE`), listed after this run when it is */
    also?: ClockAlternativeRun<T>[];
    /**
     * The clocks this run made, listed or not, as parts of the per-branch clock (coordinated-sources-parts.ts): its alternatives and the
     * ways of the constructions it ran. Absent on a run that made none.
     */
    parts?: CoordinatedSourcesPart[];
    /** The full-room clock kept for checking whether a composition lost a better clock. */
    wider_composition?: WiderCompositionRun;
    /**
     * Set on a run that made a clock another run assesses, and so lists nothing (`assessed` of `runAlternativeOf`): whether
     * that clock's own check held. The confirmation cut's redo reads it (`madeUnderConfirmationCut`).
     */
    merged_away?: { holds: boolean };
    /** Of a strategy that makes several clocks: the signatures of those that another run assesses, so that they are not listed here. Absent, never empty */
    merged_signatures?: string[];
}


/** What the remaining alternatives need from the first (batched swings) run */
export interface ClockAlternativeContext {
    initial_task_ids?: string[];
    output_swing_pass?: OutputSwingPass;
    output_swing_skipped?: number[];
    /** Count-only AUTO policy from an accepted primitive primary; other families still choose their own LCM. */
    secondary_planning?: SecondaryPlanningCount;
    swings: number;
    /** The output swings each output cycle the plan started with: more than `swings` when it backed off to a lower count */
    planned_swings?: number;
    primary_stable: boolean;
    /** Set for the step that runs last: another strategy has a stable clock on the list. Absent, never false */
    has_stable_clock?: true;
    /** Clock window cycle of the primary alternative */
    window_cycle_ticks: number;
    /** The primary alternative's results come too rarely for whole hands in a window cycle: it is a clock of result windows */
    exhaust?: boolean;
    /** The machines that share the primary alternative's output have unequal speeds or productivity (`usesMachineOutputShares`) */
    machine_output_shares?: true;
    /** Round-Robin Polling with a shorter window cycle was tried for the primary alternative (its first plan's window cycle too long): it is not offered again */
    primitive_tried?: boolean;
    /** The "Euclidean Swings" alternative would make the primary clock again (see fractionalMakesThePrimary): it is not made */
    fractional_is_primary?: true;
    /**
     * The repeated groups of machines of the build and whether its copies conversion is available, found once before planning
     * (graph/build-regions.ts): every task reads them from here. Absent on a context made before the detection step.
     */
    regions?: BuildRegions;
}



export interface ClockAlternativeTask {
    id: string;
    label: string;
    /** Made after every other step of the search, the tightening and the checks of the selected clock included (`runs_last` of the definition) */
    runs_last?: true;
    /**
     * True for a search the config does not ask for on every build: it waits for the tasks without this, and only
     * runs when `nothingQualifies` says so of their runs and the primary one. Also true for a fallback.
     */
    only_when_needed: boolean;
    /**
     * Marks a lower output swing count held back from the first batch on a build with more than 8 eligible lower counts
     * (`splitLowerSwingDefinitions`). The task waits and runs before the searches only when `stableClockOnOffer` is
     * `undefined` after the first batch. It is not a `fallback`, is never listed among the skipped searches, and is never
     * set when Search deeper is on.
     */
    deferred_lower_swings?: true;
    /**
     * A clock that is only for a build with no other stable one: it waits for the searches too, and only runs when
     * `nothingQualifies` says so of every run before it, theirs included. It is not listed among the skipped searches.
     */
    fallback?: boolean;
    /**
     * A fallback that is not made either where a stable clock with counted wake-ups is on offer (`stableClockOnOffer`) that does not
     * qualify for Find, as on a belt whose lanes cannot be checked: it would cost time and change the clocks made after it.
     */
    only_without_stable?: true;
    /**
     * A search on a window cycle whose wake-ups the long run cannot count (`isWakeLessLongRunPeriod`): not run past a stable clock,
     * where a search is there for fewer wake-ups and no clock can show fewer. It still runs where no clock made without a search
     * can be selected as stable, and where the config asks for every search.
     */
    wake_ups_uncounted?: true;
    /**
     * A swing count whose wake-ups the long run cannot count (`isWakeLessSwingsCandidate`), also a fallback: made after the
     * fallbacks, and only when no stable clock with counted wake-ups is on offer (`wakeLessFallbacksToRun`), which ranks above it.
     */
    wake_less_fallback?: true;
    /**
     * The per-branch clock: made last, from the parts of every run before it and the clock they recommend
     * (`coordinatedSourcesInputOf`), by `runCoordinatedSourcesTask`, not by `runClockAlternativeTask`. It is not a search and not a fallback.
     */
    coordinated_sources?: true;
    /** The strategy it runs is explored, not shipped (`STRATEGY_STATUS`): its clock is reported beside the selection and never selected */
    explored?: true;
    /**
     * The copies step: made after the per-branch clock and before the region step, by `runCopiesLayerTask`. As the region step, the
     * site worker adds it where the context has equal copies (`copiesLayerTaskOf`).
     */
    copies_layer?: true;
    /**
     * The region step: made after the per-branch clock, from the clock every run before it recommends (`regionLayerInputOf`), by
     * `runRegionLayerTask`. Not among the planned tasks: the site worker adds it where the context has repeated groups (`regionLayerTaskOf`).
     */
    region_layer?: true;
}



export interface ClockAlternativesPlan {
    primary: ClockAlternativeRun | null;
    composition_parts?: CheckedGroupedPart[];
    context: ClockAlternativeContext;
    /** Independent of each other, so they can run in parallel; listed in display order */
    tasks: ClockAlternativeTask[];
}


/** Serializable smaller Time Study allowance carried across output-swing passes by the worker coordinator. */
export interface SmallerTimeStudyAllowanceState {
    decided: boolean;
    tried: string[];
}


export interface SmallerTimeStudyTaskOptions {
    allowance?: SmallerTimeStudyAllowanceState;
    listed_ids?: readonly string[];
    find_context?: ReturnType<typeof findContextOf>;
}


export interface ClockAlternativeTaskResult {
    run: ClockAlternativeRun | null;
    composition_parts?: CheckedGroupedPart[];
    /** The smaller Time Study trial run after the ordinary Time Study task, placed after ordinary definitions and before composition. */
    smaller_time_study?: { run: ClockAlternativeRun | null; composition_parts?: CheckedGroupedPart[] };
    /** Updated smaller Time Study allowance from the `derived` task, carried to later output-swing passes. */
    smaller_time_study_allowance?: SmallerTimeStudyAllowanceState;
}


/** The options Round-Robin Polling with a shorter window cycle is verified with, as the primary alternative's (see primaryDefinition) */
export const SMALL_BATCHES_OPTIONS: GenerateClockOptions = { verify_as_built: true, lane_hand_room: "always" };



export interface AlternativeDefinition {
    id: string;
    label: string;
    description: string;
    /** The strategy it stands for (see clock-strategy.ts); the batched swings' is Takt Batches or Round-Robin Polling by what the run made */
    strategy: DefinitionStrategyId;
    /** What it sets on its clock beyond what the result shows */
    settings?: DefinitionSettings;
    /**
     * Coordinated Sources: the strategy of the windows its clock keeps beside its sources' (the recommended clock's, which the
     * drills keep), for the router to name them
     */
    beside_sources?: StrategyRef;
    /** It offers another output count than the plan's: its clock's id says which (`_swings_N`) */
    offers_output_count?: true;
    /** The effective LCM a clock was planned at: the smaller Time-Study clock, and the one on twice the period */
    repeat_lcm?: number;
    /** The place of its clock among those of a strategy that makes several, from 1: the clock's id says it from the second on */
    clock_number?: number;
    /** The clock is planned with exact hands (`exact_output_hands`), with output cycles for each machine or one for all: its id names it */
    exact_hands?: "own_cycles" | "one_cycle";
    /** The strategy's own calculation accepted its clock. The simulator can still refuse it, and another verdict than stable is noted (`proven_not_stable`) */
    is_proven?: true;
    /**
     * One definition for each clock of a strategy that makes several, the best first. They are run in its place (`runClocks`), so its
     * own `run` is not used. Throws where the strategy makes no clock.
     */
    clocks?: () => AlternativeDefinition[];
    /** It is made after every other clock is made, tightened and checked, so it changes none of them; its clock is ranked with them and can be selected */
    runs_last?: true;
    /** An existing listing being rechecked with tighter windows. */
    tightened_listing?: Pick<TightenSelectedInput, "id" | "label" | "strategy"> & Partial<Pick<TightenSelectedInput, "description">>;
    /** An edit outside the ordinary tightening proposals must also keep its circuit cost when windows merge. */
    keep_merge_cost?: true;
    /** Preliminary acceptance check before full start-phase confirmation: skips close-window merging and proof recording. */
    skip_merge?: true;
    /** Refuses a merge of close windows that passed every other check */
    refusesMerge?: (windows: BlueprintGenerationResult["clock_windows"]) => boolean;
    run: () => BlueprintGenerationResult;
    runWider?: () => BlueprintGenerationResult;
    /** The config its clock is planned on, where that is not the one the alternatives are made for */
    planned_on?: Config;
    /** One of the four searches: it makes its clock by trying many, which takes most of the time of a generation */
    search?: boolean;
    /**
     * A clock that is only for a build with no other stable one: it waits for the searches as well, and is only made
     * when no clock made before it, theirs included, can be selected as stable. It is not one of the searches.
     */
    fallback?: boolean;
    /** Not made beside a stable clock: see `only_without_stable` of ClockAlternativeTask */
    only_without_stable?: true;
    /** A search not run past a stable clock: see `wake_ups_uncounted` of ClockAlternativeTask */
    wake_ups_uncounted?: true;
    /** A swing count whose wake-ups the long run cannot count: see `wake_less_fallback` of ClockAlternativeTask */
    wake_less_fallback?: true;
    /** Internal: the lower output swing count this definition runs, used for shortest-first scheduling on long lists */
    lower_swing_count?: number;
    /**
     * The same alternative with the windows of the drills into chests a tick longer, then with those drills always
     * enabled: made in turn when the clock does not hold, or does not survive backpressure loss, with the fewest (see
     * chestDrillFallbackConfig). Absent where the generator makes no such windows.
     */
    chest_drill_fallbacks?: (() => AlternativeDefinition | undefined)[];
    /**
     * The same alternative with planned windows of drills into machines a tick longer, then with those drills always
     * enabled: tried in turn when the clock is not stable under the full verdict or an attempt throws.
     */
    machine_drill_fallbacks?: ((failed_checks?: readonly MachineDrillFallbackFailure[]) => AlternativeDefinition | undefined)[];
    /**
     * The same alternative with the windows of the takers that open together shared (`shared_windows` of
     * GenerateClockOptions), made when this one is a clock of the grouped hands rule. Throws or gives nothing where
     * it has none.
     */
    sharedWindows?: () => AlternativeDefinition | undefined;
    /**
     * Made without the shared-windows variant (`shared_windows`): the other output swing counts and fractional swings,
     * whose shared clocks were never selected on a sample or fixture, where the batched swings' own shared clock covers
     * what shared windows give
     */
    no_shared_windows?: true;
    /**
     * The same alternative with the inserters of a loop and those that take out of it always enabled (`loop_windows` of
     * GenerateClockOptions false): made when its clock has windows for them (`loop_windows` of the result) and does not
     * hold, or does not get back from a loss, with them, or with only those out of the loop.
     */
    withoutLoopWindows?: () => AlternativeDefinition | undefined;
    /**
     * The same alternative with the loop's own inserters always enabled and windows only for those that take out of it
     * (`loop_windows` "out-of-loop"): made first when its clock has windows for the loop's own inserters
     * (`loop_windows.in_loop_ids` of the result) and does not hold, or does not get back from a loss, with them.
     */
    withoutInLoopWindows?: () => AlternativeDefinition | undefined;
}


/** Whether a search, or a fallback, waits until it is known that no clock made without one can be selected as stable */
export function searchesEverywhere(config: Config, stage?: GenerateClockOptions["search_stage"]): boolean {
    return stage === undefined ? config.overrides?.search_for_fewer_wake_ups === true : stage !== "find";
}

export function onlyWhenNeeded(definition: AlternativeDefinition, config: Config, stage?: GenerateClockOptions["search_stage"]): boolean {
    return definition.fallback === true || (definition.search === true && !searchesEverywhere(config, stage));
}


/** The definitions a generation may run: the explored ones only where `explore_strategies` asks for them */
export function runnable(definitions: AlternativeDefinition[], options: GenerateClockOptions): AlternativeDefinition[] {
    return options.explore_strategies === true ? definitions : definitions.filter(definition => !isExplored(definition.strategy));
}



export function quietOptions(options: GenerateClockOptions, logger: Logger, report?: (detail: string) => void): GenerateClockOptions {
    return {
        ...options,
        logger: { log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } },
        verify_as_built: true,
        onProgressDetail: report,
    };
}


export const quiet_fractional_generator = Symbol();

export type QuietAlternativeOptions = GenerateClockOptions & {
    [quiet_fractional_generator]?: (config: Config, options: GenerateClockOptions) => BlueprintGenerationResult;
};


/** Read the live engine-owned options without invoking a progress getter. */
export function ownedProgressIsUnobserved(options: GenerateClockOptions): boolean {
    const progress = Object.getOwnPropertyDescriptor(options, "onProgress");
    return progress === undefined ? !("onProgress" in options) : "value" in progress && progress.value === undefined;
}


/**
 * Whether the clock-only check reached the expected output from the start the generator gives a clock (the "holds"
 * of a clock's assessment), or the planning run did, where no clock-only check ran
 */
export function holds(result: BlueprintGenerationResult): boolean {
    return result.stability_check.as_built?.holds ?? result.stability_check.holds;
}


/** The decider combinators of a clock's blueprint that switch inserters and drills on and off */
export function windowDeciderCount(blueprint: FactorioBlueprint): number {
    return windowDecidersOf(blueprint).length;
}


/** What a clock with shared windows says about itself, after how its alternative is made */
export const SHARED_WINDOWS_NOTE = "Inserters that take into their machines at the same moment share one enable window, as long as the longest of them needs, "
    + "so they share one decider combinator. An inserter that needs fewer hands than that enable window stays enabled longer than it must, "
    + "so it can have more wakeups. It is only listed when it keeps the rate and goes back to it by itself after a supply stop or an output blockage.";


/** What a clock with a window at each swing says about itself, after how its alternative is made */
export const PER_HAND_WINDOWS_NOTE = "Inserters whose machines have room for more than the hands they need are enabled for one tick at the start of "
    + "each of their swings instead of one enable window for all of them, so they have fewer wakeups while they wait between swings. "
    + "It is only listed when it keeps the rate and goes back to it by itself after a supply stop or an output blockage.";


/**
 * The name a definition's label starts with, read from the strategy catalog. Takt Batches is Takt Batches until a run says which
 * strategy it made (`withResolvedName`); Coordinated Sources is a router, named by the router's row.
 */
export function nameOf(definition: DefinitionStrategyId): string {
    if (definition === "coordinated_sources") return routerRowOf("coordinated_sources").name;
    const id: StrategyId = definition === "batched_swings" ? "takt_batches" : definition;
    return catalogRowOf({ id, tuning_method: fixedTuningMethodOf(id) ?? "calculated" }).name;
}


export const TIME_STUDY_WINDOWS_MAKER = { id: "derived", label: nameOf("time_study_windows"), strategy: "time_study_windows" } as const;

export const SMALLER_TIME_STUDY_DESCRIPTION = "Time Study with a smaller swing count and repeat.";


interface SmallerTimeStudyTrial {
    swings: number;
    lcm: number;
    swings_config: Config;
    trial_options: GenerateClockOptions;
}


interface SmallerTimeStudyAllowance {
    forced: boolean;
    active_maker?: string;
    tried: Set<string>;
    decided: boolean;
    pending?: SmallerTimeStudyTrial;
}


export let active_smaller_time_study_allowance: SmallerTimeStudyAllowance | undefined;


export function withSmallerTimeStudyAllowance<T>(
    config: Config,
    work: () => T,
    initial?: SmallerTimeStudyAllowanceState,
): T {
    if (active_smaller_time_study_allowance !== undefined) return work();
    active_smaller_time_study_allowance = {
        forced: userForcedTerminalSwingCount(config),
        tried: new Set(initial?.tried),
        decided: initial?.decided ?? false,
    };
    try {
        return work();
    } finally {
        active_smaller_time_study_allowance = undefined;
    }
}


/** Runs the generation of another build inside this one with an allowance of its own */
export function withOwnSmallerTimeStudyAllowance<T>(config: Config, work: () => T): T {
    const outer = active_smaller_time_study_allowance;
    active_smaller_time_study_allowance = undefined;
    try {
        return withSmallerTimeStudyAllowance(config, work);
    } finally {
        active_smaller_time_study_allowance = outer;
    }
}


export function withSmallerTimeStudyMaker<T>(maker: string, work: () => T): T {
    const allowance = active_smaller_time_study_allowance;
    if (allowance === undefined) return work();
    const previous = allowance.active_maker;
    allowance.active_maker = maker;
    try {
        return work();
    } finally {
        allowance.active_maker = previous;
    }
}


function largestProperDivisor(lcm: number): number | undefined {
    if (!Number.isInteger(lcm) || lcm <= 1) return undefined;
    for (let divisor = 2; divisor * divisor <= lcm; divisor++) {
        if (lcm % divisor === 0) return lcm / divisor;
    }
    return undefined;
}


export function observeTimeStudyResult(
    swings_config: Config,
    trial_options: GenerateClockOptions,
    result: BlueprintGenerationResult,
    pass: OutputSwingPass | undefined,
    mode: "ordinary" | "wider",
): void {
    const allowance = active_smaller_time_study_allowance;
    if (allowance === undefined || allowance.active_maker !== TIME_STUDY_WINDOWS_MAKER.id || currentRegionScope() !== undefined
        || trial_options.shared_windows === true || trial_options.loop_windows !== undefined) return;
    const { used_terminal_swing_count: incumbent_swings, used_lcm: incumbent_lcm } = result;
    allowance.tried.add(`${incumbent_swings}×${incumbent_lcm}`);
    if (mode !== "ordinary" || allowance.decided || !result.stability_check.holds) return;
    allowance.decided = true;
    if (allowance.forced || incumbent_swings <= 1) return;
    const lcm = largestProperDivisor(incumbent_lcm);
    if (lcm === undefined) return;
    const swings = Math.floor(incumbent_swings / 2);
    if (allowance.tried.has(`${swings}×${lcm}`) || !swingCountAllowed(pass, swings)) return;
    allowance.pending = { swings, lcm, swings_config, trial_options };
}


export function smallerTimeStudyRefusalError(swings: number, lcm: number, cause: string, detail: string): CodedError {
    return new CodedError(
        `Time Study with swing count ${swings}, ${lcm} time${lcm === 1 ? "" : "s"} a period, could not be made: ${detail}`,
        reasonOf("time_study_smaller_refused", { terminal_swing_count: swings, lcm, cause }),
    );
}


export function smallerTimeStudyCauseOf(error: unknown): { cause: string; detail: string } {
    if (error instanceof Error) {
        const reason = (error as { reason?: unknown }).reason;
        const code = typeof reason === "object" && reason !== null && typeof (reason as { code?: unknown }).code === "string"
            ? (reason as { code: string }).code : undefined;
        return { cause: code ?? error.name, detail: error.message };
    }
    return { cause: "Error", detail: String(error) };
}

export const MOVED_OUTPUT_SWING_MAKER = { id: "uneven-output", label: nameOf("moved_output_swing"), strategy: "moved_output_swing" } as const;


export function observedWindowCycleExceedsLimit(window_cycle_ticks: number): boolean {
    return window_cycle_ticks > MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS;
}


/** The alternative every run starts with, and the one the others are described against */
export const TAKT_BATCHES = nameOf("batched_swings");


/** The words the labels of the clocks with a shorter window cycle carry after their strategy's name: the setting's chip */
export const SHORTER_WINDOW_CYCLE = settingChipsOf({ output_count: { kind: "output_swings", count: 0 }, window_cycle: [{ kind: "shorter_window_cycle" }], belt_pickups: [] })[1].label;


/**
 * A text of a batched swings definition that starts with the name it was written with (Takt Batches), starting with the name of the
 * strategy the run made: Round-Robin Polling where that rule built the windows. Other definitions name their strategy for sure.
 */
export function withResolvedName(definition: Pick<AlternativeDefinition, "strategy">, text: string, strategy: ClockStrategy): string {
    if (definition.strategy !== "batched_swings" || !text.startsWith(TAKT_BATCHES)) return text;
    return `${strategyRowOf(strategy).name}${text.slice(TAKT_BATCHES.length)}`;
}



export const RESULTS_IN_TURN_ID = "results-in-turn";

export const RESULTS_IN_TURN_DESCRIPTION = "For results that come by small chances. The inserters that take each result out of the container "
    + "the machine fills open once a period, in turn, each for as many hands as its results give in all but 1 period in 740, "
    + "with room for the part hand it may still hold. The period is the longest whose results the container holds at the "
    + "worst moment, just before an opening.";


export const BATCHED_SWINGS_DESCRIPTION = "The swing schedule the generator plans for the setpoint. The build is simulated with each "
    + "inserter waiting on its machine's inventory, and each inserter's enable windows are the ticks it moved items. Swings are "
    + "grouped into batches, one for each group of output swings in a row.";


/** Accept a saving only with the same output, no more wake-ups, no lower rank and all checks still passing. */
export function acceptsWindowMerge(before: ClockAlternative, after: ClockAlternative, model: PreferenceModel = openOrdinaryModel()): boolean {
    const previous = before.assessment;
    const next = after.assessment;
    const copies = next.disturbance_trial?.on_copies;
    const prior_copies = previous.disturbance_trial?.on_copies;
    const prior_wait = before.judged_output_wait;
    const prior_wakes = before.result.stability_check.as_built?.wake_ups?.wake_ups_per_minute;
    const wakes = after.result.stability_check.as_built?.wake_ups?.wake_ups_per_minute;
    return after.verdict === "stable" && aggregateRecoveryCoverage(next) === "complete"
        && next.items_per_second === previous.items_per_second
        && next.wake_ups_per_minute !== null && Number.isFinite(next.wake_ups_per_minute)
        && previous.wake_ups_per_minute !== null && next.wake_ups_per_minute <= previous.wake_ups_per_minute
        && prior_wakes !== undefined && wakes !== undefined && wakes <= prior_wakes
        && rankWithModel(model, after.ranking, before.ranking) <= 0
        && (previous.wake_ups_from_starts === undefined || next.wake_ups_from_starts !== undefined)
        && (prior_copies === undefined || copies?.survives === true) && copies?.not_tried === undefined
        && (copies?.copies_not_judged ?? []).every(copy => prior_copies?.copies_not_judged?.includes(copy))
        && (typeof prior_wait !== "number" || qualifiesAtOutputWait(after, prior_wait))
        && (after.result.loop_windows?.in_loop_ids === undefined || (next.loop_stock_bound?.sink_stock_margin_crafts ?? -1) >= 0);
}


/**
 * The sentence for a clock under which a copy loses swings on a lane the copies share, or is short as its side belt is full
 * at its join onto the output belt, or whose shared lanes could not be checked, with a space before it; empty for any other
 */
export function sharedLaneLossNote(losses: readonly ClockSharedLaneLoss[]): string {
    if (losses.length === 0) return "";
    const loss = losses[0];
    if (isNotChecked(loss)) return ` It is not counted as stable. ${loss.text}`;
    return loss.join_full !== undefined ? ` It is not stable on its output belt. ${loss.text}` : ` It is not stable on a lane its copies share. ${loss.text}`;
}


/** A share as a percentage the labels print: "0.02%", "1.14%", "under 0.01%" */
export function fastPercent(share: number): string {
    const percent = share * 100;
    return percent < 0.005 ? "under 0.01%" : `${Number(percent.toFixed(2))}%`;
}


/**
 * Items a second the machines that make the target item can make together, over all copies: each one's main product
 * rate as its Yield trait gives it, as a decimal, added up in the order the entity registry holds the machines. For a
 * target that counts an item destroyed, what the machines that destroy it can destroy of it, less what comes back
 */
export function outputCapacityPerSecond(config: Config): number {
    const copies = config.setpoint.copies ?? 1;
    if (config.setpoint.counts === "destroyed") {
        const built = graphOf(config);
        return built === null ? 0 : destroyedPerSecondOf(destroyersOf(buildViewOf(built.facts, built.graph))).toDecimal() * copies;
    }
    const item = TargetProductionRate.fromConfig(config.setpoint).machine_production_rate.item;
    return machinesInOrder(config, traitsOf(config)).map(machine => machine.yield.results[0])
        .filter(main => sameItem(main.item, item))
        .reduce((sum, main) => sum + decimalOf(main.per_second), 0) * copies;
}


/** The label of the clock of another output swing count; `even` where it is the count of every output machine (`evenOutputSwings`) */
export function outputCountLabel(count: number, even: boolean): string {
    return even ? `${TAKT_BATCHES}: ${count} output swing${count === 1 ? "" : "s"} in a row` : `${TAKT_BATCHES}, swing count ${count}`;
}


/**
 * The label of an alternative with the output swings in a row of every output machine (`evenOutputSwings`; without them
 * where the machines differ), e.g. "Takt Batches: 6 output swings in a row",
 * or, for a target that counts an item destroyed, the input swings in a row
 * ("Time-Division Windows: 5 input swings in a row"). An alternative named after a swing count before it was made has the
 * count of its result in place of that one, or "swing count 6" where the result has no such count.
 */
export function withOutputSwings(definition: Pick<AlternativeDefinition, "label" | "strategy" | "offers_output_count">, strategy: ClockStrategy, swings: number | undefined, counts?: TargetCounts): string {
    // the name of the strategy the run made, in place of the one the label was written with (batched swings: Takt Batches or Round-Robin Polling)
    const label = withResolvedName(definition, definition.label, strategy);
    const in_a_row = swings === undefined ? undefined : `: ${swings} ${counts === "destroyed" ? "input" : "output"} swing${swings === 1 ? "" : "s"} in a row`;
    if (definition.offers_output_count === true) {
        return label.replace(/: (\d+) (?:in|out)put swings? in a row|, swing count (\d+)/,
            (_, row?: string, count?: string) => in_a_row ?? `, swing count ${row ?? count}`);
    }
    return `${label}${in_a_row ?? ""}`;
}


/** The id of the per-branch clock */
export const COORDINATED_SOURCES_MAKER = "per-branch";

/** The maker the log counts the planning of the primary clock to: it is made before any maker runs, and is not a clock's `maker` */
export const PRIMARY_PLANNING_MAKER = "primary-planning";

export const COORDINATED_SOURCES_LABEL = nameOf("coordinated_sources");

export const COORDINATED_SOURCES_DESCRIPTION = "The inserters of each source use the enable windows of one other clock made for the build, on one shared period. "
    + "A source is a machine, belt or chest that inserters take from. The generator sets the sources one at a time, from the output "
    + "upstream. It keeps the setting with the smallest number of wakeups for the full clock, until no source changes.";


export function keepsExportCount(result: Pick<BlueprintGenerationResult, "blueprint" | "modulo_blueprint">, limit: number | undefined): boolean {
    return limit === undefined ? result.modulo_blueprint === undefined : primaryExportBlueprint(result).entities.length <= limit;
}


/** Circuit counts and wake-ups of a verified listing, small enough to send with the worker task. */
export function windowMergeCostOf({ result, ranking, assessment, deciders }: ClockAlternative): WindowMergeCost {
    const groups = result.schedule.inserter_combinators.map(decider => decider.inserter_ids.map(id => `inserter:${id}`));
    const planned = groups.map(group => group.filter(id => result.clock_windows[id] !== undefined
        && result.unplanned_inserter_clocks?.[id] === undefined));
    const counters = result.stability_check.as_built?.counters;
    return {
        deciders, groups, plain_count: result.blueprint.entities.length,
        export_count: primaryExportBlueprint(result).entities.length,
        wake_ups_per_minute: ranking.wake_ups_per_minute,
        signals_per_minute: assessment.signals_per_minute ?? null,
        inserter_signals_per_minute: counters === undefined ? null : inserterSignalsOf(planned, counters),
    };
}


function signalsWithin(after: number | null, before: number | null): boolean {
    // Sums of the same per-minute figures in another order may differ in the last bit.
    return before != null && after != null && after <= before + 1e-9 * Math.max(1, before);
}


export function keepsWindowMergeCost(before: WindowMergeCost, after: WindowMergeCost): boolean {
    return after.deciders <= before.deciders && keepsDeciderGroups(before.groups, after.groups)
        && after.plain_count <= before.plain_count && after.export_count <= before.export_count
        && signalsWithin(after.signals_per_minute, before.signals_per_minute)
        && signalsWithin(after.inserter_signals_per_minute, before.inserter_signals_per_minute);
}


export function keepsDecidersOf(selected: TightenSelectedInput, clock: ClockAlternative, counted_before: InserterCounters | undefined): boolean {
    const before = deciderGroupsOf(selected.clock_windows, selected.wired_inserters, selected.unplanned_inserter_clocks);
    const planned = new Set(before.flat());
    const after = clock.result.schedule.inserter_combinators
        .map(decider => decider.inserter_ids.map(number => `inserter:${number}`).filter(id => planned.has(id)))
        .filter(ids => ids.length > 0);
    const counted_after = clock.result.stability_check.as_built?.counters;
    if (!keepsDeciderGroups(before, after) || counted_before === undefined || counted_after === undefined) return false;
    return signalsWithin(inserterSignalsOf(after, counted_after), inserterSignalsOf(before, counted_before));
}
