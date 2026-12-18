import { canonicalRate, isItemRef, ItemSet, Option, outputLineFallbackFact, proofRequested } from 'clock-generator/light';
import { FLUIDS } from '../utils/fluids';
import { missingDataSections, type InternalError } from '../utils/internalError';
/**
 * Web Worker for running clock-generator simulation.
 *
 * The main thread runs a pool of these: one plans a generation (the primary alternative and the task list),
 * then every worker takes tasks (one alternative each) until all are done. Logs and progress stream back.
 * One more answers the main thread's queries (see EngineQuery), as only the workers load the engine.
 */

import type { z } from 'zod';
import type { SetpointReason } from 'clock-generator/light';
import type { ClockAlternativeRun, ClockInsight, Config, ConfirmationCutEvent, FactorioData, FluidModelError, LocalFeedEntry, LogMessage, Logger, MachineToName, NotMadeClock, SearchRangeEdge } from 'clock-generator/browser';
import { parseFormConfig, withFormItemQualities } from './formConfig';
import { laneRolesAnswer } from './laneRoles';
import { laneTakersOf } from '../utils/laneTakers';
import { installFactsOf } from './installFacts';
import { createReadyGate } from './requestGate';
import { NO_NAMES, hiddenRecipeIds, nameIdsInText, type GameNames } from '../utils/gameNames';
import type { CheckedRepeatedUnitConversion, CheckedRepeatedUnitSplit, RepeatedUnitSplitCheck, RepeatedUnitsRecovery, CheckedShiftRow, ClockAlternativeRunView, ClockAlternativeView, CoreAssets, EngineAnswers, EngineQuery, FactorioLookups, FuelViewData, RecipeInfo, ShiftOptionsView, ShiftRangeEdge, TaskRequest, WorkerRequest, WorkerResponse } from './types';
import type { PricedProofRequest, ProofIdentity } from './types';
import { proofClocksOf, proofIdentityKey, REFUSED_CONFIG_ERRORS } from './types';
import { openCoreJob, preflightOf, type CoreJob } from './coreSession';
import { stageTicksOf, taskCountsOf, type StageTicks } from './coreTally';

type ClockGenerator = typeof import('clock-generator/browser');

// imported dynamically in the worker context
let clock_generator: ClockGenerator;
let liveCoverage: ReturnType<ClockGenerator['createInserterCoverageValidator']>;
/** The data's in-game names, kept here so that the main thread does not parse the whole data for them */
let game_names: GameNames = NO_NAMES;
/** The recipes the data marks hidden, which the pickers leave out */
let hidden_recipes: string[] = [];
/** The sections the loaded game data lacks, for telling a data file of another version from a bug */
let missing_sections: string[] = [];
/** The loaded game data, which the blueprint import and research read as an argument */
let game_data: FactorioData;
let core_assets: CoreAssets | undefined;
let game_data_text: string;
/** The core's job of the generation this worker is in: opened at its first plan or task, dropped when the generation ends */
let core_job: { run_id: number; job: CoreJob } | undefined;
let proof_run_id: number | undefined;
const proof_ledgers = new Map<string, NonNullable<ClockAlternativeView['assessment']['proof_ledger']>>();
const proof_identities = new WeakMap<ClockAlternativeView, Promise<ProofIdentity | undefined>>();

const LOG_FLUSH_INTERVAL_MS = 100;

const ctx: Worker = self as unknown as Worker;

// a worker started in place of a cancelled or crashed one gets its requests before it has loaded the data
const gate = createReadyGate();

function postResponse(response: WorkerResponse): void {
    ctx.postMessage(response);
}

const screenText = (text: string) => nameIdsInText(game_names, text);
const screenNote = (text: string | null) => text === null ? null : screenText(text);

function insightView(insight: ClockInsight): ClockInsight {
    return {
        ...insight,
        title: screenText(insight.title),
        what: screenText(insight.what),
        why: screenText(insight.why),
        explanation: screenText(insight.explanation),
    };
}

const notMadeView = (clock: NotMadeClock): NotMadeClock => ({ ...clock, label: screenText(clock.label), reason: screenText(clock.reason) });

async function handleInitialize(factorio_data: string, assets: CoreAssets | undefined): Promise<void> {
    try {
        // Dynamically import the clock-generator browser module
        clock_generator = await import('clock-generator/browser');
        dropCoreJob();
        proof_run_id = undefined;
        proof_ledgers.clear();
        core_assets = assets;
        registerPreflight();
        game_data_text = factorio_data;

        const parsed = JSON.parse(factorio_data);
        clock_generator.FactorioDataService.initialize(parsed);
        clock_generator.FactorioDataService.useQualityNamesInReports();
        game_data = parsed as FactorioData;
        liveCoverage = clock_generator.createInserterCoverageValidator();
        missing_sections = missingDataSections(parsed);
        game_names = parsed.names ?? NO_NAMES;
        hidden_recipes = hiddenRecipeIds(parsed.recipe);

        gate.open();
        postResponse({ type: 'initialized' });
    } catch (error) {
        gate.fail(error instanceof Error ? error : new Error('Failed to initialize worker'));
        postResponse({
            type: 'error',
            message: error instanceof Error ? error.message : 'Failed to initialize worker',
            stack: error instanceof Error ? error.stack : undefined,
        });
    }
}

function shiftOptionsOf(result: ClockAlternativeRun['alternatives'][number]['result']): ShiftOptionsView | null {
    const search = result.search;
    if (!search || search.picked === null || (search.kind !== 'shifted cycle' && search.kind !== 'moved output swing')) {
        return null;
    }
    const rows = new Map<number, CheckedShiftRow>();
    for (const candidate of search.candidates) {
        const row = rows.get(candidate.row) ?? { index: candidate.row, shifts: [] };
        row.shifts.push({ shift_ticks: candidate.setting, holds: candidate.holds });
        rows.set(candidate.row, row);
    }
    const edge = (it: SearchRangeEdge | undefined): ShiftRangeEdge | null => it ? { shift_ticks: it.setting, is_search_limit: it.is_search_limit, notes: it.notes } : null;
    const shifted = search.kind === 'shifted cycle';
    return {
        moved: shifted ? 'swings' : 'output-swing',
        chosenIndex: search.picked.row,
        chosenShiftTicks: search.picked.setting,
        movedDescription: shifted
            ? (search.moved ?? []).map(it => `${it.entity_id.type} ${it.entity_id.number}: ${it.item_names.map(clock_generator.textWords().item).join(', ')}`).join('; ')
            : `output swing ${search.picked.row}`,
        plannedTicks: shifted ? search.planned_ticks ?? null : null,
        rows: Array.from(rows.values()),
        earliest: edge(search.earliest),
        latest: edge(search.latest),
    };
}

