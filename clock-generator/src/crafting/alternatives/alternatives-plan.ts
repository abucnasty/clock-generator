import { openOrdinaryModel, smallerAfterParent, listedForFind, clockCost, costKey, hasListedIdCollision, eachRun, type PreferenceModel, type ListedClockRun, SMALLER_TIME_STUDY_MAKER } from "../search";
import { activeOutputSwingPass, skippedOutputSwingCounts, swingCountAllowed, withInternalTerminalSwingCount, withOutputSwingPass, type OutputSwingPass } from '../generate/output-swing-pass';
import assert from '../../common/assert';
import { planningPeriodOf, withPlanningPeriod } from '../../config/planning-period';
import type { Config } from '../../config';
import { withoutOutsideSupply } from '../../config/outside-supply';
import { warnUncalibratedBeltPickups } from '../../config/pickup-calibration';
import { warnLanesSharedByCopies } from '../../config/lane-capacity-validator';
import { warnSideLoadedDrops } from '../../config/side-loaded-drop';
import { warnMachinePrototypes } from '../../config/machine-prototype';
import { Logger, default_logger } from '../../common/logger';
import { hasPlannedChestDrill } from '../generate/chest-drill-windows';
import { perHandWindowsClock } from '../candidates/round-robin-polling';
import { timeStudyWindowsClock } from '../candidates/time-study-windows';
import { terminalCountForAlternativePlanning } from '../generate/generate-clock';
import { MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS } from '../plan/clock-window-cycle-limit';
import { swingCountsListed } from '../plan/allocation';
import { verificationPlanningConfigOf } from '../candidates/round-robin-polling-primitive-policy';
import { isFluidSetpoint } from '../../config/setpoint-check';
import { collectingParts, type CheckedGroupedPart, type CoordinatedSourcesPart } from '../candidates/coordinated-sources-parts';
import { fractionalStartOf } from '../plan/fractional-starts';
import { BlueprintGenerationResult, GenerateClockOptions, fractionalSwingsOf } from '../plan/unclocked-run-types';
import { usesMachineOutputShares } from '../sequence/cycle/output-cycle';
import { EntityTransferCountMap } from '../sequence/cycle/swing-counts';
import { withRunMemo } from '../plan/run-memo';
import { CodedError, emitMakerLog, heldMakerLog, reasonOf, reasonOfError, timedMaker, type MakerReason } from '../run-log/maker-log';
import { TaktOutputHandsError } from '../plan/takt-output-hands';
import { notMadeEvent } from '../run-log/maker-log-events';
import { clockVerificationSignature, fractionalSwingsChangeChecksOf } from '../trial/trial';
import { isExplored } from './explore';
import type { NotMadeClock } from '../explain/why-not-stable';
import { isInternalError, withBuildFeeders } from '../shared-lanes/copies-verdict';
import { buildRegionsOf, currentBuildRegions, withBuildRegions, type BuildRegions } from '../graph/build-regions';
import { currentRegionScope } from '../candidates/region-lift';
import { confirmationCutApplies, madeUnderConfirmationCut, type TaskConfirmationCut } from '../trial/confirmation-cut';
import { inFindMaker, publishFindRun } from '../run-log/find-production-preview';
import { inStagedSlot, noteStagedSlot, stagedCaptureOn } from './staged-capture';
import { runWithMachineDrillFallbacks } from './run-with-machine-drill-fallbacks';
import { COORDINATED_SOURCES_LABEL, COORDINATED_SOURCES_MAKER, MOVED_OUTPUT_SWING_MAKER, PER_HAND_WINDOWS_NOTE, PRIMARY_PLANNING_MAKER, SHARED_WINDOWS_NOTE, SMALLER_TIME_STUDY_DESCRIPTION, TIME_STUDY_WINDOWS_MAKER, active_smaller_time_study_allowance, holds, observedWindowCycleExceedsLimit, onlyWhenNeeded, quietOptions, runnable, shouldRecordProof, smallerTimeStudyCauseOf, smallerTimeStudyRefusalError, withSmallerTimeStudyAllowance } from './alternatives-types';
import type { AlternativeDefinition, ClockAlternative, ClockAlternativeContext, ClockAlternativeRun, ClockAlternativeTask, ClockAlternativeTaskResult, ClockAlternativesPlan, SmallerTimeStudyAllowanceState, SmallerTimeStudyTaskOptions } from './alternatives-types';
import { SkippedWindowVariant, alternativeDefinitions, primaryDefinition, primaryTaktDefinition, splitLowerSwingDefinitions, takesFuelOffABelt, withChestDrillFallbacks } from './alternatives-definitions';
import type { HandRoomComparison, VerificationAssessment } from './alternatives-definitions';
import { refusedClockOf, runAlternativeOfWithModel, type OnNotMade } from './alternatives-run-one';

/**
 * Runs the one pending smaller Time Study trial for the open top-level allowance, if one is waiting.
 * Shared by Node generation (`generateAllAlternatives`) and the site's `derived` worker task (`runTask`).
 */
