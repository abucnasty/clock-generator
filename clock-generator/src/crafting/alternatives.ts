import { invokeNode } from "./search/node-entry";
import { openOrdinaryModel } from "./rank";
import type { PreferenceModel } from "./search/models/ordinary";
import { preparedInvocation, nodeAttempt, nodePass, richListing, type NodeAttempt } from "./search/node-host";
import { gate, smallerAfterParent, type Group } from "./search/ordinary/gates";
import { stagesFor } from "./search/ordinary/stages";
import { recordPricing, shortVerification, verificationRequest } from "./search/verification/record";
import { activeOutputSwingPass, qualifiesAtOutputWait, withOutputSwingPass, withOutputWaitEvidence, outputSwingListingOf, outputSwingRanking, type OutputSwingLimit, type OutputSwingListing, type OutputSwingPass, type OutputSwingReport } from './output-swing-pass';
import { outputSwingLimitOf } from './plan/output-swing-limit';
import { outputSwingLimitInsights } from './insights';
import type { Config } from '../config';
import { isPlainJsonConfiguration } from '../config/json-configuration';
import { withoutOutsideSupply } from '../config/outside-supply';
import { FactorioDataService } from '../data/factorio-data-service';
import { Logger, default_logger } from '../common/logger';
import { generateClockForQuietFractionalAlternative } from './generate-clock';
import { isFluidSetpoint } from '../config/setpoint-check';
import { coordinatedSourcesInputOfWithModel, type CheckedGroupedPart } from './candidates/coordinated-sources-parts';
import { BlueprintGenerationResult, GenerateClockOptions, withSharedRunPreflight } from './plan/unclocked-run';
import { freshRunBackend } from './plan/run-backend';
import { currentRunMemo, withQuietSampledStarts, withRunMemo } from './plan/run-memo';
import { stageLogs, emitMakerLog, heldAsOneMaker, heldMakerLog, makerLogOn, timedMaker, withMakerLog } from './maker-log';
import { TIGHTEN_SELECTED_MAKER, replaceAlternativeInRuns } from './tighten-selected-task';
import { TAKT_WITNESS_MAKER } from './takt-witness-task';
import { resultEvents } from './maker-log-events';
import { listedForFind, recommendationOf, canRecommendClock, listWithModel, SHORT_PERIOD_CLOCK_ID, type StableClockOnOffer } from './rank';
import { withStartPhaseProof } from './trial';
import { proofRequested, type RecoveryProof } from './proof-ledger';
import { priceClockLedger } from './priced-proof';
import type { ClockStrategy, DefinitionSettings } from './clock-strategy';
import { exploredClocksOf, isExplored } from './explore';
import type { NotMadeClock } from './why-not-stable';
import { currentLaneFeeders, withBuildFeeders } from './copies-verdict';
import { withLaneCheckObserver, withLaneCheckScope } from './lane-check-observer';
import { buildRegionsOf, withBuildRegions } from './graph/build-regions';
import { currentRegionScope, withRegionScope, type RegionScope } from './candidates/region-lift';
import { clocksToLift, liftedClockOf, regionCutOf, regionStaggerEvents, type CutClock } from './region-layer';
import { confirmationCutApplies, madeUnderConfirmationCut } from './confirmation-cut';
import { REGION_LAYER_LABEL, REGION_LAYER_MAKER, regionLayerInputOfWithModel, type RegionLayerInput } from './region-layer-task';
import { EntityRouteError } from './enable-control-router';
import { buildLanesOf, withOtherClocks } from './checked-lanes';
import { inFindMaker, nextFindPreviewPass, withFindPreview, withoutFindPreview, type FindPreviewObserver } from './find-production-preview';
import { materializeReturnWitnesses, releaseReturnWitnessInterning } from './return-witness';
import { fillsAreObserved } from './fill-report';
import { captureStaged, inStagedOutside, inStagedPass, inStagedSlot, noteStagedActiveWait, noteStagedRanked, noteStagedRuns, noteStagedSlot, stagedCaptureOn, stagedGatesOpen, type StagedCapture } from './staged-capture';
import { COORDINATED_SOURCES_LABEL, COORDINATED_SOURCES_MAKER, MOVED_OUTPUT_SWING_MAKER, SMALLER_TIME_STUDY_MAKER, TAKT_BATCHES, TIME_STUDY_WINDOWS_MAKER, localFeedsField, onlyWhenNeeded, ownedProgressIsUnobserved, quietOptions, quiet_fractional_generator, runnable, shouldRecordProof, withSmallerTimeStudyAllowance } from './alternatives-types';
import type { AlternativeDefinition, ClockAlternative, ClockAlternativeContext, ClockAlternativeRun, ClockAlternativesResult, QuietAlternativeOptions } from './alternatives-types';
import { alternativeDefinitions } from './alternatives-definitions';
import type { VerificationAssessment } from './alternatives-definitions';
import { runAlternativeOfWithModel } from './alternatives-run-one';
import { planClockAlternativesWithModel, reportClockArrival, runAlternative, runPendingSmallerTimeStudy } from './alternatives-plan';
import type { ClockArrival } from './alternatives-plan';
import { listsOrdinaryClock, runCoordinatedSourcesTaskWithModel, runShortPeriodClockWithModel, runTaktWitnessOnBuild, signaturesOf, startDependenceSummary, tightenSelectedOnBuild, whyNotStableOf } from './alternatives-tasks';

export { acceptsTightenedClock, runCoordinatedSourcesTask, runShortPeriodClock, runTaktWitnessTask, runTightenSelectedTask, startDependenceSummary, tightenSelectedInputOf, whyNotStableOf } from './alternatives-tasks';

export { planClockAlternatives, runClockAlternativeTask, runClockAlternativeTaskWithParts } from './alternatives-plan';

export { runAlternativeOf } from './alternatives-run-one';

export { isWakeLessSwingsCandidate, predictedSwingCountWindowCycleTicks, splitLowerSwingDefinitions, withFuelHandRoomWhereNeeded } from './alternatives-definitions';

export { wakeLessFallbacksToRun } from "./search/ordinary/gates";
export type { RepeatWindows } from './alternatives-definitions';