/** The machines of a config as its texts name them: number, prototype and recipe */
function machinesToName(config: Config): MachineToName[] {
    return config.machines.map(machine => ({ id: machine.id, ...(machine.prototype !== undefined && { prototype: machine.prototype }), recipe: machine.recipe }));
}

/** The fuel plan with the part of the fuel run the page draws: the fuel levels and the fuel inserters' swings */
function fuelViewOf(result: ClockAlternativeRun['alternatives'][number]['result'], config: Config): FuelViewData | null {
    if (!result.fuel_plan) {
        return null;
    }
    const view = result.fuel_consumption_view;
    return {
        plan: result.fuel_plan,
        machines: machinesToName(config),
        entityNames: clock_generator.entityNamesInSentence(config),
        run: view ? {
            window_cycles: view.window_cycles,
            durationTicks: view.duration_ticks,
            fuelSwingsRecorded: view.fuel_swings_recorded,
            ranOutOfFuel: view.ran_out_of_fuel,
            levels: view.fuel_levels,
            swings: Object.fromEntries(view.transfer_history.entities
                .filter(entity => view.fuel_inserter_ids.includes(entity.entity_id))
                .map(entity => [entity.entity_id, entity.transfers.map(transfer => (
                    { start: transfer.start_tick, end: transfer.end_tick, amount: transfer.amount }
                ))])),
        } : null,
    };
}

/** The lanes where each copy has its own feed (the engine's `localFeedsOf`); none where they cannot be read: they change no clock */
function localFeedsOf(config: Config): LocalFeedEntry[] {
    try {
        return clock_generator.localFeedsOf(config);
    } catch (error) {
        console.error('The feeds of each copy could not be read', error);
        return [];
    }
}

function toRunView(run: ClockAlternativeRun | null, config: Config, run_id: number, keep_proof_replay = false): ClockAlternativeRunView | null {
    if (!run) {
        return null;
    }
    // the belts, inserters, chests and drills as the texts name them, by their items (the engine's entity-name.ts)
    const names = clock_generator.buildToNameOf(config);
    const entity_names = clock_generator.entityNamesInSentence(config);
    // every lane of the build once, which the rows of a clock's checked lanes are read with
    const lanes = clock_generator.buildLanesOf(config);
    const local_feeds = localFeedsOf(config);
    const output_inserter_ids = clock_generator.isFluidSetpoint(config) ? [] : [...clock_generator.outputArmsOf(config)];
    const price_selected = proofRequested(config, {});
    const viewOf = ({ result, ...alternative }: ClockAlternativeRun['alternatives'][number]): ClockAlternativeView => {
        const tighten_input = clock_generator.tightenSelectedInputOf({ ...alternative, result });
        const view: ClockAlternativeView = {
            id: alternative.id,
            ...(alternative.judged_output_wait !== undefined && { judged_output_wait: alternative.judged_output_wait }),
            ...(tighten_input !== undefined && { tightenInput: tighten_input }),
            label: screenText(alternative.label),
            description: screenText(alternative.description),
            inserterWindowCount: alternative.inserter_window_count,
            deciders: alternative.deciders,
            rankingWindowCount: alternative.ranking_window_count,
            assessment: alternative.assessment,
            assumptions: {
                machines: machinesToName(config),
                entityNames: entity_names,
                beltBufferChests: clock_generator.beltBufferChestIdsOf(config),
                lanes,
                ...(local_feeds.length > 0 && { localFeeds: local_feeds }),
                laneTakers: laneTakersOf(config),
                machineOfInserter: Object.fromEntries(config.inserters.flatMap((inserter, index) =>
                    inserter.sink.type === 'machine' ? [[inserter.id ?? index + 1, inserter.sink.id]] : [])),
                kickStarts: result.machine_facts.flatMap(({ entity_id, facts }) => {
                    const outputs = new ItemSet(facts.outputs?.map(output => output.item_name)
                        ?? clock_generator.FactorioDataService.findRecipeOrThrow(facts.recipe).results.map(output => output.name));
                    return facts.inputs.filter(input => outputs.has(input.item_name))
                        .map(input => ({ machineId: entity_id, item: input.item_name,
                            items: config.overrides?.kick_start_items ?? clock_generator.DEFAULT_KICK_START_ITEMS }));
                }),
                outputDrops: [...new Set(config.inserters.filter(ins => ins.sink.type === 'belt').map(ins => ins.sink.id))]
                    .map(belt_id => {
                        const inserters = config.inserters.filter(ins => ins.sink.type === 'belt' && ins.sink.id === belt_id);
                        return { beltId: belt_id, inserterIds: inserters.map(ins => ins.id ?? config.inserters.indexOf(ins) + 1),
                            mode: inserters.every(ins => ins.sink.type === 'belt' && ins.sink.drop !== undefined) ? 'shared-lanes' as const : 'free-lane' as const };
                    }),
                overrides: config.overrides,
                machineFuel: config.machines.flatMap(machine => machine.fuel === undefined ? [] : [{ machineId: machine.id, fuel: machine.fuel }]),
            },
            copies: result.output_cycle_plan.production_rate.copies,
            ...(config.setpoint.counts === 'destroyed' && { counts: 'destroyed' as const }),
            verdict: alternative.verdict,
            ranking: alternative.ranking,
            deadlockRisk: clock_generator.deadlockRiskNote(alternative.deadlock_risks, names),
            ...(alternative.checked_lanes !== undefined && { checkedLanes: alternative.checked_lanes }),
            ...(alternative.shared_lane_loss_note !== undefined && { sharedLaneLossNote: screenText(alternative.shared_lane_loss_note) }),
            beltLabel: clock_generator.clockBeltLabel(alternative.belt),
            belt: alternative.belt,
            asBuilt: result.stability_check.as_built ?? null,
            expectedOutputItems: result.stability_check.expected_output_items,
            terminalSwingCount: result.used_terminal_swing_count,
            outputInserterIds: output_inserter_ids,
            cycleTicks: result.output_cycle_plan.total_duration.ticks,
            blueprintString: clock_generator.encodeBlueprintFileBrowser(clock_generator.blueprintFileFor(result)),
            install: installFactsOf(result),
            transferHistory: result.serializable_transfer_history,
            // the columns go as they are, copied by the structured clone (never transferred: alternatives share them)
            stateTransitionHistory: clock_generator.toPortable(result.serializable_state_transition_history),
            fuelView: fuelViewOf(result, config),
            clockWindows: result.clock_windows,
            alwaysOnReasons: result.always_on_reasons ?? {},
            insights: alternative.insights.map(insightView),
            shiftOptions: shiftOptionsOf(result),
            simulationDurationTicks: result.simulation_duration.ticks,
            ...(alternative.rounded && { roundedWindowCycleTicks: alternative.rounded.window_cycle_ticks, roundedRunsFast: alternative.rounded.runs_fast }),
            strategy: alternative.strategy,
            swingBackoffReport: result.swing_backoff_report ?? null,
            inserterClocks: result.unplanned_inserter_clocks ?? {},
            backedUpBelts: alternative.belt?.kind === 'backed_up',
            replayReadsConfig: true,
            ...(result.output_witness !== undefined && { outputWitness: result.output_witness }),
        };
        const ledger = alternative.assessment.proof_ledger;
        if ((price_selected || keep_proof_replay) && ledger !== undefined && clock_generator.hasPricedProof(ledger) && globalThis.crypto?.subtle !== undefined) {
            const input = clock_generator.clockIdentityInput(result.subtick ?? result);
            const identity = JSON.stringify({ blueprint: clock_generator.encodeBlueprintFileBrowser(input.blueprint), schedule: input.schedule });
            proof_identities.set(view, crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity)).then(digest => {
                if (proof_run_id !== run_id) return;
                const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
                const proof_identity = { id: alternative.id, clock_sha256: hash };
                if (price_selected) {
                    view.proofIdentity = proof_identity;
                    proof_ledgers.set(proofIdentityKey(proof_identity), ledger);
                }
                return proof_identity;
            }, () => undefined));
        }
        return view;
    };
    const alternatives = run.alternatives.map(viewOf);
    // the same clock made with shared windows, listed after it
    const also = run.also?.flatMap(it => toRunView(it, config, run_id, keep_proof_replay) ?? []);
    // the clocks the run made, for the per-branch clock that is made from them
    const merged_windows = run.merged_windows === undefined ? undefined
        : Object.fromEntries(Object.entries(run.merged_windows).map(([index, clock]) => {
            const view = viewOf(clock);
            view.windowMergeCost = clock_generator.windowMergeCostOf(clock);
            return [index, view];
        }));
    return { signature: run.signature, alternatives, ...(merged_windows === undefined ? {} : { merged_windows }),
        ...(also?.length ? { also } : {}), ...(run.parts !== undefined && { parts: run.parts }),
        ...(run.wider_composition !== undefined && { wider_composition: run.wider_composition }) };
}