export function runPendingSmallerTimeStudy(
    config: Config,
    logger: Logger,
    report: ((detail: string) => void) | undefined,
    assessed: ReadonlySet<string> | undefined,
    verification_cache: Map<string, VerificationAssessment> | undefined,
    onNotMade: ((clock: NotMadeClock) => void) | undefined,
    settle_unstable: boolean,
    existing_runs: readonly (ListedClockRun | null)[], model: PreferenceModel = openOrdinaryModel(),
): { run: ClockAlternativeRun | null; composition_parts?: CheckedGroupedPart[] } | undefined {
    if (currentRegionScope() !== undefined) return undefined;
    const allowance = active_smaller_time_study_allowance;
    const pending = allowance?.pending;
    if (allowance === undefined || pending === undefined) return undefined;
    allowance.pending = undefined;
    const { swings, lcm, swings_config, trial_options } = pending;
    if (allowance.tried.has(`${swings}×${lcm}`)) return undefined;
    const trial_config = withInternalTerminalSwingCount(withPlanningPeriod(swings_config, lcm), swings);
    const definition: AlternativeDefinition = {
        ...TIME_STUDY_WINDOWS_MAKER,
        id: SMALLER_TIME_STUDY_MAKER,
        description: SMALLER_TIME_STUDY_DESCRIPTION,
        planned_on: trial_config,
        repeat_lcm: lcm,
        run: () => {
            let result: BlueprintGenerationResult;
            try {
                result = timeStudyWindowsClock(trial_config, trial_options, "always");
            } catch (error) {
                const { cause, detail } = smallerTimeStudyCauseOf(error);
                throw smallerTimeStudyRefusalError(swings, lcm, cause, detail);
            }
            if (result.used_terminal_swing_count !== swings || result.used_lcm !== lcm) {
                throw smallerTimeStudyRefusalError(swings, lcm, "pair_mismatch",
                    `used ${result.used_terminal_swing_count} swings and repeat ${result.used_lcm} instead of ${swings} and ${lcm}`);
            }
            return result;
        },
    };
    const emitDirectRefusal = (refusal: CodedError) => {
        // a refused trial ran: a staged generation's manifest lists it as attempted, with nothing made
        if (stagedCaptureOn() && currentRegionScope() === undefined) noteStagedSlot(SMALLER_TIME_STUDY_MAKER, "attempted", null, false);
        logger.log(`Clock "${definition.label}" could not be generated: ${refusal.message}`);
        onNotMade?.({ id: SMALLER_TIME_STUDY_MAKER, label: definition.label, reason: refusal.message });
        emitMakerLog(() => notMadeEvent(SMALLER_TIME_STUDY_MAKER, refusal.reason));
    };
    return timedMaker(SMALLER_TIME_STUDY_MAKER, () => {
        try {
            const held_not_made: NotMadeClock[] = [];
            const { value: made, events } = heldMakerLog(() => runWithParts(model, definition, config, logger, report, assessed,
                verification_cache, clock => { held_not_made.push(clock); }, settle_unstable));
            if (made.run !== null && hasListedIdCollision(existing_runs, made.run)) {
                emitDirectRefusal(smallerTimeStudyRefusalError(swings, lcm, "listed_id_collision",
                    "reused an already listed clock ID"));
                return undefined;
            }
            events.forEach(event => emitMakerLog(() => event));
            held_not_made.forEach(clock => onNotMade?.(clock));
            return made;
        } catch (error) {
            const { cause, detail } = smallerTimeStudyCauseOf(error);
            emitDirectRefusal(smallerTimeStudyRefusalError(swings, lcm, cause, detail));
            return undefined;
        }
    });
}





/**
 * A run of the alternative and, where its clock is the grouped hands rule's, the runs of its variants listed after it (`also`):
 * the per-hand windows of its guarded takers (`perHandRun`), then the same alternative with shared windows (`sharedRun`).
 */
