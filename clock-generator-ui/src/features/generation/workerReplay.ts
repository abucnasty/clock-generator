import type { ClockAlternativeTask, Config } from 'clock-generator/browser';
import { canonicalVerificationJson, verificationDigest, ORDINARY_MODEL_VERSION, rebindOrdinary, smallerStudyForReuse, type OrdinaryBinding, type OrdinaryTicket, deeperVerificationSignature, fillsAreObserved, proofRequested } from 'clock-generator/light';
import { proofClocksOf, validProofReplay, type ProofIdentity } from '@/worker/types';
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


/**
 * The signatures that decide what a task lists, in the form of a deeper search. The strategy that runs last leaves out the clocks that
 * another run has, so only those among its own clocks count. Another list of the other clocks does not change what it makes.
 */
function decidingSignatures(task: ClockAlternativeTask, response: SavedResponse, assessed: readonly string[]): string[] {
    if (!task.runs_last) return [...assessed];
    const run = response.type === 'task-completed' ? response.run : null;
    const own = new Set((run === null ? [] : [run.signature, ...run.also?.map(it => it.signature) ?? [], ...run.merged_signatures ?? []]).map(it => deeperVerificationSignature(it)));
    return assessed.filter(it => own.has(it)).sort();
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
    const primary = task.id === 'primary';
    const pass = source.passes.get(g.plan_wait);
    const plan = pass?.planned.ticket;
    if (!plan || plan.id !== 'primary' || plan.kind !== 'execute' || plan.slot !== 0
        || plan.run !== ticket.run || plan.attempt !== ticket.attempt || plan.stage !== ticket.stage
        || plan.pass !== ticket.pass || ticket.try !== 1) return false;
    const original = primary ? { id: ticket.id, label: task.label, only_when_needed: false }
        : pass?.planned.tasks.find(item => item.id === task.id);
    if (previous?.hasStableClock !== assessment?.hasStableClock) return false;
    if (!original || (study !== 'absent' && (!previous || !assessment))) return false;
    const runs = response.type === 'primary-completed' ? [response.primary] :
        [response.run, response.smallerTimeStudy?.run ?? null];
    const clocks = runs.flatMap(proofClocksOf);
    if (evidence.saved.rows?.length !== clocks.length || evidence.deeper.rows?.length !== clocks.length) return false;
    if (Object.keys(response.proofReplays ?? {}).some(key => String(Number(key)) !== key || !clocks[Number(key)])) return false;
    for (const [index, clock] of clocks.entries()) {
        const replay = response.proofReplays?.[index];
        const row = evidence.saved.rows[index];
        if (!row || !row.origin || !Array.isArray(row.lineage) || !Number.isSafeInteger(row.ordinal) || row.ordinal < 0) return false;
        const ledger = clock.assessment.proof_ledger;
        const proof = ledger === undefined ? null : replay
            ? verificationDigest({ identity: replay.identity, ledger, recipes: replay.recipes }) : canonicalVerificationJson(ledger);
        if (row.proof !== proof || (clock.proofIdentity && !row.priceable)) return false;
        if (replay) {
            if (!row.priceable || !validProofReplay(clock.id, ledger, replay.identity, replay.recipes)
                || (clock.proofIdentity && !sameProofIdentity(clock.proofIdentity, replay.identity))) return false;
        } else if (row.priceable && proofRequested(g.config, {})) return false;
    }
    const current = primary ? { slot: 0, attempt: 1 } : pendingTicket(g, task.id);
    const config = (original: Config, effective: Config) => ({ original, effective: {
        ...effective, overrides: { ...effective.overrides, search_for_fewer_wake_ups: true },
    } });
    const listing = (value: PlanListing) => value && JSON.stringify([value.swings, value.planned_swings, value.window_cycle_ticks]);
    const saved_wait = pass?.planned.context.output_swing_pass?.wait ?? null;
    const expected_wait = primary
        ? (g.plan_wait === undefined ? (pass?.planned.context.output_swing_pass ? 0 : null) : g.plan_wait)
        : g.context?.output_swing_pass?.wait ?? null;
    if (evidence.saved.wait !== saved_wait || evidence.deeper.wait !== expected_wait) return false;
    const saved: OrdinaryBinding = {
        ...evidence.saved, run: ticket.run, attempt: ticket.attempt, stage: ticket.stage, slot: ticket.slot, pass: ticket.pass,
        task: original, config: config(source.original, source.effective), data: source.data_revision,
        wait: saved_wait, listing: listing(pass?.listing), observed: source.observed,
        signatures: decidingSignatures(task, response, previous?.assessedSignatures?.map(value => deeperVerificationSignature(value)) ?? []),
        listed_ids: previous?.listedIds ?? [],
        allowance: previous?.smallerTimeStudyAllowance, cut: !!previous?.confirmationCut,
    };
    return rebindOrdinary(saved, {
        ...evidence.deeper, run: String(g.run_id), attempt: current.attempt, stage: stageOf(g),
        slot: current.slot, pass: g.find_pass, task, config: config(g.original, g.config), data: g.data_revision,
        wait: expected_wait,
        listing: listing(g.plan_listing), signatures: decidingSignatures(task, response, assessment?.assessedSignatures ?? []),
        listed_ids: assessment?.listedIds ?? [],
        allowance: assessment?.smallerTimeStudyAllowance, cut: !!assessment?.confirmationCut, observed: fillsAreObserved(),
    }, response.type === 'task-completed' && study !== 'absent' ? response.smallerTimeStudy?.run ?? null : undefined) !== undefined;
}
