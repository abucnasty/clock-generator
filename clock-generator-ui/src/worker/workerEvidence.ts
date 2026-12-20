import { ORDINARY_MODEL_VERSION, SHORT_PERIOD_CLOCK_ID, deeperVerificationSignature, proofRequested, smallerStudyForReuse } from 'clock-generator/light';
import type { ClockAlternativeRun, Config, GenerateClockOptions, OutputSwingPass } from 'clock-generator/browser';
import { proofClocksOf } from './types';
import type { PlanRequest, PrimaryCompletedResponse, ProofIdentity, ShortPeriodCompletedResponse, ShortPeriodRequest, TaskCompletedResponse, TaskRequest } from './types';
import type { ClockAlternativeRunView, ClockAlternativeView } from './resultTypes';
import type { WorkerClockGenerator } from './workerViews';

type Request = PlanRequest | ShortPeriodRequest | TaskRequest;
type Completed = PrimaryCompletedResponse | ShortPeriodCompletedResponse | TaskCompletedResponse;
type Protocol = NonNullable<Completed['resumeEvidence']>['saved'];
type Clock = ClockAlternativeRun['alternatives'][number];
type Sources = WeakMap<ClockAlternativeView, Clock>;
interface Capture {
    sources: Sources;
    pass?: OutputSwingPass;
    context?: TaskRequest['context'];
}

export function ticketOf({ ticket }: Pick<TaskRequest, 'ticket'>) {
    return ticket === undefined ? {} : { ticket };
}

function runsOf(response: Completed) {
    if (response.type === 'primary-completed') return [response.primary];
    return response.type === 'task-completed' && response.smallerTimeStudy
        ? [response.run, response.smallerTimeStudy.run] : [response.run];
}

// The position of a merge is its original key, even if earlier merges were discarded.
function positions(run: ClockAlternativeRunView | null, path: string[], result: string[][]) {
    if (!run) return;
    run.alternatives.forEach((_, i) => result.push([...path, 'alternative', String(i)]));
    for (const key of Object.keys(run.merged_windows ?? {})) result.push([...path, 'merge', key]);
    run.also?.forEach((child, i) => positions(child, [...path, 'also', String(i)], result));
}

function protocol(engine: WorkerClockGenerator, config: Config, request: Request, response: Completed,
    { pass, context, sources }: Capture, deeper: boolean): Protocol | undefined {
    const ticket = request.ticket!;
    const task = request.type === 'task' ? request : undefined;
    const target = deeper ? { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } } : config;
    const resolved = engine.workerProtocolFor(ORDINARY_ENGINE_REVISION, ORDINARY_MODEL_VERSION)({
        config: target, stage: deeper ? 'improve' : ticket.stage, task: ticket.id, pass,
        short: request.type === 'short-period', context,
        signatures: (task?.assessedSignatures ?? []).map(value => deeper ? deeperVerificationSignature(value) : value),
        listed_ids: task?.listedIds, allowance: task?.smallerTimeStudyAllowance, cut: task?.confirmationCut,
        find_context: deeper ? undefined : task?.findContext, finding: !deeper && task?.finding === true,
        listing: pass?.listing ?? (request.type === 'plan' ? request.outputSwingListing : undefined),
        unrestricted: request.type === 'plan' && request.outputSwingWait === null,
        model: ORDINARY_MODEL_VERSION, deeper,
    });
    if (!resolved || !resolved.engine || !resolved.settings || resolved.wait !== (pass?.wait ?? null)) return;
    const canonical = engine.canonicalVerificationJson;
    const plan = canonical({
        task: ticket.id, pass, settings: resolved.settings,
        listing: context && [context.swings, context.planned_swings, context.window_cycle_ticks],
    });
    const rows: Protocol['rows'] = [];
    for (const [root, run] of runsOf(response).entries()) {
        const paths: string[][] = [];
        positions(run, [root === 0 ? ticket.id : 'smaller'], paths);
        for (const [ordinal, view] of proofClocksOf(run).entries()) {
            const clock = sources.get(view);
            if (!clock || clock.assessment !== view.assessment) return;
            const bound = resolved.listing(clock);
            if (!bound || !paths[ordinal] || typeof bound.judged_listing !== 'boolean'
                || !bound.origin || [bound.timed, bound.routes, bound.always_on, bound.judgment, bound.flags,
                    bound.pass, bound.coverage, bound.counter, bound.period, bound.offsets, bound.proof,
                    bound.cuts, bound.recovery, bound.copies].some(value => value === undefined)) return;
            const ledger = clock.assessment.proof_ledger;
            rows.push({
                origin: bound.origin, lineage: paths[ordinal], ordinal,
                controls: canonical({ timed: bound.timed, routes: bound.routes, always_on: bound.always_on }),
                plan: canonical({
                    judged_listing: bound.judged_listing, judgment: bound.judgment, flags: bound.flags,
                    pass: bound.pass, coverage: bound.coverage, counter: bound.counter, period: bound.period,
                    offsets: bound.offsets, proof: bound.proof, cuts: bound.cuts, recovery: bound.recovery,
                    copies: bound.copies,
                }),
                required: ledger !== undefined, priceable: ledger !== undefined && engine.hasPricedProof(ledger),
                proof: ledger === undefined ? null : engine.canonicalVerificationJson(ledger),
            });
        }
    }
    return { engine: resolved.engine, model: ORDINARY_MODEL_VERSION, wait: resolved.wait, plan, rows };
}