export function runAlternative(
    definition: AlternativeDefinition,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    onNotMade?: OnNotMade,
    settle_unstable?: boolean, model: PreferenceModel = openOrdinaryModel(),
): ClockAlternativeTaskResult {
    if (definition.clocks !== undefined) {
        return { run: runClocks(definition, definition.clocks, config, logger, report, assessed, verification_cache, onNotMade, settle_unstable, model) };
    }
    if (definition.machine_drill_fallbacks !== undefined) {
        return runWithMachineDrillFallbacks(definition, config, logger, verification_cache, onNotMade,
            (trial, trial_logger, trial_cache, onTrialNotMade) =>
                runWithParts(model, trial, config, trial_logger, report, assessed, trial_cache, onTrialNotMade, settle_unstable));
    }
    const runWider = definition.runWider;
    if (runWider === undefined) {
        return runWithParts(model, definition, config, logger, report, assessed, verification_cache, onNotMade, settle_unstable);
    }
    const check = (trial: AlternativeDefinition, assessMerged: HandRoomComparison["assessMerged"]) => {
        const comparison: HandRoomComparison = { assessMerged };
        const not_made: Parameters<OnNotMade>[] = [];
        const { value, events } = heldMakerLog(() => runWithParts(model, trial, config, logger, report, assessed, verification_cache,
            onNotMade && ((...entry) => not_made.push(entry)), settle_unstable, comparison));
        return { value, compared: comparison.alternative, keep: () => {
            events.forEach(event => emitMakerLog(() => event));
            not_made.forEach(entry => onNotMade?.(...entry));
        } };
    };
    const roomInside = (result: BlueprintGenerationResult) => result.derived_clock_windows?.hand_room_inside === true;
    const tight = check(definition, roomInside);
    const narrowed_run = tight.value.run;
    const narrowed = narrowed_run?.alternatives[0] ?? tight.compared;
    if (!narrowed_run || !narrowed || !roomInside(narrowed.result)) {
        tight.keep();
        return tight.value;
    }
    const wide = check({ ...definition, run: runWider }, () => true);
    const baseline = wide.value.run;
    const original = baseline?.alternatives[0] ?? wide.compared;
    if (original && regressesAgainst(narrowed, original)) {
        wide.keep();
        return wide.value;
    }
    tight.keep();
    if (narrowed_run.merged_away || !baseline || baseline.signature === narrowed_run.signature || !original) return tight.value;
    // The wider clock's windows are still a fallback for composition even when another task lists that clock.
    const planned_on = definition.repeat_lcm === undefined ? config : definition.planned_on ?? config;
    const { signature, parts, alternatives } = wide.compared === undefined ? baseline
        : withParts({ ...baseline, alternatives: [original] }, planned_on, []);
    return { ...tight.value, run: { ...narrowed_run, wider_composition: {
        signature, parts, alternatives: alternatives.map(({ id, strategy, ranking }) => ({ id, strategy, ranking })),
    } } };
}


/**
 * The runs of the clocks of a strategy that makes several. The first that lists a clock is the run, and the others are listed after it
 * (`also`). A clock with the windows of one before it is not assessed again.
 */
function runClocks(
    definition: AlternativeDefinition,
    clocksOf: () => AlternativeDefinition[],
    config: Config,
    logger: Logger,
    report: ((detail: string) => void) | undefined,
    assessed: ReadonlySet<string> | undefined,
    verification_cache: Map<string, VerificationAssessment> | undefined,
    onNotMade: OnNotMade | undefined,
    settle_unstable: boolean | undefined, model: PreferenceModel,
): ClockAlternativeRun | null {
    const note = (id: string, sentence: string, reason: MakerReason) => {
        onNotMade?.({ id, label: definition.label, reason: sentence }, reason);
        if (onNotMade !== undefined) emitMakerLog(() => notMadeEvent(id, reason));
    };
    let clocks: AlternativeDefinition[];
    try {
        clocks = inFindMaker(definition.id, clocksOf);
    } catch (error) {
        if (isInternalError(error)) throw error;
        const sentence = error instanceof Error ? error.message : String(error), cause = error instanceof Error ? error.cause : undefined;
        logger.log(`Clock "${definition.label}" could not be generated: ${sentence}${cause === undefined ? "" : ` (${cause instanceof Error ? cause.message : String(cause)})`}`);
        note(definition.id, sentence, reasonOfError(error));
        return null;
    }
    const known = new Set(assessed), runs: ClockAlternativeRun[] = [], merged_signatures: string[] = [];
    for (const clock of clocks) {
        const { run } = runAlternative(clock, config, logger, report, known, verification_cache, onNotMade, settle_unstable, model);
        if (run === null) continue;
        for (const { signature, merged_away } of eachRun([run])) {
            if (merged_away !== undefined && assessed?.has(signature) === true) merged_signatures.push(signature);
            known.add(signature);
        }
        runs.push(run);
        const listed = run.alternatives[0];
        // for the log alone: the clock is in the list with its verdict, so it is not one of those not made
        if (clock.is_proven === true && listed !== undefined && listed.verdict !== "stable" && onNotMade !== undefined) {
            emitMakerLog(() => notMadeEvent(clock.id, reasonOf("proven_not_stable", { window_cycle_ticks: listed.result.simulation_duration.ticks, verdict: listed.verdict })));
        }
    }
    const first = runs.find(it => it.alternatives.length > 0) ?? runs[0];
    if (first === undefined) return null;
    const others = runs.filter(it => it !== first && it.alternatives.length > 0);
    return { ...first, ...(others.length > 0 && { also: [...first.also ?? [], ...others] }), ...(merged_signatures.length > 0 && { merged_signatures }) };
}





export function regressesAgainst(narrowed: ClockAlternative, wider: ClockAlternative): boolean {
    const { assessment: before } = wider;
    const { assessment: after } = narrowed;
    return (before.holds && !after.holds)
        || (wider.verdict === "stable" && narrowed.verdict !== "stable")
        || (wider.verdict === "no recovery" && narrowed.verdict === "unstable")
        || (before.disturbance_trial?.survives === true && after.disturbance_trial?.survives !== true)
        || ((before.shared_lane_losses?.length ?? 0) === 0 && (after.shared_lane_losses?.length ?? 0) > 0)
        || costKey(narrowed.ranking) > costKey(wider.ranking);
}





