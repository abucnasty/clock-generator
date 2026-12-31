import { openOrdinaryModel, clockCost, listWithModel, costKey, signaturesOf, type PreferenceModel } from '../search';
import { copiesRecoveryCoverage, aggregateRecoveryCoverage } from '../assessment';
import { NoAllowedOutputSwingCount, qualifiesAtOutputWait, withOutputWaitEvidence } from '../generate/output-swing-pass';
import { rateDecimal, rateText } from '../../config/setpoint-rate';
import { judgedStartOf } from '../../config/schema';
import { InserterCoverageError, LaneCapacityError } from '../../config/errors';
import { FeasibilityError, type Config } from '../../config';
import { withoutOutsideSupply } from '../../config/outside-supply';
import { primaryBlueprintInExport } from '../installation';
import type { InserterCounters } from '../wake-ups/inserter-counters';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { default_logger, type Logger } from '../../common/logger';
import { isFluidSetpoint } from '../../config/setpoint-check';
import { coordinatedSourcesInputOfWithModel, type CheckedGroupedPart, type CoordinatedSourcesInput } from '../candidates/coordinated-sources-parts';
import { coordinatedSourcesClock } from '../candidates/coordinated-sources';
import { checkedSwingsOf } from '../candidates/round-robin-polling-primitive-policy';
import type { SourcesEnd } from '../candidates/sources-end';
import type { StrategyRef } from '../clock/clock-strategy';
import { onWindowCycles } from '../search/ordinary/coordinated-sources';
import { withNotAdmitted, type NotAdmittedPart } from '../candidates/coordinated-sources-groups';
import { BlueprintGenerationResult, GenerateClockOptions, fractionalSwingsOf } from '../plan/unclocked-run-types';
import { unclockedRun } from '../plan/unclocked-run-build';
import { withoutShortStartMemo, withRunMemo } from '../plan/run-memo';
import { CodedError, emitMakerLog, heldMakerLog, noteTaktStep, reasonOf, taktStepOf, timedMaker, type MakerLogEvent } from '../run-log/maker-log';
import { ClockWindowCycleLimitError } from '../plan/clock-window-cycle-limit';
import { outputWitnessClock } from '../plan/takt-output-witness';
import { witnessRefusal } from '../plan/takt-output-witness-helpers';
import { canTightenSelected, TIGHTEN_SELECTED_MAKER, type PrescreenedTightening, type TightenSelectedInput } from '../generate/tighten-selected-task';
import { preTightenInPasses, tightenInPasses } from '../generate/tighten-verified-clock';
import { checkFinishedClock, everyStartCheck, type FinishedClock } from '../trial/selected-clock-check';
import type { SerializableClockWindows } from '../clock/clock';
import { TAKT_WITNESS_LABEL, TAKT_WITNESS_MAKER, taktWitnessEligible } from './takt-witness-task';
import { madeCompositionEvent, notMadeEvent } from '../run-log/maker-log-events';
import { hasStockTheClockDoesNotSet } from '../wake-ups/wake-ups-from-starts';
import { startDependenceNotChecked } from '../trial/start-dependence';
import { containerDeadlockRiskText } from '../explain/container-deadlock-risk';
import { NotMadeClock, WhyNotStable, whyNotStable, whyNotStableClockOf } from '../explain/why-not-stable';
import { withBuildFeeders } from '../shared-lanes/copies-verdict';
import { withLaneCheckObserver, withLaneCheckScope } from '../shared-lanes/lane-check-observer';
import { buildRegionsOf, currentBuildRegions, withBuildRegions, type BuildRegions } from '../graph/build-regions';
import { currentRegionScope } from '../candidates/region-lift';
import { EntityRouteError } from '../clock/enable-control-router';
import { entityNamesInSentence } from '../names/build-names';
import { beltBufferChestIdsOf } from '../../config/belt-buffer';
import { modelLanesOf } from '../shared-lanes/shared-lane-lanes';
import { inFindMaker, withdrawFindMaker } from '../run-log/find-production-preview';
import { COORDINATED_SOURCES_DESCRIPTION, COORDINATED_SOURCES_LABEL, COORDINATED_SOURCES_MAKER, keepsDecidersOf, keepsExportCount, keepsWindowMergeCost, quietOptions, sharedLaneLossNote, shouldRecordProof, windowMergeCostOf } from './alternatives-types';
import type { AlternativeDefinition, ClockAlternative, ClockAlternativeRun, ClockAlternativesResult } from './alternatives-types';
import { runAlternativeOfWithModel } from './alternatives-run-one';
import { isExplored, type ExploredNotMade } from './explore';
import { withEntityNames } from '../names/entity-keys-in-text';
import { inStagedSlot, noteStagedSlot } from './staged-capture';
import type { VerificationAssessment } from './alternatives-definitions';
import { regressesAgainst, runAlternative } from './alternatives-plan';