/** Runs one plan or task with streamed logs and progress; errors are posted instead of thrown */
async function runStreaming(
    { runId, streamLogs, streamFills, keepProofReplay }: Pick<TaskRequest, 'runId' | 'streamLogs' | 'streamFills' | 'keepProofReplay'>,
    work: (options: import('clock-generator/browser').GenerateClockOptions) => WorkerResponse,
): Promise<void> {
    try {
        if (proof_run_id !== runId) {
            proof_run_id = runId;
            proof_ledgers.clear();
        }
        // Logs arrive far faster than the UI needs them, so post them in batches
        let pending_logs: LogMessage[] = [];
        let last_flush = 0;
        const flushLogs = () => {
            if (pending_logs.length > 0) {
                postResponse({ type: 'log', runId, messages: pending_logs });
                pending_logs = [];
            }
            last_flush = Date.now();
        };
        const logger: Logger = streamLogs
            ? new clock_generator.StreamingLogger((message) => {
                pending_logs.push({ ...message, message: screenText(message.message) });
                if (Date.now() - last_flush >= LOG_FLUSH_INTERVAL_MS) {
                    flushLogs();
                }
            })
            : { log() { }, warn() { }, debug() { }, error: (message) => console.error(message) };
        const stopFills = streamFills && clock_generator.observeFills(report => postResponse({ type: 'fill-report', runId, report }));
        let response: WorkerResponse;
        try {
            response = work({
                logger,
                ...(keepProofReplay && { record_proof_replay: true }),
                onProgressDetail: (detail) => {
                    flushLogs();
                    postResponse({ type: 'progress', runId, detail });
                },
            });
        } finally {
            stopFills?.();
        }
        flushLogs();
        if (response.type === 'primary-completed' || response.type === 'task-completed' || response.type === 'short-period-completed') {
            const clocks = response.type === 'primary-completed'
                ? proofClocksOf(response.primary)
                : response.type === 'task-completed'
                    ? [...proofClocksOf(response.run), ...proofClocksOf(response.smallerTimeStudy?.run ?? null)]
                    : proofClocksOf(response.run);
            const identities = await Promise.all(clocks.map(clock => proof_identities.get(clock)));
            if (keepProofReplay) {
                const replays = clocks.flatMap(({ assessment: { proof_ledger: ledger } }, index) => {
                    const identity = identities[index];
                    return identity === undefined || ledger === undefined ? []
                        : [[index, { identity, recipes: clock_generator.clockProofReplayOf(ledger) }] as const];
                });
                if (replays.length > 0) response.proofReplays = Object.fromEntries(replays);
            }
        }
        postResponse(response);
    } catch (error) {
        const failure = failureOf(error, 'Generate failed');
        postResponse({
            type: 'error',
            runId,
            ...failure,
        });
    }
}

function handleValidate(request_id: number, given: Config): void {
    try {
        const config = requireValidConfig(engineBuildOf(given));
        const validation = withCoreCheck(() => clock_generator.validateConfig(config));
        // a build of several identical copies is clocked as given; Build check notes it, with one copy where it can be offered
        const repeated = clock_generator.findRepeatedUnits(config);
        // the offer is of the build as the form holds it, which the page matches it with and writes the conversion into
        const recovery = repeated.gcd > 1 ? repeatedUnitsRecoveryOf(repeated.copies, given) : undefined;
        postResponse({ type: 'validated', requestId: request_id, validation, ...(recovery && { recovery }) });
    } catch (error) {
        const { message } = failureOf(error, 'Check failed');
        postResponse({
            type: 'validation-failed',
            requestId: request_id,
            message,
            internal: isEngineRefusal(error) ? undefined : internalErrorOf(error),
            diagnostics: error instanceof clock_generator.InserterCoverageError
                ? error.issues.map(issue => ({ kind: 'coverage' as const, issue }))
                // inserters that take from a belt and drop where a belt pickup cannot: the text once, and the inserters it names
                : error instanceof clock_generator.BeltPickupSinkError
                    ? [{ kind: 'inserters' as const, ids: error.inserter_ids, message }]
                : error instanceof clock_generator.ConfigValidationError
                    ? error.zod_error.issues.map(issue => ({ kind: 'field' as const, path: issue.path as (string | number)[], message: screenText(issue.message), ...reasonOf(issue) }))
                    // a build no clock can hold: its opening once, and each problem the engine found on its own
                    : error instanceof clock_generator.FeasibilityError
                        ? [{ kind: 'refusal' as const, opening: screenText(error.opening), problems: error.problems.map(screenText) }]
                        : error instanceof clock_generator.FluidModelError
                            ? [{ kind: 'field' as const, path: ['fluid_topology'], message }]
                            : error instanceof Error && error.message.startsWith('The current configuration cannot meet the setpoint.')
                                ? [{ kind: 'refusal' as const, problems: [message] }]
                                : undefined,
        });
    }
}