function runWithParts(
    model: PreferenceModel,
    definition: AlternativeDefinition,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    onNotMade?: OnNotMade,
    settle_unstable?: boolean,
    comparison?: HandRoomComparison,
): ClockAlternativeTaskResult {
    const { value: made, parts, checked_grouped_parts } = collectingParts(() => {
        const run = runAlternativeOfWithModel(model, definition, config, logger, report, assessed, verification_cache, onNotMade, settle_unstable, comparison);
        if (run === null) return run;
        const per_hand = perHandRun(model, definition, run, config, logger, report, assessed, verification_cache, settle_unstable);
        const with_per_hand = per_hand === null ? run : { ...run, also: [...(run.also ?? []), per_hand] };
        return sharedRun(model, definition, with_per_hand, config, logger, report, assessed, verification_cache, settle_unstable);
    });
    const planned_on = definition.repeat_lcm === undefined ? config : definition.planned_on ?? config;
    return made === null ? { run: null, ...(checked_grouped_parts.length > 0 && { composition_parts: checked_grouped_parts }) }
        : { run: withParts(made, planned_on, parts) };
}





/**
 * A run with its parts for the per-branch clock (`ClockAlternativeRun.parts`): every alternative it lists, its own and those of
 * the runs listed after it, then the ways the constructions offered while it ran (`ways`)
 */
function withParts(run: ClockAlternativeRun, config: Config, ways: readonly CoordinatedSourcesPart[]): ClockAlternativeRun {
    const listed = [...eachRun([run])].flatMap(it => it.alternatives);
    const parts = [...listed.map(alternative => alternativePart(config, alternative)), ...ways,
        ...(run.parts ?? []).filter(part => part.alternative_id === undefined)];
    return parts.length === 0 ? run : { ...run, parts };
}





/** An alternative as a part of the per-branch clock, with how its clock is planned */
function alternativePart(config: Config, alternative: ClockAlternative): CoordinatedSourcesPart {
    const { result } = alternative;
    const planning = verificationPlanningConfigOf(config, result);
    const { overrides } = planning;
    const period = planningPeriodOf(planning);
    return {
        name: alternative.id, alternative_id: alternative.id, verdict: alternative.verdict, holds: alternative.assessment.holds, wake_ups_per_minute: clockCost(alternative.ranking),
        window_cycle_ticks: result.simulation_duration.ticks, windows: result.clock_windows,
        counted: result.stability_check.as_built?.wake_ups !== undefined,
        ...(result.metered_takers !== undefined && { metered_takers: result.metered_takers }),
        ...(result.always_on_reasons !== undefined && { always_on: result.always_on_reasons }),
        plan: { ...(overrides?.terminal_swing_count !== undefined && { terminal_swing_count: overrides.terminal_swing_count }),
            ...(period !== undefined && { lcm: period }),
            ...fractionalSwingsOf(result.output_cycle_plan) },
    };
}





/**
 * The run of a grouped hands clock with guarded takers made with a window of a tick at each of their swings (`perHandWindowsClock`),
 * listed right after the clock it varies (`also`) when it holds the rate and recovers and is another clock; null elsewhere
 */
function perHandRun(
    model: PreferenceModel,
    definition: AlternativeDefinition,
    run: ClockAlternativeRun,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    settle_unstable?: boolean,
): ClockAlternativeRun | null {
    const varied = run.alternatives.find(it => it.result.round_robin_polling?.guarded_takers !== undefined && it.result.primitive_round_robin_polling === undefined);
    if (varied === undefined) return null;
    const per_hand = runAlternativeOfWithModel(model, {
        ...definition,
        run: () => {
            const made = perHandWindowsClock(varied.result);
            if (made === null) throw new SkippedWindowVariant("no per-hand enable windows");
            return made;
        },
        id: `${definition.id}-per-hand`,
        label: `${definition.label}, one enable window a swing`,
        settings: { ...definition.settings, window_a_swing: true },
        description: `${definition.description} ${PER_HAND_WINDOWS_NOTE}`,
        chest_drill_fallbacks: undefined,
        sharedWindows: undefined,
        withoutLoopWindows: undefined,
        withoutInLoopWindows: undefined,
    }, config, logger, report, new Set([...(assessed ?? []), run.signature]), verification_cache, undefined, settle_unstable);
    const listed = per_hand?.alternatives.filter(it => it.verdict === "stable") ?? [];
    return per_hand === null || listed.length === 0 ? null : { ...per_hand, alternatives: listed };
}





/**
 * The run of the alternative with shared windows (`also`), where its clock is the grouped hands rule's, when that holds the rate and
 * recovers and is another clock than the separate one; the run as it is elsewhere
 */