/**
 * Makes the per-branch clock (candidates/coordinated-sources.ts) from the parts of the runs before it and the clock they recommend
 * (`coordinatedSourcesInputOf`), checked as every alternative is; listed only where it is stable and another clock than those runs'
 * (`assessed_signatures`). A clock made that is not stable is not listed: it goes to `options.on_not_made` with what its check
 * found, and the task gives null. Null also where there is nothing to compose, and where the clock composed is one of those runs':
 * each goes to `options.on_not_made` too, with the parts whose windows were not taken and why.
 *
 * It is made on the window cycle of each clock of the input (`onWindowCycles`), around that clock, and the run listed is the one
 * whose clock the selection puts first, of equals the earlier window cycle's. Its `not_made` entries and its log are the ones
 * given, those of the first window cycle where none is listed; of the other window cycles the log keeps only the compositions
 * judged before the end (not `final`).
 */
export function runCoordinatedSourcesTask(
    given: Config,
    input: CoordinatedSourcesInput,
    options: GenerateClockOptions = {},
    assessed_signatures: readonly string[] = [],
    /** The detection of the build (`ClockAlternativeContext.regions`); made again where it is not given and no generation running has it */
    regions?: BuildRegions,
    onEnd?: (end: SourcesEnd) => void,
): ClockAlternativeRun | null {
    return withRunMemo(() => withBuildFeeders(given, () => {
        const config = withoutOutsideSupply(given);
        return withBuildRegions(regions ?? currentBuildRegions() ?? buildRegionsOf(config), () =>
            runCoordinatedSourcesOnBuild(openOrdinaryModel(), config, input, options, assessed_signatures, onEnd));
    }), undefined, undefined, shouldRecordProof(given, options));
}

/**
 * `runCoordinatedSourcesTask` inside a generation of the build that is running: `config` is the build without its outside supply, and the
 * generation has set the run memo, the feeders and the regions. An entry that sets the feeders from such a `config` would find none.
 * `onEnd` is given the settings the search ended on, once: those of the clock listed, else the first a search on one of the window
 * cycles ended on. It is not called where no search got to the settings, as where no source has a choice.
 */
export function runCoordinatedSourcesOnBuild(model: PreferenceModel, config: Config, input: CoordinatedSourcesInput, options: GenerateClockOptions,
    assessed_signatures: readonly string[], onEnd?: (end: SourcesEnd) => void): ClockAlternativeRun | null {
    if (input.wider === undefined) return coordinatedSourcesOnWindowCycles(model, config, input, options, assessed_signatures, onEnd);
    const compose = (trial: CoordinatedSourcesInput) => {
        const not_made: NotMadeClock[] = [];
        let end: SourcesEnd | undefined;
        const { value, events } = heldMakerLog(() => coordinatedSourcesOnWindowCycles(model, config, trial, {
            ...options, onNotMade: options.onNotMade && (clock => not_made.push(clock)),
        }, assessed_signatures, it => { end = it; }));
        return { value, end, keep: () => {
            events.forEach(event => emitMakerLog(() => event));
            not_made.forEach(clock => options.onNotMade?.(clock));
            return value;
        } };
    };
    const tight = compose(input);
    const wide = compose(input.wider);
    const narrowed = tight.value?.alternatives[0];
    const original = wide.value?.alternatives[0];
    const [kept, other] = original && (!narrowed || regressesAgainst(narrowed, original)) ? [wide, tight] : [tight, wide];
    const end = kept.end ?? other.end;
    if (end !== undefined) onEnd?.(end);
    return kept.keep();
}