// All engine objects, including the lookup by final assessment, die with this synchronous call.
export function withEvidence(engine: WorkerClockGenerator, request: Request, config: Config, options: GenerateClockOptions,
    execute: (capture?: Capture) => Completed): Completed {
    const ticket = request.ticket;
    if (!ticket || !request.keepProofReplay || ticket.stage === 'optimize') return execute();
    const stage = ticket.stage;
    const dispatch = request.type === 'task' ? structuredClone(request) : request;
    const capture: Capture = { sources: new WeakMap() };
    if (dispatch.type === 'task') {
        capture.context = dispatch.context;
        capture.pass = dispatch.context.output_swing_pass;
    }
    const run = () => {
        const result = execute(capture);
        if (ticket.kind !== 'execute' || ticket.run !== String(request.runId)
            || (request.type === 'plan' && (ticket.id !== 'primary' || ticket.slot !== 0 || !capture.context))
            || (request.type === 'task' && (ticket.id !== request.taskId || ticket.slot <= 0))
            || (request.type === 'short-period' && (ticket.id !== SHORT_PERIOD_CLOCK_ID || ticket.slot !== -1))) return result;
        try {
            const saved = protocol(engine, config, dispatch, result, capture, false);
            if (saved) {
                result.resumeEvidence = { saved };
                if (request.type === 'task' && smallerStudyForReuse(ticket.stage, request.taskId) === 'required'
                    && result.type === 'task-completed' && !result.smallerTimeStudy) return result;
                const deeper = protocol(engine, config, dispatch, result, capture, true);
                if (deeper && engine.canonicalVerificationJson(saved) === engine.canonicalVerificationJson(deeper)) {
                    result.resumeEvidence.deeper = deeper;
                }
            }
        } catch {
            // Missing provenance or an unresolved target only disables reuse.
            if (result.resumeEvidence) delete result.resumeEvidence.deeper;
        }
        return result;
    };
    return engine.observeVerification(() => {}, () => engine.verificationRequest(config, {
        ...options, search_stage: stage === 'default' ? undefined : stage,
    }, () => request.type === 'short-period' ? engine.shortVerification(run) : run()));
}

export async function completeProofs(engine: WorkerClockGenerator, response: Completed,
    identities: WeakMap<ClockAlternativeView, Promise<ProofIdentity | undefined>>, keep: boolean | undefined, config: Config) {
    const clocks = runsOf(response).flatMap(proofClocksOf);
    const owners = await Promise.all(clocks.map(clock => identities.get(clock)));
    if (!keep) return;
    const evidence = response.resumeEvidence;
    const pricing = response.type !== 'short-period-completed' &&
        proofRequested({ ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } }, {});
    for (const [index, clock] of clocks.entries()) {
        const ledger = clock.assessment.proof_ledger;
        const identity = owners[index];
        const row = evidence?.saved.rows[index];
        if (!identity || !ledger) {
            if (pricing && row?.priceable && evidence) delete evidence.deeper;
            continue;
        }
        const recipes = engine.clockProofReplayOf(ledger);
        (response.proofReplays ??= {})[index] = { identity, recipes };
        if (!evidence?.deeper) continue;
        const pilot = ledger.some((part, i) => {
            const recipe = recipes[i];
            return part.part === 'recovery' && part.status !== 'not_tried' && part.loss === 'none'
                && part.copies_run === undefined && recipe && 'witness' in recipe
                && typeof recipe.witness === 'boolean' && !!recipe.request;
        });
        const target = evidence.deeper.rows[index];
        if (!row?.priceable || !target?.priceable || identity.id !== clock.id || !identity.clock_sha256.trim()
            || !pilot || recipes.length !== ledger.length || row.proof !== engine.canonicalVerificationJson(ledger)
            || target.proof !== row.proof) {
            delete evidence.deeper;
            continue;
        }
        // These are the recipes of the original live ledger in its exact slot order.
        const proof = engine.canonicalVerificationJson({ identity, ledger, recipes });
        row.proof = proof;
        target.proof = proof;
    }
}