export { COORDINATED_SOURCES_MAKER, PRIMARY_PLANNING_MAKER, outputCapacityPerSecond, windowDeciderCount, windowMergeCostOf } from './alternatives-types';

export type { AlternativeDefinition, ClockAlternative, ClockAlternativeContext, ClockAlternativeRun, ClockAlternativeTask, ClockAlternativesPlan, ClockAlternativesResult, SmallerTimeStudyAllowanceState } from './alternatives-types';

const REGION_LAYER_DESCRIPTION = "The build has repeated groups of machines. This clock was made for one group alone and is used on every group, "
    + "each group's inserters with the enable windows of the matching inserters of that group.";

/** A row of a staged generation's manifest (`staged-capture.ts`): never a cut group's own slot inside the region step */
function noteSlot(slot: string, status: Parameters<typeof noteStagedSlot>[1], reason: string | null, made?: boolean): void {
    if (stagedCaptureOn() && currentRegionScope() === undefined) noteStagedSlot(slot, status, reason, made);
}

/** Captures a clock for a staged generation's pool (`staged-capture.ts`): never a cut group's own clock inside the region step */
function captureForStaged(capture: Omit<StagedCapture, "slot" | "layer" | "pass">): void {
    if (stagedCaptureOn() && currentRegionScope() === undefined) captureStaged(capture);
}

/** What the region step reads of the clock the runs before it recommend */
export function recommendedForRegions(clock: ClockAlternative) {
    return { id: clock.id, wake_ups: clock.assessment.wake_ups_per_minute, window_cycle_ticks: clock.result.simulation_duration.ticks, windows: clock.result.clock_windows };
}

/**
 * The region step (region-layer.ts): the first repeated group of machines cut out and generated alone, its stagger step judged on
 * the whole build; its recommended clock and each stable clock of it with fewer wakeups than the clock recommended before, on every
 * group, checked as every alternative is. The clocks that are stable are listed, each under its own id (the group's clock's, with
 * `_region`) and the maker `region-layer`; one that is a clock listed before (`assessed_signatures`) is left out. Null where nothing
 * is listed. Its events are held: only those of the group's stagger step reach the log (`region_stagger`).
 */
export function runRegionLayerTask(
    given: Config,
    input: RegionLayerInput,
    options: GenerateClockOptions = {},
    assessed_signatures: readonly string[] = [],
): ClockAlternativeRun | null {
    return runRegionLayerTaskWithModel(openOrdinaryModel(), given, input, options, assessed_signatures);
}

export function runRegionLayerTaskWithModel(
    model: PreferenceModel,
    given: Config,
    input: RegionLayerInput,
    options: GenerateClockOptions = {},
    assessed_signatures: readonly string[] = [],
): ClockAlternativeRun | null {
    return withLaneCheckObserver(options.onLaneCheck, options.logger, () => withRunMemo(() => withBuildFeeders(given, () => withBuildRegions(input.regions, () =>
        regionLayerRunOf(model, withoutOutsideSupply(given), input, options, assessed_signatures))),
        undefined, undefined, shouldRecordProof(given, options)));
}

function regionLayerRunOf(model: PreferenceModel, config: Config, input: RegionLayerInput, options: GenerateClockOptions, assessed_signatures: readonly string[]): ClockAlternativeRun | null {
    if (currentRegionScope() !== undefined) return null;
    const made = regionCutOf(config, input.regions);
    if (made === null) return null;
    const logger = options.logger ?? default_logger;
    const silent: Logger = { log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } } as Logger;
    const region: RegionScope = { whole: config, feeders: currentLaneFeeders(), lift: made.lift, stagger_log: [] };
    const { value: listed } = heldAsOneMaker(REGION_LAYER_MAKER, () => {
        const cut_options: GenerateClockOptions = { ...options, logger: silent, onProgress: undefined, onClockArrival: undefined, onProgressDetail: undefined, onNotMade: undefined,
            makerLog: undefined };
        // the cut group's generation, with the cut config's own detection, never the whole build's
        const cut = withLaneCheckScope("region_cut", () => withoutFindPreview(() => withRegionScope(region, () => withBuildFeeders(made.cut, () => {
            const build = withoutOutsideSupply(made.cut);
            return withBuildRegions(buildRegionsOf(build), () => generateAllAlternatives(model, build, cut_options, false, nodeAttempt(made.cut)));
        }))));
        const besides = cut.order.map(index => cut.alternatives[index].strategy).find(it => it.id !== null && it.tuning_method !== null);
        const clocks: CutClock[] = cut.alternatives.map(it => ({ id: it.id, label: it.label, verdict: it.verdict, wake_ups: it.assessment.wake_ups_per_minute,
            strategy: it.strategy, result: it.result }));
        const assessed = new Set(assessed_signatures);
        const runs: ClockAlternativeRun[] = [];
        for (const clock of clocksToLift(clocks, cut.selected_index, input.recommended.wake_ups)) {
            options.onProgressDetail?.(clock.label);
            const lifted = withLaneCheckScope("region_lift", () => inFindMaker(REGION_LAYER_MAKER,
                () => liftedClockOf(config, made.lift, made.region, clock, input.recommended, { logger: silent, verify_as_built: true })));
            if (lifted === null) continue;
            const run = withLaneCheckScope("region_lift", () => listedLiftedClock(model, config, clock, lifted.result, besides, silent, assessed));
            if (run === null) continue;
            assessed.add(run.signature);
            if (run.alternatives.length > 0) runs.push(run);
        }
        return runs;
    });
    if (makerLogOn()) for (const event of regionStaggerEvents(made.region, region.stagger_log)) emitMakerLog(() => event);
    return listed.length === 0 ? null : { ...listed[0], ...(listed.length > 1 && { also: [...(listed[0].also ?? []), ...listed.slice(1)] }) };
}

