import { completeProofs, ticketOf, withEvidence } from './workerEvidence';
import { verifyComparison, type KeplerOpen } from './keplerSession';
import type { KeplerRequest } from './types';
import { canonicalRate, isItemRef, Option, outputLineFallbackFact } from 'clock-generator/light';
import { FLUIDS } from '../utils/fluids';
import { missingDataSections, type InternalError } from '../utils/internalError';
/**
 * Web Worker for running clock-generator simulation.
 *
 * The main thread runs a pool of these: one plans a generation (the primary alternative and the task list),
 * then every worker takes tasks (one alternative each) until all are done. Logs and progress stream back.
 * One more answers the main thread's queries (see EngineQuery), as only the workers load the engine.
 */

import type { ClockAlternativeRun, ClockInsight, Config, ConfirmationCutEvent, FactorioData, LogMessage, Logger, NotMadeClock } from 'clock-generator/browser';
import { parseFormConfig, withFormItemQualities } from './formConfig';
import { laneRolesAnswer } from './laneRoles';
import { createReadyGate } from './requestGate';
import { NO_NAMES, hiddenRecipeIds, nameIdsInText, type GameNames } from '../utils/gameNames';
import type { CheckedRepeatedUnitConversion, CheckedRepeatedUnitSplit, RepeatedUnitSplitCheck, RepeatedUnitsRecovery, ClockAlternativeRunView, ClockAlternativeView, CoreAssets, EngineAnswers, EngineQuery, FactorioLookups, TaskRequest, WorkerRequest, WorkerResponse } from './types';
import type { PricedProofRequest, ProofIdentity } from './types';
import { proofIdentityKey, REFUSED_CONFIG_ERRORS } from './types';
import type { TaskCounts } from 'worker-engine';
import { openWorkerAttempt, openCoreJob, preflightOf, type CoreJob } from './coreSession';
import { stageTicksOf, taskCountsOf, type StageTicks } from './coreTally';
import { buildLookups, buildRunView, FLUID_MODEL_MESSAGE, reasonOf, validateEntries, type WorkerClockGenerator } from './workerViews';

type ClockGenerator = WorkerClockGenerator;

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
        clock_generator = await import('worker-engine');
        releaseAttempt();
        retiredThrough = 0;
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

function toRunView(run: ClockAlternativeRun | null, config: Config, run_id: number, keep_proof_replay = false,
    sources?: WeakMap<ClockAlternativeView, ClockAlternativeRun['alternatives'][number]>, short = false): ClockAlternativeRunView | null {
    return buildRunView({ sources, short,
        clock_generator,
        screenText,
        insightView,
        proof_identities,
        proof_ledgers,
        isCurrentRun: (id) => proof_run_id === id,
    }, run, config, run_id, keep_proof_replay);
}