function sharedRun(
    model: PreferenceModel,
    definition: AlternativeDefinition,
    run: ClockAlternativeRun,
    config: Config,
    logger: Logger,
    report?: (detail: string) => void,
    assessed?: ReadonlySet<string>,
    verification_cache?: Map<string, VerificationAssessment>,
    settle_unstable?: boolean,
): ClockAlternativeRun {
    if (definition.sharedWindows === undefined || !run.alternatives.some(it => it.result.round_robin_polling !== undefined
        && it.result.primitive_round_robin_polling === undefined)) {
        return run;
    }
    let shared_definition: AlternativeDefinition | undefined;
    try {
        shared_definition = definition.sharedWindows();
    } catch (error) {
        if (isInternalError(error)) throw error;
        logger.log(`Clock "${definition.label}" with shared enable windows could not be generated: ${error instanceof Error ? error.message : String(error)}`);
        return run;
    }
    if (shared_definition === undefined) {
        return run;
    }
    const sharedRun = shared_definition.run;
    const shared = runAlternativeOfWithModel(model, {
        ...shared_definition,
        // a clock that is not the grouped hands' with shared windows is not an alternative, and not worth assessing
        run: () => {
            const made = sharedRun();
            if (made.round_robin_polling?.shared_windows !== true) throw new SkippedWindowVariant("no shared enable windows hold");
            return made;
        },
        id: `${definition.id}-shared`,
        label: `${definition.label}, shared enable windows`,
        description: `${definition.description} ${SHARED_WINDOWS_NOTE}`,
        sharedWindows: undefined,
    }, config, logger, report, new Set([...(assessed ?? []), run.signature]), verification_cache, undefined, settle_unstable);
    const listed = shared?.alternatives.filter(it => it.verdict === "stable" && it.result.round_robin_polling?.shared_windows === true) ?? [];
    return shared === null || listed.length === 0 ? run : { ...run, also: [...(run.also ?? []), { ...shared, alternatives: listed }] };
}





/** Runs the primary (batched swings) alternative and lists the rest as independent tasks */
export function planClockAlternatives(
    config: Config,
    options: GenerateClockOptions = {},
    /**
     * Called with the tasks once the primary clock is made, before it is assessed (its backpressure losses tried): the
     * tasks need its clock, not its assessment, so they can run alongside the rest of the primary alternative. A task
     * that makes the primary clock again can pass its signature to runClockAlternativeTask.
     */
    onTasks?: (context: ClockAlternativeContext, tasks: ClockAlternativeTask[], primary_signature: string | null) => void,
    pass?: OutputSwingPass,
): ClockAlternativesPlan {
    return withRunMemo(() => withBuildFeeders(config, () => {
        const build = withoutOutsideSupply(config);
        // the detection, once, before any clock is planned (made here where no generation running has made it): every planner
        // reads it (`currentBuildRegions`, the context)
        return withBuildRegions(currentBuildRegions() ?? buildRegionsOf(build), () => planClockAlternativesOnBuild(openOrdinaryModel(), build, options, onTasks, pass));
    }), undefined, undefined, shouldRecordProof(config, options));
}

/**
 * `planClockAlternatives` inside a generation of the build that is running: `build` is the build without its outside supply, and the
 * generation has set the run memo, the feeders and the regions. An entry that sets the feeders from such a `build` would find none.
 */
export function planClockAlternativesOnBuild(
    model: PreferenceModel,
    build: Config,
    options: GenerateClockOptions,
    onTasks?: (context: ClockAlternativeContext, tasks: ClockAlternativeTask[], primary_signature: string | null) => void,
    pass?: OutputSwingPass,
): ClockAlternativesPlan {
    const plan = withOutputSwingPass(build, pass ?? activeOutputSwingPass(build), () => planPrimaryAndTasks(model, build, options, currentBuildRegions()!, onTasks));
    reportClockArrival(plan.primary, options.onClockArrival, { id: "primary", index: 0 }, listedForFind([plan.primary], plan.context.output_swing_pass, model).alternatives);
    return plan;
}