function coordinatedSourcesOnWindowCycles(
    model: PreferenceModel,
    config: Config,
    input: CoordinatedSourcesInput,
    options: GenerateClockOptions,
    assessed_signatures: readonly string[],
    onEnd?: (end: SourcesEnd) => void,
): ClockAlternativeRun | null {
    {
        const tried: { not_made: NotMadeClock[]; events: MakerLogEvent[]; end?: SourcesEnd }[] = [];
        const listed = onWindowCycles(input, around => {
            const not_made: NotMadeClock[] = [];
            const onNotMade = options.onNotMade === undefined ? undefined : (clock: NotMadeClock) => { not_made.push(clock); };
            let end: SourcesEnd | undefined;
            const { value, events } = heldMakerLog(() => coordinatedSourcesRunOf(model, config, around, { ...options, onNotMade }, assessed_signatures, it => { end = it; }));
            tried.push({ not_made, events, end });
            return value;
        }, runs => {
            const { alternatives, selected_index } = listWithModel(model, [...runs], it => it.ranking);
            return runs.findIndex(run => run.alternatives.includes(alternatives[selected_index]));
        });
        const kept = listed?.index ?? 0;
        const end = tried[kept]?.end ?? tried.find(it => it.end !== undefined)?.end;
        if (end !== undefined) onEnd?.(end);
        tried.forEach(({ not_made, events }, index) => {
            for (const event of events) {
                if (index === kept || (event.event === "composition" && event.final !== true)) emitMakerLog(() => event);
            }
            if (index === kept) not_made.forEach(clock => options.onNotMade?.(clock));
        });
        return listed?.made ?? null;
    }
}






/** The per-branch clock composed around the input's recommended clock, on its window cycle (see `runCoordinatedSourcesTask`) */
function coordinatedSourcesRunOf(
    model: PreferenceModel,
    config: Config,
    input: CoordinatedSourcesInput,
    options: GenerateClockOptions,
    assessed_signatures: readonly string[],
    onEnd: (end: SourcesEnd) => void,
): ClockAlternativeRun | null {
    const logger = options.logger ?? default_logger;
    const quiet = quietOptions(options, logger, options.onProgressDetail);
    const beside_sources = input.parts.find(part => part.alternative_id === input.recommended_id)?.strategy;
    let not_admitted: readonly NotAdmittedPart[] = [];
    const onNotMade = options.onNotMade === undefined ? undefined
        : (clock: NotMadeClock) => options.onNotMade!({ ...clock, reason: withNotAdmitted(clock.reason, not_admitted) });
    const run = runAlternativeOfWithModel(model, coordinatedSourcesDefinition(beside_sources,
        () => coordinatedSourcesClock(config, input, { ...quiet, logger }, it => { not_admitted = it; }, onEnd)),
        config, logger, options.onProgressDetail, new Set(assessed_signatures), undefined, onNotMade, false);
    const listed = run?.alternatives.filter(it => it.verdict === "stable") ?? [];
    if (run !== null && run.alternatives.length === 0) {
        onNotMade?.({ id: COORDINATED_SOURCES_MAKER, label: COORDINATED_SOURCES_LABEL, reason: "Made, and the same clock as one made before it, which is listed." });
        emitMakerLog(() => ({ event: "composition", outcome: "dropped", final: true, parts: null, reason: reasonOf("same_as_listed_clock") }));
        if (onNotMade !== undefined) emitMakerLog(() => notMadeEvent(COORDINATED_SOURCES_MAKER, reasonOf("same_as_listed_clock")));
    }
    if (run !== null && run.alternatives.length > 0 && listed.length === 0) {
        options.onNotMade?.({ id: COORDINATED_SOURCES_MAKER, label: COORDINATED_SOURCES_LABEL, reason: notStableReason(run.alternatives) });
    }
    // the clock made is listed where it is stable, and otherwise logged with what the checks found of it: the clocks the copies drop are here
    if (run !== null) {
        for (const alternative of run.alternatives) {
            const not_stable = reasonOf("not_stable", { verdict: alternative.verdict });
            emitMakerLog(() => madeCompositionEvent(config, alternative, alternative.verdict === "stable" ? "listed" : "dropped", alternative.verdict === "stable" ? null : not_stable));
        }
        if (run.alternatives.length > 0 && listed.length === 0 && options.onNotMade !== undefined) {
            emitMakerLog(() => notMadeEvent(COORDINATED_SOURCES_MAKER, reasonOf("not_stable", { verdict: run.alternatives[0].verdict })));
        }
    }
    return run === null || listed.length === 0 ? null : { ...run, alternatives: listed };
}






/** How a clock of Coordinated Sources is listed; `beside_sources` is the strategy of the clock it is composed around */
export function coordinatedSourcesDefinition(beside_sources: StrategyRef | undefined, run: AlternativeDefinition["run"], description = COORDINATED_SOURCES_DESCRIPTION): AlternativeDefinition {
    return { id: COORDINATED_SOURCES_MAKER, label: COORDINATED_SOURCES_LABEL, description, strategy: "coordinated_sources",
        ...(beside_sources !== undefined && { beside_sources }), run };
}