/**
 * Whether the engine refused the build with text for the user; anything else is an unexpected error.
 *
 * The engine's refusals are plain `Error`s today (the inserter-scope, planning and output-transfer refusals name the
 * inserter, machine or target), next to its own classes. So an error is internal only when it is not an `Error` at all
 * or is one of JavaScript's built-in subclasses, which the engine never throws on purpose: a bug or a data file of
 * another version. A typed base class for every engine refusal would make this exact instead of by exclusion.
 */
function isEngineRefusal(error: unknown): boolean {
    if (!(error instanceof Error) || error instanceof clock_generator.SimulatorExecutionError) return false;
    if (error instanceof clock_generator.ConfigValidationError
        || error instanceof clock_generator.InserterCoverageError
        || error instanceof clock_generator.FeasibilityError
        || error instanceof clock_generator.LaneCapacityError
        || error instanceof clock_generator.AssertionError) return true;
    return !BUILT_IN_ERRORS.some(builtIn => error instanceof builtIn);
}

const BUILT_IN_ERRORS = [TypeError, ReferenceError, RangeError, SyntaxError, EvalError, URIError];

function internalErrorOf(error: unknown): InternalError {
    return { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined,
        data_mismatch: missing_sections.length > 0 };
}

/**
 * The build as the engine reads it: a setpoint that the site's picker named by a recipe counts that recipe's main product.
 * The form keeps the name it was given, so only what goes to the engine is read this way.
 */
function engineBuildOf(config: Config): Config {
    return canonicalRate(config);
}

/** Planning and Check share the strict schema; editable persisted drafts do not bypass spatial constraints. */
function requireValidConfig(config: Config): Config {
    const parsed = clock_generator.ConfigSchema.safeParse(config);
    if (!parsed.success) throw new clock_generator.ConfigValidationError(parsed.error, config);
    return parsed.data;
}

/** One split of the build through the proof and then Check (the whole multiplicity, one unit, without a split) */
function checkRepeatedUnitSplit(config: Config, split?: number): RepeatedUnitSplitCheck {
    const plan = clock_generator.planRepeatedUnitConversion(config, split === undefined ? {} : { split });
    if (plan.kind === 'unavailable') return { kind: 'unavailable', stage: 'proof', reason: plan.reason };
    try {
        const candidate = requireValidConfig(engineBuildOf(plan.candidate));
        return { kind: 'available', plan, validation: withCoreCheck(() => clock_generator.validateConfig(candidate)) };
    } catch (error) {
        // Planning's existing assertion type includes target-capacity/period refusals, and the feasibility pass refuses
        // a target no clock could carry. Untyped errors and native programmer failures must remain query-failed, never a
        // structural diagnosis.
        if (!(error instanceof clock_generator.ConfigValidationError)
            && !(error instanceof clock_generator.InserterCoverageError)
            && !(error instanceof clock_generator.FeasibilityError)
            && !(error instanceof clock_generator.AssertionError)) throw error;
        return { kind: 'unavailable', stage: 'check', reason: { code: 'candidate-check-failed',
            message: error instanceof Error ? error.message : 'The check failed.' } };
    }
}

function checkRepeatedUnitConversion(config: Config): CheckedRepeatedUnitConversion {
    const one = checkRepeatedUnitSplit(config);
    // the test Check refuses a build with copies inside it by
    const repeatedGroups = () => Math.max(1, clock_generator.findRepeatedUnits(config).gcd);
    if (one.kind === 'unavailable') return { ...one, repeatedGroups: repeatedGroups() };
    // each divisor of the copies found, above the whole build, as a split of its own; the last is the one unit above
    const { multiplicity } = one.plan;
    const splits = Array.from({ length: multiplicity }, (_, i) => i + 1).filter(split => split > 1 && multiplicity % split === 0)
        .map(split => ({ split, ...(split === multiplicity ? one : checkRepeatedUnitSplit(config, split)) }) as CheckedRepeatedUnitSplit);
    return { ...one, splits };
}

function repeatedUnitsRecoveryOf(units: readonly { machine_ids: readonly number[] }[], config: Config): RepeatedUnitsRecovery {
    const checked = checkRepeatedUnitConversion(config);
    return {
        kind: 'repeated-units', sourceConfigKey: JSON.stringify(canonicalRate(config)),
        detectedCopies: units.length, configuredCopies: config.setpoint.copies,
        units: units.map(unit => ({ machine_ids: [...unit.machine_ids] })),
        conversion: checked.kind === 'available'
            ? { kind: 'available', multiplicity: checked.plan.multiplicity, copies: checked.plan.copies }
            : { kind: 'unavailable', stage: checked.stage, code: checked.reason.code, message: screenText(checked.reason.message) },
    };
}

/** The message of a failed Check or run, with its stack */
function failureOf(error: unknown, fallback: string): { message: string; stack?: string } {
    if (error instanceof clock_generator.FluidModelError) {
        return { message: fluid_model_message[error.code] };
    }
    return { message: error instanceof Error ? screenText(error.message) : fallback, stack: error instanceof Error ? error.stack : undefined };
}

const fluid_model_message: Record<FluidModelError['code'], string> = {
    InvalidPeriod: 'The fluid rate needs a different window cycle.',
    InvalidOpening: 'The starting fluid stock is outside the storage limits.',
    InvalidPort: 'Connect the foundry ports for the selected fluid.',
    StaleTopology: 'Paste the build again: its fluid connections no longer match the machines.',
    UnresolvedCapacity: 'The fluid storage capacity is unknown for this build.',
    UnresolvedBoundary: 'Close the open pipe end, or include the whole pipe system in the paste.',
    ConflictingVolume: 'The fluid storage volumes disagree.',
    UnsupportedPath: 'This fluid path is unsupported.',
    UnsupportedRecipe: 'This fluid path uses an unsupported recipe.',
    InfeasibleQuota: 'The foundries and inserters cannot sustain this fluid rate.',
    SharedLanes: 'Give each copy its own belt lanes for this fluid setpoint.',
    Precision: 'Use a fluid rate with fewer decimal places.',
    Unsolved: 'Check could not balance fluid stock over the window cycle.',
};