/** A lifted clock listed as every alternative is, under the id of the group's clock with `_region` and the maker `region-layer`; only where it is stable */
function listedLiftedClock(model: PreferenceModel, config: Config, clock: CutClock, result: BlueprintGenerationResult, besides: ClockStrategy | undefined, logger: Logger,
    assessed: ReadonlySet<string>): ClockAlternativeRun | null {
    const { strategy } = clock;
    const shared = strategy.settings.shared_windows;
    const settings: DefinitionSettings = { ...(strategy.settings.window_cycle.some(it => it.kind === "shorter_window_cycle") && { shorter_window_cycle: true as const }),
        ...(shared === "window_a_swing" && { window_a_swing: true as const }), ...(shared === "metered_takers" && { metered_takers: true as const }) };
    const shift = result.region_layer?.shift;
    const definition: AlternativeDefinition = {
        id: REGION_LAYER_MAKER, label: `${clock.label}: ${REGION_LAYER_LABEL.toLowerCase()}`,
        description: REGION_LAYER_DESCRIPTION + (shift === undefined ? "" : " The groups take from one machine they share, so each group's windows are moved "
            + "by the offset that the other clocks of the build have between the groups."),
        strategy: strategy.id ?? "coordinated_sources", settings, offers_output_count: true,
        ...(strategy.id === null && besides !== undefined && { beside_sources: { id: besides.id!, tuning_method: besides.tuning_method! } }),
        run: () => result,
    };
    let run: ClockAlternativeRun | null;
    try {
        run = runAlternativeOfWithModel(model, definition, config, logger, undefined, assessed, undefined, undefined, false);
    } catch (error) {
        // a lifted Coordinated Sources clock whose sources name no strategy for an arm: not listed
        if (error instanceof EntityRouteError) return null;
        throw error;
    }
    if (run === null) return null;
    const listAsRegion = (it: ClockAlternative) => ({ ...it, id: `${clock.id}_region`, maker: REGION_LAYER_MAKER });
    const alternatives = run.alternatives.filter(it => it.verdict === "stable").map(listAsRegion);
    const merged = run.merged_windows?.[0];
    return { signature: run.signature, alternatives, ...(merged !== undefined && { merged_windows: { 0: listAsRegion(merged) } }) };
}

/**
 * Generates the same config several ways (batched swings, derived
 * per-craft windows, fractional swings toggled, lower output swing counts, full-hand output) and checks each
 * with the clock-only simulation from several start phases. Alternatives with identical windows are listed once.
 *
 * The four searches come last and only run when none of the clocks made before them can be selected as stable
 * (`nothingQualifies`), unless the config asks for them on every build (`overrides.search_for_fewer_wake_ups`);
 * where one can, the two that can still improve on it run on a short window cycle where it has wake-ups (`searchesToRun`).
 * After them, on a config whose belts have backpressure, a clock made for a moving belt, when still none can. The
 * alternatives are listed in the same order either way.
 *
 * Runs everything in sequence; the UI runs the tasks from planClockAlternatives in parallel workers instead.
 */
export function generateClockAlternatives(
    config: Config,
    options: GenerateClockOptions = {},
): ClockAlternativesResult {
    return generateClockAlternativesWithModel(openOrdinaryModel(), config, options);
}

export function generateClockAlternativesWithModel(
    model: PreferenceModel,
    config: Config,
    options: GenerateClockOptions = {},
): ClockAlternativesResult {
    // Public calls can read caller-initialized game data and report progress through caller options.
    return generateAlternativesWithOptions(model, config, options, false);
}

/** The command-line listing owns both its options and its quiet logger. */
export function generateQuietClockAlternatives(configuration: Config): ClockAlternativesResult {
    const options: GenerateClockOptions = { logger: { log() {}, warn() {}, error() {}, debug() {} } };
    const generate = () => generateAlternativesWithOptions(openOrdinaryModel(), configuration, options, true);
    // The command owns its options. A supplied or inherited observer, or a generation already open, keeps its own path.
    // The maker log reads the generation and changes none of it: it keeps the start checks a quiet generation keeps.
    if (currentRunMemo() !== undefined || fillsAreObserved()
        || ["onProgress", "onClockArrival", "onProgressDetail", "onNotMade", "makerLog"].some(key => key in options)
        || !isPlainJsonConfiguration(configuration) || !FactorioDataService.hasPlainBundledData()) return generate();
    return withQuietSampledStarts(generate, proofRequested(configuration, options));
}

import { ticksSoFar } from "./tick-ledger";
let next_find_log_run = 0;

// Staged callers keep the original build separate from the effective deeper build.
export function generateStageAlternatives(model: PreferenceModel, original: Config, config: Config, options: GenerateClockOptions) {
    return generateAlternativesWithOptions(model, config, options, false, original);
}

function generateAlternativesWithOptions(model: PreferenceModel, config: Config, options: GenerateClockOptions, owns_options: boolean, original = config): ClockAlternativesResult {
    try {
        const generate = (input: Config, settings: GenerateClockOptions) =>
            withSmallerTimeStudyAllowance(input, () => verificationRequest(input, settings, () => generateWithStartPhaseProof(model, input, settings, owns_options, original)));
        if (options.search_stage !== undefined || config.overrides?.search_for_fewer_wake_ups !== true || currentRunMemo() !== undefined) {
            return generate(config, options);
        }
        return invokeNode(() => preparedInvocation(config, options, model.version, "find+improve"), () => {
            freshRunBackend();
            const [first, second] = stagesFor("find+improve");
            if (first !== "find" || second !== "improve") throw Error("Unexpected ordinary stage sequence");
            const logs = stageLogs(options.makerLog);
            const find = generate(config,
                { ...options, search_stage: first, makerLog: logs.find });
            freshRunBackend();
            const improved = generate(config, { ...options, search_stage: second, prove_selected_clock: true, makerLog: options.makerLog && logs.improve });
            return { ...improved, find_note: find.find_note };
        });
    } finally {
        releaseReturnWitnessInterning();
    }
}