/** What the check found of a clock made that is not stable, for its entry in `not_made`: each alternative made, on its window cycle */
function notStableReason(alternatives: readonly ClockAlternative[]): string {
    return alternatives.map(({ id, result, assessment }) => {
        const found = (assessment.holds ? "" : " It does not reach its expected output.")
            + (assessment.start_dependence !== null && assessment.start_dependence.verdict !== "stable" ? " It does not reach it from every start." : "")
            + sharedLaneLossNote(assessment.shared_lane_losses ?? [])
            + (assessment.disturbance_trial?.survives === false ? " It does not get back from a loss." : "");
        return `${alternatives.length > 1 ? `${id}: m` : "M"}ade on ${Number(result.simulation_duration.ticks.toFixed(3))} ticks and not stable.${found}`;
    }).join(" ");
}






/** Runs the final whole-build task after the caller has checked the combined shipped listings. */
export function runTaktWitnessTask(
    configuration: Config,
    options: GenerateClockOptions = {},
    assessed_signatures: readonly string[] = [],
): ClockAlternativeRun | null {
    if (currentRegionScope() !== undefined || !taktWitnessEligible(configuration, {
        shared_windows: options.shared_windows,
        ...(isFluidSetpoint(configuration) && { is_fluid_setpoint: true }),
    })) return null;

    return withRunMemo(() => withBuildFeeders(configuration, () => {
        const config = withoutOutsideSupply(configuration);
        return withBuildRegions(buildRegionsOf(config), () => runTaktWitnessOnBuild(config, options, assessed_signatures, openOrdinaryModel()));
    }), undefined, undefined, shouldRecordProof(configuration, options));
}






export function runTaktWitnessOnBuild(config: Config, options: GenerateClockOptions, assessed_signatures: readonly string[], model: PreferenceModel = openOrdinaryModel()): ClockAlternativeRun | null {
    return timedMaker(TAKT_WITNESS_MAKER, () => {
        const logger = options.logger ?? default_logger;
        const label = TAKT_WITNESS_LABEL;
        const refuse = (error: CodedError) => {
            logger.log(`${label}: ${error.message}`);
            options.onNotMade?.({ id: TAKT_WITNESS_MAKER, label, reason: error.message });
            emitMakerLog(() => notMadeEvent(TAKT_WITNESS_MAKER, error.reason));
            return null;
        };
        const refuseRunError = (error: unknown) => {
            if (error instanceof NoAllowedOutputSwingCount) return null;
            if (error instanceof CodedError) return refuse(error);
            if (error instanceof EntityRouteError || error instanceof ClockWindowCycleLimitError || error instanceof LaneCapacityError
                || error instanceof FeasibilityError || error instanceof InserterCoverageError) {
                const cause = error.message;
                return refuse(new CodedError(cause, reasonOf("takt_witness_unproved", { cause })));
            }
            throw error;
        };
        let witness: ReturnType<typeof outputWitnessClock>;
        try {
            if (config.inserters.some(arm => arm.overrides?.enable_control?.mode === "CLOCKED"
                || arm.overrides?.enable_control?.mode === "CONDITIONAL")
                || config.drills?.configs.some(drill => drill.overrides?.enable_control?.mode === "CLOCKED")) {
                witnessRefusal("The build has a configured enable rule that the output clock cannot preserve.");
            }
            witness = inFindMaker(TAKT_WITNESS_MAKER, () => outputWitnessClock(unclockedRun(config, options), options));
        } catch (error) {
            withdrawFindMaker(TAKT_WITNESS_MAKER, error instanceof NoAllowedOutputSwingCount ? "skipped" : "exception");
            return refuseRunError(error);
        }
        const shared_recovery_needed = modelLanesOf(config).some(lane => lane.shared);
        for (const make of [() => witness.compiled, witness.qualifyOutputOnly]) {
            let result: BlueprintGenerationResult | undefined;
            try {
                result = inFindMaker(TAKT_WITNESS_MAKER, make);
            } catch (error) {
                withdrawFindMaker(TAKT_WITNESS_MAKER, error instanceof NoAllowedOutputSwingCount ? "skipped" : "exception");
                return refuseRunError(error);
            }
            if (result === undefined) continue;
            const run = runAlternativeOfWithModel(model, {
                id: TAKT_WITNESS_MAKER, label, strategy: "batched_swings",
                description: result.output_witness?.feed_gates
                    ? "Times the target output inserters and verified supply inserters together."
                    : "Times the target output inserters and leaves the verified supply inserters always on.",
                run: () => result,
            }, config, logger, options.onProgressDetail, new Set(assessed_signatures));
            if (run === null) {
                if (result !== witness.compiled) return null;
                continue;
            }
            const alternatives = run.alternatives.filter(clock =>
                clock.assessment.holds && clock.verdict === "stable"
                && aggregateRecoveryCoverage(clock.assessment) === "complete"
                && (!shared_recovery_needed || copiesRecoveryCoverage(clock.assessment.disturbance_trial?.on_copies) === "complete"));
            if (alternatives.length > 0) {
                return { ...run, alternatives: alternatives.map(clock => ({ ...clock, id: `${clock.id}_witness`, maker: TAKT_WITNESS_MAKER })) };
            }
            if (result === witness.compiled) {
                logger.debug(`Supply clock did not pass recovery: ${JSON.stringify(run.alternatives.map(clock => ({
                    verdict: clock.verdict, recovery: clock.assessment.disturbance_trial,
                })))}`);
            }
        }
        const cause = "The output clock did not pass the recovery trials.";
        return refuse(new CodedError(cause, reasonOf("takt_witness_unproved", { cause })));
    });
}