/** The engine's reason for a refused setpoint, where the issue carries one */
function reasonOf(issue: object): { reason?: SetpointReason } {
    const reason = (issue as { params?: { reason?: SetpointReason } }).params?.reason;
    return reason === undefined ? {} : { reason };
}

function lookups(): FactorioLookups {
    const data = clock_generator.FactorioDataService;
    const recipe_names = data.getAllRecipeNames();
    const no_quality_recipes: string[] = [];
    const recipe_variants: FactorioLookups['recipeVariants'] = new Map();
    for (const name of recipe_names) {
        try {
            const raw = data.findRecipe(name);
            if (raw === null) continue;
            if (raw.allow_quality === false) no_quality_recipes.push(name);
            const variants = new Map<typeof clock_generator.ITEM_QUALITIES[number], RecipeInfo>();
            const itemNames = (parts: ReturnType<ClockGenerator["recipeWithItemQuality"]>["ingredients"]) => Array.isArray(parts)
                ? parts.filter(part => part.type !== 'fluid').map(part => part.name) : [];
            for (const quality of clock_generator.ITEM_QUALITIES) {
                try {
                    const variant = clock_generator.recipeWithItemQuality(raw, quality);
                    variants.set(quality, {
                        ingredients: itemNames(variant.ingredients),
                        results: itemNames(variant.results),
                        output: clock_generator.setpointOutputOfRecipe(variant),
                    });
                } catch {
                    // This quality or an override on a recipe part is unavailable.
                }
            }
            recipe_variants.set(name, variants);
        } catch {
            // a recipe the generator cannot use has no info
        }
    }
    const recipe_categories: Record<string, string[]> = {};
    for (const recipe of data.getAllRecipes()) recipe_categories[recipe.name] = recipe.categories;
    const crafting_machines = { machines: data.getAllCraftingMachines(), recipeCategories: recipe_categories };
    return { recipeNames: recipe_names, noQualityRecipes: no_quality_recipes, itemNames: data.getAllItemNames(), resourceNames: data.getAllResourceNames(), recipeVariants: recipe_variants, names: game_names, hiddenRecipes: hidden_recipes, craftingMachines: crafting_machines };
}

/** Validate each entry of a pasted list, throwing on the first one the schema rejects */
function validateEntries<T>(schema: z.ZodType<T>, entries: unknown, label: string): T[] {
    if (!Array.isArray(entries)) return [];
    return entries.map((entry, i) => {
        const result = schema.safeParse(entry);
        if (!result.success) {
            throw new Error(`Invalid ${label} at index ${i}: ${result.error.issues[0]?.message || 'Unknown error'}`);
        }
        return result.data;
    });
}

/**
 * A pasted blueprint, through the import: each list checked against its schema on every call. The import writes each
 * pickup's capture itself.
 */
function pastedBlueprint(pasted: Extract<EngineQuery, { kind: 'pasted-blueprint' }>): EngineAnswers['pasted-blueprint'] {
    const outcome = clock_generator.importBlueprint(pasted.text, pasted.inputs, game_data);
    if (outcome.kind === 'problem') return outcome;
    return {
        kind: 'build',
        machines: validateEntries(clock_generator.MachineConfigurationSchema, outcome.machines, 'machine'),
        drills: validateEntries(clock_generator.MiningDrillConfigSchema, outcome.drills, 'drill'),
        inserters: validateEntries(clock_generator.InserterConfigSchema, outcome.inserters, 'inserter'),
        belts: validateEntries(clock_generator.BeltConfigSchema, outcome.belts, 'belt'),
        chests: validateEntries(clock_generator.ChestConfigSchema, outcome.chests, 'chest'),
        guidance: Option.none,
        suggested_target: Option.fromNullable(outcome.suggested_target),
        ...(outcome.setpoint_refusal && { setpoint_refusal: outcome.setpoint_refusal }),
        // the output lines of this view, walked on its own entities: Apply attaches these, never the other view's
        output_lines: outcome.output_lines,
        output_lines_item: outcome.output_lines_item,
        ...(outcome.fluid_products !== undefined && { fluid_products: outcome.fluid_products }),
        ...(outcome.fluid_topology !== undefined && { fluid_topology: outcome.fluid_topology }),
        ...(outcome.ground_inserters && { ground_inserters: outcome.ground_inserters }),
        questions: outcome.questions,
        notes: outcome.notes,
        paste_causes: outcome.paste_causes,
        ...(outcome.requester_blockers && { requester_blockers: outcome.requester_blockers }),
        ...(outcome.missing_circuit_recipes && { missing_circuit_recipes: outcome.missing_circuit_recipes }),
        read: outcome.read,
        ignored: outcome.ignored,
        research: outcome.research,
        copy_offset: outcome.copy_offset,
        layout: outcome.layout,
        entities: outcome.entities,
        speeds: outcome.speeds,
        units: outcome.units,
        parts: outcome.parts,
        products: outcome.products,
        selection: outcome.selection,
        // the whole paste, where a selection cut it: its lists are checked as the cut's are
        whole: outcome.whole === null ? null : {
            machines: validateEntries(clock_generator.MachineConfigurationSchema, outcome.whole.machines, 'machine'),
            drills: validateEntries(clock_generator.MiningDrillConfigSchema, outcome.whole.drills, 'drill'),
            inserters: validateEntries(clock_generator.InserterConfigSchema, outcome.whole.inserters, 'inserter'),
            belts: validateEntries(clock_generator.BeltConfigSchema, outcome.whole.belts, 'belt'),
            chests: validateEntries(clock_generator.ChestConfigSchema, outcome.whole.chests, 'chest'),
            ...(outcome.whole.ground_inserters && { ground_inserters: outcome.whole.ground_inserters }),
            layout: outcome.whole.layout,
            entities: outcome.whole.entities,
            paste_causes: outcome.whole.paste_causes,
            output_lines: outcome.whole.output_lines,
            output_lines_item: outcome.whole.output_lines_item,
        },
    };
}

/** The saved form state, and why it cannot be loaded, or null when it can */
function savedConfig(config: unknown): EngineAnswers['saved-config'] {
    const refused = clock_generator.configFormatProblem(config);
    if (refused !== null) return { problem: refused === 'old' ? 'made before this format' : 'made by a newer version of the site', form: config, refused };
    // the format is of the saved text; the form state loaded has none
    const { format: _format, ...form } = config as Record<string, unknown>;
    void _format;
    const editable = withoutDestroyedFluidSetpoint(form);
    const result = parseFormConfig(clock_generator.ConfigSchema, editable);
    return result.success ? { problem: null, form: canonicalRate(withFormItemQualities(editable)) } : { problem: result.error.message, form };
}