/** Runs one plan or task with streamed logs and progress; errors are posted instead of thrown */
async function runStreaming(
    request: Pick<TaskRequest, 'config' | 'ticket' | 'runId' | 'streamLogs' | 'streamFills' | 'keepProofReplay'>,
    work: (options: import('clock-generator/browser').GenerateClockOptions) => WorkerResponse,
): Promise<void> {
    try {
        const { runId, streamLogs, streamFills, keepProofReplay } = request;
        if (proof_run_id !== runId) {
            proof_run_id = runId;
            proof_ledgers.clear();
        }
        // Logs arrive far faster than the UI needs them, so post them in batches
        let pending_logs: LogMessage[] = [];
        let last_flush = 0;
        const flushLogs = () => {
            if (pending_logs.length > 0) {
                postResponse({ type: 'log', runId, ...ticketOf(request), messages: pending_logs });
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
        const stopFills = streamFills && clock_generator.observeFills(report => postResponse({ type: 'fill-report', runId, ...ticketOf(request), report }));
        let response: WorkerResponse;
        try {
            response = work({
                logger,
                ...(keepProofReplay && { record_proof_replay: true }),
                onProgressDetail: (detail) => {
                    flushLogs();
                    postResponse({ type: 'progress', runId, ...ticketOf(request), detail });
                },
            });
        } finally {
            stopFills?.();
        }
        flushLogs();
        if (response.type === 'primary-completed' || response.type === 'task-completed' || response.type === 'short-period-completed') {
            await completeProofs(clock_generator, response, proof_identities, keepProofReplay, request.config);
        }
        postResponse(Object.assign(response, ticketOf(request)));
    } catch (error) {
        const failure = failureOf(error, 'Generate failed');
        postResponse({
            type: 'error',
            runId: request.runId, ...ticketOf(request),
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
        dataMismatch: missing_sections.length > 0 };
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
        return { message: FLUID_MODEL_MESSAGE[error.code] };
    }
    return { message: error instanceof Error ? screenText(error.message) : fallback, stack: error instanceof Error ? error.stack : undefined };
}

function lookups(): FactorioLookups {
    return buildLookups(clock_generator, game_names, hidden_recipes);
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

// A4 tickets identify slots. The coordinator's monotone dispatch distinguishes
// retries of the same slot and is private to this worker pool.
let retiredThrough = 0;
let epoch = 0;
let scoped: {
    run: number;
    last: number;
    job: ReturnType<typeof openWorkerAttempt<TaskCounts>>;
    session: ReturnType<ClockGenerator['openTaskSession']>;
} | undefined;

function releaseAttempt() {
    const current = scoped;
    scoped = undefined;
    if (!current) return;
    retiredThrough = Math.max(retiredThrough, current.run);
    current.session.close();
}

function generationCore<T>(run: number, ticket: NonNullable<TaskRequest['ticket']>, dispatch: number, work: () => T): T {
    if (!core_assets) throw new clock_generator.SimulatorExecutionError('The simulator module was not supplied to this worker.');
    const started = now();
    let open_ms = 0;
    if (scoped?.run !== run) {
        releaseAttempt();
        try {
            const job = openWorkerAttempt<TaskCounts>(core_assets.module, game_data_text, clock_generator.withRunBackend);
            const session = clock_generator.openTaskSession({ request: ticket.run, attempt: ticket.attempt }, job);
            scoped = { run, job, session, last: 0 };
        } catch (error) {
            throw new clock_generator.SimulatorExecutionError(`The simulator job did not open: ${error instanceof Error ? error.message : String(error)}`);
        }
        open_ms = now() - started;
    }
    scoped.last = dispatch;
    const { job, session } = scoped;
    const report = session.execute<null, T>({
        request: ticket.run, attempt: ticket.attempt, id: dispatch, payload: null,
        slot: JSON.stringify([ticket.pass, ticket.slot, ticket.id, ticket.try]),
    }, () => ({ kind: 'observed', observation: work() }));
    let memory_bytes = 0;
    try {
        memory_bytes = job.stats().memory_bytes;
    } catch {
        // Optional telemetry. The receipt still covers the entire synchronous call.
    }
    const ticks = report.ledger && stageTicksOf(report.ledger.rows);
    const counts = taskCountsOf(report.counts, { task_ms: now() - started, open_ms, memory_bytes }, ticks);
    const outcome = report.outcome;
    const response = { type: 'core-counts' as const, runId: run, ticket, counts, work: report.work,
        inconsistent: outcome.kind === 'inconsistent' };
    postResponse(response);
    if (outcome.kind === 'crash' || outcome.kind === 'inconsistent') throw outcome.error;
    if (outcome.kind !== 'observed') throw new Error('Missing worker observation');
    return outcome.observation as T;
}

function withCore<T>(run_id: number, work: () => T, report = true, owner?: Pick<TaskRequest, 'ticket'>): T {
    if (!core_assets) throw new clock_generator.SimulatorExecutionError('The simulator module was not supplied to this worker.');
    const started = now();
    let open_ms = 0;
    const ticket = owner?.ticket;
    if (ticket && 'dispatch' in ticket && typeof ticket.dispatch === 'number') {
        return generationCore(run_id, ticket, ticket.dispatch, work);
    }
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
        if (report) postResponse({ type: 'core-counts', runId: run_id, ...(owner && ticketOf(owner)), counts: taskCountsOf(counts, { task_ms: now() - started, open_ms, memory_bytes }, ticks) });
    }
}

function withWorkerFind<T>(request: Pick<TaskRequest, 'ticket' | 'runId' | 'findPreviewPass' | 'findConfirmationOnly'>, task: string, work: () => T): T {
    const { runId, findPreviewPass, findConfirmationOnly } = request;
    return clock_generator.withFindPreview(findPreviewPass === undefined ? undefined : {
        run: String(runId), pass: findPreviewPass, task,
        onPreview: findConfirmationOnly ? undefined : preview => postResponse({ type: 'find-preview', runId, ...ticketOf(request), preview }),
        onConfirmed: confirmation => postResponse({ type: 'find-confirmed', runId, ...ticketOf(request), confirmation }),
    }, work);
}

function handlePlan(request: Extract<WorkerRequest, { type: 'plan' }>): Promise<void> {
    const { runId, config: asked, outputSwingWait, outputSwingListing } = request;
    return runStreaming(request, (options) => withCore(runId, () => withWorkerFind(request, 'primary', () => {
        const given = requireValidConfig(engineBuildOf(asked));
        // the build that is clocked, which the clocks and their views are of: outside supply gets no window
        const config = clock_generator.withoutOutsideSupply(given);
        return withEvidence(clock_generator, request, config, options, capture => {
            const not_made: NotMadeClock[] = [];
            const limit = outputSwingWait === null ? undefined : clock_generator.outputSwingLimitOf(config);
            const pass = limit === undefined ? undefined : { limit, wait: outputSwingWait ?? 0, listing: outputSwingListing };
            if (capture) capture.pass = pass;
            let admission: import('search-route').Admission | undefined;
            if (request.ticket?.dispatch !== undefined) {
                const { ticket, binding } = request;
                if (!binding) throw new Error('Missing ordinary binding');
                const input = {
                    run: ticket.run, stage: ticket.stage, pass: ticket.pass, original: binding.original,
                    effective: asked, normalized: config, data: game_data_text, model: binding.model,
                    engine: ORDINARY_ENGINE_REVISION, available: Boolean(core_assets),
                    verification: typeof clock_generator.observeVerification === 'function',
                    options: { streamLogs: request.streamLogs }, limit, wait: outputSwingWait, listing: outputSwingListing,
                };
                admission = binding.continuing
                    ? clock_generator.continueBrowser(input, binding.continuing)
                    : clock_generator.admitBrowser(input);
            }
            // the tasks go out as soon as the primary clock is made: the pool runs them while this worker assesses it
            // where the build has repeated groups of machines, the region step is the last task
            const plan = clock_generator.planClockAlternatives(config, { ...options, onNotMade: clock => not_made.push(clock) }, (context, tasks, primary_signature) => {
                if (capture) capture.context = structuredClone(context);
                const region = clock_generator.regionLayerTaskOf(context);
                const can_cut = region !== null && !clock_generator.isFluidSetpoint(config) && clock_generator.regionCutOf(config, context.regions!) !== null;
                postResponse({ type: 'planned', runId, ...ticketOf(request), ...(admission && { admission }), context,
                    ...(import.meta.env.VITE_KEPLER_COMPARE === '1' && { comparisonConfig: given }), tasks: can_cut ? [...tasks, region] : tasks, primarySignature: primary_signature,
                    assumptions: { startDependenceRequested: config.overrides?.check_start_dependence === true } });
            }, pass);
            return { type: 'primary-completed', runId, primary: toRunView(plan.primary, config, runId, request.keepProofReplay, capture?.sources), notMade: not_made.map(notMadeView),
                ...(plan.composition_parts !== undefined && { compositionParts: plan.composition_parts }) };
        });
    }), true, request));
}

function handleShortPeriod(request: Extract<WorkerRequest, { type: 'short-period' }>): Promise<void> {
    const { runId, config: asked } = request;
    return runStreaming(request, options => withCore(runId, () => {
        const config = clock_generator.withoutOutsideSupply(requireValidConfig(engineBuildOf(asked)));
        return withEvidence(clock_generator, request, config, options, capture => {
            let arrival: ClockAlternativeRunView | null = null;
            clock_generator.runShortPeriodClock(config, {
                ...options,
                onClockArrival: run => { arrival = toRunView(run, config, runId, request.keepProofReplay, capture?.sources, !!request.ticket); },
            });
            return { type: 'short-period-completed', runId, run: arrival };
        });
    }, true, request));
}

function handleTask(request: TaskRequest): Promise<void> {
    const { runId, config: asked, context, taskId, assessedSignatures = [], coordinatedSources, regionLayer, confirmationCut, smallerTimeStudyAllowance, listedIds, findContext: find_context, reportCuts } = request;
    return runStreaming(request, (options) => withCore(runId, () => withWorkerFind(request, taskId, () => {
        const given = requireValidConfig(engineBuildOf(asked));
        // the build that is clocked, which the clocks and their views are of: outside supply gets no window
        const config = clock_generator.withoutOutsideSupply(given);
        return withEvidence(clock_generator, request, config, options, capture => {
            const not_made: NotMadeClock[] = [];
            // the per-branch clock is made from the parts of the runs before it, not from the context
            const onNotMade = (clock: NotMadeClock) => not_made.push(clock);
            const cuts: ConfirmationCutEvent[] = [];
            const smaller_options = smallerTimeStudyAllowance === undefined && listedIds === undefined && find_context === undefined ? undefined : {
                ...(smallerTimeStudyAllowance !== undefined && { allowance: smallerTimeStudyAllowance }),
                find_context,
                ...(listedIds !== undefined && { listed_ids: listedIds }),
            };
            const task_result: ReturnType<typeof clock_generator.runClockAlternativeTaskWithParts> = regionLayer !== undefined
                ? { run: clock_generator.runRegionLayerTask(config, regionLayer, { ...options, onNotMade }, assessedSignatures) }
                : coordinatedSources !== undefined
                    ? { run: clock_generator.runCoordinatedSourcesTask(config, coordinatedSources, { ...options, onNotMade }, assessedSignatures, context.regions) }
                    // a search of the stage of searches is cut against the stable clock on offer when the stage started
                    : clock_generator.runClockAlternativeTaskWithParts(config, context, taskId, { ...options, onNotMade,
                        ...(request.finding && { search_stage: 'find' as const }),
                        ...(reportCuts && { onConfirmationCut: (cut: ConfirmationCutEvent) => { cuts.push(cut); } }) }, assessedSignatures,
                    confirmationCut && { incumbent: confirmationCut.incumbent, stable_signatures: confirmationCut.stableSignatures },
                    smaller_options);
            const { run, composition_parts, smaller_time_study, smaller_time_study_allowance } = task_result;
            clock_generator.publishFindRun(run);
            if (smaller_time_study !== undefined) clock_generator.publishFindRun(smaller_time_study.run);
            const smaller_time_study_view = smaller_time_study === undefined ? undefined : {
                run: toRunView(smaller_time_study.run, config, runId, request.keepProofReplay, capture?.sources),
                ...(smaller_time_study.composition_parts !== undefined && { compositionParts: smaller_time_study.composition_parts }),
            };
            return { type: 'task-completed', runId, taskId, run: toRunView(run, config, runId, request.keepProofReplay, capture?.sources), notMade: not_made.map(notMadeView), ...(reportCuts && { cuts }),
                ...(composition_parts !== undefined && { compositionParts: composition_parts }),
                ...(smaller_time_study_view !== undefined && { smallerTimeStudy: smaller_time_study_view }),
                ...(context.output_swing_pass !== undefined && smaller_time_study_allowance !== undefined && { smallerTimeStudyAllowance: smaller_time_study_allowance }) };
        });
    }), true, request));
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
    }), true, request));
}