/** The signatures of every run and the runs listed after it, for a run that must not make one of their clocks again */
/** Build the same small task input for an in-process run or a worker listing. */
export function tightenSelectedInputOf(alternative: ClockAlternative, output_swing_wait?: number): TightenSelectedInput | undefined {
    if (!canTightenSelected(alternative)) return undefined;
    const { result, assessment, id, maker, label, description, verdict, strategy, belt } = alternative;
    const wake_ups = assessment.wake_ups_per_minute!;
    const { ticks: period, exact_ticks } = result.simulation_duration;
    const { clock_windows, used_terminal_swing_count, used_lcm, always_on_reasons, coordinated_sources, region_layer,
        search, fuel_hand_room_ticks, chest_drills, unplanned_inserter_clocks, unused_machines, derived_clock_windows, metered_takers,
        round_robin_polling, window_maker, pickups_from_entry, metered_input_windows, metered_output_windows, staggered_input_windows,
        region_copies } = result;
    return { id, maker, label, description, verdict, strategy, belt, period, wake_ups, clock_windows, used_terminal_swing_count,
        used_lcm, always_on_reasons, coordinated_sources, region_layer, search, fuel_hand_room_ticks, chest_drills, unplanned_inserter_clocks,
        ...(unused_machines !== undefined && { unused_machines }),
        derived_clock_windows, metered_takers, round_robin_polling, window_maker, pickups_from_entry, as_built_holds: true,
        ...(metered_input_windows && { metered_input_windows }), ...(metered_output_windows && { metered_output_windows }),
        ...(staggered_input_windows && { staggered_input_windows }), ...(region_copies && { region_copies }),
        ...fractionalSwingsOf(result.output_cycle_plan, exact_ticks),
        ...(checkedSwingsOf(result).terminal_swing_count === undefined && { finds_output_swings: true as const }),
        disturbance_trial: assessment.disturbance_trial, shared_lane_losses: assessment.shared_lane_losses,
        beside_sources: alternative.beside_sources,
        ...(output_swing_wait === undefined ? {} : { output_swing_wait }),
        wired_inserters: result.schedule.inserter_combinators.flatMap(decider => decider.inserter_ids) };
}






/**
 * A tightened clock is taken only when it is no worse than the clock it was tightened from on any count, and keeps that clock's
 * window deciders: inserters that shared one still share one, with no more deciders and no more signals a minute from them.
 * When the clock uses a Slice 3 edit, its first exported blueprint also fits the untightened clock's combinator count.
 * `counted_before` are the counters of the clock it was tightened from, on the same kind of run as the clock's own.
 */
export function acceptsTightenedClock(selected: TightenSelectedInput, clock: ClockAlternative, needs_sampled_starts: boolean,
    counted_before: InserterCounters | undefined, export_baseline?: { combinators: number | undefined }): boolean {
    const { assessment } = clock;
    const loss = assessment.disturbance_trial;
    const baseline = selected.disturbance_trial;
    const copies = loss?.on_copies;
    const baseline_copies = baseline?.on_copies;
    const recoversAsBefore = (before: number | null | undefined, after: number | null | undefined) =>
        before == null || (after != null && after <= before);
    return clock.verdict === selected.verdict && assessment.holds
        && (selected.output_swing_wait === undefined || qualifiesAtOutputWait(clock, selected.output_swing_wait))
        && (!needs_sampled_starts || assessment.wake_ups_from_starts !== undefined)
        && costKey(clock.ranking) < costKey({ wake_ups_per_minute: selected.wake_ups })
        && (baseline?.survives !== true || loss?.survives === true)
        && (loss?.not_tried ?? []).every(trial => baseline?.not_tried?.includes(trial))
        && (baseline_copies?.survives !== true || copies?.survives === true)
        && (copies?.not_tried === undefined || copies.not_tried === baseline_copies?.not_tried)
        && recoversAsBefore(baseline_copies?.recovered_after_window_cycles, copies?.recovered_after_window_cycles)
        && (assessment.shared_lane_losses?.length ?? 0) <= (selected.shared_lane_losses?.length ?? 0)
        && keepsDecidersOf(selected, clock, counted_before)
        && (export_baseline === undefined || keepsExportCount(clock.result, export_baseline.combinators));
}