function generateWithStartPhaseProof(model: PreferenceModel, config: Config, options: GenerateClockOptions, owns_options: boolean, original: Config): ClockAlternativesResult {
    const log_preview = typeof process === "undefined" ? undefined : process.env.CLOCK_FIND_PREVIEW;
    const log = options.makerLog;
    const preview: FindPreviewObserver | undefined = options.find_preview ?? (log === undefined || (log_preview !== "0" && log_preview !== "1") ? undefined : {
        run: `log-${++next_find_log_run}`,
        ...(log_preview === "1" && { onPreview: preview => log({ event: "find_preview", preview }) }),
        onConfirmed: confirmed => log({ event: "find_confirmed", ...confirmed }),
        onExamined: examined => log({ event: "find_examined", ...examined }),
    });
    // the makers and searches below make their options again: each check reads the switch instead (startPhaseProofOn)
    return withLaneCheckObserver(options.onLaneCheck, options.logger, () => withStartPhaseProof(options.prove_start_phases === true, () => withMakerLog(options.makerLog, () => inStagedOutside(() => withRunMemo(() => withBuildFeeders(config, () => {
        const build = withoutOutsideSupply(config);
        // the detection, once, before any clock is planned: the generation and every planner read it
        // Retire any pending Find previews before pricing can contradict the selected clock's sample.
        return withBuildRegions(buildRegionsOf(build), () => withSharedRunPreflight(() =>
            invokeNode(() => preparedInvocation(build, options, model.version), () => withSelectedProof(withFindPreview(preview, () => {
            let attempted: ClockAlternativeRun | null | undefined;
            const tryShortClock = () => {
                if (attempted === undefined) {
                    attempted = inStagedPass("short_attempt", () => {
                        const short = timedMaker(SHORT_PERIOD_CLOCK_ID, () =>
                            withOutputSwingPass(build, undefined, () => shortVerification(() => runShortPeriodClockWithModel(model, build, options))));
                        noteStagedSlot(SHORT_PERIOD_CLOCK_ID, "attempted", null, short !== null);
                        return short;
                    });
                }
                return attempted;
            };
            // Keep progress reads on the caller's options, including callbacks installed during generation.
            const attempt = nodeAttempt(original, () => attempted);
            const legacy = generateWithOutputSwingPasses(model, build, options, owns_options, attempt, run => {
                options.onClockArrival?.(run);
                if (attempted === undefined && listsOrdinaryClock(run)) tryShortClock();
            });
            // Try once at the end if the ordinary search listed no clock with enable windows.
            const short = tryShortClock();
            attempt.finish?.(short);
            if (short === null) return legacy;
            const index = legacy.alternatives.length;
            const alternatives = [...legacy.alternatives, ...short.alternatives];
            const ranking = canRecommendClock(SHORT_PERIOD_CLOCK_ID)
                ? listWithModel(model, [{ signature: "final", alternatives }], clock => clock.ranking)
                : { alternatives, selected_index: index === 0 ? -1 : legacy.selected_index, order: [...legacy.order, index] };
            if (makerLogOn()) {
                for (const event of resultEvents(build, ranking, options.logger ?? default_logger, index)) emitMakerLog(() => event);
            }
            return { ...legacy, ...ranking };
        }), config, options))));
    }), undefined, undefined, shouldRecordProof(config, options))),
        { repeat_check: options.maker_log_repeat_check === true }, result => result.alternatives)));
}

function withSelectedProof(result: ClockAlternativesResult, config: Config, options: GenerateClockOptions): ClockAlternativesResult {
    if (options.search_stage === "find" || (options.search_stage === "improve" && !options.prove_selected_clock) || !proofRequested(config, options)) return result;
    const selected = result.alternatives[result.selected_index];
    const ledger = selected?.assessment.proof_ledger;
    if (ledger === undefined || selected.id === SHORT_PERIOD_CLOCK_ID) return result;
    const proof = priceClockLedger(ledger);
    recordPricing(selected, proof?.proof_ledger);
    // a staged generation's manifest: the selected clock's proof, after the passes; it makes no clock
    noteStagedSlot("priced_proof", "attempted", null, false);
    if (proof === undefined) return result;
    const return_witnesses = materializeReturnWitnesses(selected.id, proof.proof_ledger, selected.return_witnesses);
    const alternatives = [...result.alternatives];
    alternatives[result.selected_index] = {
        ...selected,
        ...(return_witnesses !== undefined && { return_witnesses }),
        assessment: { ...selected.assessment, ...proof },
    };
    return { ...result, alternatives };
}

function generateWithOutputSwingPasses(model: PreferenceModel, config: Config, options: GenerateClockOptions, owns_options: boolean,
    attempt: NodeAttempt, onArrival: ClockArrival): ClockAlternativesResult {
    const limit = outputSwingLimitOf(config);
    if (limit === undefined || options.fractional_swings === true) {
        noteStagedActiveWait(null);
        return inStagedPass("unrestricted", () => generateAllAlternatives(model, config, options, owns_options, attempt, onArrival));
    }
    let wait: number | null = 0;
    let listing: OutputSwingListing | undefined;
    while (wait !== null) {
        const pass: OutputSwingPass = { limit, wait, listing };
        const result = inStagedPass(`wait:${wait}`, () => withOutputSwingPass(config, pass,
            () => generateAllAlternatives(model, config, options, owns_options, attempt, onArrival, context => { listing ??= outputSwingListingOf(context); })));
        const decision = attempt.previous!.output!;
        if (decision.next === undefined) {
            noteStagedActiveWait(wait);
            return withOutputSwingReport(result, decision.report!);
        }
        wait = decision.next;
        nextFindPreviewPass();
    }
    const result = inStagedPass("unrestricted", () => generateAllAlternatives(model, config, options, owns_options, attempt, onArrival));
    noteStagedActiveWait(null);
    return withOutputSwingReport(result, attempt.previous!.output!.report!);
}

/**
 * One pass of layer 2 of an exhaustive staged generation (staged.ts), run in that layer (`inStagedLayer`): new work that keeps nothing of an
 * earlier pass but what the caller's backend kept (staged.ts starts it a fresh job first), with its own plan, its own primary and every slot
 * the open gates admit (`stagedGatesOpen`). At the output wait `wait`, or with `wait` null with no wait restriction and each clock's judged
 * wait read. Every tick of it, its planning included, is the pass's. Gives the pass's result and the build's output swing limit.
 */
