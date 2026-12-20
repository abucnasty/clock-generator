import type { ClockAlternativeTask, Config } from 'clock-generator/browser';
import { canonicalVerificationJson, ORDINARY_MODEL_VERSION, rebindOrdinary, smallerStudyForReuse, type OrdinaryBinding, type OrdinaryTicket, deeperVerificationSignature, fillsAreObserved, proofRequested, SHORT_PERIOD_CLOCK_ID } from 'clock-generator/light';
import { proofClocksOf, type ProofIdentity } from '@/worker/types';
import type { TaskAssessment } from '@/worker/ordinaryTasks';
import type { Generation, SavedResponse, PlanListing } from './simulationWorkerState';

export function stageOf(generation: Generation) {
    return generation.finding ? 'find' : generation.searched_deeper ? 'improve' : 'default';
}

export function pendingTicket(generation: Generation, id: string): OrdinaryTicket {
    const ticket = generation.search?.pending.find(item => item.id === id);
    if (!ticket) throw new Error('Task was not issued by ordinary search: ' + id);
    return ticket;
}

export function sameProofIdentity(a: ProofIdentity | undefined, b: ProofIdentity): boolean {
    return a?.id === b.id && a.clock_sha256 === b.clock_sha256;
}


// Verification resolves the deeper protocol independently for this immutable
// config and proposal. Reject the entire slot if even one attachment is absent.
export function reusable(g: Generation, response: SavedResponse, task: ClockAlternativeTask,
    assessment?: TaskAssessment, previous?: TaskAssessment): boolean {
    const { ticket, resumeEvidence: evidence } = response;
    const source = g.resume;
    if (!source || !ticket || !evidence?.saved || !evidence.deeper || ticket.kind !== 'execute'
        || !/^[a-f0-9]{64}$/.test(ORDINARY_ENGINE_REVISION)
        || evidence.saved.engine !== ORDINARY_ENGINE_REVISION || evidence.deeper.engine !== ORDINARY_ENGINE_REVISION
        || ticket.id !== task.id || ticket.run !== String(response.runId) || evidence.deeper.model !== ORDINARY_MODEL_VERSION) return false;
    const study = smallerStudyForReuse(ticket.stage, task.id);
    if (response.type === 'task-completed' && (response.taskId !== task.id ||
        (study === 'absent' && response.smallerTimeStudy !== undefined) ||
        (study === 'required' && !response.smallerTimeStudy))) return false;
    const short = task.id === SHORT_PERIOD_CLOCK_ID;
    const primary = task.id === 'primary';
    const pass = source.passes.get(g.plan_wait);
    const owner = short ? source.passes.get(undefined) : pass;
    const plan = owner?.planned.ticket;
    if (!plan || plan.id !== 'primary' || plan.kind !== 'execute' || plan.slot !== 0
        || plan.run !== ticket.run || plan.attempt !== ticket.attempt || plan.stage !== ticket.stage
        || (!short && plan.pass !== ticket.pass) || ticket.try !== 1) return false;
    const original = short || primary ? { id: ticket.id, label: task.label, only_when_needed: false }
        : pass?.planned.tasks.find(item => item.id === task.id);
    if (!original || (study !== 'absent' && (!previous || !assessment))) return false;
    const runs = response.type === 'primary-completed' ? [response.primary] :
        [response.run, response.type === 'task-completed' ? response.smallerTimeStudy?.run ?? null : null];
    const clocks = runs.flatMap(proofClocksOf);
    if (evidence.saved.rows?.length !== clocks.length || evidence.deeper.rows?.length !== clocks.length) return false;
    if (Object.keys(response.proofReplays ?? {}).some(key => String(Number(key)) !== key || !clocks[Number(key)])) return false;
    for (const [index, clock] of clocks.entries()) {
        const replay = response.proofReplays?.[index];
        if (short && (replay || clock.proofIdentity)) return false;
        const row = evidence.saved.rows[index];
        if (!row || !row.origin || !Array.isArray(row.lineage) || !Number.isSafeInteger(row.ordinal) || row.ordinal < 0) return false;
        const ledger = clock.assessment.proof_ledger;
        const proof = ledger === undefined ? null : canonicalVerificationJson(replay
            ? { identity: replay.identity, ledger, recipes: replay.recipes } : ledger);
        if (row.proof !== proof || (clock.proofIdentity && !row.priceable)) return false;
        if (replay) {
            if (!row.priceable || !ledger || replay.identity?.id !== clock.id
                || typeof replay.identity.clock_sha256 !== 'string' || !replay.identity.clock_sha256.trim()
                || !Array.isArray(replay.recipes) || replay.recipes.length !== ledger.length
                || (clock.proofIdentity && !sameProofIdentity(clock.proofIdentity, replay.identity))) return false;
            if (!ledger.some((part, i) => {
                const recipe = replay.recipes[i];
                return part.part === 'recovery' && part.status !== 'not_tried' && part.loss === 'none'
                    && part.copies_run === undefined && !!recipe && 'witness' in recipe && typeof recipe.witness === 'boolean'
                    && typeof recipe.request === 'string' && recipe.request.length > 0;
            })) return false;
        } else if (row.priceable && !short && proofRequested(g.config, {})) return false;
    }
    const current = primary ? { slot: 0, attempt: 1 } : pendingTicket(g, task.id);
    const config = (original: Config, effective: Config) => ({ original, effective: {
        ...effective, overrides: { ...effective.overrides, search_for_fewer_wake_ups: true },
    } });
    const listing = (value: PlanListing) => value && JSON.stringify([value.swings, value.planned_swings, value.window_cycle_ticks]);
    const saved_wait = pass?.planned.context.output_swing_pass?.wait ?? null;
    const expected_wait = short ? null : primary
        ? (g.plan_wait === undefined ? (pass?.planned.context.output_swing_pass ? 0 : null) : g.plan_wait)
        : g.context?.output_swing_pass?.wait ?? null;
    if (evidence.saved.wait !== (short ? null : saved_wait) || evidence.deeper.wait !== expected_wait) return false;
    const saved: OrdinaryBinding = {
        ...evidence.saved, run: ticket.run, attempt: ticket.attempt, stage: ticket.stage, slot: ticket.slot, pass: ticket.pass,
        task: original, config: config(source.original, source.effective), data: source.data_revision,
        wait: short ? null : saved_wait, listing: listing(pass?.listing), observed: source.observed,
        signatures: previous?.assessedSignatures?.map(value => deeperVerificationSignature(value)) ?? [],
        listed_ids: previous?.listedIds ?? [],
        allowance: previous?.smallerTimeStudyAllowance, cut: !!previous?.confirmationCut,
    };
    return rebindOrdinary(saved, {
        ...evidence.deeper, run: String(g.run_id), attempt: current.attempt, stage: stageOf(g),
        slot: current.slot, pass: g.find_pass, task, config: config(g.original, g.config), data: g.data_revision,
        wait: expected_wait,
        listing: listing(g.plan_listing), signatures: assessment?.assessedSignatures ?? [],
        listed_ids: assessment?.listedIds ?? [],
        allowance: assessment?.smallerTimeStudyAllowance, cut: !!assessment?.confirmationCut, observed: fillsAreObserved(),
    }, response.type === 'task-completed' && study !== 'absent' ? response.smallerTimeStudy?.run ?? null : undefined) !== undefined;
}