export function preTightenSelectedOnBuild(config: Config, selected: TightenSelectedInput, options: GenerateClockOptions,
    export_count?: number, model: PreferenceModel = openOrdinaryModel()): { run: ClockAlternativeRun | null; prescreened?: PrescreenedTightening } {
    return withLaneCheckScope("tighten", () => preTightenSelectedOn(model, config, selected, options, export_count));
}

export function tightenSelectedOnBuild(config: Config, selected: TightenSelectedInput, options: GenerateClockOptions,
    export_count?: number, model: PreferenceModel = openOrdinaryModel()): ClockAlternativeRun | null {
    // its checks of the shared lanes are the tightening's (lane-check-observer.ts)
    return withLaneCheckScope("tighten", () => tightenSelectedOn(model, config, selected, options, export_count));
}






/** The checks of a second tightening (`checked_as`). Each distinct clock gets each of them once. */
function checksOfSecondTightening(config: Config, checked_as: FinishedClock, logger: Logger) {
    const once = (test: (clock: FinishedClock) => boolean) => {
        const known = new Map<string, boolean>();
        return (clock_windows: SerializableClockWindows): boolean => {
            const key = JSON.stringify(clock_windows);
            const answer = known.get(key) ?? test({ ...checked_as, clock_windows });
            known.set(key, answer);
            return answer;
        };
    };
    return {
        /** Whether a step does not pass the check of the selected clock. One without an answer does not */
        refuses: once(clock => checkFinishedClock(config, clock, logger).answer !== "holds"),
        /** Asked last, since it takes the most runs: the check of the selected clock tries only a sample of the starts */
        holdsFromEveryStart: once(everyStartCheck(config, logger)),
    };
}

function makeTightenCallbacks(model: PreferenceModel, config: Config, selected: TightenSelectedInput, options: GenerateClockOptions,
    export_count?: number) {
    const logger = options.logger ?? default_logger;
    const needs_sampled_starts = hasStockTheClockDoesNotSet(createEntityRegistryFromConfig(config));
    const takt_step = taktStepOf(selected.clock_windows);
    const export_baseline = { combinators: export_count };
    let baseline_blueprint = selected.baseline_blueprint;
    const checks = selected.checked_as && checksOfSecondTightening(config, selected.checked_as, logger);
    const legacy_export = export_count === undefined && baseline_blueprint === undefined ? export_baseline : undefined;
    const acceptOf = (result: BlueprintGenerationResult, from: TightenSelectedInput, counted_before: InserterCounters | undefined,
        uses_slice_three: boolean, skip_merge?: boolean) => {
        const run = runAlternativeOfWithModel(model, {
            id: selected.maker, label: selected.label, description: selected.described_as ?? selected.description,
            strategy: selected.strategy.id ?? "coordinated_sources", beside_sources: selected.beside_sources,
            tightened_listing: selected.described_as === undefined ? selected : { ...selected, description: undefined },
            ...(uses_slice_three && { keep_merge_cost: true }), ...(skip_merge && { skip_merge: true }),
            refusesMerge: checks?.refuses, run: () => result,
        }, config, logger, options.onProgressDetail, undefined, undefined, undefined, false);
        const clock = run?.alternatives[0];
        if (uses_slice_three && baseline_blueprint !== undefined) {
            export_baseline.combinators = primaryBlueprintInExport(baseline_blueprint)?.entities.length;
            baseline_blueprint = undefined;
        }
        if (clock === undefined || !acceptsTightenedClock(from, clock, needs_sampled_starts, counted_before,
            uses_slice_three ? export_baseline : undefined)) return null;
        if (skip_merge) return run;
        const baseline = selected.merged_baseline;
        if (uses_slice_three && baseline !== undefined) {
            // Check the version that will replace the original run's verified merge.
            // Without M0's as-built counters there is no measured inserter signal limit, so the cost check refuses the edit.
            const shipped = windowMergeCostOf(run?.merged_windows?.[0] ?? clock);
            if (!keepsWindowMergeCost(baseline, shipped) || costKey(shipped) >= costKey(baseline)) return null;
        }
        const shipped = run?.merged_windows?.[0] ?? clock;
        if (checks?.holdsFromEveryStart(shipped.result.clock_windows) === false) return null;
        if (takt_step !== undefined) noteTaktStep(clock.result.clock_windows, takt_step);
        return run;
    };
    const nextOf = (run: ClockAlternativeRun) => tightenSelectedInputOf(run.alternatives[0], selected.output_swing_wait);
    const wakeOf = (run: ClockAlternativeRun) => clockCost((run.merged_windows?.[0] ?? run.alternatives[0]).ranking) ?? undefined;
    return { input: { config, selected, options, logger, legacy_export, refuses: checks?.refuses }, acceptOf, nextOf, wakeOf };
}