export function generateStagedLayerTwoPass(config: Config, options: GenerateClockOptions, wait: number | null, model: PreferenceModel = openOrdinaryModel(), original = config):
    { result: ClockAlternativesResult; limit: OutputSwingLimit | undefined } {
    if (!stagedGatesOpen()) throw new Error("A layer 2 pass runs only in layer 2 of a staged generation.");
    const run = () => inStagedPass(wait === null ? "unrestricted" : `wait:${wait}`, () => withStartPhaseProof(options.prove_start_phases === true,
        () => withRunMemo(() => withBuildFeeders(config, () => {
            const build = withoutOutsideSupply(config);
            return withBuildRegions(buildRegionsOf(build), () => withSharedRunPreflight(() => withoutFindPreview(() => {
                const limit = outputSwingLimitOf(build);
                const generate = () => generateAllAlternatives(model, build, options, false, nodeAttempt(original), options.onClockArrival);
                if (wait === null) return { limit, result: withOutputWaitEvidence(build, generate) };
                if (limit === undefined) throw new Error(`A pass at the output wait ${wait} needs the build's output swing limit, and it has none.`);
                return { limit, result: withOutputSwingPass(build, { limit, wait }, generate) };
            })));
        }), undefined, undefined, shouldRecordProof(config, options))));
    return withSmallerTimeStudyAllowance(config, () => verificationRequest(config, options, () => withLaneCheckObserver(options.onLaneCheck, options.logger, run)));
}

function withOutputSwingReport(result: ClockAlternativesResult, report: OutputSwingReport): ClockAlternativesResult {
    return { ...result, alternatives: result.alternatives.map((clock, index) => index === result.selected_index
        ? { ...clock, insights: [...clock.insights, ...outputSwingLimitInsights(report)] } : clock) };
}