function planPrimaryAndTasks(
    model: PreferenceModel,
    config: Config,
    options: GenerateClockOptions,
    regions: BuildRegions,
    onTasks?: (context: ClockAlternativeContext, tasks: ClockAlternativeTask[], primary_signature: string | null) => void,
): ClockAlternativesPlan {
    const logger = options.logger ?? default_logger;
    // the primary clock is made here, before its run: the ways its constructions offer are the primary run's parts
    // the seconds and ticks of this planning are counted to a maker of their own: it is made before any maker runs
    const pass = activeOutputSwingPass(config);
    const makePrimary = () => timedMaker(PRIMARY_PLANNING_MAKER, () => collectingParts(() => {
        try {
            const definition = inFindMaker("primary", () => primaryDefinition(config, options, options.onProgressDetail));
            return { definition, result: definition.run(), hand_refusal: null };
        } catch (error) {
            if (!(error instanceof TaktOutputHandsError)) throw error;
            return { definition: primaryTaktDefinition(() => { throw error; }), result: null, hand_refusal: error };
        }
    }));
    const { value: { definition, result, hand_refusal }, parts: primary_ways, checked_grouped_parts } =
        withOutputSwingPass(config, undefined, makePrimary);
    // Listing inputs come from the unpruned primary, even when the pass cannot use that clock.
    const refused = result === null || refusedClockOf(config, result) !== null;
    const primary_allowed = result === null || swingCountAllowed(pass, result.used_terminal_swing_count);
    const unpruned_count = result?.swing_backoff_report?.window_cycle_limit_pruning?.requested_terminal_swing_count
        ?? result?.swing_backoff_report?.initial_terminal_swing_count ?? result?.used_terminal_swing_count;
    const pass_primary = primary_allowed ? undefined : unpruned_count === undefined || !swingCountAllowed(pass, unpruned_count)
        ? null : makePrimary();
    const pass_result = pass_primary === undefined ? result : pass_primary?.value.result ?? null;
    const actual_definition = pass_primary?.value.definition ?? definition;
    const pass_refused = pass_result === null || refusedClockOf(config, pass_result) !== null;
    // once a generation; where it goes changes no result, since the coverage check reads the game data itself when it comes first
    if (pass === undefined || pass.wait === 0) logger.log(`Ranking model: ${model.version}`);
    warnUncalibratedBeltPickups(config, logger);
    warnLanesSharedByCopies(config, logger);
    warnSideLoadedDrops(config, logger);
    warnMachinePrototypes(config, logger);
    const primary = {
        ...withChestDrillFallbacks([actual_definition], config, true,
            fallback_config => [primaryDefinition(fallback_config, options, options.onProgressDetail)])[0],
        sharedWindows: () => primaryDefinition(config, { ...options, shared_windows: true }, options.onProgressDetail),
        withoutLoopWindows: () => primaryDefinition(config, { ...options, loop_windows: false }, options.onProgressDetail),
        withoutInLoopWindows: () => primaryDefinition(config, { ...options, loop_windows: "out-of-loop" }, options.onProgressDetail),
    };
    const context: ClockAlternativeContext = {
        ...(result?.primitive_round_robin_polling === undefined ? {} : { secondary_planning: {
            source: "primitive-primary" as const, terminal_swing_count: result.primitive_round_robin_polling.terminal_swing_count } }),
        swings: result === null ? hand_refusal.terminal_swing_count : terminalCountForAlternativePlanning(result),
        planned_swings: result?.primitive_round_robin_polling?.terminal_swing_count ?? result?.swing_backoff_report?.window_cycle_limit_pruning?.requested_terminal_swing_count
            ?? result?.swing_backoff_report?.initial_terminal_swing_count ?? hand_refusal?.terminal_swing_count,
        primary_stable: !pass_refused && holds(pass_result),
        window_cycle_ticks: result === null ? hand_refusal.window_cycle_ticks : result.simulation_duration.ticks,
        ...((result?.primitive_round_robin_polling !== undefined || result?.swing_backoff_report?.primitive_grouped_attempt !== undefined) && { primitive_tried: true }),
        ...(result?.exhaust !== undefined && { exhaust: true }),
        ...(result !== null && usesMachineOutputShares(result.output_cycle_plan) && { machine_output_shares: true as const }),
        ...(result !== null && !refused && withOutputSwingPass(config, undefined, () => fractionalMakesThePrimary(config, definition, result)) && { fractional_is_primary: true as const }),
        ...(pass !== undefined && { output_swing_pass: pass }),
        regions,
    };
    if (pass !== undefined) {
        Object.assign(context, pass.listing);
        const listed = swingCountsListed(context.swings, context.planned_swings ?? context.swings, false, context.window_cycle_ticks);
        context.output_swing_skipped = skippedOutputSwingCounts(pass, Math.max(context.planned_swings ?? 0, context.swings, ...listed.higher));
    }
    const fluid_setpoint = isFluidSetpoint(config);
    if (!fluid_setpoint && config.setpoint.counts !== "destroyed" && observedWindowCycleExceedsLimit(context.window_cycle_ticks)) {
        reportObservedWindowCycleLimit(context.window_cycle_ticks, logger, options.onNotMade);
    }
    const definitions = fluid_setpoint ? [] : runnable(alternativeDefinitions(config, context, { explore_strategies: options.explore_strategies }), options);
    const shipped_first = definitions.filter(definition => !isExplored(definition.strategy) && definition.runs_last !== true
            && !onlyWhenNeeded(definition, config, options.search_stage));
    const { first_run, deferred_lower } = splitLowerSwingDefinitions(config, shipped_first, options.search_stage);
    context.initial_task_ids = first_run.map(definition => definition.id);
    const deferred = new Set(deferred_lower);
    const tasks: ClockAlternativeTask[] = fluid_setpoint ? [] : [...definitions
        .map(definition => ({
            id: definition.id, label: definition.label, only_when_needed: onlyWhenNeeded(definition, config, options.search_stage) || deferred.has(definition),
            ...(deferred.has(definition) && { deferred_lower_swings: true as const }),
            ...(definition.fallback === true ? { fallback: true } : {}),
            ...(definition.only_without_stable === true ? { only_without_stable: true as const } : {}),
            ...(definition.wake_ups_uncounted === true ? { wake_ups_uncounted: true as const } : {}),
            ...(definition.wake_less_fallback === true ? { wake_less_fallback: true as const } : {}),
            ...(isExplored(definition.strategy) && { explored: true as const }),
            ...(definition.runs_last === true && { runs_last: true as const }),
        })), ...(options.explore_strategies === true || !isExplored("coordinated_sources") ? [{
            id: COORDINATED_SOURCES_MAKER, label: COORDINATED_SOURCES_LABEL, only_when_needed: false, coordinated_sources: true as const,
            ...(isExplored("coordinated_sources") && { explored: true as const }),
        }] : [])];
    // a refused primary is not listed, so no task is merged away as its duplicate
    onTasks?.(context, tasks, pass_refused ? null : clockVerificationSignature(config, pass_result));
    if (pass_result === null && !primary_allowed) return { primary: null, context, tasks };
    // a staged generation's manifest and pool name this slot `primary`, whichever definition makes it
    const made = timedMaker(primary.id, () => inStagedSlot("primary", () =>
        runAlternative(primary, config, logger, options.onProgressDetail, undefined, undefined, options.onNotMade, undefined, model), primary.id));
    const primary_run = made.run;
    const composition_parts = [...(pass_primary?.checked_grouped_parts ?? checked_grouped_parts), ...made.composition_parts ?? []];
    return { primary: primary_run === null ? null : withParts(primary_run, config, pass_primary?.parts ?? primary_ways), context, tasks,
        ...(primary_run === null && composition_parts.length > 0 && { composition_parts }) };
}