function preTightenSelectedOn(model: PreferenceModel, config: Config, selected: TightenSelectedInput, options: GenerateClockOptions,
    export_count?: number): { run: ClockAlternativeRun | null; prescreened?: PrescreenedTightening } {
    return timedMaker(TIGHTEN_SELECTED_MAKER, () => withoutShortStartMemo(() => {
        const { input, acceptOf, nextOf, wakeOf } = makeTightenCallbacks(model, config, selected, options, export_count);
        try {
            const { value, prescreened } = preTightenInPasses(input, acceptOf, nextOf, wakeOf);
            return { run: value, prescreened };
        } catch (error) {
            if (error instanceof EntityRouteError) return { run: null };
            throw error;
        }
    }));
}

function tightenSelectedOn(model: PreferenceModel, config: Config, selected: TightenSelectedInput, options: GenerateClockOptions,
    export_count?: number): ClockAlternativeRun | null {
    return timedMaker(TIGHTEN_SELECTED_MAKER, () => withoutShortStartMemo(() => {
        const { input, acceptOf, nextOf, wakeOf } = makeTightenCallbacks(model, config, selected, options, export_count);
        try {
            // the last clock is held to the selected one, or to the clock its pass started from where that was accepted before (passesOf)
            return tightenInPasses(input, acceptOf, nextOf, wakeOf);
        } catch (error) {
            if (error instanceof EntityRouteError) return null;
            throw error;
        }
    }));
}

/** A stateless worker screens the best pre-composition clock, confirming only a 0-wakeup result and returning prescreened checkpoints otherwise. */
export function runPreTightenTask(configuration: Config, selected: TightenSelectedInput, options: GenerateClockOptions = {}): { run: ClockAlternativeRun | null; prescreened?: PrescreenedTightening } {
    if (currentRegionScope() !== undefined) return { run: null };
    return withLaneCheckObserver(options.onLaneCheck, options.logger, () => withRunMemo(() => withBuildFeeders(configuration, () => {
        const config = withoutOutsideSupply(configuration);
        return withBuildRegions(buildRegionsOf(config), () => selected.output_swing_wait === undefined
            ? preTightenSelectedOnBuild(config, selected, options, undefined, openOrdinaryModel())
            : withOutputWaitEvidence(config, () => preTightenSelectedOnBuild(config, selected, options, undefined, openOrdinaryModel())));
    }), undefined, undefined, shouldRecordProof(configuration, options)));
}






/** A stateless worker runs just the selected whole-build clock. */
export function runTightenSelectedTask(configuration: Config, selected: TightenSelectedInput, options: GenerateClockOptions = {}): ClockAlternativeRun | null {
    if (currentRegionScope() !== undefined) return null;
    return withLaneCheckObserver(options.onLaneCheck, options.logger, () => withRunMemo(() => withBuildFeeders(configuration, () => {
        const config = withoutOutsideSupply(configuration);
        return withBuildRegions(buildRegionsOf(config), () => selected.output_swing_wait === undefined
            ? tightenSelectedOnBuild(config, selected, options, undefined, openOrdinaryModel())
            : withOutputWaitEvidence(config, () => tightenSelectedOnBuild(config, selected, options, undefined, openOrdinaryModel())));
    }), undefined, undefined, shouldRecordProof(configuration, options)));
}