function handleTightenSelected(request: Extract<WorkerRequest, { type: 'tighten-selected' }>): Promise<void> {
    const { runId, input } = request;
    return runStreaming(request, options => withCore(runId, () => {
        const config = requireValidConfig(engineBuildOf(request.config));
        const run = clock_generator.runTightenSelectedTask(config, input, options);
        return { type: 'task-completed', runId, taskId: clock_generator.TIGHTEN_SELECTED_MAKER,
            run: toRunView(run, clock_generator.withoutOutsideSupply(config), runId) };
    }, true, request));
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
            return { type: 'error', runId: request.runId, ...ticketOf(request), message };
    }
}

// A comparison owns a fresh worker from its first message through termination.
let comparison: KeplerOpen | undefined;
let started = false;
ctx.onmessage = async (event: MessageEvent<WorkerRequest | KeplerOpen | KeplerRequest>) => {
    const request = event.data;
    if (!started && request.type === 'kepler-open') {
        started = true;
        comparison = request;
        await handleInitialize(request.factorio_data, request.core);
        return;
    }
    started = true;
    if (comparison || request.type === 'kepler-open' || request.type === 'kepler-compare') {
        if (!comparison || request.type !== 'kepler-compare') return;
        ctx.onmessage = null;
        try {
            await gate.whenOpen();
            ctx.postMessage(await verifyComparison(clock_generator, comparison, request, withCore));
        } catch {
            ctx.postMessage({ type: 'kepler-failed' });
        } finally {
            dropCoreJob();
            comparison = undefined;
        }
        return;
    }
    if (request.type === 'initialize') {
        await handleInitialize(request.factorioData, request.core);
        return;
    }
    if (request.type === 'core-end') {
        epoch++;
        try {
            releaseAttempt();
        } catch (error) {
            console.error('Worker session cleanup failed', error);
        }
        dropCoreJob();
        if (!request.keepProof) {
            proof_run_id = undefined;
            proof_ledgers.clear();
        }
        return;
    }
    const admitted = epoch;
    try {
        await gate.whenOpen();
    } catch (error) {
        postResponse(failedRequest(request, error instanceof Error ? error.message : 'Failed to initialize worker'));
        return;
    }

    if ('ticket' in request && request.ticket && 'dispatch' in request.ticket) {
        const { ticket, runId } = request;
        const dispatch = ticket.dispatch;
        if (admitted !== epoch || dispatch === undefined || !Number.isSafeInteger(dispatch) || dispatch < 1
            || ticket.run !== String(runId) || ticket.attempt !== 1 || ticket.kind !== 'execute'
            || runId <= retiredThrough || (scoped && (runId < scoped.run
                || (runId === scoped.run && dispatch <= scoped.last)))) return;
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