/**
 * An imported config file, which can hold what the form exports, e.g. an inserter end left unset. A file without this
 * format's `format` key, or with a newer one, is refused before any check.
 */
function configFile(config: unknown): EngineAnswers['config-file'] {
    const refused = clock_generator.configFormatProblem(config);
    if (refused !== null) throw new Error(REFUSED_CONFIG_ERRORS[refused]);
    const result = parseFormConfig(clock_generator.ConfigSchema, withoutDestroyedFluidSetpoint(config));
    if (!result.success) {
        throw new clock_generator.ConfigValidationError(result.error);
    }
    return result.data;
}

/** Match the editor's Counts switch when reopening a draft that counts a fluid as destroyed. */
function withoutDestroyedFluidSetpoint(config: unknown): unknown {
    if (!config || typeof config !== 'object' || !('setpoint' in config)) return config;
    const { setpoint } = config;
    if (!setpoint || typeof setpoint !== 'object' || !('counts' in setpoint) || setpoint.counts !== 'destroyed' || !('item' in setpoint)) return config;
    const item = withFormItemQualities(setpoint.item, true);
    return isItemRef(item) && item.quality === 'normal' && FLUIDS.has(item.name)
        ? { ...config, setpoint: { ...setpoint, item: null } }
        : config;
}

/** The inserters a note on lanes is about, each once, in order; none where the lanes cannot be read, as the note then says nothing */
function insertersOf(lanes: () => readonly { inserter_ids: readonly number[] }[]): number[] {
    try {
        return [...new Set(lanes().flatMap(lane => lane.inserter_ids))].sort((a, b) => a - b);
    } catch {
        return [];
    }
}

function answer(asked: EngineQuery): EngineAnswers[EngineQuery['kind']] {
    // an imported or saved config, and the conversion of repeated units, are of the form's own state, which keeps the name that the setpoint was given
    const query = 'config' in asked && !['saved-config', 'config-file', 'repeated-unit-conversion'].includes(asked.kind)
        ? { ...asked, config: engineBuildOf(asked.config as Config) } : asked;
    switch (query.kind) {
        case 'timeline-recording':
            return withCoreCheck(() => clock_generator.recordSimulationTimeline(query.request));
        case 'lookups':
            return lookups();
        case 'machine-facts':
            try {
                return clock_generator.computeMachineFacts(query.params);
            } catch {
                return null;
            }
        case 'machine-row-fuels': {
            const fuels: EngineAnswers['machine-row-fuels'] = {};
            for (const machine of query.config.machines) {
                if (machine.fuel !== undefined || !machine.recipe) continue;
                try {
                    const fuel = clock_generator.machineFuelOf(machine, query.config);
                    if (fuel !== undefined) fuels[machine.id] = fuel;
                } catch {
                    // An invalid draft still goes through the row's usual unavailable-facts handling.
                }
            }
            return fuels;
        }
        case 'inserter-coverage': {
            // what is out of scope is refused before coverage, as Check does: read as built, a blacklist or a side stream
            // would be explained as a missing inserter
            const refusal = clock_generator.insertersScopeProblem(query.config);
            // the data of the side-loaded drops and the untested pickups, which the site words; the words of the others, with
            // the inserters they are about
            const pickups_not_tested = clock_generator.uncalibratedBeltPickups(query.config);
            const lane_shared_by_copies = clock_generator.laneSharedByCopiesWarning(query.config);
            const lane_shared_by_copies_inserters = lane_shared_by_copies === null ? [] : insertersOf(() => clock_generator.lanesSharedByCopies(query.config));
            const side_loaded_drops = clock_generator.sideLoadedDrops(query.config);
            const fallbacks = new Map(query.config.output_lines?.fallbacks.map(row => [`${row.inserter}/${row.copy}`, outputLineFallbackFact(row)] as const));
            for (const row of clock_generator.outputLinesEligibilityOf(query.config) ?? []) {
                if (row.eligible === 'fallback' && row.rule === 'runtime-refused' && row.reason !== undefined) {
                    fallbacks.set(`${row.inserter}/${row.copy}`, outputLineFallbackFact({ ...row, rule: 'runtime-refused', reason: row.reason }));
                }
            }
            const lanes_exactly_full = clock_generator.lanesExactlyFullWarning(query.config);
            const lanes_exactly_full_inserters = lanes_exactly_full === null ? [] : insertersOf(() => clock_generator.lanesExactlyFull(query.config));
            const copy_gap_needed = clock_generator.copyGapNeededNote(query.config);
            const drop_room = clock_generator.dropRoomNote(query.config);
            const machine_prototypes = clock_generator.machinePrototypeIssues(query.config);
            const refusal_inserters = clock_generator.beltPickupSinkRefusal(query.config)?.inserter_ids ?? [];
            return {
                issues: refusal === null ? liveCoverage(query.config) : [], refusal: screenNote(refusal), refusal_inserters, pickupsNotTested: pickups_not_tested,
                laneSharedByCopies: screenNote(lane_shared_by_copies), laneSharedByCopiesInserters: lane_shared_by_copies_inserters, sideLoadedDrops: side_loaded_drops,
                ...(fallbacks.size > 0 && { outputLineFallbacks: [...fallbacks.values()] }),
                lanesExactlyFull: screenNote(lanes_exactly_full), lanesExactlyFullInserters: lanes_exactly_full_inserters,
                copyGapNeeded: screenNote(copy_gap_needed), dropRoom: screenNote(drop_room),
                machinePrototypes: machine_prototypes.map(issue => ({ ...issue, message: screenText(issue.message) })),
            };
        }
        case 'paste-refusals':
            return clock_generator.pasteRefusals(query.config);
        case 'machine-target-rates':
            return clock_generator.computeMachineTargetRates(query.config);
        case 'target-rate-max':
            return clock_generator.targetRateMaxOf(query.config);
        case 'output-transfers':
            return {
                transfers: clock_generator.deriveOutputTransfers(query.config),
                generation_issues: clock_generator.outputTransferGenerationIssues(query.config),
            };
        case 'region-orbits':
            return clock_generator.regionOrbitsOfConfig(query.config);
        case 'repeated-unit-conversion':
            return checkRepeatedUnitConversion(query.config);
        case 'repeated-unit-structure':
            return clock_generator.repeatedUnitStructure(query.source);
        case 'lane-roles':
            return laneRolesAnswer(query.config, clock_generator.laneFactsOfConfig(query.config));
        case 'saved-config':
            return savedConfig(query.config);
        case 'config-file':
            return configFile(query.config);
        case 'pasted-blueprint':
            return pastedBlueprint(query);
        case 'apply-research':
            return clock_generator.applyResearch(query.build, query.base, query.choice, game_data);
        case 'research-differences':
            return clock_generator.researchDifferences(query.build, game_data);
    }
}