/** The start dependence of a build's clocks in a line: that it was not checked, or which clocks depend on the start */
export function startDependenceSummary(config: Config, alternatives: readonly Pick<ClockAlternative, "id" | "assessment">[]): Pick<ClockAlternativesResult, "start_dependence_checked" | "start_dependence_note"> {
    if (config.overrides?.check_start_dependence !== true) {
        return { start_dependence_checked: false, start_dependence_note: startDependenceNotChecked(judgedStartOf(config.overrides)) };
    }
    const dependent = alternatives.filter(it => it.assessment.start_dependence?.verdict === "start-dependent").map(it => it.id);
    const counts = alternatives.flatMap(it => it.assessment.start_dependence?.starts.length ? [it.assessment.start_dependence.starts.length] : []);
    const unavailable = alternatives.length - counts.length;
    const minimum = counts.length > 0 ? Math.min(...counts) : 0;
    const maximum = counts.length > 0 ? Math.max(...counts) : 0;
    const samples = minimum === maximum ? `${minimum} starts` : `${minimum}–${maximum} starts`;
    return {
        start_dependence_checked: counts.length > 0 && unavailable === 0,
        start_dependence_note: alternatives.length === 0 ? "No clocks were available to check for start dependence."
            : counts.length === 0 ? "Start dependence was requested but no sampled-start results are available."
                : `Start dependence was checked from ${samples} per clock for ${counts.length} of ${alternatives.length} clocks: `
                    + (dependent.length === 0 ? "no evaluated clock is start-dependent." : `start-dependent: ${dependent.join(", ")}.`)
                    + (unavailable > 0 ? ` Results are unavailable for ${unavailable} clock${unavailable === 1 ? "" : "s"}.` : ""),
    };
}






/** Why the selected clock of a generation does not meet goal 1, from its alternatives (see whyNotStable) */
export function whyNotStableOf(
    config: Config,
    alternatives: readonly ClockAlternative[],
    selected_index: number,
    not_made: readonly NotMadeClock[],
): WhyNotStable | null {
    const clocks = alternatives.map(alternative => whyNotStableClockOf({ ...alternative,
        as_built: alternative.result.stability_check.as_built, expected_output_items: alternative.result.stability_check.expected_output_items }));
    const untaken_cargo = containerDeadlockRiskText(config, true);
    return whyNotStable(clocks, selected_index, {
        target_items_per_second: rateDecimal(config.setpoint.items_per_second),
        ...(typeof config.setpoint.items_per_second !== "number" && { target_rate_text: rateText(config.setpoint.items_per_second) }),
        counts: config.setpoint.counts ?? "made",
        not_made,
        entity_names: entityNamesInSentence(config),
        belt_buffer_chests: beltBufferChestIdsOf(config),
        ...(untaken_cargo !== "" && { untaken_cargo }),
    });
}

/**
 * Makes the clocks of the explored strategies (`STRATEGY_STATUS`), each one whether or not a shipped run would have waited for it: an
 * explore generation is asked for to see them. They are made after every shipped run and read what those made, so that nothing they make
 * reaches a shipped run; a clock a shipped run made too is not assessed again.
 */
export function exploredRuns(model: PreferenceModel, input: {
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
}): { runs: (ClockAlternativeRun | null)[]; same_as_shipped: string[]; not_made: ExploredNotMade[] } {
    const { config, logger, report, options } = input;
    // a copy: what an explored run learns about a clock is not looked up by a shipped run
    const verification_cache = new Map(input.verification_cache);
    const shipped_signatures = signaturesOf(input.shipped);
    const same_as_shipped: string[] = [];
    const not_made: ExploredNotMade[] = [];
    const runs: (ClockAlternativeRun | null)[] = [];
    const made = (id: string, run: ClockAlternativeRun | null) => {
        if (run !== null && run.alternatives.length === 0) same_as_shipped.push(id);
        runs.push(run);
    };
    for (const definition of input.definitions) {
        report(definition.label);
        // the shipped runs' list of clocks not made says why the selected clock is not stable, so these have a list of their own
        const run = inStagedSlot(definition.id, () =>
            runAlternative(definition, config, logger, report, new Set(shipped_signatures), verification_cache,
                ({ id, reason: sentence }, { code }) => { not_made.push({ id, code, sentence: withEntityNames(sentence, config.chests) }); }, input.settle_unstable, model).run);
        noteSlot(definition.id, "attempted", null, run !== null);
        made(definition.id, run);
    }
    if (isExplored("coordinated_sources") && input.ranked_ids.length > 0) {
        report(COORDINATED_SOURCES_LABEL);
        const run = inStagedSlot(COORDINATED_SOURCES_MAKER, () => runCoordinatedSourcesOnBuild(model, config,
            coordinatedSourcesInputOfWithModel(model, input.shipped, input.ranked_ids, input.refused_parts), { ...options, onProgressDetail: report, onNotMade: undefined }, shipped_signatures));
        noteSlot(COORDINATED_SOURCES_MAKER, "attempted", null, run !== null);
        made(COORDINATED_SOURCES_MAKER, run);
    }
    return { runs, same_as_shipped, not_made };
}

function noteSlot(id: string, status: "attempted", reason: null, made: boolean): void {
    noteStagedSlot(id, status, reason, made);
}