function reportObservedWindowCycleLimit(window_cycle_ticks: number, logger: Logger, onNotMade?: (clock: NotMadeClock) => void): void {
    const limit_ticks = MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS;
    const reason = `The primary clock's ${window_cycle_ticks.toLocaleString("en-US")}-tick period exceeds the `
        + `${limit_ticks.toLocaleString("en-US")}-tick limit.`;
    for (const { id, label } of [TIME_STUDY_WINDOWS_MAKER, MOVED_OUTPUT_SWING_MAKER]) {
        logger.log(`Clock "${label}" could not be generated: ${reason}`);
        onNotMade?.({ id, label, reason });
        emitMakerLog(() => notMadeEvent(id, reasonOf("observed_window_cycle_limit", { window_cycle_ticks, limit_ticks })));
    }
}





/**
 * Whether the "Euclidean Swings" alternative would make the primary clock again, and so the same run with nothing to
 * add: its first plan starts where the machines' crafts put it, at the primary's own count, whole, with every inserter's
 * hands a cycle whole, so that it is the primary's plan; the primary held on that first plan, with nothing tried after
 * it (no lower count, no window cycle limit, no room for fuel, no loop windows, no chest drill windows to fall back from), so
 * the alternative's run, which keeps the room for one hand where the clock holds with it, makes the same clock; and its
 * checks are those of the primary's, which planning them with fractional swings does not change. Then its clock is the
 * primary's, and is merged into it. Where the primary keeps the room inside its windows (`withHandRoomInside`), the
 * alternative's run makes the same windows with the room added after them, which the primary beats on wake-ups: it is
 * left out as well.
 */
function fractionalMakesThePrimary(config: Config, primary: AlternativeDefinition, result: BlueprintGenerationResult): boolean {
    const start = fractionalStartOf(result.output_cycle_plan)?.toDecimal();
    const report = result.swing_backoff_report;
    return primary.id === "planned-belt-slack" && holds(result) && config.setpoint.counts !== "destroyed"
        && config.overrides?.terminal_swing_count === undefined
        && report !== undefined && !report.triggered && report.window_cycle_limit_pruning === undefined && report.primitive_grouped_attempt === undefined
        && !takesFuelOffABelt(config)
        && result.loop_windows === undefined && !hasPlannedChestDrill(config)
        && start !== undefined && Number.isInteger(start) && start === result.used_terminal_swing_count
        && EntityTransferCountMap.lcm(result.output_cycle_plan.entity_transfer_map) === 1
        && !fractionalSwingsChangeChecksOf(config, result);
}





/** Generates one alternative listed by planClockAlternatives; progress goes to options.on_progress_detail */
export function runClockAlternativeTask(
    config: Config,
    context: ClockAlternativeContext,
    task_id: string,
    options: GenerateClockOptions = {},
    /** Signatures of clocks other runs assess, as the primary alternative's (see planClockAlternatives) */
    assessed_signatures: readonly string[] = [],
    /**
     * For a search of the stage of searches: the stable clock on offer when the stage started, which its confirmations are cut
     * against as Node's generation cuts them (confirmation-cut.ts). A task that is no such search, or a build that may not cut,
     * ignores it.
     */
    cut?: TaskConfirmationCut,
): ClockAlternativeRun | null {
    return runClockAlternativeTaskWithParts(config, context, task_id, options, assessed_signatures, cut).run;
}