function generateAllAlternatives(model: PreferenceModel, config: Config, options: GenerateClockOptions, owns_options: boolean,
    attempt: NodeAttempt, onArrival?: ClockArrival, freeze?: (context: ClockAlternativeContext) => void,
): ClockAlternativesResult {
    const logger = options.logger ?? default_logger;
    let current_step = TAKT_BATCHES;
    let completed = 0;
    let total: number | null = null;
    const report = (detail?: string) => options.onProgress?.({ step: current_step, detail, completed, total });

    const not_made: NotMadeClock[] = [];
    const onNotMade = (clock: NotMadeClock) => {
        not_made.push(clock);
        options.onNotMade?.(clock);
    };

    report();
    const pass = activeOutputSwingPass(config);
    let primary_arrival: number | null = null;
    const nested = currentRegionScope() !== undefined;
    const open = stagedGatesOpen();
    let host!: ReturnType<typeof nodePass>;
    const plan = planClockAlternativesWithModel(model, config, { ...options, onClockArrival: run => { primary_arrival = ticksSoFar(); onArrival?.(run); }, onProgressDetail: report, onNotMade },
        (context, tasks, signature) => {
            host = nodePass(model, attempt, config, options, context, tasks, signature, nested, open, isFluidSetpoint(config));
        });
    const { state, pending, dispatch, send, reply } = host;
    reply(pending("primary")!, plan.primary);
    freeze?.(plan.context);
    completed++;

    // Request-local: a new generation (or changed config/data) never inherits another run's verdict.
    const verification_cache = new Map<string, VerificationAssessment>();
    if (plan.primary?.alternatives[0]) {
        const {disturbance_trial, disturbance_trial_not_tried, start_dependence, proof_ledger} = plan.primary.alternatives[0].assessment;
        const recovery_proof_rows = proof_ledger?.filter((row): row is RecoveryProof => row.part === "recovery" && row.status !== "not_tried" && row.copies_run === undefined);
        verification_cache.set(plan.primary.signature, {disturbance_trial, disturbance_trial_not_tried, start_dependence, recovery_proof_rows});
    }
    const quiet: QuietAlternativeOptions = quietOptions(options, logger, report);
    if (owns_options) {
        quiet[quiet_fractional_generator] = (config, trial_options) =>
            generateClockForQuietFractionalAlternative(config, trial_options, () => ownedProgressIsUnobserved(options));
    }
    // layer 2 of an exhaustive staged generation (staged-capture.ts): every gate below is open, and nothing is tightened
    const every_definition = alternativeDefinitions(config, plan.context, quiet);
    const all_definitions = runnable(every_definition, options);
    // the explored ones are made after every shipped one and take no part in choosing what is made or selected (see exploredRuns)
    const definitions = all_definitions.filter(definition => !isExplored(definition.strategy));
    // a staged generation's manifest (staged-capture.ts): the slots this build has no definition for, and those it leaves out
    if (stagedCaptureOn()) {
        for (const definition of every_definition) {
            if (!all_definitions.includes(definition)) noteSlot(definition.id, "excluded", open
                ? "an explored strategy: layer 2 makes none, they report beside layer 1's selection" : "an explored strategy, made only where explore_strategies asks for it");
        }
        for (const maker of [TIME_STUDY_WINDOWS_MAKER, MOVED_OUTPUT_SWING_MAKER]) {
            if (!every_definition.some(definition => definition.id === maker.id)) {
                noteSlot(maker.id, "inapplicable", not_made.find(clock => clock.id === maker.id)?.reason ?? "not defined for this build");
            }
        }
    }
    // listed in the order of the definitions, whichever are made first
    let runs: (ClockAlternativeRun | null)[] = [plan.primary, ...definitions.map(() => null)];
    // the slot of each run, and which slots ran, for a staged generation's manifest
    const run_slots: string[] = ["primary", ...definitions.map(definition => definition.id)];
    const compact = run_slots.map((_, index) => index);
    const arrival_ticks: (number | null)[] = [primary_arrival];
    const searchRanking = (clock: ClockAlternative) => outputSwingRanking(clock, pass);
    const finding = options.search_stage === "find" && currentRegionScope() === undefined;
    const arrive = (index: number) => {
        const listed = listedForFind(runs, pass, model);
        if (!state.found && recommendationOf(listed) !== null) arrival_ticks[index] = ticksSoFar();
        reportClockArrival(runs[index], onArrival, { id: run_slots[index], index }, listed.alternatives);
    };
    const stopped = () => finding && state.found !== undefined;
    const ran = new Set<number>([0]);
    const refused_parts: (CheckedGroupedPart[] | undefined)[] = [plan.composition_parts];
    // the confirmation cut (confirmation-cut.ts), where the options ask for it: a search's checks compared with the stable clock on
    // offer when the stage of searches started, never one a search of the same stage made, as the site's coordinator sends it
    const may_cut = confirmationCutApplies(config, options.confirmation_cut, currentRegionScope() !== undefined);
    const cutOf = (definition: AlternativeDefinition, incumbent: StableClockOnOffer | undefined) => {
        if (open || incumbent === undefined || !may_cut || !onlyWhenNeeded(definition, config, options.search_stage) || definition.fallback === true) return undefined;
        return { maker: definition.id, incumbent, onCut: options.onConfirmationCut };
    };
    const generate = (made: AlternativeDefinition[]) => {
        for (const definition of made) {
            if (stopped()) {
                noteSlot(definition.id, "deferred", "Find already has a qualifying clock");
                continue;
            }
            const { ticket, input } = dispatch(definition.id, 1 + definitions.indexOf(definition));
            const incumbent = input.confirmation_cut?.incumbent;
            const index = ticket.slot;
            current_step = definition.label;
            report();
            // a run made again without the cut starts from the verifications made before the first
            const verified_before = new Map(verification_cache);
            let made_runs = 0;
            const run = madeUnderConfirmationCut(cutOf(definition, incumbent), () => {
                if (made_runs++ > 0) {
                    verification_cache.clear();
                    verified_before.forEach((verified, signature) => verification_cache.set(signature, verified));
                }
                const held_not_made: NotMadeClock[] = [];
                const { value, events } = heldMakerLog(() => timedMaker(definition.id, () => runAlternative(definition, config, logger, report, undefined,
                    verification_cache, clock => { held_not_made.push(clock); }, !plan.context.primary_stable, model)));
                return { run: value.run, keep: () => {
                    refused_parts[index] = value.composition_parts;
                    events.forEach(event => emitMakerLog(() => event));
                    held_not_made.forEach(onNotMade);
                } };
            });
            completed++;
            runs[index] = run;
            ran.add(index);
            arrive(index);
            let child: ClockAlternativeRun | null | undefined;
            if (!nested && smallerAfterParent(definition.id === TIME_STUDY_WINDOWS_MAKER.id, finding, model, input.find_context, run, pass)) {
                const smaller = runPendingSmallerTimeStudy(config, logger, report, undefined, verification_cache, onNotMade,
                    !plan.context.primary_stable, runs, model);
                if (smaller !== undefined && (smaller.run !== null || smaller.composition_parts !== undefined)) {
                    const slot = runs.length;
                    compact[state.smaller] = slot;
                    child = runs[slot] = smaller.run;
                    // its own slot, so the steps after the definitions (composition, region, witness) keep theirs
                    run_slots[slot] = SMALLER_TIME_STUDY_MAKER;
                    ran.add(slot);
                    refused_parts[slot] = smaller.composition_parts;
                    if (smaller.run !== null) arrive(slot);
                } else if (smaller !== undefined) noteSlot(SMALLER_TIME_STUDY_MAKER, "attempted", null, false);
            }
            reply(ticket, run, child);
        }
    };

    // Find can close the queue mid-group. Its manifest still distinguishes policy
    // omissions from eligible tasks skipped after confirmation.
    const group = (kind: Group) => state.slots.filter(t => t.group === kind);
    const definitionOf = (slot: { slot: number }) => definitions[slot.slot - 1];
    const admitted = (kind: "lower" | "search" | "fallback" | "uncounted") => {
        const slots = group(kind);
        if (stopped()) return gate(model, kind, slots, runs, searchRanking, plan.context.window_cycle_ticks, open).tasks.map(definitionOf);
        return slots.filter(t => !state.omissions.some(o => o.id === t.id && o.reason === kind)).map(definitionOf);
    };
    const first_run = group("initial").sort((a, b) => {
        const ids = plan.context.initial_task_ids ?? [];
        return ids.indexOf(a.id) - ids.indexOf(b.id);
    }).map(definitionOf);
    total = 1 + first_run.length;
    generate(first_run);
    const deferred_lower = group("lower").map(definitionOf);
    if (deferred_lower.length > 0) {
        if (admitted("lower").length) {
            if (!open) logger.log(`Fallback (${deferred_lower.length} deferred lower output swing counts): no stable clock with counted wake-ups is on offer.`);
            total += deferred_lower.length;
            generate(deferred_lower);
        } else {
            deferred_lower.forEach(definition => finding ? noteSlot(definition.id, "deferred", "longer output swing count")
                : noteSlot(definition.id, "attempted", null, false));
            logger.log(`Not made (${deferred_lower.map(it => it.label).join(", ")}): a stable clock with counted wake-ups is on offer from the shortest output swing counts.`);
        }
    }
    const searches = group("search").map(definitionOf);
    const searched = admitted("search");
    const not_searched = searches.filter(it => !searched.includes(it));
    total += searched.length;
    generate(searched);
    not_searched.forEach(definition => noteSlot(definition.id, "deferred", "a clock made without a search qualifies for Find (searchesToRun)"));
    if (not_searched.length > 0) {
        logger.log(`Not searched (${not_searched.map(it => it.label).join(", ")}): a clock made without a search qualifies for Find. `
            + "Set overrides.search_for_fewer_wake_ups to search for one with fewer wakeups.");
    }
    // last, a clock for another belt than the config's, where nothing made so far can be selected as stable
    const fallbacks = group("fallback").map(definitionOf);
    if (admitted("fallback").length) {
        total += fallbacks.length;
        generate(fallbacks);
    } else fallbacks.forEach(definition => noteSlot(definition.id, "deferred", "a clock made so far qualifies for Find"));
    // then the swing counts whose wake-ups the long run cannot count, where no stable clock with counted wake-ups is on offer
    const wake_less_fallbacks = group("uncounted").map(definitionOf);
    if (wake_less_fallbacks.length > 0) {
        const wake_less_run = admitted("uncounted");
        if (wake_less_run.length === 0) {
            logger.log(`Not made (${wake_less_fallbacks.map(it => it.label).join(", ")}): a stable clock with counted wake-ups ranks above `
                + "every clock whose wake-ups the long run cannot count.");
        }
        total += wake_less_run.length;
        generate(wake_less_run);
        wake_less_fallbacks.filter(definition => !wake_less_run.includes(definition)).forEach(definition => noteSlot(definition.id, "deferred",
            "a stable clock with counted wake-ups ranks above every clock whose wake-ups the long run cannot count (wakeLessFallbacksToRun)"));
    }
    // and after every other clock, the per-branch clock, composed from their parts on the window cycles of the best two of them,
    // the one they recommend first (their ids in the selection's order)
    const so_far = listWithModel(model, runs, it => it.ranking);
    const ranked_ids = so_far.order.map(index => so_far.alternatives[index].id);
    const fluid = isFluidSetpoint(config);
    if (stopped() && !fluid) noteSlot(COORDINATED_SOURCES_MAKER, "deferred", "Find already has a qualifying clock");
    else if (pending(COORDINATED_SOURCES_MAKER)) {
        const { ticket } = dispatch(COORDINATED_SOURCES_MAKER);
        current_step = COORDINATED_SOURCES_LABEL;
        total++;
        report();
        const run = timedMaker(COORDINATED_SOURCES_MAKER, () =>
            runCoordinatedSourcesTaskWithModel(model, config, coordinatedSourcesInputOfWithModel(model, runs, ranked_ids, refused_parts), { ...options, onProgressDetail: report, onNotMade }, signaturesOf(runs),
                plan.context.regions));
        compact[ticket.slot] = runs.length;
        runs.push(run);
        run_slots.push(COORDINATED_SOURCES_MAKER);
        ran.add(runs.length - 1);
        arrive(runs.length - 1);
        reply(ticket, run);
        completed++;
    } else {
        noteSlot(COORDINATED_SOURCES_MAKER, isExplored("coordinated_sources") ? "excluded" : "inapplicable", fluid ? "a fluid setpoint"
            : ranked_ids.length === 0 ? "no clock is ranked to compose from" : "an explored strategy, made only where explore_strategies asks for it");
    }
    // then, where the build has repeated groups of machines, one group's clocks on every group (region-layer.ts), beside the clocks above;
    // not inside a group's own generation
    const region_input = !fluid && currentRegionScope() === undefined ? regionLayerInputOfWithModel(model, runs, plan.context.regions, it => it.ranking, recommendedForRegions) : null;
    const region_applicable = region_input !== null && regionCutOf(config, region_input.regions) !== null;
    const check = pending(REGION_LAYER_MAKER);
    if (check) send({ kind: "region", ticket: check, applicable: region_applicable });
    const region_deferred = state.omissions.some(o => o.id === REGION_LAYER_MAKER && o.status === "deferred");
    if (region_deferred) {
        logger.log(`Not searched (${REGION_LAYER_LABEL}): a stable clock with counted wakeups is on offer. `
            + "Set overrides.search_for_fewer_wake_ups to search for one with fewer wakeups.");
    }
    if (region_applicable && pending(REGION_LAYER_MAKER)) {
        const { ticket } = dispatch(REGION_LAYER_MAKER);
        current_step = REGION_LAYER_LABEL;
        total++;
        report();
        const run = runRegionLayerTaskWithModel(model, config, region_input, { ...options, onProgressDetail: report }, signaturesOf(runs));
        compact[ticket.slot] = runs.length;
        runs.push(run);
        run_slots.push(REGION_LAYER_MAKER);
        ran.add(runs.length - 1);
        arrive(runs.length - 1);
        reply(ticket, run);
        completed++;
    } else if (region_deferred) noteSlot(REGION_LAYER_MAKER, "deferred", "a stable clock with counted wake-ups is on offer (regionSearchIsNeeded)");
    else {
        noteSlot(REGION_LAYER_MAKER, "inapplicable", fluid ? "a fluid setpoint" : region_input === null ? "no repeated groups of machines"
            : "the repeated groups give no cut (regionCutOf)");
    }

    const witness = state.request.witness;
    const omission = state.omissions.find(o => o.id === TAKT_WITNESS_MAKER);
    if (omission?.reason === "found") noteSlot(TAKT_WITNESS_MAKER, "deferred", "Find already has a qualifying clock");
    else if (witness && pending(TAKT_WITNESS_MAKER)) {
        const { ticket } = dispatch(TAKT_WITNESS_MAKER);
        current_step = witness.label;
        total++;
        report();
        const run = runTaktWitnessOnBuild(config, { ...options, onProgressDetail: report, onNotMade }, signaturesOf(runs), model);
        compact[ticket.slot] = runs.length;
        runs.push(run);
        run_slots.push(TAKT_WITNESS_MAKER);
        ran.add(runs.length - 1);
        arrive(runs.length - 1);
        reply(ticket, run);
        completed++;
    } else {
        const holds = omission?.reason === "holds";
        noteSlot(TAKT_WITNESS_MAKER, holds ? "deferred" : "inapplicable",
            holds ? "a listed clock holds (taktWitnessTaskOf)" : "the build is not eligible (taktWitnessEligible)");
    }

    if (currentRegionScope() === undefined) noteStagedRanked(runs);
    if (finding || options.search_stage === "improve") noteSlot(TIGHTEN_SELECTED_MAKER, "excluded", "this stage leaves clocks untightened");
    else if (currentRegionScope() === undefined && open) noteSlot(TIGHTEN_SELECTED_MAKER, "excluded", "layer 2 does no tightening: tightening belongs to Optimize");
    else if (currentRegionScope() === undefined) {
        const combined = listWithModel(model, runs, searchRanking, false, pass && (clock => qualifiesAtOutputWait(clock, pass.wait)));
        const selected = combined.alternatives[combined.selected_index];
        const task = pending(TIGHTEN_SELECTED_MAKER);
        if (task?.input !== undefined) {
            const input = task.input;
            const original = selected.result;
            const count = (original.modulo_blueprint ?? original.blueprint).entities.length;
            const tightened = withoutFindPreview(() => tightenSelectedOnBuild(config, input, { ...options, onProgressDetail: undefined }, count, model));
            noteSlot(TIGHTEN_SELECTED_MAKER, "attempted", null, tightened !== null);
            if (tightened !== null && stagedCaptureOn()) {
                // the clock tightening puts in place of the selected one: the selected clock stays in the staged pool
                for (const clock of tightened.alternatives) {
                    captureForStaged({ kind: "tightened", maker: TIGHTEN_SELECTED_MAKER, signature: tightened.signature, clock, replaces: selected });
                }
            }
            if (tightened !== null) {
                const replaced = replaceAlternativeInRuns(runs, tightened, selected);
                if (replaced !== runs) withoutFindPreview(() => reportClockArrival(tightened, onArrival));
                runs = replaced;
            }
            reply(task, tightened);
        } else noteSlot(TIGHTEN_SELECTED_MAKER, "inapplicable", selected === undefined ? "no clock is selected" : "the selected clock gives no tightening task");
    }

    // the explored strategies last, from the same runs: the selection below is of the shipped runs only
    const explored = options.explore_strategies !== true ? undefined : withoutFindPreview(() => exploredRuns(model, { config, logger, report,
        definitions: all_definitions.filter(it => isExplored(it.strategy)), shipped: runs, refused_parts, ranked_ids, verification_cache,
        settle_unstable: !plan.context.primary_stable, options }));

    current_step = "Done";
    report();
    if (stagedCaptureOn() && currentRegionScope() === undefined) noteStagedRuns(runs.map((run, index) => ({ slot: run_slots[index], run, ran: ran.has(index) })));
    // Intermediate waits return a local listing only. Completed passes use the
    // planner's occurrence offsets to recover the exact assessed objects.
    if (state.status !== "complete" && state.status !== "next-pass" && !attempt.finish) {
        throw Error("Ordinary pass ended with outstanding work");
    }
    const found = state.found;
    const find_note = found ? {
        slot: { id: found.id, index: compact[found.slot] }, pass: pass?.wait ?? null,
        ticks: arrival_ticks[compact[found.slot]], clock: found.clock, labels: found.labels,
    } : null;
    const ranked = state.result ? richListing(state, runs, compact) : listWithModel(model, runs, searchRanking, !nested,
        pass === undefined ? undefined : clock => qualifiesAtOutputWait(clock, pass.wait));
    // each clock's "what changes it" names another clock of this result that holds with all the copies (checked-lanes.ts)
    const combined = { ...ranked, alternatives: withOtherClocks(ranked.alternatives, ranked.selected_index, config.setpoint.copies) };
    // a layer 2 pass lists nothing: the log's result events are those of the generation's own selection
    if (makerLogOn() && !open) for (const event of resultEvents(config, combined, logger)) emitMakerLog(() => event);
    return {
        ...combined, find_note, recommendation: state.result ? state.result.recommendation : recommendationOf(combined),
        ...(plan.context.output_swing_skipped === undefined ? {} : { output_swing_skipped: plan.context.output_swing_skipped }),
        lanes: buildLanesOf(config),
        ...localFeedsField(config, logger),
        skipped_searches: [...not_searched.map(it => it.label), ...(region_deferred ? [REGION_LAYER_LABEL] : [])],
        ...startDependenceSummary(config, combined.alternatives),
        not_made,
        why_not_stable: whyNotStableOf(config, combined.alternatives, combined.selected_index, not_made),
        ...(explored !== undefined && { explored: exploredClocksOf(combined.alternatives[combined.selected_index], explored.runs, explored.same_as_shipped, model) }),
    };
}