function handleQuery(request_id: number, query: EngineQuery): void {
    try {
        postResponse({ type: 'answer', requestId: request_id, answer: answer(query) });
    } catch (error) {
        postResponse({
            type: 'query-failed',
            requestId: request_id,
            message: error instanceof Error ? screenText(error.message) : 'The engine could not answer',
        });
    }
}

const now = () => performance.now();

/** Drops the core's job: nothing holds its instance after this, so the module's memory goes back to the browser */
/** Planning reads the output lines by the core's preflight (clock-generator config/output-lines-plan.ts), on a session of its own */
function registerPreflight(): void {
    clock_generator.registerOutputLinesPreflight(core_assets === undefined ? undefined : preflightOf(core_assets.module));
}

function dropCoreJob(): void {
    const open = core_job;
    core_job = undefined;
    try {
        open?.job.close();
    } catch {
        // the instance is dropped all the same
    }
}

/** The run id a job opened for checks is kept under: no generation has it, so the next generation drops the job */
const CHECK_JOB = -1;

/** Lookups share a generation's session when it is open. A standalone Check or recording releases its job. */
function withCoreCheck<T>(work: () => T): T {
    const run_id = core_job?.run_id ?? CHECK_JOB;
    try {
        return withCore(run_id, work, false);
    } finally {
        if (run_id === CHECK_JOB) dropCoreJob();
    }
}

function withCore<T>(run_id: number, work: () => T, report = true): T {
    if (!core_assets) throw new clock_generator.SimulatorExecutionError('The simulator module was not supplied to this worker.');
    const started = now();
    let open_ms = 0;
    if (core_job?.run_id !== run_id) {
        dropCoreJob();
        try {
            core_job = { run_id, job: openCoreJob(core_assets.module, game_data_text) };
        } catch (error) {
            throw new clock_generator.SimulatorExecutionError(`The simulator job did not open: ${error instanceof Error ? error.message : String(error)}`);
        }
        open_ms = now() - started;
    }
    const { job } = core_job;
    clock_generator.installRunBackend({ core: job, periodic_stock: true });
    // the ticks of a plan or task, for "Stats for nerds"; the ledger reads no shadow, so no run asks the core for more
    let ticks: StageTicks | undefined;
    try {
        return report ? clock_generator.withTickLedger(count => { ticks = stageTicksOf(count.rows); }, work, { read_shadows: false }) : work();
    } finally {
        const counts = clock_generator.runBackendCounts();
        clock_generator.installRunBackend(undefined);
        let memory_bytes = 0;
        try {
            memory_bytes = job.stats().memory_bytes;
        } catch {
            // the counts go without it
        }
        if (report) postResponse({ type: 'core-counts', runId: run_id, counts: taskCountsOf(counts, { task_ms: now() - started, open_ms, memory_bytes }, ticks) });
    }
}

function withWorkerFind<T>({ runId, findPreviewPass, findConfirmationOnly }: Pick<TaskRequest, 'runId' | 'findPreviewPass' | 'findConfirmationOnly'>, task: string, work: () => T): T {
    return clock_generator.withFindPreview(findPreviewPass === undefined ? undefined : {
        run: String(runId), pass: findPreviewPass, task,
        onPreview: findConfirmationOnly ? undefined : preview => postResponse({ type: 'find-preview', runId, preview }),
        onConfirmed: confirmation => postResponse({ type: 'find-confirmed', runId, confirmation }),
    }, work);
}

function handlePlan(request: Extract<WorkerRequest, { type: 'plan' }>): Promise<void> {
    const { runId, config: asked, outputSwingWait, outputSwingListing } = request;
    return runStreaming(request, (options) => withCore(runId, () => withWorkerFind(request, 'primary', () => {
        const given = requireValidConfig(engineBuildOf(asked));
        // the build that is clocked, which the clocks and their views are of: outside supply gets no window
        const config = clock_generator.withoutOutsideSupply(given);
        const not_made: NotMadeClock[] = [];
        const limit = outputSwingWait === null ? undefined : clock_generator.outputSwingLimitOf(config);
        const pass = limit === undefined ? undefined : { limit, wait: outputSwingWait ?? 0, listing: outputSwingListing };
        // the tasks go out as soon as the primary clock is made: the pool runs them while this worker assesses it
        // where the build has repeated groups of machines, the region step is the last task
        const plan = clock_generator.planClockAlternatives(config, { ...options, onNotMade: clock => not_made.push(clock) }, (context, tasks, primary_signature) => {
            const region = clock_generator.regionLayerTaskOf(context);
            const can_cut = region !== null && !clock_generator.isFluidSetpoint(config) && clock_generator.regionCutOf(config, context.regions!) !== null;
            postResponse({ type: 'planned', runId, context, tasks: can_cut ? [...tasks, region] : tasks, primarySignature: primary_signature,
                assumptions: { startDependenceRequested: config.overrides?.check_start_dependence === true } });
        }, pass);
        return { type: 'primary-completed', runId, primary: toRunView(plan.primary, config, runId, request.keepProofReplay), notMade: not_made.map(notMadeView),
            ...(plan.composition_parts !== undefined && { compositionParts: plan.composition_parts }) };
    })));
}

function handleShortPeriod(request: Extract<WorkerRequest, { type: 'short-period' }>): Promise<void> {
    const { runId, config: asked } = request;
    return runStreaming(request, options => withCore(runId, () => {
        const config = clock_generator.withoutOutsideSupply(requireValidConfig(engineBuildOf(asked)));
        let arrival: ClockAlternativeRunView | null = null;
        clock_generator.runShortPeriodClock(config, {
            ...options,
            onClockArrival: run => { arrival = toRunView(run, config, runId, request.keepProofReplay); },
        });
        return { type: 'short-period-completed', runId, run: arrival };
    }));
}