/** Runs a worker task and exposes its composition-only parts alongside the listing result. */
export function runClockAlternativeTaskWithParts(
    config: Config, context: ClockAlternativeContext, task_id: string, options: GenerateClockOptions = {},
    assessed_signatures: readonly string[] = [], cut?: TaskConfirmationCut,
    smaller_time_study?: SmallerTimeStudyTaskOptions,
): ClockAlternativeTaskResult {
    const execute = () => withRunMemo(() => withBuildFeeders(config, () => {
        const build = withoutOutsideSupply(config);
        return withBuildRegions(context.regions ?? buildRegionsOf(build), () => withOutputSwingPass(build, context.output_swing_pass,
            () => runTask(openOrdinaryModel(), build, context, task_id, options, assessed_signatures, cut, smaller_time_study)));
    }), undefined, undefined, shouldRecordProof(config, options));
    return task_id === TIME_STUDY_WINDOWS_MAKER.id && currentRegionScope() === undefined
        ? withSmallerTimeStudyAllowance(config, execute, smaller_time_study?.allowance) : execute();
}





function runTask(
    model: PreferenceModel,
    config: Config,
    context: ClockAlternativeContext,
    task_id: string,
    options: GenerateClockOptions,
    assessed_signatures: readonly string[],
    cut: TaskConfirmationCut | undefined,
    study?: SmallerTimeStudyTaskOptions,
): ClockAlternativeTaskResult {
    const logger = options.logger ?? default_logger;
    const definition = runnable(alternativeDefinitions(config, context, quietOptions(options, logger, options.onProgressDetail)), options)
        .find(it => it.id === task_id);
    assert(definition !== undefined, `Unknown clock task "${task_id}"`);
    const assessed = new Set(assessed_signatures);
    // a search, as Node's generation cuts it (cutOf in generateAllAlternatives): its clocks not made are held until the run that is kept
    const cut_context = cut !== undefined && onlyWhenNeeded(definition, config, options.search_stage) && definition.fallback !== true
        && confirmationCutApplies(config, options.confirmation_cut, currentRegionScope() !== undefined)
        ? { maker: definition.id, incumbent: cut.incumbent, onCut: options.onConfirmationCut } : undefined;
    let composition_parts: CheckedGroupedPart[] | undefined;
    const run = madeUnderConfirmationCut(cut_context, () => {
        const held_not_made: NotMadeClock[] = [];
        const onNotMade = options.onNotMade === undefined ? undefined : (clock: NotMadeClock) => { held_not_made.push(clock); };
        const { value, events } = heldMakerLog(() => runAlternative(definition, config, logger, options.onProgressDetail, assessed, undefined, onNotMade,
            !context.primary_stable, model));
        return { run: value.run, keep: () => {
            composition_parts = value.composition_parts;
            events.forEach(event => emitMakerLog(() => event));
            held_not_made.forEach(clock => options.onNotMade?.(clock));
        } };
    }, new Set(cut?.stable_signatures ?? []));
    let smaller_time_study: { run: ClockAlternativeRun | null; composition_parts?: CheckedGroupedPart[] } | undefined;
    let smaller_time_study_allowance: SmallerTimeStudyAllowanceState | undefined;
    if (currentRegionScope() === undefined && smallerAfterParent(definition.id === TIME_STUDY_WINDOWS_MAKER.id,
        options.search_stage === "find", model, study?.find_context, run, context.output_swing_pass)) {
        const listed_ids = study?.listed_ids;
        const smaller_assessed = run === null ? assessed : new Set([...assessed, run.signature]);
        const existing_runs: (ListedClockRun | null)[] = [
            run,
            ...(listed_ids !== undefined && listed_ids.length > 0 ? [{ alternatives: listed_ids.map(id => ({ id })) }] : []),
        ];
        const smaller = runPendingSmallerTimeStudy(config, logger, options.onProgressDetail, smaller_assessed, undefined,
            options.onNotMade, !context.primary_stable, existing_runs, model);
        if (smaller !== undefined && (smaller.run !== null || smaller.composition_parts !== undefined)) {
            smaller_time_study = smaller;
        }
        if (active_smaller_time_study_allowance !== undefined && currentRegionScope() === undefined) {
            smaller_time_study_allowance = {
                decided: active_smaller_time_study_allowance.decided,
                tried: [...active_smaller_time_study_allowance.tried],
            };
        }
    }
    return { run, ...(composition_parts !== undefined && { composition_parts }),
        ...(smaller_time_study !== undefined && { smaller_time_study }),
        ...(smaller_time_study_allowance !== undefined && { smaller_time_study_allowance }) };
}





export type ClockArrival = NonNullable<GenerateClockOptions["onClockArrival"]>;





export function reportClockArrival(run: ClockAlternativeRun | null, onArrival?: ClockArrival, slot?: { id: string; index: number }, listed?: ClockAlternative[]): void {
    publishFindRun(run, slot, listed);
    if (run !== null && (run.alternatives.length > 0 || (run.also?.length ?? 0) > 0)) onArrival?.(run);
}