/**
 * Makes the clocks of the explored strategies (`STRATEGY_STATUS`), each one whether or not a shipped run would have waited for it: an
 * explore generation is asked for to see them. They are made after every shipped run and read what those made, so that nothing they make
 * reaches a shipped run; a clock a shipped run made too is not assessed again.
 */
function exploredRuns(model: PreferenceModel, input: {
    config: Config;
    logger: Logger;
    report: (detail?: string) => void;
    definitions: AlternativeDefinition[];
    shipped: (ClockAlternativeRun | null)[];
    refused_parts: (CheckedGroupedPart[] | undefined)[];
    /** The ids of the shipped runs' clocks in the selection's order, the one they recommend first, which Coordinated Sources composes from when it is explored */
    ranked_ids: readonly string[];
    verification_cache: Map<string, VerificationAssessment>;
    settle_unstable: boolean;
    options: GenerateClockOptions;
}): { runs: (ClockAlternativeRun | null)[]; same_as_shipped: string[] } {
    const { config, logger, report, options } = input;
    // a copy: what an explored run learns about a clock is not looked up by a shipped run
    const verification_cache = new Map(input.verification_cache);
    const shipped_signatures = signaturesOf(input.shipped);
    const same_as_shipped: string[] = [];
    const runs: (ClockAlternativeRun | null)[] = [];
    const made = (id: string, run: ClockAlternativeRun | null) => {
        if (run !== null && run.alternatives.length === 0) same_as_shipped.push(id);
        runs.push(run);
    };
    for (const definition of input.definitions) {
        report(definition.label);
        // not_made is the shipped runs' list, which says why the selected clock is not stable
        const run = inStagedSlot(definition.id, () =>
            runAlternative(definition, config, logger, report, new Set(shipped_signatures), verification_cache, undefined, input.settle_unstable, model).run);
        noteSlot(definition.id, "attempted", null, run !== null);
        made(definition.id, run);
    }
    if (isExplored("coordinated_sources") && input.ranked_ids.length > 0) {
        report(COORDINATED_SOURCES_LABEL);
        const run = inStagedSlot(COORDINATED_SOURCES_MAKER, () => runCoordinatedSourcesTaskWithModel(model, config,
            coordinatedSourcesInputOfWithModel(model, input.shipped, input.ranked_ids, input.refused_parts), { ...options, onProgressDetail: report, onNotMade: undefined }, shipped_signatures));
        noteSlot(COORDINATED_SOURCES_MAKER, "attempted", null, run !== null);
        made(COORDINATED_SOURCES_MAKER, run);
    }
    return { runs, same_as_shipped };
}