function handleTask(request: TaskRequest): Promise<void> {
    const { runId, config: asked, context, taskId, assessedSignatures = [], coordinatedSources, regionLayer, confirmationCut, smallerTimeStudyAllowance, listedIds, reportCuts } = request;
    return runStreaming(request, (options) => withCore(runId, () => withWorkerFind(request, taskId, () => {
        const given = requireValidConfig(engineBuildOf(asked));
        // the build that is clocked, which the clocks and their views are of: outside supply gets no window
        const config = clock_generator.withoutOutsideSupply(given);
        const not_made: NotMadeClock[] = [];
        // the per-branch clock is made from the parts of the runs before it, not from the context
        const onNotMade = (clock: NotMadeClock) => not_made.push(clock);
        const cuts: ConfirmationCutEvent[] = [];
        const smaller_options = smallerTimeStudyAllowance === undefined && listedIds === undefined ? undefined : {
            ...(smallerTimeStudyAllowance !== undefined && { allowance: smallerTimeStudyAllowance }),
            ...(listedIds !== undefined && { listed_ids: listedIds }),
        };
        const task_result: ReturnType<typeof clock_generator.runClockAlternativeTaskWithParts> = regionLayer !== undefined
            ? { run: clock_generator.runRegionLayerTask(config, regionLayer, { ...options, onNotMade }, assessedSignatures) }
            : coordinatedSources !== undefined
                ? { run: clock_generator.runCoordinatedSourcesTask(config, coordinatedSources, { ...options, onNotMade }, assessedSignatures, context.regions) }
                // a search of the stage of searches is cut against the stable clock on offer when the stage started
                : clock_generator.runClockAlternativeTaskWithParts(config, context, taskId, { ...options, onNotMade,
                    ...(reportCuts && { onConfirmationCut: (cut: ConfirmationCutEvent) => { cuts.push(cut); } }) }, assessedSignatures,
                confirmationCut && { incumbent: confirmationCut.incumbent, stable_signatures: confirmationCut.stableSignatures },
                smaller_options);
        const { run, composition_parts, smaller_time_study, smaller_time_study_allowance } = task_result;
        clock_generator.publishFindRun(run);
        if (smaller_time_study !== undefined) clock_generator.publishFindRun(smaller_time_study.run);
        const smaller_time_study_view = smaller_time_study === undefined ? undefined : {
            run: toRunView(smaller_time_study.run, config, runId, request.keepProofReplay),
            ...(smaller_time_study.composition_parts !== undefined && { compositionParts: smaller_time_study.composition_parts }),
        };
        return { type: 'task-completed', runId, taskId, run: toRunView(run, config, runId, request.keepProofReplay), notMade: not_made.map(notMadeView), ...(reportCuts && { cuts }),
            ...(composition_parts !== undefined && { compositionParts: composition_parts }),
            ...(smaller_time_study_view !== undefined && { smallerTimeStudy: smaller_time_study_view }),
            ...(context.output_swing_pass !== undefined && smaller_time_study_allowance !== undefined && { smallerTimeStudyAllowance: smaller_time_study_allowance }) };
    })));
}

function handleTaktWitness(request: Extract<WorkerRequest, { type: 'takt-witness' }>): Promise<void> {
    const { runId, assessedSignatures } = request;
    return runStreaming(request, options => withCore(runId, () => withWorkerFind(request, clock_generator.TAKT_WITNESS_MAKER, () => {
        const config = requireValidConfig(engineBuildOf(request.config));
        const not_made: NotMadeClock[] = [];
        const run = clock_generator.isFluidSetpoint(config) ? null : clock_generator.runTaktWitnessTask(config,
            { ...options, onNotMade: clock => not_made.push(clock) }, assessedSignatures);
        clock_generator.publishFindRun(run);
        return { type: 'task-completed', runId, taskId: clock_generator.TAKT_WITNESS_MAKER,
            run: toRunView(run, clock_generator.withoutOutsideSupply(config), runId), notMade: not_made.map(notMadeView) };
    })));
}

function handleTightenSelected(request: Extract<WorkerRequest, { type: 'tighten-selected' }>): Promise<void> {
    const { runId, input } = request;
    return runStreaming(request, options => withCore(runId, () => {
        const config = requireValidConfig(engineBuildOf(request.config));
        const run = clock_generator.runTightenSelectedTask(config, input, options);
        return { type: 'task-completed', runId, taskId: clock_generator.TIGHTEN_SELECTED_MAKER,
            run: toRunView(run, clock_generator.withoutOutsideSupply(config), runId) };
    }));
}

function handlePricedProof({ runId, identity, replay }: PricedProofRequest): void {
    if (replay === undefined && proof_run_id !== runId) return;
    const ledger = replay?.ledger ?? proof_ledgers.get(proofIdentityKey(identity));
    proof_ledgers.clear();
    const started = now();
    try {
        if (replay !== undefined) clock_generator.restoreClockProofReplay(replay.ledger, replay.recipes);
        const proof = ledger === undefined ? undefined : withCore(runId, () => clock_generator.priceClockLedger(ledger), false);
        postResponse({ type: 'priced-proof-completed', runId, identity, proof, elapsed_ms: now() - started });
    } catch {
        postResponse({ type: 'priced-proof-completed', runId, identity });
    } finally {
        dropCoreJob();
    }
}

/** The answer to a request that could not run because the worker never loaded the data */
function failedRequest(request: Exclude<WorkerRequest, { type: 'initialize' } | { type: 'core-end' }>, message: string): WorkerResponse {
    switch (request.type) {
        case 'validate':
            return { type: 'validation-failed', requestId: request.requestId, message };
        case 'query':
            return { type: 'query-failed', requestId: request.requestId, message };
        case 'priced-proof':
            return { type: 'priced-proof-completed', runId: request.runId, identity: request.identity };
        case 'plan':
        case 'short-period':
        case 'task':
        case 'tighten-selected':
        case 'takt-witness':
            return { type: 'error', runId: request.runId, message };
    }
}

ctx.onmessage = async (event: MessageEvent<WorkerRequest>) => {
    const request = event.data;
    if (request.type === 'initialize') {
        await handleInitialize(request.factorioData, request.core);
        return;
    }
    if (request.type === 'core-end') {
        dropCoreJob();
        if (!request.keepProof) {
            proof_run_id = undefined;
            proof_ledgers.clear();
        }
        return;
    }
    try {
        await gate.whenOpen();
    } catch (error) {
        postResponse(failedRequest(request, error instanceof Error ? error.message : 'Failed to initialize worker'));
        return;
    }

    switch (request.type) {
        case 'validate':
            handleValidate(request.requestId, request.config);
            break;
        case 'plan':
            await handlePlan(request);
            break;
        case 'short-period':
            await handleShortPeriod(request);
            break;
        case 'task':
            await handleTask(request);
            break;
        case 'tighten-selected':
            await handleTightenSelected(request);
            break;
        case 'takt-witness':
            await handleTaktWitness(request);
            break;
        case 'priced-proof':
            handlePricedProof(request);
            break;
        case 'query':
            if (request.core && request.core !== core_assets) {
                core_assets = request.core;
                registerPreflight();
            }
            handleQuery(request.requestId, request.query);
            break;
    }
};
