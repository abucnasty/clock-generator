// @vitest-environment happy-dom
import { answerPlan, call, config, cores, finishTask, flush, generate, initialize, latest, loadData, mount, rendered, selectionClock, storage, taskRequests, workers, type WorkerTransport } from '@/test/simulationWorkerHarness';
import { evidence, proof } from '@/test/proofFixture';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClockAlternativeContext, ClockAlternativeTask, ConfigValidation } from 'clock-generator/browser';
import {
    canonicalVerificationJson,
    estimatePrismClock,
    ORDINARY_MODEL_VERSION,
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
    rankFinishedList,
    verificationDigest,
    observeFills,
    type FillReport,
    type PrismClockCounts,
    type PrismPartId,
    type PrismUnpricedItemId,
    type RatedClockLoss,
    type SelectedClockCheck,
} from 'clock-generator/light';
import type { PrimaryCompletedResponse, RepeatedUnitsRecovery, TaskCompletedResponse, WorkerRequest } from '@/worker/types';
import type { ClockAlternativeRunView, ClockAlternativeView } from '@/worker/resultTypes';
import { afterCheck, CHECK_TEXT, decideGenerate, PendingChecks } from '@/utils/checkThenGenerate';
import { pendingClockName } from '@/utils/strategyNames';
import { acceptPlan, endCore, type Generation } from './simulationWorkerState';
import { newCoreTally, type CoreTaskCounts } from '@/worker/coreTally';
import { statusOf } from '@/utils/clockSummary';
import { createMemoryResultsStore } from '@/utils/resultsStore';
import { rankOrderOf } from '../results/recommendedClock';
import { leanResults, RESULTS_SCHEMA_VERSION } from '@/features/results/storage/keptResults';

type ObservedEvent = { kind: string; work?: number | null; ticket?: { id: string; pass: number } };
const probe = vi.hoisted(() => ({
    reject: undefined as string | undefined,
    atRejection: undefined as (() => void) | undefined,
    refused: [] as string[],
    terminal: [] as { kind: string; status: string }[],
}));
vi.mock('clock-generator/light', async importOriginal => {
    const actual = await importOriginal<typeof import('clock-generator/light')>();
    const advance = Reflect.get(actual, 'advanceOrdinary') as (s: { status: string }, e: ObservedEvent) => boolean;
    return { ...actual, advanceOrdinary(state: { status: string }, event: ObservedEvent) {
        const key = event.ticket && [event.ticket.pass, event.ticket.id].join('/');
        if (key && probe.reject === key && event.kind === 'reply' && event.work === 0) {
            probe.atRejection?.();
            probe.refused.push(key);
            return false;
        }
        const accepted = advance(state, event);
        if (accepted && ['cancel', 'failure', 'crash'].includes(event.kind)) {
            probe.terminal.push({ kind: event.kind, status: state.status });
        }
        return accepted;
    } };
});
afterEach(() => {
    probe.reject = undefined;
    probe.atRejection = undefined;
    probe.refused.length = 0;
    probe.terminal.length = 0;
});

// Compare all fields except the new request id. The rest of occurrence identity must match.
function comparable(rows: (ClockAlternativeView & { occurrence?: string; ordinary?: { occurrence: string } })[]) {
    return rows.map(row => {
        if (!row.ordinary) return row;
        expect(row.occurrence).toBe(row.ordinary.occurrence);
        const occurrence = JSON.parse(row.ordinary.occurrence).slice(1);
        return { ...row, occurrence, ordinary: { ...row.ordinary, occurrence } };
    });
}

const validation = {} as ConfigValidation;

/** The worker starts, then passes the last check it was sent */
function startAndPass(worker: WorkerTransport) {
    worker.send({ type: 'initialized' });
    worker.send({ type: 'validated', requestId: worker.requests('validate').at(-1)!.requestId, validation });
}
/** Start a fresh worker pool and begin its ordinary generation, or its Search deeper */
async function startGeneration(search: 'ordinary' | 'deeper' = 'ordinary') {
    await initialize();
    if (search === 'deeper') generate(config, true);
    else generate();
}
/** Check only, sent to a new worker (the one at this index), which starts and passes it: what the check gives back */
function checkOnNewWorker(index: number) {
    const check = call(hook => hook.validate(config));
    startAndPass(workers[index]);
    return check;
}

/** A task of a plan, which runs on every build unless the fields say otherwise */
const task = (id: string, label: string, fields: Pick<Partial<ClockAlternativeTask>, 'only_when_needed' | 'deferred_lower_swings' | 'fallback' | 'wake_less_fallback' | 'coordinated_sources' | 'copies_layer' | 'region_layer' | 'runs_last'> = {}): ClockAlternativeTask =>
    ({ id, label, only_when_needed: false, ...fields });
const two_tasks = [task('one', 'One'), task('two', 'Two')];
const remaining = task('remaining', 'Remaining');
/** The region step, and a plan context that has regions for it */
const repeated_groups = task('region-layer', 'Repeated groups', { region_layer: true });
const with_regions = { regions: {} } as ClockAlternativeContext;
/** The step that composes coordinated sources from the parts of every run */
const per_branch = task('per-branch', 'Coordinated sources', { coordinated_sources: true });
/** Where an output swing limit places its belt */
const placement = { belt: 1, tiles: 1, sender: 'a', receiver: 'b', copy: 1, upstream_copy: 1 };
/** A context with regions, in the output swing pass at this wait, below a limit at wait 900 */
const regionsAtWait = (wait: number) => ({ regions: {}, swings: 1, window_cycle_ticks: 60,
    output_swing_pass: { wait, limit: { through_count: 4, wait: 900, swing_ticks: 1200, placement } } } as unknown as ClockAlternativeContext);

/** The planner sends its plan alone, before it has assessed the primary alternative */
function sendPlanned(planner: WorkerTransport, run_id: number, tasks: ClockAlternativeTask[],
    primary_signature: string | null = 'primary', context = {} as ClockAlternativeContext) {
    planner.send({ type: 'planned', runId: run_id, primarySignature: primary_signature, context, tasks, assumptions: { startDependenceRequested: false } });
}
/** The worker confirms a Find on this clock */
function confirmFind(worker: WorkerTransport, run_id: number, clock: string) {
    worker.send({ type: 'find-confirmed', runId: run_id, confirmation: { clock, windows: 'confirmed', ticks: 500 } });
}
/** Every request of this type, across all workers */
const allRequests = <T extends WorkerRequest['type']>(type: T) => workers.flatMap(worker => worker.requests(type));
/** The ids of the clocks the hook lists now, in order */
const shownIds = () => latest().alternatives.map(clock => clock.id);
/** The planner, and the run of the last plan it was sent */
const openRun = (planner = workers[0]) => ({ planner, runId: planner.requests('plan').at(-1)!.runId });
/** Each worker made so far also does `reply` for every message posted to it, synchronously, after taking it */
function onPost(reply: (worker: WorkerTransport, message: WorkerRequest) => void) {
    for (const worker of workers) {
        const post = worker.postMessage.bind(worker);
        worker.postMessage = message => { post(message); reply(worker, message); };
    }
}
/** The clock, failing as unstable: it does not hold, meet the target rate or hold the expected output */
function failing(id: string, wake_ups: number): ClockAlternativeView {
    const clock = selectionClock(id, wake_ups);
    return { ...clock, verdict: 'unstable', assessment: { ...clock.assessment, holds: false },
        ranking: { ...clock.ranking, meets_target_rate: false, holds_expected_output: false } };
}
type SavedEvidence = NonNullable<PrimaryCompletedResponse['resumeEvidence']>['saved'];
/** Resume evidence of a primary, as the worker saves it, with these rows and other fields changed */
const savedEvidence = (fields: Partial<SavedEvidence> & Pick<SavedEvidence, 'rows'>): SavedEvidence =>
    ({ wait: null, engine: ORDINARY_ENGINE_REVISION, model: ORDINARY_MODEL_VERSION, plan: 'full', ...fields });
/** The worker completes the primary of its run with these fields, attaching this saved resume evidence and its Search deeper copy */
function completePrimary(worker: WorkerTransport, run_id: number, primary: ClockAlternativeRunView | null, saved: SavedEvidence,
    deeper = structuredClone(saved), fields: Pick<PrimaryCompletedResponse, 'proofReplays'> = {}) {
    worker.send(Object.assign({ type: 'primary-completed' as const, runId: run_id, primary, ...fields }, { resumeEvidence: { saved, deeper } }));
}
/** The task as a fresh Search deeper plans it: on every build, without deferral */
const everyBuild = ({ id, label }: ClockAlternativeTask): ClockAlternativeTask => ({ id, label, only_when_needed: false });
/** The clock as Search deeper makes it */
const asDeeper = (clock: ClockAlternativeView): ClockAlternativeView =>
    ({ ...clock, assumptions: { ...clock.assumptions, overrides: { search_for_fewer_wake_ups: true } } });

it.each([1, 3])('issues each ticket once with %i synchronous replies during dispatch', async count => {
    let replies = 0;
    cores(6);
    await initialize();
    onPost((worker, message) => {
        if (message.type === 'takt-witness') {
            worker.send({ type: 'task-completed', taskId: 'takt-witness', runId: message.runId,
                run: { signature: 'timed', alternatives: [selectionClock('takt_batches_observed_witness', 10)] } });
        }
        if (message.type === 'task' && replies++ < count)
            worker.send({ type: 'task-completed', taskId: message.taskId, runId: message.runId, run: null });
    });
    generate();
    const run = answerPlan([...two_tasks, remaining]);
    const issued = taskRequests(run);
    expect(issued.map(m => m.taskId)).toEqual(['one', 'two', 'remaining']);
    expect(issued.map(m => m.ticket?.id)).toEqual(['one', 'two', 'remaining']);
    if (count === 1) {
        finishTask(run, 'remaining', null);
        finishTask(run, 'two', null);
    }
    expect(allRequests('takt-witness')).toHaveLength(1);
    expect(latest().progress_store.get()).toBeNull();
    expect(shownIds()).toEqual(['takt_batches_observed_witness']);
    expect(latest().selected_alternative_index).toBe(0);
    expect(latest().is_running).toBe(false);
    expect(latest().error).toBeNull();
});

const witnessWorker = (run_id: number) => workers.find(worker =>
    worker.requests('takt-witness').some(request => request.runId === run_id));
function finishWitness(run_id: number, run: ClockAlternativeRunView | null = null) {
    witnessWorker(run_id)!.send({ type: 'task-completed', runId: run_id, taskId: 'takt-witness', run });
}

/** This worker finishes tightening the selected clock of the run, with these clocks (none when null) */
function finishTightening(owner: WorkerTransport, run_id: number, run: ClockAlternativeRunView | null) {
    owner.send({ type: 'task-completed', runId: run_id, taskId: 'tighten-selected', run });
}

/** The planner plans twoTasks, which two workers run side by side and finish: the generation ends without an error */
function finishGeneration(planner: WorkerTransport) {
    const run_id = answerPlan(two_tasks, null, { planner });
    expect(workers.filter(w => w.requests('task').some(m => m.runId === run_id))).toHaveLength(2);
    two_tasks.forEach(({ id }) => finishTask(run_id, id, null));
    finishWitness(run_id);
    expect(latest().is_running).toBe(false);
    expect(latest().error).toBeNull();
}

/** A plan whose primary alternative offers these clocks, with the task `remaining` still to run when pending. Gives the run's id */
const planSelection = (clocks: ClockAlternativeView[], pending = false) =>
    answerPlan(pending ? [remaining] : [], { signature: 'primary', alternatives: clocks });

describe('priced proof replies', () => {
    const target = () => {
        const clock = selectionClock('selected', 10);
        return {
            ...clock,
            proofIdentity: { id: clock.id, clock_sha256: 'selected-hash' },
            assessment: { ...clock.assessment, proof_ledger: [
                { part: 'long_run', status: 'sampled', window_cycles: 4 },
                { part: 'recovery', loss: 'none', plan_index: 0, status: 'sampled', window_cycles: 40 },
            ] as const },
        };
    };

    it('keeps the sample and ends every worker without a proof request on default Generate', async () => {
        await startGeneration();
        const count = workers.length;
        planSelection([target()]);
        expect(latest().is_running).toBe(false);
        expect(workers).toHaveLength(count);
        expect(allRequests('priced-proof')).toEqual([]);
        expect(allRequests('core-end')).toEqual(workers.map(() => ({ type: 'core-end' })));
        const selected = latest().alternatives[latest().selected_alternative_index];
        expect(statusOf(selected).proof?.text).toBe('Held in 4 sampled periods. Not proved for longer.');
    });

    it('publishes the sample, then merges only the selected ledger after Search deeper', async () => {
        await startGeneration('deeper');
        const run_id = planSelection([target(), selectionClock('other', 20)]);
        expect(latest().is_running).toBe(false);
        const requests = allRequests('priced-proof');
        expect(requests).toEqual([{ type: 'priced-proof', runId: run_id, identity: target().proofIdentity }]);
        const index = latest().selected_alternative_index;
        const before = latest().alternatives;
        expect(statusOf(before[index]).proof?.status).toBe('sampled');
        workers[0].send({ type: 'priced-proof-completed', runId: run_id, identity: { ...target().proofIdentity, clock_sha256: 'other-hash' }, proof });
        expect(latest().alternatives).toBe(before);
        workers[0].send({ type: 'priced-proof-completed', runId: run_id, identity: target().proofIdentity, proof });
        expect(latest().selected_alternative_index).toBe(index);
        expect(latest().alternatives[1]).toBe(before[1]);
        expect(latest().alternatives[index]).toEqual({ ...before[index], assessment: { ...before[index].assessment, ...proof } });
        expect(statusOf(latest().alternatives[index]).proof?.text).toBe('Proved to repeat. Safe for 10 hours and more.');
    });

    it('gives the proof to the clock it names while another clock is selected, and keeps that selection', async () => {
        await startGeneration('deeper');
        const run_id = planSelection([target(), selectionClock('other', 20)]);
        const index = latest().selected_alternative_index, other = latest().alternatives.findIndex(clock => clock.id === 'other');
        expect(other).not.toBe(index);
        call(hook => hook.selectAlternative(other));
        const before = latest().alternatives;
        workers[0].send({ type: 'priced-proof-completed', runId: run_id, identity: target().proofIdentity, proof });
        expect(statusOf(latest().alternatives[index]).proof?.text).toBe('Proved to repeat. Safe for 10 hours and more.');
        expect(latest().alternatives[other]).toBe(before[other]);
        expect(latest().selected_alternative_index).toBe(other);

        // a stopped run brings the kept results back with the user's pick
        generate(config, true);
        call(hook => hook.cancel());
        expect(latest().selected_alternative_index).toBe(other);
        expect(latest().pick_gone).toBeNull();
        expect(statusOf(latest().alternatives[index]).proof?.status).toBe('proved');
    });

    it('retires a pending Find preview before the selected proof can contradict the sample', async () => {
        await startGeneration('deeper');
        const { planner: worker, runId } = openRun();
        const id = { run: String(runId), pass: 0, task: 'primary', attempt: 1, windows: 'selected-windows' };
        worker.send({ type: 'find-preview', runId, preview: { type: 'issued', id, copies: 1, items_per_second: 40, ticks: 200 } });
        expect(latest().find_previews).toHaveLength(1);

        planSelection([target()]);
        const request = worker.requests('priced-proof')[0];
        expect(request.identity).toEqual(target().proofIdentity);
        expect(latest().find_previews).toEqual([]);

        const contradicted = { ...proof, proof_ledger: [
            { part: 'long_run', status: 'contradicted', window_cycles: 4, evidence },
            proof.proof_ledger[1],
        ] as const };
        worker.send({ type: 'priced-proof-completed', runId, identity: request.identity, proof: contradicted });
        expect(latest().alternatives[latest().selected_alternative_index].assessment.proof_ledger).toEqual(contradicted.proof_ledger);
        expect(latest().find_previews).toEqual([]);
    });

    it('replaces the pending proof worker so a new generation can finish before the old reply', async () => {
        await startGeneration('deeper');
        const first = planSelection([target()]);
        const proving = workers[0];
        expect(proving.requests('priced-proof')).toHaveLength(1);
        const worker_count = workers.length;
        generate(config, true);
        const replacement = workers[worker_count];
        expect(proving.terminate).toHaveBeenCalledOnce();
        expect(proving.requests('plan')).toHaveLength(1);
        expect(replacement.requests('plan')).toHaveLength(1);
        replacement.send({ type: 'initialized' });
        answerPlan([], { signature: 'primary', alternatives: [target()] }, { planner: replacement });
        expect(latest().is_running).toBe(false);
        const before = latest().alternatives;
        proving.send({ type: 'priced-proof-completed', runId: first, identity: target().proofIdentity, proof });
        expect(latest().alternatives).toBe(before);
        expect(statusOf(before[0]).proof?.status).toBe('sampled');
    });

    it.each(['proved', 'not tried', 'no pilot', 'missing replay', 'missing pilot', 'empty owner', 'missing evidence', 'old model', 'old engine'])(
        'checks ledger and pricing eligibility separately on resume (%s)', async mode => {
            cores(2);
            await startGeneration();
            const { planner: worker, runId } = openRun();
            const { proofIdentity: identity, ...sample } = target();
            const ledger = mode === 'proved' ? proof.proof_ledger : mode === 'not tried'
                ? [sample.assessment.proof_ledger[0], { part: 'recovery', status: 'not_tried' }] as const
                : sample.assessment.proof_ledger;
            const clock = { ...sample, assessment: { ...sample.assessment, proof_ledger: ledger } };
            sendPlanned(worker, runId, [repeated_groups], 'primary', with_regions);
            const priceable = mode === 'missing replay' || mode === 'missing pilot' || mode === 'empty owner';
            const absent = mode === 'missing evidence';
            const row = { controls: '{}', plan: 'full', required: !absent, priceable, proof: absent ? null : canonicalVerificationJson(ledger),
                origin: clock.id, lineage: [clock.id], ordinal: 0 };
            const saved = savedEvidence({ rows: [row], model: mode === 'old model' ? 'ordinary-v1' : ORDINARY_MODEL_VERSION,
                engine: mode === 'old engine' ? (ORDINARY_ENGINE_REVISION.startsWith('a') ? 'b' : 'a').repeat(64) : ORDINARY_ENGINE_REVISION });
            completePrimary(worker, runId, { signature: 'primary', alternatives: [clock] }, saved, undefined, {
                ...(mode === 'missing pilot' && { proofReplays: { 0: { identity, recipes: [null, null] } } }),
                ...(mode === 'empty owner' && { proofReplays: { 0: { identity: { ...identity, clock_sha256: '' },
                    recipes: [null, { request: 'recovery', baseline: true, witness: false }] } } }) });
            expect(latest().skipped_searches.length).toBeGreaterThan(0);
            generate(config, true);
            const fresh = priceable || absent || mode === 'old model' || mode === 'old engine';
            expect(worker.requests('plan')).toHaveLength(fresh ? 2 : 1);
            if (fresh) {
                expect(latest().alternatives).toEqual([]);
                call(hook => hook.cancel());
            } else {
                const request = worker.requests('task').at(-1)!;
                expect(request.taskId).toBe(repeated_groups.id);
                finishTask(request.runId, repeated_groups.id, null);
                expect(latest().is_running).toBe(false);
                expect(latest().alternatives[0].assessment.proof_ledger).toEqual(ledger);
            }
            expect(worker.requests('priced-proof')).toHaveLength(0);
        });

    it('does not publish a refused proof replay or reuse its confirmation', async () => {
        cores(2);
        await startGeneration();
        const { proofIdentity: identity, ...sample } = target();
        const { planner: worker, runId } = openRun();
        sendPlanned(worker, runId, [repeated_groups], 'p', with_regions);
        confirmFind(worker, runId, sample.id);
        worker.send({ type: 'primary-completed', runId, primary: { signature: 'p', alternatives: [sample] },
            proofReplays: { 0: { identity, recipes: [null, { request: 'recovery', baseline: true, witness: false }] } } });
        probe.reject = '0/primary';
        generate(config, true);
        expect(probe.refused).toEqual(['0/primary']);
        expect(worker.requests('plan')).toHaveLength(2);
        const fresh = answerPlan([repeated_groups], { signature: 'p', alternatives: [sample] }, { context: with_regions });
        expect(worker.requests('task').at(-1)?.findPreviewPass).toBe(0);
        finishTask(fresh, repeated_groups.id, null);
        expect(latest().alternatives[0].proofIdentity).toBeUndefined();
        expect(worker.requests('priced-proof')).toHaveLength(0);
        expect(latest().is_running).toBe(false);
    });

    /**
     * Default Generate on two cores, which keeps the proof replay: the planner plans the region step and confirms a Find
     * on the selected clock. Gives that run and fresh, unshared evidence, before the primary reply
     */
    async function beforeCapturedEvidence() {
        cores(2);
        await startGeneration();
        const clock = structuredClone(target());
        const { proofIdentity: identity, ...sampled } = clock;
        const primary = { signature: 'primary', alternatives: [sampled] };
        const recipes = [null, { request: 'recovery', baseline: true, witness: false }];
        const { planner: original, runId: default_id } = openRun();
        expect(original.requests('plan').at(-1)?.keepProofReplay).toBe(true);
        sendPlanned(original, default_id, [repeated_groups], primary.signature, with_regions);
        confirmFind(original, default_id, clock.id);
        return { clock, identity, sampled, primary, recipes, original, default_id };
    }

    it.each(['owner', 'recipe', 'ledger'])('rejects a changed %s after the worker captured proof evidence', async field => {
        const { clock, identity, sampled, primary, recipes, original, default_id } = await beforeCapturedEvidence();
        const saved = savedEvidence({
            rows: [{ origin: clock.id, ordinal: 0, lineage: [clock.id], controls: '{}', plan: 'full', priceable: true,
                required: true, proof: verificationDigest({ identity, recipes, ledger: sampled.assessment.proof_ledger }) }] });
        // Change the attachment in transit, before the hook clones the response.
        if (field === 'owner') Object.assign(identity, { clock_sha256: 'another-owner' });
        if (field === 'recipe') recipes[1]!.request = 'another-request';
        if (field === 'ledger') Object.assign(sampled.assessment, { proof_ledger: [...sampled.assessment.proof_ledger].reverse() });
        completePrimary(original, default_id, primary, saved, undefined, { proofReplays: { 0: { identity, recipes } } });
        generate(config, true);
        expect(original.requests('plan')).toHaveLength(2);
        expect(original.requests('priced-proof')).toHaveLength(0);
        expect(latest().alternatives).toEqual([]);
        call(hook => hook.cancel());
    });

    it('prices the same selected clock on Search deeper using the sample saved by default Generate', async () => {
        const { clock, identity, primary, recipes, original, default_id } = await beforeCapturedEvidence();
        original.send({ type: 'primary-completed', runId: default_id, primary, proofReplays: { 0: { identity, recipes } } });
        expect(original.requests('priced-proof')).toHaveLength(0);
        expect(original.requests('core-end')).toEqual([{ type: 'core-end' }]);
        expect(latest().alternatives[0].proofIdentity).toBeUndefined();

        generate(config, true);
        expect(original.requests('plan')).toHaveLength(1);
        const resumed_task = original.requests('task').at(-1)!;
        expect(resumed_task.findPreviewPass).toBeUndefined();
        const resume_id = resumed_task.runId;
        finishTask(resume_id, repeated_groups.id, null);
        expect(original.requests('priced-proof')).toEqual([{
            type: 'priced-proof', runId: resume_id, identity, replay: { ledger: clock.assessment.proof_ledger, recipes },
        }]);
        original.send({ type: 'priced-proof-completed', runId: resume_id, identity, proof });
        const resumed = latest().alternatives;

        generate(config, true);
        const fresh_id = answerPlan([repeated_groups], { ...primary, alternatives: [asDeeper(clock)] }, { planner: original, context: with_regions });
        finishTask(fresh_id, repeated_groups.id, null);
        expect(original.requests('priced-proof').at(-1)).toEqual({ type: 'priced-proof', runId: fresh_id, identity });
        original.send({ type: 'priced-proof-completed', runId: fresh_id, identity, proof });
        expect(comparable(latest().alternatives)).toEqual(comparable(resumed));
    });

    /** Search deeper on the primary clock `other` and the better clock `best`, which a task on another worker makes. That worker is asked for the proof */
    async function provingTaskClock(primary_id = 'other') {
        const sampled = (id: string, wake_ups: number) => {
            const { proof_ledger } = target().assessment;
            const clock = selectionClock(id, wake_ups);
            return { ...clock, proofIdentity: { id, clock_sha256: id + '-hash' }, assessment: { ...clock.assessment, proof_ledger } };
        };
        generate(config, true);
        const run_id = answerPlan([remaining], { signature: 'primary', alternatives: [sampled(primary_id, 20)] });
        const owner = workers.find(worker => worker.requests('task').some(request => request.runId === run_id))!;
        const best = sampled('best', 10);
        finishTask(run_id, remaining.id, { signature: 'best', alternatives: [best] });
        expect(latest().is_running).toBe(false);
        const reply = { type: 'priced-proof-completed' as const, runId: run_id, identity: best.proofIdentity };
        return { run_id, owner, reply, before: latest().alternatives };
    }

    it('asks only the worker that made the recommended clock, and takes the proof from no other', async () => {
        await initialize();
        const { run_id, owner, reply, before } = await provingTaskClock();
        expect(owner).not.toBe(workers[0]);
        expect(owner.requests('priced-proof')).toEqual([{ type: 'priced-proof', runId: run_id, identity: reply.identity }]);
        expect(allRequests('priced-proof')).toHaveLength(1);
        const best = shownIds().indexOf('best'), other = shownIds().indexOf('other');
        expect(latest().selected_alternative_index).toBe(best);
        call(hook => hook.selectAlternative(other));

        workers[0].send({ ...reply, proof });
        expect(latest().alternatives).toBe(before);

        owner.send({ ...reply, proof });
        expect(latest().alternatives[best].assessment.proof_ledger).toEqual(proof.proof_ledger);
        expect(latest().alternatives[other]).toBe(before[other]);
        expect(latest().selected_alternative_index).toBe(other);
    });

    it('ignores a proof for an earlier run, then takes the one for this run', async () => {
        await startGeneration();
        const earlier = planSelection([selectionClock('earlier', 30)]);
        const { run_id, owner, reply, before } = await provingTaskClock();
        expect(run_id).not.toBe(earlier);
        owner.send({ ...reply, runId: earlier, proof });
        expect(latest().alternatives).toBe(before);
        owner.send({ ...reply, proof });
        expect(latest().alternatives[shownIds().indexOf('best')].assessment.proof_ledger).toEqual(proof.proof_ledger);
    });

    it('gives the proof to the second of two clocks with one identity when that one was priced', async () => {
        await initialize();
        const { owner, reply, before } = await provingTaskClock('best');
        expect(shownIds()).toEqual(['best', 'best']);
        expect(latest().selected_alternative_index).toBe(1);
        owner.send({ ...reply, proof });
        expect(latest().alternatives[0]).toBe(before[0]);
        expect(latest().alternatives[1].assessment.proof_ledger).toEqual(proof.proof_ledger);
    });

    it('keeps the sample after a reply without a proof, and takes no second reply', async () => {
        await initialize();
        const { owner, reply } = await provingTaskClock();
        const best = shownIds().indexOf('best');
        owner.send(reply);
        expect(statusOf(latest().alternatives[best]).proof?.status).toBe('sampled');
        owner.send({ ...reply, proof });
        expect(statusOf(latest().alternatives[best]).proof?.status).toBe('sampled');
    });

    it('runs a check on a replacement while the former check worker is pricing a proof', async () => {
        await startGeneration('deeper');
        const run_id = planSelection([target()]);
        const proving = workers[0];
        expect(proving.requests('priced-proof')).toHaveLength(1);
        const checked = checkOnNewWorker(workers.length);
        expect(proving.terminate).toHaveBeenCalledOnce();
        expect(proving.requests('validate')).toHaveLength(0);
        expect((await checked).kind).toBe('valid');
        proving.send({ type: 'priced-proof-completed', runId: run_id, identity: target().proofIdentity, proof });
        expect(statusOf(latest().alternatives[0]).proof?.status).toBe('sampled');
    });
});

describe('the start', () => {
    it('says how far it has come', async () => {
        await initialize();
        expect(latest().startup).toEqual({ data_loaded: true, engine_ready: true, workers_ready: true });
    });

    it('names the step a worker died in before it started', async () => {
        mount();
        await act(async () => {
            const initializing = latest().initialize();
            for (let i = 0; i < 5; i++) await Promise.resolve();
            workers[0].onerror?.({ message: 'module script failed to load' } as ErrorEvent);
            await initializing;
        });
        expect(latest().is_initialized).toBe(false);
        expect(latest().startup).toEqual({ data_loaded: true, engine_ready: true, workers_ready: false });
        expect(latest().error).toBe('module script failed to load (while starting the simulator workers)');
    });
});

describe('selection after generation', () => {
    it('runs the conditional search after a primary that does not recover', async () => {
        await startGeneration();
        const primary = selectionClock('ordinary', 10);
        const run_id = answerPlan([task('conditional', 'Conditional', { only_when_needed: true })], {
            signature: 'primary',
            alternatives: [{ ...primary, qualification: { qualifies: false, labels: [] }, verdict: 'no recovery', ranking: { ...primary.ranking, meets_target_rate: false } }],
        });
        expect(allRequests('task').map(request => request.taskId)).toEqual(['conditional']);
        finishTask(run_id, 'conditional', { signature: 'found', alternatives: [selectionClock('found', 4)] });
        expect(latest().alternatives.map(({ id, verdict }) => ({ id, verdict })))
            .toEqual([{ id: 'ordinary', verdict: 'no recovery' }, { id: 'found', verdict: 'stable' }]);
    });

    function requestNextOutputPass() {
        const pass = { limit: { through_count: 4, wait: 900, swing_ticks: 1200, placement: 'after' }, wait: 0 };
        const clock = { ...selectionClock('ordinary', 10), judged_output_wait: 300 };
        return answerPlan([], { signature: 'primary', alternatives: [clock] }, {
            context: { output_swing_pass: pass, swings: 1, window_cycle_ticks: 60 } as unknown as ClockAlternativeContext,
        });
    }

    it.each(['cancel', 'restart'])('does not issue a retired plan when progress triggers %s', async action => {
        await startGeneration();
        const store = latest().progress_store;
        const unsubscribe = store.subscribe(() => {
            if (store.get()?.total !== null) return;
            unsubscribe();
            if (action === 'cancel') latest().cancel();
            else latest().runSimulation(config, false);
        });
        const run = requestNextOutputPass();
        expect(allRequests('plan').map(plan => plan.runId))
            .toEqual(action === 'cancel' ? [run] : [run, run + 1]);
        expect(latest().is_running).toBe(action === 'restart');
        expect(store.get()).toBeNull();
    });

    it('keeps progress cleared when the next output pass fails synchronously', async () => {
        await startGeneration();
        onPost((worker, message) => {
            if (message.type === 'plan' && message.outputSwingWait === 300)
                worker.send({ type: 'error', runId: message.runId, message: 'retry failed' });
        });
        requestNextOutputPass();
        expect(latest().error).toBe('retry failed');
        expect(latest().progress_store.get()).toBeNull();
    });

    it('plans again at the output wait the clock was judged at', async () => {
        await startGeneration();
        const run_id = requestNextOutputPass();
        const retry = allRequests('plan').find(request => request.outputSwingWait === 300);
        expect(retry).toMatchObject({ runId: run_id, outputSwingWait: 300 });
    });

    it('keeps the clocks that could not be made in the order of their tasks, whichever finishes first', async () => {
        await startGeneration();
        const run_id = answerPlan(two_tasks);
        const notMade = (id: string, label: string) => finishTask(run_id, id, null, { notMade: [{ id, label, reason: `no ${id} passes the clock-only check` }] });
        notMade('two', 'Two');
        notMade('one', 'One');
        finishWitness(run_id);
        expect(latest().is_running).toBe(false);
        expect(latest().not_made.map(clock => clock.label)).toEqual(['One', 'Two']);
        // a new run starts without them
        generate();
        expect(latest().not_made).toEqual([]);
    });
    it('keeps the first display alias even when a duplicate worker finishes first', async () => {
        await startGeneration();
        const run_id = answerPlan([task('first', 'First'), task('second', 'Second')]);
        const finish = (task_id: string) => finishTask(run_id, task_id, { signature: 'same-clock', alternatives: [selectionClock(task_id, 1)] });
        finish('second');
        expect(latest().is_running).toBe(true);
        finish('first');
        expect(latest().is_running).toBe(false);
        expect(shownIds()).toEqual(['first']);
    });
    it.each([false, true])('shares completed assessments without hiding an earlier display alias (later first: %s)', async later_first => {
        cores(2);
        await startGeneration();
        const planner = workers[0];
        const later_id = later_first ? 'fractional' : 'second';
        const run_id = answerPlan([task('first', 'First'), task(later_id, 'Later')]);
        const first_request = planner.requests('task').at(-1)!;
        expect(first_request.taskId).toBe(later_first ? later_id : 'first');
        finishTask(run_id, first_request.taskId, { signature: 'same-clock', alternatives: [selectionClock(first_request.taskId, 1)] });
        const next_request = planner.requests('task').at(-1)!;
        if (later_first) expect(next_request.assessedSignatures).not.toContain('same-clock');
        else expect(next_request.assessedSignatures).toContain('same-clock');
        finishTask(run_id, next_request.taskId, { signature: 'same-clock', alternatives: later_first ? [selectionClock('first', 1)] : [] });
        expect(latest().is_running).toBe(false);
        expect(shownIds()).toEqual(['first']);
    });
    it.each(['different build', 'deeper search'])('selects the new recommendation instead of a reused clock id for %s', async kind => {
        await startGeneration();
        const recommended = selectionClock('recommended', 1), other = selectionClock('other', 10);
        planSelection([recommended, other]);
        call(hook => hook.selectAlternative(1));
        expect(latest().selected_alternative_index).toBe(1);
        const next_config = kind === 'different build' ? { ...config, setpoint: { ...config.setpoint, items_per_second: 99 } } : config;
        generate(next_config, kind === 'deeper search');
        // Reverse the list so choosing index 0 blindly would also fail.
        planSelection([other, recommended]);
        expect(latest().is_running).toBe(false);
        expect(latest().recommended_index).toBe(1);
        expect(latest().selected_alternative_index).toBe(latest().recommended_index);
        expect(latest().pick_gone).toBeNull();
    });

    it('selects the final recommendation after inspecting another clock and clicking a stale Select recommended', async () => {
        await startGeneration();
        const run_id = planSelection([selectionClock('early-best', 5), selectionClock('inspected', 10)], true);
        expect(latest().is_running).toBe(true);
        call(hook => hook.selectAlternative(1));
        const before_publication = latest();
        act(() => {
            finishTask(run_id, remaining.id, { signature: 'better', alternatives: [selectionClock('final-best', 1)] });
            before_publication.selectRecommended();
        });
        const finished = latest();
        expect(finished.is_running).toBe(false);
        expect(finished.selected_alternative_index).toBe(finished.recommended_index);
        expect(finished.alternatives[finished.selected_alternative_index].id).toBe('final-best');
        expect(finished.generation_assumptions?.complete).toBe(true);
        expect(finished.pending_alternatives).toEqual([]);
    });

    describe('while only the strategy that runs last is left', () => {
        const last = task('backward-scheduling', 'Backward Scheduling', { runs_last: true });
        const backward = { signature: 'backward', alternatives: [selectionClock('backward', 1)] };
        async function reachLastStep(pick_before = false) {
            await startGeneration();
            const run_id = answerPlan([remaining, last], { signature: 'primary', alternatives: [selectionClock('best', 5), selectionClock('other', 10)] });
            if (pick_before) call(hook => hook.selectAlternative(1));
            finishTask(run_id, remaining.id, null);
            expect(latest()).toMatchObject({ is_running: true, pending_alternatives: ['Backward Scheduling'] });
            return run_id;
        }
        const openClock = () => latest().alternatives[latest().selected_alternative_index].id;

        it('keeps a clock open that is picked then, and moves only the recommendation', async () => {
            const run_id = await reachLastStep();
            call(hook => hook.selectAlternative(1));
            finishTask(run_id, last.id, backward);
            expect(latest().is_running).toBe(false);
            expect(openClock()).toBe('other');
            expect(latest().alternatives[latest().recommended_index!].id).toBe('backward');
        });

        it('opens the new recommendation where the pick was made before', async () => {
            const run_id = await reachLastStep(true);
            finishTask(run_id, last.id, backward);
            expect(openClock()).toBe('backward');
        });

        describe('with a clock whose windows merge', () => {
            const merged = { ...selectionClock('other', 9), blueprintString: 'merged blueprint' };
            const openBlueprint = () => latest().alternatives[latest().selected_alternative_index].blueprintString;
            async function reachLastStepWithMerge() {
                await startGeneration();
                const run_id = answerPlan([remaining, last], { signature: 'primary', alternatives: [selectionClock('best', 5), selectionClock('other', 10)], merged_windows: { 1: merged } });
                finishTask(run_id, remaining.id, null);
                expect(latest().pending_alternatives).toEqual(['Backward Scheduling']);
                call(hook => hook.selectAlternative(1));
                expect(openBlueprint()).toBe('merged blueprint');
                return run_id;
            }

            it('lists the merged windows before that strategy runs, and a pick of them stays the same clock', async () => {
                const run_id = await reachLastStepWithMerge();
                const { occurrence } = latest().alternatives[1] as { occurrence?: string };
                finishTask(run_id, last.id, backward);
                expect(latest()).toMatchObject({ is_running: false, pick_gone: null });
                expect(openBlueprint()).toBe('merged blueprint');
                expect((latest().alternatives[latest().selected_alternative_index] as { occurrence?: string }).occurrence).toBe(occurrence);
            });

            it('keeps the merged windows on Cancel', async () => {
                await reachLastStepWithMerge();
                call(hook => hook.cancel());
                expect(latest().last_stop).toMatchObject({ kept: 'partial' });
                expect(openBlueprint()).toBe('merged blueprint');
            });
        });

        it('keeps every clock on Cancel, with a recommended one', async () => {
            await reachLastStep();
            call(hook => hook.cancel());
            expect(latest()).toMatchObject({ is_running: false, stopped_early: true, last_stop: { kept: 'partial' } });
            expect(shownIds()).toEqual(['best', 'other']);
            expect(latest().recommended_index).toBe(0);
        });
    });

    it('keeps the manual choice through consecutive intermediate publications before another render', async () => {
        await startGeneration();
        const run_id = answerPlan([...two_tasks, task('three', 'Three')],
            { signature: 'primary', alternatives: [selectionClock('initial-best', 5), selectionClock('inspected', 10)] });
        call(hook => hook.selectAlternative(1));
        const running = allRequests('task').filter(request => request.runId === run_id);
        act(() => running.forEach(({ taskId }, index) =>
            finishTask(run_id, taskId, { signature: `arrival-${index}`, alternatives: [selectionClock(`better-${index}`, index + 1)] })));
        const shown = latest();
        expect(shown.is_running).toBe(true);
        expect(shown.alternatives[shown.selected_alternative_index].id).toBe('inspected');
        expect(shown.pending_alternatives).toEqual(['Three']);
        expect(shown.generation_assumptions?.complete).toBe(false);
    });

    it('clears the entire result view and starts the next generation with fresh metadata', async () => {
        await startGeneration('deeper');
        planSelection([selectionClock('partial', 1)], true);
        call(hook => hook.cancel());
        expect(latest()).toMatchObject({ stopped_early: true, searched_deeper: true });
        call(hook => hook.clearResults());
        const cleared = { generation_assumptions: null, alternatives: [], selected_alternative_index: 0,
            pending_alternatives: [], skipped_searches: [], searched_deeper: false, stopped_early: false, pick_gone: null };
        expect(latest()).toMatchObject({ ...cleared, pick_rule: null, generated_for: null });
        generate();
        expect(latest()).toMatchObject(cleared);
        expect(latest().generated_for).not.toBeNull();
        expect(latest().pick_rule).not.toBeNull();
    });

    it('restores the previous manual pick when cancelling with partial results', async () => {
        await startGeneration();
        const clocks = [selectionClock('recommended', 1), selectionClock('other', 10)];
        planSelection(clocks);
        call(hook => hook.selectAlternative(1));
        generate();
        const { planner, runId } = openRun();
        const id = { run: String(runId), task: 'primary', pass: 0, attempt: 1, windows: 'test windows' };
        planner.send({ type: 'find-preview', runId, preview: { type: 'issued', id, copies: 1, items_per_second: 2, ticks: 10 } });
        expect(latest().find_previews).toHaveLength(1);
        planSelection(clocks, true);
        call(hook => hook.cancel());
        expect(latest().selected_alternative_index).toBe(1);
        expect(latest().alternatives[1].id).toBe('other');
        expect(latest().last_stop?.kept).toBe('previous');
        expect(latest().find_previews).toEqual([]);
    });

    it('shows the current preview or the last withdrawal until a confirmed clock is listed', async () => {
        await startGeneration();
        const { planner: worker, runId } = openRun();
        const first = { run: String(runId), task: 'primary', pass: 0, attempt: 1, windows: 'first' };
        const second = { ...first, attempt: 2, windows: 'second' };
        const issuePreview = (id: typeof first) => worker.send({ type: 'find-preview', runId,
            preview: { type: 'issued', id, copies: 1, items_per_second: 2, ticks: 10 } });
        issuePreview(first);
        issuePreview(second);
        expect(latest().find_previews.map(preview => preview.id)).toEqual([second]);
        worker.send({ type: 'find-preview', runId, preview: { type: 'withdrawn', id: second, reason: 'no recovery' } });
        expect(latest().find_previews.map(preview => preview.id)).toEqual([first]);
        worker.send({ type: 'find-preview', runId, preview: { type: 'withdrawn', id: first, reason: 'start failed' } });
        expect(latest().find_previews).toMatchObject([{ id: first, reason: 'start failed' }]);
        confirmFind(worker, runId, 'qualifying');
        answerPlan(two_tasks, { signature: 'qualifying', alternatives: [selectionClock('qualifying', 1)] });
        expect(latest().is_running).toBe(true);
        expect(latest().find_previews).toEqual([]);
    });
});

describe('a pick that is no longer in the list', () => {
    /** The user picks the clock of a task, then an earlier task makes the same clock, which takes its place in the list; `remaining` still runs */
    async function losePickDuringRun() {
        await startGeneration();
        const run_id = answerPlan([...two_tasks, remaining]);
        finishTask(run_id, 'two', { signature: 'same-clock', alternatives: [selectionClock('picked', 5)] });
        call(hook => hook.selectAlternative(0));
        expect(latest().pick_gone).toBeNull();
        finishTask(run_id, 'one', { signature: 'same-clock', alternatives: [selectionClock('replacement', 5)] });
        expect(latest().is_running).toBe(true);
        expect(shownIds()).toEqual(['replacement']);
        return run_id;
    }

    it('is named when the list changes during a run, and after that run has ended', async () => {
        const run_id = await losePickDuringRun();
        expect(latest().pick_gone).toEqual({ label: 'picked' });
        finishTask(run_id, remaining.id, { signature: 'later', alternatives: [selectionClock('later', 1)] });
        expect(latest().is_running).toBe(false);
        expect(latest().pick_gone).toEqual({ label: 'picked' });
        expect(latest().selected_alternative_index).toBe(latest().recommended_index);
    });

    it('is not named when the end of the run lists the merged version of the picked clock', async () => {
        await startGeneration();
        const run_id = answerPlan(two_tasks);
        const merged = { ...selectionClock('picked', 4), blueprintString: 'merged blueprint', windowMergeCost: { deciders: 1, plain_count: 8, export_count: 9,
            groups: [['inserter:1', 'inserter:2']], wake_ups_per_minute: 4, signals_per_minute: 50, inserter_signals_per_minute: 50 } };
        finishTask(run_id, 'one', { signature: 'first', alternatives: [selectionClock('picked', 5)], merged_windows: { 0: merged } });
        call(hook => hook.selectAlternative(0));
        const { occurrence } = latest().alternatives[0] as { occurrence?: string };
        finishTask(run_id, 'two', null);
        expect(latest().is_running).toBe(false);
        expect(shownIds()).toEqual(['picked']);
        expect(latest().alternatives[0].blueprintString).toBe('merged blueprint');
        expect((latest().alternatives[0] as { occurrence?: string }).occurrence).not.toBe(occurrence);
        expect(latest().selected_alternative_index).toBe(0);
        expect(latest().pick_gone).toBeNull();
    });

    it('is not named when the picked clock is tightened', async () => {
        await startGeneration();
        const clock = { ...selectionClock('picked', 10), tightenInput: { id: 'picked', period: 72, wake_ups: 10,
            as_built_holds: true } as NonNullable<ClockAlternativeView['tightenInput']> };
        const run_id = planSelection([clock]);
        const owner = workers.find(worker => worker.requests('tighten-selected').length > 0)!;
        call(hook => hook.selectAlternative(0));
        expect(latest().is_running).toBe(true);
        finishTightening(owner, run_id, { signature: 'tightened', alternatives: [{ ...selectionClock('picked', 4), blueprintString: 'tightened blueprint' }] });
        expect(shownIds()).toEqual(['picked']);
        expect(latest().alternatives[0].blueprintString).toBe('tightened blueprint');
        expect(latest().selected_alternative_index).toBe(0);
        expect(latest().pick_gone).toBeNull();
    });

    it('stays named when a clock picked by nobody is changed later in the run', async () => {
        const run_id = await losePickDuringRun();
        const merged = { ...selectionClock('later', 1), blueprintString: 'merged blueprint' };
        finishTask(run_id, remaining.id, { signature: 'later', alternatives: [selectionClock('later', 2)], merged_windows: { 0: merged } });
        expect(latest().is_running).toBe(false);
        expect(latest().alternatives.map(clock => clock.blueprintString)).toContain('merged blueprint');
        expect(latest().pick_gone).toEqual({ label: 'picked' });
    });

    it('is still named after a stop that keeps the clocks made so far', async () => {
        await losePickDuringRun();
        call(hook => hook.cancel());
        expect(latest().last_stop?.kept).toBe('partial');
        expect(latest().pick_gone).toEqual({ label: 'picked' });
    });

    it.each([
        ['picks a clock', () => call(hook => hook.selectAlternative(0))],
        ['selects the recommended clock', () => call(hook => hook.selectRecommended())],
        ['starts a new run', () => generate()],
        ['clears the results', () => call(hook => hook.clearResults())],
    ])('is not named any more once the user %s', async (_, actOn) => {
        const run_id = await losePickDuringRun();
        finishTask(run_id, remaining.id, null);
        expect(latest().is_running).toBe(false);
        expect(latest().pick_gone).toEqual({ label: 'picked' });
        actOn();
        expect(latest().pick_gone).toBeNull();
    });

    it('is not named for the second pass of a run, which drops the pick on purpose', async () => {
        await startGeneration();
        const primary = { signature: 'primary', alternatives: [
            { ...selectionClock('primary', 10), insights: [], judged_output_wait: 300 },
            { ...selectionClock('other', 20), insights: [], judged_output_wait: 300 },
        ] };
        const run_id = answerPlan([repeated_groups], primary, { context: regionsAtWait(0) });
        call(hook => hook.selectAlternative(1));
        finishTask(run_id, repeated_groups.id, null);
        expect(allRequests('plan').at(-1)?.outputSwingWait).toBe(300);
        const planner = workers.find(worker => worker.requests('plan').some(request => request.outputSwingWait === 300))!;
        answerPlan([], { signature: 'second', alternatives: [{ ...selectionClock('second', 5), insights: [], judged_output_wait: 300 }] },
            { planner, context: regionsAtWait(300) });
        expect(latest().is_running).toBe(false);
        expect(shownIds()).toEqual(['second']);
        expect(latest().pick_gone).toBeNull();
    });

    it.each(['load', 'replace'] as const)('is named when kept results are shown again without it (%s)', async mode => {
        const store = createMemoryResultsStore('host');
        vi.spyOn(storage, 'open').mockResolvedValue(store);
        await startGeneration();
        planSelection([selectionClock('recommended', 1), selectionClock('other', 10)]);
        call(hook => hook.selectAlternative(1));
        const key = latest().generated_for!.key;
        await store.touch(key, 1);
        const pick = store.entries()[0].pick!;
        await store.setPick(key, { ...pick, output: 'another output' });
        call(hook => hook.clearResults());
        expect(await act(() => latest().restoreResultsFor(key, mode))).toBe(true);
        expect(latest().pick_gone).toEqual({ label: 'other' });
        expect(latest().selected_alternative_index).toBe(0);

        await store.setPick(key, pick);
        call(hook => hook.clearResults());
        expect(await act(() => latest().restoreResultsFor(key, mode))).toBe(true);
        expect(latest().pick_gone).toBeNull();
        expect(latest().selected_alternative_index).toBe(1);
    });
});

it.each(['load', 'replace'] as const)('leaves out a kept result with a clock of the removed comparison (%s)', async mode => {
    const store = createMemoryResultsStore('host');
    vi.spyOn(storage, 'open').mockResolvedValue(store);
    await startGeneration();
    planSelection([selectionClock('recommended', 1)]);
    const key = latest().generated_for!.key;
    await store.touch(key, 1);
    const kept = (await store.get(key))!;
    vi.spyOn(store, 'get').mockResolvedValueOnce({ ...kept, alternatives: [...kept.alternatives, selectionClock('kepler_chest_v1', 2)] });
    call(hook => hook.clearResults());
    expect(await act(() => latest().restoreResultsFor(key, mode))).toBe(false);
    expect(shownIds()).toEqual([]);
    expect(latest().error).toBeNull();
    expect(await act(() => latest().restoreResultsFor(key, mode))).toBe(true);
    expect(shownIds()).toEqual(['recommended']);
});

describe('tasks alongside the primary alternative', () => {
    it('offers a checked one-swing clock early on one worker and keeps the remaining verification and final ranking', async () => {
        cores(2);
        await initialize();
        expect(workers).toHaveLength(1);
        generate();
        const worker = workers[0];
        const run_id = answerPlan([task('fractional', 'Fractional'), task('swings-2', 'Two swings'), task('swings-1', 'One swing')]);
        expect(worker.requests('task').at(-1)?.taskId).toBe('swings-1');
        expect(latest().alternatives).toEqual([]);

        finishTask(run_id, 'swings-1', { signature: 'one', alternatives: [selectionClock('swings-1', 10)] });
        expect(shownIds()).toEqual(['swings-1']);
        expect(latest().is_running).toBe(true);
        expect(latest().generation_assumptions?.complete).toBe(false);
        expect(latest().pending_alternatives).toEqual(['Euclidean Swings', '2 output swings in a row']);
        expect(worker.requests('task').at(-1)?.taskId).toBe('fractional');

        finishTask(run_id, 'fractional', { signature: 'fractional', alternatives: [selectionClock('fractional', 1)] });
        finishTask(run_id, 'swings-2', { signature: 'two', alternatives: [selectionClock('swings-2', 5)] });
        const complete = latest();
        expect(complete.is_running).toBe(false);
        expect(complete.pending_alternatives).toEqual([]);
        expect(complete.alternatives.map(a => a.id)).toEqual(['fractional', 'swings-2', 'swings-1']);
        expect(complete.alternatives[complete.selected_alternative_index].id).toBe('fractional');
        expect(complete.generation_assumptions?.complete).toBe(true);
    });

    it('tells the tasks of no clock the primary assesses where the primary clock was refused', async () => {
        await startGeneration();
        const { planner, runId } = openRun();
        // a primary clock whose planning run moved nothing is not listed: the planner sends no signature for it
        sendPlanned(planner, runId, [task('one', 'One')], null);
        const request = allRequests('task').find(m => m.runId === runId);
        expect(request?.taskId).toBe('one');
        expect(request!.assessedSignatures).toEqual([]);
    });

    it.each(['task', 'primary'] as const)('reports both kinds of work and finishes after both, the %s first', async first => {
        await startGeneration();
        const { planner, runId } = openRun();
        sendPlanned(planner, runId, [task('one', 'One')], 'primary-clock');
        // the planning worker is still busy: the task goes to another one, told which clock the primary assesses
        expect(planner.requests('task')).toHaveLength(0);
        const request = allRequests('task').find(m => m.runId === runId)!;
        expect(request.assessedSignatures).toEqual(['primary-clock']);
        expect(latest().progress_store.get()?.step).toBe('First clock, One');
        const finishOne = () => finishTask(runId, 'one', null);
        const finishPrimary = () => planner.send({ type: 'primary-completed', runId,
            primary: { signature: 'primary-clock', alternatives: [selectionClock('primary', 1)] } });
        const [finishFirst, finishLast] = first === 'task' ? [finishOne, finishPrimary] : [finishPrimary, finishOne];
        finishFirst();
        expect(latest().is_running).toBe(true);
        expect(latest().progress_store.get()?.step).toBe(first === 'task' ? 'First clock' : 'One');
        finishLast();
        expect(latest().is_running).toBe(false);
        expect(shownIds()).toEqual(['primary']);
    });

    const unstable = (id: string) => {
        const clock = selectionClock(id, 1);
        return { ...clock, qualification: { qualifies: false, labels: [] }, verdict: 'unstable', ranking: { ...clock.ranking, meets_target_rate: false } } as ClockAlternativeView;
    };
    const uncounted = (id: string) => {
        const clock = selectionClock(id, 1);
        return { ...clock, ranking: { ...clock.ranking, wake_ups_per_minute: null }, assessment: { ...clock.assessment, wake_ups_per_minute: null } } as ClockAlternativeView;
    };
    /** The clock, failing only one-copy recovery */
    const unrecovered = (clock: ClockAlternativeView): ClockAlternativeView =>
        ({ ...clock, qualification: { qualifies: false, failed_clause: 'one_copy_recovery', labels: [] } });
    /** An output swing pass at wait 600, where the counted stable clock is judged at wait 900 and an uncounted one at 300 */
    const pass_at_600 = { limit: { through_count: 4, wait: 600, swing_ticks: 1200, placement: 'after' }, wait: 600 };
    const countedTooLate = () => [
        { ...selectionClock('one', 1), judged_output_wait: 900, insights: [] },
        { ...uncounted('one-long'), judged_output_wait: 300, insights: [] },
    ] as unknown as ClockAlternativeView[];
    const fallback = task('planned-moving-belt', 'Batched swings, moving belt', { only_when_needed: true, fallback: true });
    const wake_less = task('swings-99', 'Takt Batches: 99 output swings in a row', { only_when_needed: true, fallback: true, wake_less_fallback: true });
    const first_batch = task('one', 'One');
    const deferred_one = task('swings-100', 'Takt Batches: 100 output swings in a row', { only_when_needed: true, deferred_lower_swings: true });
    const deferred_two = task('swings-96', 'Takt Batches: 96 output swings in a row', { only_when_needed: true, deferred_lower_swings: true });
    const search = task('uneven-output', 'Moved Output Swing', { only_when_needed: true });

    // Drive the hook's real dispatch loop. Read requests in post order across all workers.
    function startTasks(tasks: ClockAlternativeTask[], context = {} as ClockAlternativeContext) {
        generate();
        const run_id = answerPlan(tasks, null, { context });
        const requests = () => taskRequests(run_id);
        const requested = () => requests().map(m => m.taskId);
        const finish = (task_id: string, clocks: ClockAlternativeView[] | null) =>
            finishTask(run_id, task_id, clocks && { signature: task_id, alternatives: clocks });
        return { run_id, requests, requested, finish };
    }

    describe('a fallback, a clock for another belt than the config\'s', () => {
        /** A search on every build, then one only when needed, then the fallback */
        const searches = [task('one', 'One'), task('derived', 'Observed windows', { only_when_needed: true }), fallback];
        beforeEach(() => initialize());

        it('runs after the searches, while no clock made before it can be selected as stable', async () => {
            const { requested, finish } = startTasks(searches);
            expect(requested()).not.toContain('derived');
            finish('one', [unstable('one')]);
            expect(requested()).toContain('derived');
            expect(requested()).not.toContain('planned-moving-belt');
            finish('derived', null);
            expect(requested()).toContain('planned-moving-belt');
            finish('planned-moving-belt', [selectionClock('planned-moving-belt', 1)]);
            const done = latest();
            expect(done.is_running).toBe(false);
            expect(done.skipped_searches).toEqual([]);
            expect(done.alternatives[done.selected_alternative_index].id).toBe('planned-moving-belt');
        });

        it('is left out with the searches, and not listed among them, when a clock made before it is stable', async () => {
            const { requested, finish } = startTasks(searches);
            // of no wake-ups: no search can improve on it (a stable clock with wake-ups on a short window cycle is searched past)
            finish('one', [selectionClock('one', 0)]);
            const done = latest();
            expect(requested()).not.toContain('derived');
            expect(requested()).not.toContain('planned-moving-belt');
            expect(done.is_running).toBe(false);
            expect(done.pending_alternatives).toEqual([]);
            expect(done.skipped_searches).toEqual(['Time-Study Windows']);
        });

        it('waits for the searches the config runs on every build, and is left out when one of them is stable', async () => {
            const { requested, finish } = startTasks([task('derived', 'Observed windows'), fallback]);
            expect(requested()).toEqual(['derived']);
            finish('derived', [selectionClock('derived', 1)]);
            expect(requested()).toEqual(['derived']);
            expect(latest().is_running).toBe(false);
            expect(latest().skipped_searches).toEqual([]);
        });
    });

    describe('a swing count whose wake-ups the long run cannot count', () => {
        beforeEach(() => initialize());

        it('runs after the other fallbacks, while no stable clock with counted wake-ups is on offer', async () => {
            const { requested, finish } = startTasks([task('one', 'One'), fallback, wake_less]);
            finish('one', [unstable('one')]);
            expect(requested()).toContain('planned-moving-belt');
            expect(requested()).not.toContain('swings-99');
            finish('planned-moving-belt', null);
            expect(requested()).toContain('swings-99');
            finish('swings-99', [selectionClock('swings-99', 1)]);
            expect(latest().skipped_searches).toEqual([]);
        });

        it('runs where the only stable clock counts no wake-ups, and is left out, not listed as skipped, where one counts them', async () => {
            const first = startTasks([task('one', 'One'), wake_less]);
            first.finish('one', [uncounted('one')]);
            expect(first.requested()).toContain('swings-99');
            first.finish('swings-99', [uncounted('swings-99')]);
            const second = startTasks([task('one', 'One'), wake_less]);
            second.finish('one', [selectionClock('one', 1)]);
            expect(second.requested()).toEqual(['one']);
            const done = latest();
            expect(done.skipped_searches).toEqual([]);
            expect(done.pending_alternatives).toEqual([]);
            expect(shownIds()).not.toContain('swings-99');
        });

        it('runs in an output swing pass where the clock with counted wake-ups does not qualify at its wait', async () => {
            const { requested, finish } = startTasks([task('one', 'One'), wake_less], { output_swing_pass: pass_at_600 } as unknown as ClockAlternativeContext);
            finish('one', countedTooLate());
            expect(requested()).toContain('swings-99');
        });
    });

    describe('deferred lower output swing counts', () => {
        const full_tasks = [first_batch, deferred_one, deferred_two, search, fallback, wake_less, per_branch];

        const start = (tasks: ClockAlternativeTask[] = full_tasks, context = { window_cycle_ticks: 1200 } as ClockAlternativeContext) =>
            startTasks(tasks, context);

        it('serializes Find in predicted order and keeps the original slot index', async () => {
            cores(4);
            await initialize(true);
            const { requested, finish } = start(two_tasks, { window_cycle_ticks: 1200, initial_task_ids: ['two', 'one'] } as ClockAlternativeContext);
            expect(requested()).toEqual(['two']);
            finish('two', [selectionClock('two', 10)]);
            expect(requested()).toEqual(['two']);
            expect(latest().find_note?.slot).toEqual({ id: 'two', index: 2 });
            expect(latest().deferred_find).toEqual(['one', 'takt-witness']);
        });

        it('uses the signatures of earlier arrivals even when their display index is higher', async () => {
            await initialize(true);
            const { finish, requests } = start(two_tasks, { window_cycle_ticks: 1200, initial_task_ids: ['two', 'one'] } as ClockAlternativeContext);
            finish('two', [unrecovered(selectionClock('two', 1))]);
            expect(requests().find(request => request.taskId === 'one')?.assessedSignatures).toContain('two');
        });

        it('records a smaller Time Study arrival separately from the parent request', async () => {
            await initialize(true);
            const { run_id, requests } = start([task('derived', 'Time Study'), first_batch], { initial_task_ids: ['derived', 'one'] } as ClockAlternativeContext);
            finishTask(run_id, 'derived', null, { smallerTimeStudy: { run: { signature: 'child', alternatives: [selectionClock('child', 1)] } } });
            expect(latest().find_note?.slot).toEqual({ id: 'time_study_smaller', index: 3 });
            expect(requests()[0]).toMatchObject({ taskId: 'derived', finding: true, findContext: { index: 1 } });
        });

        it('uses the actual composition slot if no smaller Time Study ran', async () => {
            await initialize(true);
            const { finish } = start([first_batch, per_branch]);
            finish('one', [unrecovered(selectionClock('first', 1))]);
            finish('per-branch', [selectionClock('composed', 2)]);
            expect(latest().find_note?.slot).toEqual({ id: 'per-branch', index: 2 });
        });

        it('excludes inapplicable composition and region tasks from Find', async () => {
            await initialize(true);
            const { finish, run_id } = start([first_batch, per_branch, task('region-layer', 'Region', { region_layer: true })]);
            finish('one', null);
            if (witnessWorker(run_id)) finishWitness(run_id);
            expect(latest().deferred_find).toEqual([]);
        });

        it('stops at the qualifying clock past one that does not recover', async () => {
            cores(4);
            await initialize(true);
            const { run_id, finish, requests } = start(two_tasks, { initial_task_ids: ['two', 'one'] } as ClockAlternativeContext);
            finish('two', [unrecovered(selectionClock('two', 1))]);
            expect(requests().find(r => r.taskId === 'one')?.assessedSignatures).toEqual(['primary', 'two']);
            finish('one', [selectionClock('one', 4)]);
            expect(latest().find_note).toMatchObject({ slot: { id: 'one', index: 1 }, clock: 'one' });
            expect(latest().is_running).toBe(false);
            expect(run_id).toBeDefined();
        });

        it('keeps a counts-only Improve offer after an unsuccessful Find', async () => {
            await initialize(true);
            generate({ ...config, overrides: { ...config.overrides, derive_clock_windows: true } });
            const run_id = answerPlan([first_batch, deferred_one], null);
            const requested = () => taskRequests(run_id).map(m => m.taskId);
            const clock = selectionClock('one', 1);
            clock.assessment.holds = false;
            finishTask(run_id, 'one', { signature: 'one', alternatives: [unrecovered(clock)] });
            expect(requested()).toEqual(['one']);
            expect(latest().skipped_searches).toEqual([]);
            expect(latest().deferred_find).toEqual(['swings-100']);
            expect(latest().recommendation).toBeNull();
        });

        it.each([5, 0])('skips deferred counts when a counted stable clock is on offer (%i wake-ups/min) without listing them as skipped or pending', async (wake_ups) => {
            cores(4);
            await initialize();
            const totals: (number | null)[] = [];
            const stop = latest().progress_store.subscribe(() => {
                const current = latest().progress_store.get();
                if (current !== null) totals.push(current.total);
            });
            const { requested, finish } = start();
            expect(latest().pending_alternatives).not.toContain(pendingClockName(deferred_one));
            expect(latest().pending_alternatives).not.toContain(pendingClockName(deferred_two));
            expect(latest().progress_store.get()?.total).toBe(3);

            finish('one', [selectionClock('one', wake_ups)]);
            expect(requested()).toEqual(['one', 'per-branch']);
            expect(latest().pending_alternatives).not.toContain(pendingClockName(deferred_one));
            expect(latest().pending_alternatives).not.toContain(pendingClockName(deferred_two));
            expect(latest().progress_store.get()?.total).toBe(3);

            finish('per-branch', null);
            stop();
            const done = latest();
            expect(done.is_running).toBe(false);
            expect(done.skipped_searches).toEqual([pendingClockName(search)]);
            expect(done.pending_alternatives).toEqual([]);
            expect(totals.filter(total => total !== null)).toEqual(expect.arrayContaining([3]));
            expect(totals.every(total => total === null || total === 3)).toBe(true);
        });

        it('lets an improving search run via searchesToRun after skipping deferred counts', async () => {
            cores(4);
            await initialize();
            const improving_search = task('derived', 'Time-Study Windows', { only_when_needed: true });
            const { requests, requested, finish } = start(
                [first_batch, deferred_one, deferred_two, improving_search, fallback, wake_less, per_branch],
                { window_cycle_ticks: 120 } as ClockAlternativeContext,
            );
            finish('one', [selectionClock('one', 5)]);
            expect(requested()).toEqual(['one', 'derived']);
            expect(requests().find(it => it.taskId === 'derived')?.confirmationCut?.incumbent.id).toBe('one');
            finish('derived', [selectionClock('derived', 3)]);
            expect(requested()).toEqual(['one', 'derived', 'per-branch']);
            finish('per-branch', null);
            expect(latest().is_running).toBe(false);
            expect(latest().skipped_searches).toEqual([]);
        });

        it.each(['unstable', 'uncounted'] as const)('runs deferred counts before searches and later stages without a confirmation cut when the first batch is %s', async (kind) => {
            cores(4);
            await initialize();
            const { requests, requested, finish } = start();
            expect(latest().progress_store.get()?.total).toBe(3);

            const makeReply = (id: string) => kind === 'unstable' ? unstable(id) : uncounted(id);
            finish('one', [makeReply('one')]);

            expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id]);
            for (const id of [deferred_one.id, deferred_two.id]) {
                expect(requests().find(it => it.taskId === id)?.confirmationCut).toBeUndefined();
            }
            expect(latest().pending_alternatives).toContain(pendingClockName(deferred_one));
            expect(latest().pending_alternatives).toContain(pendingClockName(deferred_two));
            expect(latest().progress_store.get()?.total).toBe(5);

            finish(deferred_one.id, [makeReply(deferred_one.id)]);
            expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id]);
            finish(deferred_two.id, [makeReply(deferred_two.id)]);

            if (kind === 'unstable') {
                expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id, search.id]);
                finish(search.id, [unstable(search.id)]);
                expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id, search.id, fallback.id]);
                finish(fallback.id, null);
                expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id, search.id, fallback.id, wake_less.id]);
                finish(wake_less.id, [selectionClock(wake_less.id, 2)]);
                expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id, search.id, fallback.id, wake_less.id, per_branch.id]);
            } else {
                expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id, wake_less.id]);
                finish(wake_less.id, [selectionClock(wake_less.id, 2)]);
                expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id, wake_less.id, per_branch.id]);
            }
            finish(per_branch.id, null);
            expect(latest().is_running).toBe(false);
        });

        it('runs deferred counts in an output swing pass where the counted stable clock fails qualifiesAtOutputWait', async () => {
            cores(4);
            await initialize();
            const { requests, requested, finish } = start(full_tasks, { window_cycle_ticks: 1200, output_swing_pass: pass_at_600 } as unknown as ClockAlternativeContext);
            finish('one', countedTooLate());
            expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id]);
            expect(requests().filter(it => it.taskId === deferred_one.id || it.taskId === deferred_two.id).every(it => it.confirmationCut === undefined)).toBe(true);
        });
    });

    describe('the stable clock a search is cut against', () => {
        const tasks = [task('one', 'One'), task('derived', 'Observed windows', { only_when_needed: true }),
            task('shifted-swings', 'Shifted swings', { only_when_needed: true }), fallback, per_branch,
            task('region-layer', 'One group\'s clock', { region_layer: true })];
        const search_ids = ['derived', 'shifted-swings'];
        /** On this many cores, the hook starts these tasks */
        const start = async (count: number) => {
            cores(count);
            await initialize();
            return startTasks(tasks, { regions: {} } as ClockAlternativeContext);
        };

        // 2 cores run the searches one after another, 4 side by side
        it.each([2, 4] as const)(
            'is the stable clock on offer when the searches start, sent to each search whatever order they finish in, and to no other task (%i cores)',
            async (count) => {
                const { requests, finish } = await start(count);
                expect(requests().map(it => it.taskId)).toEqual(['one']);
                finish('one', [selectionClock('one', 10)]);
                // each search that finishes lists a stable clock with fewer wake-ups than the one on offer when they started; the
                // last one sent finishes first (side by side, the later search finishes before the earlier one)
                const finished: string[] = [];
                for (let at = 0; at < search_ids.length; at++) {
                    const pending = requests().map(it => it.taskId).filter(id => search_ids.includes(id) && !finished.includes(id));
                    const id = pending[pending.length - 1];
                    finish(id, [selectionClock(id, 5 - at)]);
                    finished.push(id);
                }
                // Then the per-branch clock decides whether there is still a reason to run the region step.
                finish('per-branch', [selectionClock('per-branch', 2)]);
                const sent = requests();
                expect(sent.filter(it => search_ids.includes(it.taskId)).map(it => it.taskId).sort()).toEqual([...search_ids].sort());
                for (const request of sent) {
                    if (search_ids.includes(request.taskId)) {
                        expect(request.confirmationCut?.incumbent).toEqual({ id: 'one', label: 'one', wake_ups_per_minute: 10 });
                        expect(request.confirmationCut?.stableSignatures).toContain('one');
                    } else {
                        expect(request.confirmationCut).toBeUndefined();
                    }
                    expect(request.reportCuts).toBeUndefined();
                }
                expect(sent.map(it => it.taskId)).toContain('per-branch');
                expect(sent.map(it => it.taskId)).not.toContain('region-layer');
                expect(latest().skipped_searches).toContain("One group's clock on every repeated group");
                expect(sent.map(it => it.taskId)).not.toContain('planned-moving-belt');
                expect(latest().is_running).toBe(false);
            });

        it('is sent to no search, nor to the fallback after them, where no clock is stable when the searches start', async () => {
            const { requests, finish } = await start(2);
            finish('one', [unstable('one')]);
            for (let at = 0; at < search_ids.length; at++) {
                const next = requests().at(-1)!.taskId;
                expect(search_ids).toContain(next);
                finish(next, [unstable(next)]);
            }
            expect(requests().map(it => it.taskId)).toContain('planned-moving-belt');
            expect(requests().every(it => it.confirmationCut === undefined)).toBe(true);
        });

        it('sends the assessed signatures whose runs list only stable clocks', async () => {
            const { requests, finish } = await start(2);
            finish('one', [selectionClock('one', 10)]);
            const first = requests().at(-1)!;
            expect(first.confirmationCut?.stableSignatures).toEqual(['one']);
            finish(first.taskId, [unstable(first.taskId)]);
            const second = requests().at(-1)!;
            expect(search_ids).toContain(second.taskId);
            expect(second.assessedSignatures).toEqual(expect.arrayContaining(['one']));
            // the first search lists a clock that is not stable: it is assessed (where it comes before), never sent as stable
            expect(second.confirmationCut?.stableSignatures).toEqual(['one']);
        });
    });

    describe('the per-branch clock', () => {
        const part = (alternative_id: string) => ({ name: alternative_id, alternative_id, verdict: 'stable' as const, window_cycle_ticks: 10,
            windows: { 'inserter:1': [{ start: 0, end: alternative_id.length }] }, counted: true });
        /** Record each progress the hook publishes from now, until stopped */
        const followProgress = () => {
            const store = latest().progress_store;
            const values: ReturnType<typeof store.get>[] = [];
            const stop = store.subscribe(() => values.push(store.get()));
            return { values, stop };
        };
        type Progress = ReturnType<typeof followProgress>['values'][number];
        const stages = (values: Progress[]) => values.map(progress => progress && ({
            step: progress.step, completed: progress.completed, total: progress.total,
        }));

        it('uses refused parts in task order without listing or assessing either refused task', async () => {
            await startGeneration();
            const run_id = answerPlan(two_tasks.concat(per_branch), {
                signature: 'primary', alternatives: [selectionClock('primary', 3)], parts: [part('primary')],
            });
            const way = (name: string, start: number) => ({ name, window_cycle_ticks: 5, counted: false,
                windows: { 'inserter:1': [{ start, end: start + 1 }] } });
            const first = way('staged', 1), second = way('compact', 3);
            const refusal = { id: 'two', label: 'Two', reason: 'Original planning refusal' };
            finishTask(run_id, 'two', null, { compositionParts: [second], notMade: [refusal] });
            finishTask(run_id, 'one', null, { compositionParts: [first] });
            const request = allRequests('task').find(m => m.taskId === 'per-branch');
            expect(request?.coordinatedSources?.parts).toMatchObject([part('primary'), first, second]);
            expect(request?.assessedSignatures).toEqual(['primary']);
            finishTask(run_id, 'per-branch', null);
            expect(shownIds()).toEqual(['primary']);
            expect(latest().not_made).toContainEqual(refusal);
        });

        it('runs last, after the searches, with the parts of every run and the clock they recommend, and is not a skipped search', async () => {
            await startGeneration();
            const run_id = answerPlan([task('one', 'One'), task('derived', 'Observed windows', { only_when_needed: true }), per_branch]);
            const requests = () => taskRequests(run_id);
            expect(requests().map(m => m.taskId)).toEqual(['one']);
            finishTask(run_id, 'one', { signature: 'one', alternatives: [selectionClock('one', 3)], parts: [part('one')] });
            expect(requests().map(m => m.taskId)).not.toContain('per-branch');
            // the search that waits runs or is left out first; only then the per-branch clock
            if (requests().some(m => m.taskId === 'derived')) {
                expect(requests().map(m => m.taskId)).not.toContain('per-branch');
                finishTask(run_id, 'derived', null);
            }
            const sent = requests().find(m => m.taskId === 'per-branch');
            expect(sent?.coordinatedSources).toEqual({ recommended_id: 'one', parts: [part('one')] });
            expect(sent?.assessedSignatures).toContain('one');
            finishTask(run_id, 'per-branch', { signature: 'per-branch', alternatives: [selectionClock('per-branch', 1)] });
            const done = latest();
            expect(done.is_running).toBe(false);
            expect(done.skipped_searches).not.toContain('Coordinated Sources');
            expect(done.alternatives.map(it => it.id)).toEqual(['one', 'per-branch']);
            expect(done.alternatives[done.selected_alternative_index].id).toBe('per-branch');
        });

        it('is composed on the window cycles of the best-ranked clocks too, the recommended one first', async () => {
            await startGeneration();
            const run_id = answerPlan([task('one', 'One'), task('two', 'Two'), per_branch]);
            const requests = () => taskRequests(run_id);
            const on = (id: string, ticks: number) => ({ ...part(id), window_cycle_ticks: ticks });
            finishTask(run_id, 'two', { signature: 'two', alternatives: [selectionClock('two', 5)], parts: [on('two', 5)] });
            finishTask(run_id, 'one', { signature: 'one', alternatives: [selectionClock('one', 3)], parts: [on('one', 10)] });
            const sent = requests().find(m => m.taskId === 'per-branch');
            expect(sent?.coordinatedSources).toEqual({ recommended_id: 'one', window_cycle_ids: ['one', 'two'], parts: [on('one', 10), on('two', 5)] });
        });

        it('runs the region step in deeper mode, from the clock every run before it recommends', async () => {
            await startGeneration('deeper');
            const regions = { orbits: [{ kind: 'orbit' as const, orbit: { group: 'machine:4', anchor: ['machine:4'], regions: [], maps: [{}, {}] } }],
                copies_conversion: 'not-repeated' as const };
            const run_id = answerPlan([task('one', 'One'), per_branch, task('region-layer', 'One group\'s clock on every repeated group', { region_layer: true })],
                null, { context: { regions } as unknown as ClockAlternativeContext });
            const requests = () => taskRequests(run_id);
            finishTask(run_id, 'one', { signature: 'one', alternatives: [{ ...selectionClock('one', 3), simulationDurationTicks: 10, clockWindows: { 'inserter:1': [] } }],
                parts: [part('one')] });
            expect(requests().map(m => m.taskId)).toEqual(['one', 'per-branch']);
            finishTask(run_id, 'per-branch', { signature: 'per-branch', alternatives: [{ ...selectionClock('per-branch', 2), simulationDurationTicks: 20, clockWindows: {} }] });
            const sent = requests().find(m => m.taskId === 'region-layer');
            expect(sent?.regionLayer).toEqual({ regions, recommended: { id: 'per-branch', wake_ups: 2, window_cycle_ticks: 20, windows: {} } });
            expect(sent?.assessedSignatures).toEqual(expect.arrayContaining(['one', 'per-branch']));
            finishTask(run_id, 'region-layer', { signature: 'region-layer', alternatives: [selectionClock('per-branch_region', 1)] });
            const done = latest();
            expect(done.is_running).toBe(false);
            expect(done.skipped_searches).toEqual([]);
            expect(done.alternatives.map(it => it.id)).toEqual(['one', 'per-branch', 'per-branch_region']);
            expect(done.alternatives[done.selected_alternative_index].id).toBe('per-branch_region');
        });

        it('runs the copies step although a stable clock is on offer, from the clock the runs before it recommend', async () => {
            await startGeneration();
            const regions = { orbits: null, copies_conversion: 'not-repeated' as const, equal_copies: 9 };
            const run_id = answerPlan([task('one', 'One'), task('copies-layer', 'One copy\'s clock on every copy', { copies_layer: true })],
                null, { context: { regions } as unknown as ClockAlternativeContext });
            finishTask(run_id, 'one', { signature: 'one', alternatives: [{ ...selectionClock('one', 3), simulationDurationTicks: 10, clockWindows: { 'inserter:1': [] } }] });
            expect(taskRequests(run_id).find(m => m.taskId === 'copies-layer')?.copiesLayer)
                .toEqual({ regions, recommended: { id: 'one', wake_ups: 3, window_cycle_ticks: 10, windows: { 'inserter:1': [] } } });
            finishTask(run_id, 'copies-layer', { signature: 'copies-layer', alternatives: [selectionClock('one_copies', 1)] });
            const done = latest();
            expect(done.is_running).toBe(false);
            expect(done.alternatives[done.selected_alternative_index].id).toBe('one_copies');
        });

        it('offers a deferred region step and resumes with the independent slots already made', async () => {
            cores(2);
            await startGeneration();
            const label = "One group's clock on every repeated group";
            const region = task('region-layer', label, { region_layer: true });
            const signature = (clock: string, deeper = false) => JSON.stringify({ clock, config: {
                overrides: { lcm: 2, ...(deeper && { search_for_fewer_wake_ups: true }) },
            } });
            const primary = { signature: signature('primary'), alternatives: [selectionClock('primary', 10)] };
            const run_id = answerPlan([remaining, region], primary, { context: with_regions });
            expect(workers[0].requests('task').at(-1)?.findPreviewPass).toBe(0);
            confirmFind(workers[0], run_id, 'fast');
            finishTask(run_id, remaining.id, { signature: signature('fast'), alternatives: [selectionClock('fast', 5)] });
            expect(latest().is_running).toBe(false);
            expect(latest().skipped_searches).toEqual([label]);
            generate(config, true);
            const requests = workers[0].requests('task');
            expect(workers[0].requests('plan')).toHaveLength(1);
            expect(requests.map(request => request.taskId)).toEqual([remaining.id, region.id]);
            const resumed = requests.at(-1)!;
            expect(resumed.runId).not.toBe(run_id);
            expect(resumed.findPreviewPass).toBeUndefined();
            expect(resumed.assessedSignatures).toEqual([signature('primary', true), signature('fast', true)]);
            expect(latest().alternatives.every(clock => clock.assumptions.overrides?.search_for_fewer_wake_ups === true)).toBe(true);
            finishTask(run_id, remaining.id, null);
            finishTask(resumed.runId, region.id, { signature: 'region', alternatives: [selectionClock('clock_region', 2)] });
            expect(latest().is_running).toBe(false);
            expect(shownIds()).toEqual(['primary', 'fast', 'clock_region']);
        });

        describe('and the strategy that runs last', () => {
            const last = task('backward-scheduling', 'Backward Scheduling', { runs_last: true });
            const signature = (clock: string, deeper = false) => JSON.stringify({ clock, config: { overrides: { lcm: 2, ...(deeper && { search_for_fewer_wake_ups: true }) } } });
            /** A default run, then Search deeper, whose search makes another clock. Gives the tasks that a worker got for it */
            async function deeper(last_run: ClockAlternativeRunView | null, found: string) {
                await startGeneration();
                const primary = { signature: signature('primary'), alternatives: [selectionClock('primary', 10)] };
                const run_id = answerPlan([search, last], primary);
                const reason = last_run === null ? { notMade: [{ id: last.id, label: last.label, reason: 'No clock.' }] } : {};
                finishTask(run_id, last.id, last_run, reason);
                expect(latest().is_running).toBe(false);
                generate(config, true);
                const { runId } = allRequests('task').at(-1)!;
                expect(runId).not.toBe(run_id);
                finishTask(runId, search.id, { signature: signature(found, true), alternatives: [selectionClock('found', 7)] });
                return allRequests('task').filter(request => request.runId === runId).map(request => request.taskId);
            }

            it('takes its clocks from the first run where the search found another clock', async () => {
                expect(await deeper({ signature: signature('backward'), alternatives: [selectionClock('backward', 1)] }, 'found')).toEqual([search.id]);
                expect(latest().is_running).toBe(false);
                expect(shownIds()).toEqual(['primary', 'found', 'backward']);
            });

            it('takes its reason from the first run where it made no clock', async () => {
                expect(await deeper(null, 'found')).toEqual([search.id]);
                expect(latest().not_made).toMatchObject([{ id: last.id, reason: 'No clock.' }]);
            });

            it('runs again where the search made one of its clocks, or no longer has a clock that it left out', async () => {
                expect(await deeper({ signature: signature('backward'), alternatives: [selectionClock('backward', 1)] }, 'backward')).toEqual([search.id, last.id]);
            });
        });

        it('keeps a confirmation when Search deeper reuses an earlier slot with the same signature', async () => {
            cores(2);
            await startGeneration();
            const earlier = task('swings-4', 'Four swings');
            const confirms_first = task('swings-1', 'One swing');
            const signature = 'shared-clock';
            const worker = workers[0];
            const default_id = answerPlan([earlier, confirms_first, repeated_groups], null, { context: with_regions });
            expect(worker.requests('task').map(request => request.taskId)).toEqual([confirms_first.id]);
            const one_swing = selectionClock('one-swing', 5);
            confirmFind(worker, default_id, one_swing.id);
            finishTask(default_id, confirms_first.id, { signature, alternatives: [one_swing] });
            expect(worker.requests('task').at(-1)).toMatchObject({ taskId: earlier.id });
            expect(worker.requests('task').at(-1)?.findPreviewPass).toBeUndefined();
            const four_swings = selectionClock('four-swings', 5);
            finishTask(default_id, earlier.id, { signature, alternatives: [four_swings] });
            expect(latest().is_running).toBe(false);
            expect(latest().skipped_searches).toEqual(["One group's clock on every repeated group"]);

            generate(config, true);
            const resumed = worker.requests('task').find(request => request.runId !== default_id)!;
            expect(resumed).toMatchObject({ taskId: confirms_first.id, assessedSignatures: ['primary', signature] });
            expect(shownIds()).toEqual([four_swings.id]);
            // With its signature already assessed, the worker merges this task away without confirming again.
            finishTask(resumed.runId, confirms_first.id, { signature, alternatives: [] });
            const lifted = worker.requests('task').at(-1)!;
            expect(lifted).toMatchObject({ runId: resumed.runId, taskId: repeated_groups.id });
            expect(lifted.findPreviewPass).toBeUndefined();
            finishTask(resumed.runId, repeated_groups.id, null);
            expect(latest().is_running).toBe(false);
        });

        it('matches fresh deeper results after out-of-order replies', async () => {
            cores(4);
            await initialize();
            const [first, second] = two_tasks;
            const tasks = [...two_tasks, repeated_groups];
            const run = (clock: ClockAlternativeView, deeper = false) => ({ signature: clock.id, alternatives: [deeper ? asDeeper(clock) : clock] });
            const primary = failing('primary', 10);
            const later = failing('later', 10);
            const earlier = selectionClock('earlier', 5);
            const lifted = { ...selectionClock('earlier_region', 2), blueprintString: 'region-blueprint' };
            const view = () => {
                expect(latest().is_running).toBe(false);
                const { alternatives, blueprint_string, selected_alternative_index, recommended_index,
                    skipped_searches, not_made, generation_assumptions, searched_deeper } = latest();
                return { alternatives: comparable(alternatives), blueprintString: blueprint_string, selectedAlternativeIndex: selected_alternative_index, recommendedIndex: recommended_index,
                    skippedSearches: skipped_searches, notMade: not_made, generationAssumptions: generation_assumptions, searchedDeeper: searched_deeper };
            };

            generate();
            const { planner, runId: default_id } = openRun();
            sendPlanned(planner, default_id, tasks, primary.id, with_regions);
            expect(workers.filter(worker => worker.requests('task').some(request => request.runId === default_id))).toHaveLength(2);
            expect(allRequests('task').filter(request => request.runId === default_id).map(request => request.assessedSignatures))
                .toEqual([[primary.id], [primary.id]]);
            finishTask(default_id, second.id, run(later));
            planner.send({ type: 'primary-completed', runId: default_id, primary: run(primary) });
            finishTask(default_id, first.id, run(earlier));
            expect(view().skippedSearches).toEqual(["One group's clock on every repeated group"]);

            generate(config, true);
            const resumed_request = allRequests('task').find(request => request.runId !== default_id)!;
            const resumed_id = resumed_request.runId;
            expect(resumed_request).toMatchObject({ taskId: second.id, assessedSignatures: [primary.id, earlier.id] });
            finishTask(resumed_id, second.id, run(later, true));
            finishTask(resumed_id, repeated_groups.id, run(lifted, true));
            const resumed = view();

            generate(config, true);
            const fresh_id = answerPlan(tasks, run(primary, true), { context: with_regions });
            finishTask(fresh_id, first.id, run(earlier, true));
            finishTask(fresh_id, second.id, run(later, true));
            finishTask(fresh_id, repeated_groups.id, run(lifted, true));
            expect(view()).toEqual(resumed);
        });

        it('reports the fresh deeper progress stages and counts when slots are reused', async () => {
            cores(2);
            await initialize();
            const first = task('swings-1', 'One swing');
            const derived = task('derived', 'Observed', { only_when_needed: true });
            const second = task('swings-2', 'Two swings');
            const context = { window_cycle_ticks: 1000, regions: {} } as ClockAlternativeContext;
            const primary = { signature: 'primary', alternatives: [selectionClock('primary', 10)] };
            const one = { signature: 'one', alternatives: [selectionClock('one', 9)] };
            const two = { signature: 'two', alternatives: [selectionClock('two', 8)] };
            const plan = [first, derived, second, repeated_groups];
            const target_plan = [first, { ...derived, only_when_needed: false }, second, repeated_groups];

            const fresh = followProgress();
            generate(config, true);
            const fresh_id = answerPlan(target_plan, primary, { context });
            finishTask(fresh_id, first.id, one);
            finishTask(fresh_id, derived.id, null);
            finishTask(fresh_id, second.id, two);
            finishTask(fresh_id, repeated_groups.id, null);
            fresh.stop();

            generate();
            const default_id = answerPlan(plan, primary, { context });
            finishTask(default_id, first.id, one);
            finishTask(default_id, second.id, two);
            expect(latest().is_running).toBe(false);

            const resumed = followProgress();
            generate(config, true);
            const reused_id = workers[0].requests('task').at(-1)!.runId;
            finishTask(reused_id, derived.id, null);
            finishTask(reused_id, repeated_groups.id, null);
            resumed.stop();

            expect(stages(fresh.values)).toContainEqual({ step: pendingClockName(first), completed: 1, total: 5 });
            expect(stages(fresh.values)).toContainEqual({ step: pendingClockName(second), completed: 3, total: 5 });
            expect(stages(resumed.values)).toEqual(stages(fresh.values));
        });

        it('resumes Search deeper with a skipped deferred lower count, reuses earlier slots, reruns dependent later slots and matches fresh deeper', async () => {
            cores(2);
            await initialize();
            const early = task('swings-1', 'Takt Batches: 1 output swing in a row');
            const deferred = deferred_one;
            const later = task('swings-2', 'Takt Batches: 2 output swings in a row');
            const context = { window_cycle_ticks: 1200 } as ClockAlternativeContext;
            const run = (id: string, wake_ups: number, deeper = false) => {
                const clock = selectionClock(id, wake_ups);
                return { signature: id, parts: [part(id)], alternatives: [deeper ? asDeeper(clock) : clock] };
            };
            const default_plan = [early, search, deferred, later, per_branch];
            const fresh_deeper_plan = [early, everyBuild(search), everyBuild(deferred), later, per_branch];
            const view = () => {
                expect(latest().is_running).toBe(false);
                const { alternatives, selected_alternative_index, skipped_searches, not_made, searched_deeper } = latest();
                return { alternatives: comparable(alternatives), selected_alternative_index, skipped_searches, not_made, searched_deeper };
            };

            const fresh = followProgress();
            generate(config, true);
            const fresh_id = answerPlan(fresh_deeper_plan, run('primary', 10, true), { context });
            finishTask(fresh_id, early.id, run('early', 8, true));
            finishTask(fresh_id, search.id, null);
            finishTask(fresh_id, deferred.id, run('deferred', 4, true));
            finishTask(fresh_id, later.id, run('later', 6, true));
            finishTask(fresh_id, per_branch.id, run('composed', 2, true));
            fresh.stop();
            const fresh_view = view();

            const plans_before = workers[0].requests('plan').length;
            generate();
            const default_id = answerPlan(default_plan, run('primary', 10), { context });
            finishTask(default_id, early.id, run('early', 8));
            finishTask(default_id, later.id, run('later', 6));
            finishTask(default_id, per_branch.id, run('composed-default', 5));
            expect(latest().is_running).toBe(false);
            expect(latest().skipped_searches).toEqual([pendingClockName(search)]);
            expect(workers[0].requests('plan')).toHaveLength(plans_before + 1);

            const resumed = followProgress();
            generate(config, true);
            expect(workers[0].requests('plan')).toHaveLength(plans_before + 1);
            const resumedRequests = () => allRequests('task').filter(r => r.runId !== fresh_id && r.runId !== default_id);
            const resumed_id = resumedRequests().at(-1)!.runId;
            expect(resumedRequests().map(r => r.taskId)).toEqual([search.id]);
            finishTask(resumed_id, search.id, null);
            expect(resumedRequests().map(r => r.taskId)).toEqual([search.id, deferred.id]);
            finishTask(resumed_id, deferred.id, run('deferred', 4, true));
            expect(resumedRequests().map(r => r.taskId)).toEqual([search.id, deferred.id, later.id]);
            expect(resumedRequests().at(-1)?.assessedSignatures).toEqual(['primary', 'early', 'deferred']);
            finishTask(resumed_id, later.id, run('later', 6, true));
            expect(resumedRequests().map(r => r.taskId)).toEqual([search.id, deferred.id, later.id, per_branch.id]);
            expect(resumedRequests().at(-1)?.coordinatedSources?.recommended_id).toBe('deferred');
            finishTask(resumed_id, per_branch.id, run('composed', 2, true));
            resumed.stop();

            expect(resumedRequests().map(r => r.taskId)).not.toContain(early.id);
            expect(stages(resumed.values)).toEqual(stages(fresh.values));
            expect(view()).toEqual(fresh_view);

            // Verify acceptPlan strips deferred_lower_swings on resume so tasks match a fresh deeper plan by value.
            const generation = {
                original: config, config, run_id: 99, find_pass: 0, data_revision: "data", searched_deeper: true,
                reused_pass: {}, resume: {}, assumptions: null, context: null, tasks: [], smaller_time_study_slot: 0,
                runs: [], composition_parts: [], not_made: [], waiting: [], primary_pending: false, assessed_signatures: [],
            } as unknown as Generation;
            acceptPlan(generation, { type: 'planned', runId: 99, primarySignature: 'primary', context,
                assumptions: { startDependenceRequested: false }, tasks: default_plan });
            expect(generation.tasks).toEqual(fresh_deeper_plan);
            expect(generation.tasks.every(it => !Object.prototype.hasOwnProperty.call(it, 'deferred_lower_swings'))).toBe(true);
        });

        it('delivers the same fill rows with an observer after the default run as on fresh Search deeper', async () => {
            cores(2);
            await initialize();
            const primary = { signature: 'primary', alternatives: [selectionClock('primary', 10)] };
            const fast = { signature: 'fast', alternatives: [selectionClock('fast', 9)] };
            const primary_fill: FillReport = { window_cycle_ticks: 60, held_off: 1, fill: { ticks: 120, end: 'repeat', period: 60, phase_ticks: 0 } };
            const fast_fill: FillReport = { window_cycle_ticks: 120, held_off: 2, kept_cold: 'nothing_clocked' };
            const withObservedRows = () => {
                const rows: FillReport[] = [];
                const stop = observeFills(row => rows.push(row));
                try {
                    const plans_before = workers[0].requests('plan').length;
                    generate(config, true);
                    const requests = workers[0].requests('plan');
                    expect(requests).toHaveLength(plans_before + 1);
                    const { runId } = requests.at(-1)!;
                    expect(requests.at(-1)).toMatchObject({ streamFills: true });
                    const sendFill = (report: FillReport) => workers[0].send({ type: 'fill-report', runId, report });
                    sendFill(primary_fill);
                    answerPlan([remaining, repeated_groups], primary, { context: with_regions });
                    expect(workers[0].requests('task').at(-1)).toMatchObject({ taskId: remaining.id, streamFills: true });
                    sendFill(fast_fill);
                    finishTask(runId, remaining.id, fast);
                    finishTask(runId, repeated_groups.id, null);
                    return rows;
                } finally {
                    stop();
                }
            };

            const fresh = withObservedRows();
            generate();
            const default_id = answerPlan([remaining, repeated_groups], primary, { context: with_regions });
            finishTask(default_id, remaining.id, fast);
            expect(latest().is_running).toBe(false);
            expect(fresh).toEqual([primary_fill, fast_fill]);
            expect(withObservedRows()).toEqual(fresh);
        });

        it('reposts cut and skipped searches in slot order, recomputes composition, and ignores replies after Stop', async () => {
            cores(2);
            await startGeneration();
            const observed = task('derived', 'Observed', { only_when_needed: true });
            const moved = task('uneven-output', 'Moved', { only_when_needed: true });
            const context = { window_cycle_ticks: 120, regions: {} } as ClockAlternativeContext;
            const primary = { signature: 'primary', alternatives: [selectionClock('primary', 10)] };
            const run_id = answerPlan([remaining, observed, moved, per_branch, repeated_groups], primary, { context });
            const requests = () => allRequests('task');
            finishTask(run_id, remaining.id, { signature: 'fast', alternatives: [selectionClock('fast', 9)], parts: [part('fast')] });
            expect(requests().at(-1)?.confirmationCut?.incumbent.id).toBe('fast');
            finishTask(run_id, observed.id, { signature: 'observed', alternatives: [selectionClock('observed', 6)], parts: [part('observed')] });
            expect(requests().at(-1)?.coordinatedSources?.recommended_id).toBe('observed');
            finishTask(run_id, per_branch.id, null);
            expect(latest().is_running).toBe(false);

            generate(config, true);
            const resumed = requests().at(-1)!;
            expect(resumed.taskId).toBe(observed.id);
            expect(resumed.confirmationCut).toBeUndefined();
            expect(resumed.assessedSignatures).toEqual(['primary', 'fast']);
            // The observed search aliases the earlier fast clock in deeper mode.
            finishTask(resumed.runId, observed.id, { signature: 'fast', alternatives: [] });
            expect(requests().at(-1)).toMatchObject({ taskId: moved.id, assessedSignatures: ['primary', 'fast'] });
            finishTask(resumed.runId, moved.id, { signature: 'moved', alternatives: [selectionClock('moved', 1)], parts: [part('moved')] });
            expect(requests().at(-1)?.coordinatedSources?.recommended_id).toBe('moved');
            expect(latest().progress_store.get()).toMatchObject({ completed: 4 });
            call(hook => hook.cancel());
            finishTask(resumed.runId, per_branch.id, { signature: 'late', alternatives: [selectionClock('late', 0)] });
            expect(latest().is_running).toBe(false);
            expect(shownIds()).toEqual(['primary', 'fast', 'observed']);

            generate({ ...config, setpoint: { ...config.setpoint, items_per_second: 2 } }, true);
            expect(allRequests('plan').at(-1)?.config).toMatchObject({
                setpoint: { items_per_second: 2 }, overrides: { search_for_fewer_wake_ups: true },
            });
        });

        it('stops cleanly while deferred lower counts are running and starts a fresh Search deeper plan afterwards', async () => {
            cores(4);
            await initialize();

            const { run_id, finish, requested } = startTasks([first_batch, deferred_one, deferred_two, search, per_branch],
                { window_cycle_ticks: 1200 } as ClockAlternativeContext);
            finish(first_batch.id, [unstable('one')]);
            const requested_before_stop = requested();
            expect(requested_before_stop).toContain(deferred_one.id);
            expect(requested_before_stop).not.toContain(search.id);
            expect(latest().pending_alternatives).toContain(pendingClockName(deferred_one));

            call(hook => hook.cancel());
            expect(latest().is_running).toBe(false);
            expect(latest().pending_alternatives).toEqual([]);

            finishTask(run_id, deferred_one.id, { signature: 'late', alternatives: [selectionClock('late', 0)] });
            expect(latest().is_running).toBe(false);
            expect(shownIds()).not.toContain('late');

            const plans_before = allRequests('plan').length;
            generate(config, true);
            const plans_after = allRequests('plan');
            expect(plans_after).toHaveLength(plans_before + 1);
            expect(plans_after.at(-1)?.config.overrides?.search_for_fewer_wake_ups).toBe(true);
            const deeper_plan = [first_batch, ...[deferred_one, deferred_two, search].map(everyBuild), per_branch];
            const deeper_id = answerPlan(deeper_plan, null, {
                planner: workers.find(w => w.requests('plan').some(r => r.runId === plans_after.at(-1)!.runId))!,
                context: { window_cycle_ticks: 1200 } as ClockAlternativeContext,
            });
            const deeper_requests = allRequests('task').filter(r => r.runId === deeper_id).map(r => r.taskId);
            expect(deeper_requests).toContain(deferred_one.id);
        });

        it('runs the region fallback before retrying the output wait and plans a new wait on resume', async () => {
            cores(2);
            await startGeneration();
            const primary = { signature: 'primary', alternatives: [{ ...selectionClock('primary', 10), insights: [], judged_output_wait: 300 }] };
            const run_id = answerPlan([repeated_groups], primary, { context: regionsAtWait(0) });
            finishTask(run_id, repeated_groups.id, null);
            expect(workers[0].requests('plan').at(-1)?.outputSwingWait).toBe(300);
            answerPlan([repeated_groups], primary, { context: regionsAtWait(300) });
            expect(latest().skipped_searches).toContain("One group's clock on every repeated group");
            generate(config, true);
            const resumed = workers[0].requests('task').at(-1)!;
            expect(resumed.context.output_swing_pass?.wait).toBe(0);
            finishTask(resumed.runId, repeated_groups.id, { signature: 'region', alternatives: [{ ...selectionClock('region', 5), insights: [], judged_output_wait: 150 }] });
            expect(workers[0].requests('plan').at(-1)).toMatchObject({ runId: resumed.runId, outputSwingWait: 150 });
        });

        it('is followed by no region step where the worker plans none', async () => {
            await startGeneration();
            const run_id = answerPlan([task('one', 'One'), per_branch]);
            finishTask(run_id, 'one', { signature: 'one', alternatives: [selectionClock('one', 3)], parts: [part('one')] });
            finishTask(run_id, 'per-branch', null);
            expect(taskRequests(run_id).map(m => m.taskId)).toEqual(['one', 'per-branch']);
            expect(latest().is_running).toBe(false);
        });

        it('is not run where no clock was made to start from', async () => {
            await startGeneration();
            const run_id = answerPlan([task('one', 'One'), per_branch]);
            finishTask(run_id, 'one', null);
            expect(taskRequests(run_id).map(m => m.taskId)).toEqual(['one']);
            finishWitness(run_id);
            expect(latest().is_running).toBe(false);
            expect(latest().skipped_searches).toEqual([]);
        });
    });
});

describe('the final timed-output task', () => {
    const ordinary = task('ordinary', 'Ordinary');
    const context = { regions: { orbits: [] } } as unknown as ClockAlternativeContext;
    const short = failing('short', 1);

    it('waits for ordinary and composed tasks, then lists the separate output clock', async () => {
        await startGeneration();
        const run_id = answerPlan([ordinary, per_branch, repeated_groups], { signature: 'short', alternatives: [short] }, { context });
        expect(witnessWorker(run_id)).toBeUndefined();
        finishTask(run_id, ordinary.id, null);
        expect(witnessWorker(run_id)).toBeUndefined();
        finishTask(run_id, per_branch.id, null);
        expect(witnessWorker(run_id)).toBeUndefined();
        finishTask(run_id, repeated_groups.id, null);
        const dispatched = witnessWorker(run_id)?.requests('takt-witness');
        expect(dispatched).toHaveLength(1);
        expect(dispatched?.[0].assessedSignatures).toEqual(['short']);
        finishWitness(run_id, { signature: 'timed', alternatives: [selectionClock('takt_batches_observed_witness', 10)] });
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('takt_batches_observed_witness');
        expect(latest().is_running).toBe(false);
    });

    it('skips when any shipped listing holds, even with a failed recovery verdict', async () => {
        await startGeneration();
        const run_id = answerPlan([ordinary], { signature: 'short', alternatives: [short] });
        const held = selectionClock('holds', 5);
        finishTask(run_id, ordinary.id, { signature: 'empty', alternatives: [], also: [{ signature: 'holds',
            alternatives: [{ ...held, verdict: 'no recovery' }] }] });
        expect(witnessWorker(run_id)).toBeUndefined();
        expect(latest().is_running).toBe(false);
    });

    it('discards a late witness response to a cancelled generation', async () => {
        await startGeneration();
        const run_id = answerPlan([], { signature: 'short', alternatives: [short] });
        const owner = witnessWorker(run_id)!;
        expect(owner).toBeDefined();
        call(hook => hook.cancel());
        expect(owner.terminate).toHaveBeenCalled();
        owner.send({ type: 'task-completed', runId: run_id, taskId: 'takt-witness',
            run: { signature: 'late', alternatives: [selectionClock('takt_batches_observed_witness', 10)] } });
        expect(shownIds()).toEqual(['short']);
        expect(latest().is_running).toBe(false);
    });
});

describe('the check of the selected clock', () => {
    const finished = (expected_output_items: number) => ({ expected_output_items, counter: { ticks: 72, scale: 1 } }) as NonNullable<ClockAlternativeView['finished']>;
    const checked = (id: string, wake_ups: number) => ({ ...selectionClock(id, wake_ups), finished: finished(wake_ups) });
    const loss = { start: 'full' as const, clock_tick: 3, output_items_per_window_cycle: 9, expected_output_items: 10, items_per_second: 0.9, rate_off_target: -0.1 };
    const selected = () => latest().alternatives[latest().selected_alternative_index];
    /** Answers the check that is out, and gives the wake-ups that name its clock */
    function finishCheck(run_id: number, check: SelectedClockCheck<RatedClockLoss>, sent: Map<object, number>): number {
        const owner = workers.find(worker => worker.requests('check-selected').filter(it => it.runId === run_id).length > (sent.get(worker) ?? 0))!;
        const requests = owner.requests('check-selected');
        sent.set(owner, requests.length);
        owner.send({ type: 'task-completed', runId: run_id, taskId: 'check-selected', run: null, check });
        return requests.at(-1)!.clock.expected_output_items;
    }

    it('tightens the clock again with the check, goes back to the clock before it, then selects the next one, and keeps both in the list', async () => {
        await startGeneration();
        const tighten_input = { id: 'first', period: 72, wake_ups: 10, as_built_holds: true } as NonNullable<ClockAlternativeView['tightenInput']>;
        const run_id = planSelection([{ ...checked('first', 10), tightenInput: tighten_input }, checked('second', 20)]);
        const owner = workers.find(worker => worker.requests('tighten-selected').some(request => request.runId === run_id))!;
        finishTightening(owner, run_id, { signature: 'tightened', alternatives: [checked('first', 5)] });
        const sent = new Map<object, number>();
        expect(latest().is_running).toBe(true);
        expect(finishCheck(run_id, { answer: 'falls_short', loss }, sent)).toBe(5);
        const tightenings = () => workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id).map(it => ({ worker, input: it.input })));
        expect(tightenings().map(it => it.input.checked_as)).toEqual([undefined, finished(10)]);
        finishTightening(tightenings()[1].worker, run_id, null);
        expect(finishCheck(run_id, { answer: 'falls_short', loss }, sent)).toBe(10);
        expect(tightenings()).toHaveLength(2);
        expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(20);
        expect(latest().is_running).toBe(false);
        expect(shownIds()).toEqual(['first', 'second']);
        expect(selected().id).toBe('second');
        expect(latest().alternatives[0].ranking).toMatchObject({ meets_target_rate: false, rate_off_target: -0.1 });
        expect(latest().alternatives[0].assessment.wake_ups_per_minute).toBe(10);
        expect(latest().pending_alternatives).toEqual([]);
    });

    describe('and then the clock that Coordinated Sources displaced', () => {
        const tightenable = (id: string, wake_ups: number) => ({ ...checked(id, wake_ups),
            tightenInput: { id, period: 72, wake_ups, as_built_holds: true } as NonNullable<ClockAlternativeView['tightenInput']> });
        async function startStep() {
            await startGeneration();
            const run_id = answerPlan([per_branch], { signature: 'primary', alternatives: [checked('slow', 40), tightenable('first', 30)] });
            const requests = () => workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id).map(request => ({ worker, request })));
            expect(requests()[0].request).toMatchObject({ preTighten: true, input: { id: 'first' } });
            requests()[0].worker.send({ type: 'task-completed', runId: run_id, taskId: 'pre-tighten', run: null });
            finishTask(run_id, per_branch.id, { signature: 'sources', alternatives: [tightenable('sources', 20)] });
            finishTightening(requests()[1].worker, run_id, { signature: 'tightened', alternatives: [checked('sources', 10)] });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(10);
            const { worker, request } = requests()[2];
            expect(request).toMatchObject({ displaced: true, input: { id: 'first', fewer_wake_ups_than: 10_000 } });
            expect(latest()).toMatchObject({ is_running: true, pending_alternatives: [] });
            const answer = (run: ClockAlternativeRunView | null) => worker.send({ type: 'task-completed', runId: run_id, taskId: 'displaced-clock', run });
            return { run_id, sent, answer };
        }

        it('defers Coordinated Sources with no offer when only zero-wakeups put it off, and keeps the 0-wakeup clock on a deeper search', async () => {
            await startGeneration();
            const run_id = answerPlan([per_branch], { signature: 'primary', alternatives: [tightenable('first', 30)] });
            const pre = workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id && it.preTighten).map(request => ({ worker, request })))[0];
            pre.worker.send({ type: 'task-completed', runId: run_id, taskId: 'pre-tighten', run: { signature: 'pt', alternatives: [checked('first', 0)] } });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(0);
            expect(latest()).toMatchObject({ is_running: false, error: null, skipped_searches: [] });
            expect(selected().id).toBe('first');
            expect(selected().assessment.wake_ups_per_minute).toBe(0);
            expect(workers.flatMap(w => w.requests('task')).filter(it => it.runId === run_id && it.taskId === per_branch.id)).toEqual([]);

            // A deeper search still runs Coordinated Sources, and never swaps the checked 0-wakeup clock for a worse one.
            act(() => { latest().runSimulation(config, false, true); });
            const deeper_run = run_id + 1;
            const cs_requests = workers.flatMap(w => w.requests('task')).filter(it => it.runId === deeper_run && it.taskId === per_branch.id);
            expect(cs_requests).toHaveLength(1);
            expect(workers.flatMap(w => w.requests('tighten-selected')).filter(it => it.runId === deeper_run && it.preTighten)).toEqual([]);
            finishTask(deeper_run, per_branch.id, { signature: 'sources', alternatives: [checked('sources', 20)] });
            expect(latest()).toMatchObject({ is_running: false, error: null, skipped_searches: [], searched_deeper: true });
            expect(latest().alternatives.map(it => it.id)).toContain('sources');
            expect(selected()).toMatchObject({ id: 'first', verdict: 'stable', assessment: { wake_ups_per_minute: 0 } });
        });

        it('keeps the Search deeper offer when another search was skipped beside zero-wakeups, runs both, and never worsens the 0-wakeup clock', async () => {
            await startGeneration();
            const run_id = answerPlan([per_branch, repeated_groups], { signature: 'primary', alternatives: [tightenable('first', 30)] }, { context: with_regions });
            const pre = workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id && it.preTighten).map(request => ({ worker, request })))[0];
            pre.worker.send({ type: 'task-completed', runId: run_id, taskId: 'pre-tighten', run: { signature: 'pt', alternatives: [checked('first', 0)] } });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(0);
            expect(latest()).toMatchObject({ is_running: false, error: null, skipped_searches: ["One group's clock on every repeated group"] });
            expect(selected()).toMatchObject({ id: 'first', verdict: 'stable', assessment: { wake_ups_per_minute: 0 } });

            act(() => { latest().runSimulation(config, false, true); });
            const deeper_run = run_id + 1;
            expect(workers.flatMap(w => w.requests('task')).filter(it => it.runId === deeper_run && it.taskId === per_branch.id)).toHaveLength(1);
            finishTask(deeper_run, per_branch.id, { signature: 'sources', alternatives: [checked('sources', 20)] });
            expect(workers.flatMap(w => w.requests('task')).filter(it => it.runId === deeper_run && it.taskId === repeated_groups.id)).toHaveLength(1);
            finishTask(deeper_run, repeated_groups.id, { signature: 'region', alternatives: [checked('region', 10)] });
            expect(latest()).toMatchObject({ is_running: false, error: null, skipped_searches: [], searched_deeper: true });
            expect(latest().alternatives.map(it => it.id)).toEqual(expect.arrayContaining(['first', 'sources', 'region']));
            expect(selected()).toMatchObject({ id: 'first', verdict: 'stable', assessment: { wake_ups_per_minute: 0 } });
        });

        it('keeps a tightened clock from default Generate when Search deeper finds only worse clocks', async () => {
            await startGeneration();
            const run_id = answerPlan([repeated_groups], { signature: 'primary', alternatives: [tightenable('first', 30)] }, { context: with_regions });
            const tight = workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id && !it.preTighten && !it.displaced).map(request => ({ worker, request })))[0];
            tight.worker.send({ type: 'task-completed', runId: run_id, taskId: 'tighten-selected', run: { signature: 'tight', alternatives: [checked('first', 5)] } });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(5);
            expect(latest()).toMatchObject({ is_running: false, error: null, skipped_searches: ["One group's clock on every repeated group"] });
            expect(selected()).toMatchObject({ id: 'first', verdict: 'stable', assessment: { wake_ups_per_minute: 5 } });

            act(() => { latest().runSimulation(config, false, true); });
            const deeper_run = run_id + 1;
            finishTask(deeper_run, repeated_groups.id, { signature: 'region', alternatives: [checked('region', 20)] });
            expect(latest()).toMatchObject({ is_running: false, error: null, skipped_searches: [], searched_deeper: true });
            expect(selected()).toMatchObject({ id: 'first', verdict: 'stable', assessment: { wake_ups_per_minute: 5 } });
        });

        it('adopts a better checked clock from Search deeper and falls back to the held clock if it fails its check', async () => {
            await startGeneration();
            const run_id = answerPlan([per_branch, repeated_groups], { signature: 'primary', alternatives: [tightenable('first', 30)] }, { context: with_regions });
            const pre = workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id && it.preTighten).map(request => ({ worker, request })))[0];
            const first_zero = checked('first', 0);
            first_zero.ranking = { ...first_zero.ranking, signals_per_minute: 50 };
            pre.worker.send({ type: 'task-completed', runId: run_id, taskId: 'pre-tighten', run: { signature: 'pt', alternatives: [first_zero] } });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(0);

            act(() => { latest().runSimulation(config, false, true); });
            const deeper_run = run_id + 1;
            const better_sources = checked('sources', 0);
            better_sources.ranking = { ...better_sources.ranking, signals_per_minute: 30 };
            finishTask(deeper_run, per_branch.id, { signature: 'sources', alternatives: [better_sources] });
            finishTask(deeper_run, repeated_groups.id, { signature: 'region', alternatives: [checked('region', 10)] });
            expect(finishCheck(deeper_run, { answer: 'falls_short', loss }, sent)).toBe(0);
            expect(latest()).toMatchObject({ is_running: false, error: null, searched_deeper: true });
            expect(selected()).toMatchObject({ id: 'first', verdict: 'stable', assessment: { wake_ups_per_minute: 0 } });
        });

        it.each(['cancel', 'reload', 'undo'] as const)('keeps the checked 0-wakeup clock on fresh Search deeper after %s', async transition => {
            const persisted = createMemoryResultsStore();
            let marker: string | null = null;
            vi.spyOn(storage, 'open').mockResolvedValue(persisted);
            vi.spyOn(storage, 'readShownMarker').mockImplementation(() => marker);
            vi.spyOn(storage, 'writeShownMarker').mockImplementation(value => { marker = value; });
            await startGeneration();
            const run_id = answerPlan([per_branch, repeated_groups], { signature: 'primary', alternatives: [tightenable('first', 30)] }, { context: with_regions });
            const pre = workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id && it.preTighten).map(request => ({ worker, request })))[0];
            pre.worker.send({ type: 'task-completed', runId: run_id, taskId: 'pre-tighten', run: { signature: 'pt', alternatives: [checked('first', 0)] } });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(0);
            const key = latest().generated_for!.key;
            await flush();

            if (transition === 'cancel') {
                generate();
                call(hook => hook.cancel());
                expect(latest().last_stop).toMatchObject({ kept: 'previous' });
            } else if (transition === 'undo') {
                call(hook => hook.clearResults({ form_key: key }));
                expect(latest().alternatives).toEqual([]);
                let restored: boolean | 'superseded' = false;
                await act(async () => { restored = await latest().restoreResultsFor(key, 'replace'); });
                expect(restored).toBe(true);
            } else {
                rendered?.unmount();
                workers.length = 0;
                await initialize();
                let restored: boolean | 'superseded' = false;
                await act(async () => { restored = await latest().restoreResultsFor(key, 'load'); });
                expect(restored).toBe(true);
            }
            expect(latest().skipped_searches).toEqual(["One group's clock on every repeated group"]);
            expect(selected()).toMatchObject({ id: 'first', verdict: 'stable', assessment: { wake_ups_per_minute: 0 } });

            // Search deeper now runs fresh (skipping pre-tighten and tighten), yet keeps the checked 0-wakeup clock.
            generate(config, true);
            const planner = workers.filter(w => w.requests('plan').length > 0).at(-1)!;
            const deeper_run = answerPlan([per_branch, repeated_groups], { signature: 'primary', alternatives: [tightenable('first', 30)] }, { context: with_regions, planner });
            expect(workers.flatMap(w => w.requests('tighten-selected')).filter(it => it.runId === deeper_run)).toEqual([]);
            finishTask(deeper_run, per_branch.id, { signature: 'sources', alternatives: [checked('sources', 20)] });
            finishTask(deeper_run, repeated_groups.id, { signature: 'region', alternatives: [checked('region', 10)] });
            expect(latest()).toMatchObject({ is_running: false, error: null, skipped_searches: [], searched_deeper: true });
            expect(selected()).toMatchObject({ id: 'first', verdict: 'stable', assessment: { wake_ups_per_minute: 0 } });
        });

        it('requests a priced proof for a sampled held clock that wins Search deeper', async () => {
            await startGeneration();
            const run_id = answerPlan([per_branch, repeated_groups], { signature: 'primary', alternatives: [tightenable('first', 30)] }, { context: with_regions });
            const pre = workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id && it.preTighten).map(request => ({ worker, request })))[0];
            expect(pre.request.keepProofReplay).toBe(true);
            const identity = { id: 'first', clock_sha256: 'held-zero-hash' };
            const recipes = [null, { request: 'recovery', baseline: true, witness: false }] as const;
            const sampled_ledger = [
                { part: 'long_run' as const, status: 'sampled' as const, window_cycles: 4 },
                { part: 'recovery' as const, loss: 'none', plan_index: 0, status: 'sampled' as const, window_cycles: 40 },
            ];
            const first_zero = { ...checked('first', 0), assessment: { ...checked('first', 0).assessment, proof_ledger: sampled_ledger } };
            pre.worker.send({ type: 'task-completed', runId: run_id, taskId: 'pre-tighten',
                run: { signature: 'pt', alternatives: [first_zero] }, proofReplays: { 0: { identity, recipes: [...recipes] } } });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(0);
            expect(allRequests('priced-proof')).toEqual([]);

            act(() => { latest().runSimulation(config, false, true); });
            const deeper_run = run_id + 1;
            finishTask(deeper_run, per_branch.id, { signature: 'sources', alternatives: [checked('sources', 20)] });
            finishTask(deeper_run, repeated_groups.id, { signature: 'region', alternatives: [checked('region', 10)] });
            expect(selected()).toMatchObject({ id: 'first', verdict: 'stable', assessment: { wake_ups_per_minute: 0 } });
            const proof_req = allRequests('priced-proof');
            expect(proof_req).toEqual([{
                type: 'priced-proof', runId: deeper_run, identity, replay: { ledger: sampled_ledger, recipes: [...recipes] },
            }]);
            const owner = workers.find(w => w.requests('priced-proof').some(r => r.runId === deeper_run))!;
            owner.send({ type: 'priced-proof-completed', runId: deeper_run, identity, proof });
            expect(selected().assessment.proof_ledger).toEqual(proof.proof_ledger);
        });

        it('does not attach another build’s priced proof to a held clock that shares its strategy id', async () => {
            await startGeneration();
            const run_id = answerPlan([per_branch, repeated_groups], { signature: 'primary', alternatives: [tightenable('first', 30)] }, { context: with_regions });
            const pre = workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id && it.preTighten).map(request => ({ worker, request })))[0];
            const sampled_a = [
                { part: 'long_run' as const, status: 'sampled' as const, window_cycles: 4 },
                { part: 'recovery' as const, loss: 'none', plan_index: 0, status: 'sampled' as const, window_cycles: 40 },
            ];
            const first_a = { ...checked('first', 0), blueprintString: 'bp-a',
                assessment: { ...checked('first', 0).assessment, proof_ledger: sampled_a } };
            pre.worker.send({ type: 'task-completed', runId: run_id, taskId: 'pre-tighten',
                run: { signature: 'pt-a', alternatives: [first_a] } });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(0);
            expect(selected()).toMatchObject({ id: 'first', blueprintString: 'bp-a' });

            // Edit the rate and generate deeper: another clock B with the same strategy id wins and gets a priced proof.
            const edited = { ...config, setpoint: { ...config.setpoint, items_per_second: 120 } };
            generate(edited, true);
            const identity_b = { id: 'first', clock_sha256: 'other-build-hash' };
            const first_b = { ...checked('first', 0), blueprintString: 'bp-b', proofIdentity: identity_b };
            const run_b = answerPlan([per_branch], { signature: 'primary-b', alternatives: [first_b] });
            finishTask(run_b, per_branch.id, { signature: 'sources-b', alternatives: [checked('sources', 20)] });
            expect(finishCheck(run_b, { answer: 'holds' }, new Map())).toBe(0);
            const owner_b = workers.find(w => w.requests('priced-proof').some(r => r.runId === run_b))!;
            owner_b.send({ type: 'priced-proof-completed', runId: run_b, identity: identity_b, proof });
            expect(selected().assessment.proof_ledger).toEqual(proof.proof_ledger);

            // Restore the original rate and generate deeper again: held clock A wins and keeps its own ledger, not B's proof.
            generate(config, true);
            const run_a2 = answerPlan([per_branch, repeated_groups], { signature: 'primary', alternatives: [tightenable('first', 30)] }, { context: with_regions });
            finishTask(run_a2, per_branch.id, { signature: 'sources', alternatives: [checked('sources', 20)] });
            finishTask(run_a2, repeated_groups.id, { signature: 'region', alternatives: [checked('region', 10)] });
            expect(latest()).toMatchObject({ is_running: false, error: null, searched_deeper: true });
            expect(selected()).toMatchObject({ id: 'first', blueprintString: 'bp-a', verdict: 'stable', assessment: { wake_ups_per_minute: 0 } });
            expect(selected().assessment.proof_ledger).toEqual(sampled_a);
        });

        it('runs Coordinated Sources on the page if the pre-tightened 0-wakeup clock fails its longer check', async () => {
            await startGeneration();
            const run_id = answerPlan([per_branch], { signature: 'primary', alternatives: [tightenable('first', 30)] });
            const pre = workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id && it.preTighten).map(request => ({ worker, request })))[0];
            pre.worker.send({ type: 'task-completed', runId: run_id, taskId: 'pre-tighten', run: { signature: 'pt', alternatives: [checked('first', 0)] } });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'falls_short', loss }, sent)).toBe(0);
            expect(workers.flatMap(w => w.requests('task')).filter(it => it.runId === run_id && it.taskId === per_branch.id)).toHaveLength(1);
            finishTask(run_id, per_branch.id, { signature: 'sources', alternatives: [checked('sources', 5)] });
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(5);
            const displaced_req = workers.flatMap(worker => worker.requests('tighten-selected').filter(it => it.runId === run_id && it.displaced).map(request => ({ worker, request })))[0];
            expect(displaced_req).toBeDefined();
            displaced_req.worker.send({ type: 'task-completed', runId: run_id, taskId: 'displaced-clock', run: null });
            expect(latest()).toMatchObject({ is_running: false, error: null, skipped_searches: [] });
            expect(selected().id).toBe('sources');
        });

        it('runs Coordinated Sources on the page if an already-0-wakeup clock fails its longer check', async () => {
            await startGeneration();
            const run_id = answerPlan([per_branch], { signature: 'primary', alternatives: [checked('first', 0)] });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'falls_short', loss }, sent)).toBe(0);
            expect(workers.flatMap(w => w.requests('task')).filter(it => it.runId === run_id && it.taskId === per_branch.id)).toHaveLength(1);
            finishTask(run_id, per_branch.id, { signature: 'sources', alternatives: [checked('sources', 5)] });
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(5);
            expect(latest()).toMatchObject({ is_running: false, error: null, skipped_searches: [] });
            expect(selected().id).toBe('sources');
        });

        it('selects it shortened where it has fewer wakeups, in its own place, and keeps both in the list', async () => {
            const { run_id, sent, answer } = await startStep();
            answer({ signature: 'displaced', alternatives: [checked('first', 0)] });
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(0);
            expect(latest()).toMatchObject({ is_running: false, error: null });
            expect(shownIds()).toEqual(['slow', 'first', 'sources']);
            expect(latest().alternatives.map(it => it.assessment.wake_ups_per_minute)).toEqual([40, 0, 10]);
            expect(selected().id).toBe('first');
        });

        it.each([['is not made', null], ['has more wakeups', { signature: 'displaced', alternatives: [checked('first', 12)] }]])('leaves the results as they were where it %s', async (_, run) => {
            const { answer } = await startStep();
            answer(run);
            expect(latest()).toMatchObject({ is_running: false, error: null });
            expect(latest().alternatives.map(it => it.assessment.wake_ups_per_minute)).toEqual([40, 30, 10]);
            expect(selected().id).toBe('sources');
        });

        it('drops its answer after a cancel', async () => {
            const { answer } = await startStep();
            call(hook => hook.cancel());
            answer({ signature: 'displaced', alternatives: [checked('first', 0)] });
            expect(latest().is_running).toBe(false);
            expect(latest().alternatives.map(it => it.assessment.wake_ups_per_minute)).not.toContain(0);
        });
    });

    describe('and then the clocks next to the settings of Coordinated Sources', () => {
        const sources_end = {} as NonNullable<TaskCompletedResponse['sourcesEnd']>;
        const refused = { id: 'per-branch', label: 'Coordinated sources', reason: 'It does not hold.' };
        const neighbours = [7, 5].map(wake_ups => ({ signature: `n${wake_ups}`, alternatives: [checked('sources', wake_ups)] }));
        /** Coordinated Sources gives no clock itself, and says where its search ended */
        async function startStep() {
            await startGeneration();
            const run_id = answerPlan([per_branch], { signature: 'primary', alternatives: [checked('first', 10)] });
            finishTask(run_id, per_branch.id, null, { sourcesEnd: sources_end, notMade: [refused] });
            const sent = new Map<object, number>();
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(10);
            const owner = workers.find(worker => worker.requests('neighbour-clocks').some(it => it.runId === run_id))!;
            expect(owner.requests('neighbour-clocks').at(-1)!.input).toEqual({ end: sources_end, selected_wake_ups: 10_000, beside: {} });
            expect(latest()).toMatchObject({ is_running: true, pending_alternatives: [], not_made: [refused] });
            owner.send({ type: 'task-completed', runId: run_id, taskId: 'neighbour-clocks', run: null, neighbours });
            return { run_id, sent };
        }

        it('selects the next one after a refusal, in the place of the clock Coordinated Sources did not make', async () => {
            const { run_id, sent } = await startStep();
            expect(shownIds()).toEqual(['first']);
            expect(finishCheck(run_id, { answer: 'falls_short', loss }, sent)).toBe(5);
            expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(7);
            expect(latest()).toMatchObject({ is_running: false, error: null, not_made: [] });
            expect(shownIds()).toEqual(['first', 'sources']);
            expect(selected()).toMatchObject({ id: 'sources', assessment: { wake_ups_per_minute: 7 } });
        });

        it('leaves the results as they were where none is taken', async () => {
            const { run_id, sent } = await startStep();
            finishCheck(run_id, { answer: 'falls_short', loss }, sent);
            finishCheck(run_id, { answer: 'falls_short', loss }, sent);
            expect(latest()).toMatchObject({ is_running: false, error: null, not_made: [refused] });
            expect(shownIds()).toEqual(['first']);
            expect(selected()).toMatchObject({ id: 'first', ranking: { meets_target_rate: true } });
        });
    });

    it('drops an answer that comes after a cancel', async () => {
        await startGeneration();
        const run_id = planSelection([checked('first', 10)]);
        const owner = workers.find(worker => worker.requests('check-selected').some(request => request.runId === run_id))!;
        call(hook => hook.cancel());
        owner.send({ type: 'task-completed', runId: run_id, taskId: 'check-selected', run: null, check: { answer: 'falls_short', loss } });
        expect(latest().is_running).toBe(false);
        expect(latest().alternatives[0].ranking.meets_target_rate).toBe(true);
    });

    it('records explicit longer_check outcomes outside assessment and ranking and reopens saved Prism data without regenerating', async () => {
        const countsFor = (
            priced_overrides: Partial<Record<PrismPartId, number>> = {},
            unpriced_overrides: Partial<Record<PrismUnpricedItemId, number>> = {},
            borrowed: PrismClockCounts['borrowed'] = [],
            exact_priced?: PrismClockCounts['exact_priced'],
        ): PrismClockCounts => {
            const priced = Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>;
            const unpriced = Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>;
            return { priced, unpriced, borrowed, start_count: 2, ...(exact_priced !== undefined && { exact_priced }) };
        };
        const withPrism = (id: string, wake_ups: number, counts: PrismClockCounts, with_finished = true): ClockAlternativeView => ({
            ...selectionClock(id, wake_ups),
            ...(with_finished && { finished: finished(wake_ups) }),
            prism_counts: counts,
            prism_estimate: estimatePrismClock(counts),
        });

        const store = createMemoryResultsStore();
        vi.spyOn(storage, 'open').mockResolvedValue(store);
        await initialize();
        generate();

        // Axiom order: fell_short (5) -> passed (10) -> unchecked (20).
        // After fell_short fails, the planner checks passed (holds) and leaves unchecked unchecked.
        const fell_short_counts = countsFor({ counters: 1 });
        const passed_counts = countsFor(
            { counters: 1, deciders: 3, switches: 240, switch_ons_at_rest: 120, wired_inserters: 2 },
            { belt_wake_ups: 13.64, belt_wait_ticks: 21, part_hand_wait_ticks: 5 },
            [{ part: 'output_wake_ups_other_machine', prototype: 'chemical-plant', count_per_minute: 12 }],
        );
        const unchecked_counts = countsFor({ counters: 1, deciders: 2, switches: 240, switch_ons_at_rest: 120, wired_inserters: 2, input_wake_ups: 244, output_wake_ups_assembling_machine: 295 });

        const run_id = planSelection([
            withPrism('fell-short', 5, fell_short_counts),
            withPrism('passed', 10, passed_counts),
            withPrism('unchecked', 20, unchecked_counts),
        ]);
        const sent = new Map<object, number>();

        // 1. Live reply before check settles: all clocks must already be explicitly unchecked.
        expect(latest().alternatives.every(clock => clock.longer_check?.answer === 'unchecked')).toBe(true);

        // 2. Drive planner checks: fell_short -> holds (leaving 'unchecked' never checked).
        expect(finishCheck(run_id, { answer: 'falls_short', loss }, sent)).toBe(5);
        expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(10);

        expect(latest().is_running).toBe(false);
        expect(latest().ranking_model).toBe(ORDINARY_MODEL_VERSION);
        const byId = (id: string) => latest().alternatives.find(clock => clock.id === id)!;
        expect(byId('fell-short').longer_check).toEqual({ answer: 'falls_short', loss });
        expect(byId('passed').longer_check).toEqual({ answer: 'holds' });
        expect(byId('passed').assessment.longer_run).toBeUndefined();
        expect(byId('unchecked').longer_check).toEqual({ answer: 'unchecked' });
        expect(byId('unchecked').assessment.longer_run).toBeUndefined();

        const before_axiom = rankFinishedList(latest().alternatives, 'axiom-1-0');
        const before_prism = rankFinishedList(latest().alternatives, 'prism-1-0');
        const before_prism_data = structuredClone(latest().alternatives.map(clock => ({
            id: clock.id,
            prism_counts: clock.prism_counts,
            prism_estimate: clock.prism_estimate,
        })));
        const key = latest().generated_for!.key;
        await flush();

        // Clear and reopen from storage with zero new worker requests.
        const requests_before = workers.reduce((sum, worker) => sum + worker.requests('plan').length + worker.requests('task').length, 0);
        call(hook => hook.clearResults());
        expect(latest().alternatives).toEqual([]);
        expect(await act(() => latest().restoreResultsFor(key, 'replace'))).toBe(true);
        const requests_after = workers.reduce((sum, worker) => sum + worker.requests('plan').length + worker.requests('task').length, 0);
        expect(requests_after).toBe(requests_before);

        expect(latest().ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect(latest().generated_for?.config).toEqual(config);
        expect(byId('passed').finished).toEqual(finished(10));
        expect(byId('passed').longer_check).toEqual({ answer: 'holds' });
        expect(byId('passed').assessment.longer_run).toBeUndefined();
        expect(byId('unchecked').longer_check).toEqual({ answer: 'unchecked' });
        expect(byId('unchecked').assessment.longer_run).toBeUndefined();
        expect(byId('fell-short').longer_check).toEqual({ answer: 'falls_short', loss });
        expect(latest().alternatives.map(clock => ({
            id: clock.id,
            prism_counts: clock.prism_counts,
            prism_estimate: clock.prism_estimate,
        }))).toEqual(before_prism_data);
        expect(rankFinishedList(latest().alternatives, 'axiom-1-0')).toEqual(before_axiom);
        expect(rankFinishedList(latest().alternatives, 'prism-1-0')).toEqual(before_prism);

        // 3. Also verify 'none' outcome through the real planner check and reopen.
        const unanswered_counts = countsFor({ counters: 1, input_wake_ups: 1e-14 }, {}, [], { input_wake_ups: ['1', '100000000000000'] });
        generate();
        const unanswered_run = planSelection([withPrism('unanswered', 8, unanswered_counts)]);
        expect(finishCheck(unanswered_run, { answer: 'none' }, new Map())).toBe(8);
        expect(byId('unanswered').longer_check).toEqual({ answer: 'none' });
        expect(byId('unanswered').assessment.longer_run).toEqual({ answer: 'none' });
        const unanswered_prism_data = structuredClone({
            id: byId('unanswered').id,
            prism_counts: byId('unanswered').prism_counts,
            prism_estimate: byId('unanswered').prism_estimate,
        });
        await flush();
        call(hook => hook.clearResults());
        expect(await act(() => latest().restoreResultsFor(key, 'replace'))).toBe(true);
        expect(byId('unanswered').longer_check).toEqual({ answer: 'none' });
        expect({
            id: byId('unanswered').id,
            prism_counts: byId('unanswered').prism_counts,
            prism_estimate: byId('unanswered').prism_estimate,
        }).toEqual(unanswered_prism_data);
    });

    it('switches display_ranking_model live, finished and after reopen with zero worker messages while preserving Axiom attribution and explicit selection', async () => {
        const countsFor = (priced_overrides: Partial<Record<PrismPartId, number>> = {}): PrismClockCounts => ({
            priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
            unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, 0])) as Record<PrismUnpricedItemId, number>,
            borrowed: [],
            start_count: 1,
        });
        const withPrism = (id: string, wake_ups: number, counts: PrismClockCounts | null): ClockAlternativeView => ({
            ...selectionClock(id, wake_ups),
            finished: finished(wake_ups),
            blueprintString: `bp-${id}`,
            prism_counts: counts,
            prism_estimate: counts === null ? null : estimatePrismClock(counts),
        });

        const store = createMemoryResultsStore();
        vi.spyOn(storage, 'open').mockResolvedValue(store);
        await initialize();
        generate();

        const axiom_first = withPrism('axiom-first', 10, countsFor({ deciders: 6, counters: 1 }));
        const prism_first = withPrism('prism-first', 30, countsFor({ deciders: 1, counters: 1 }));
        const missing = withPrism('missing', 20, null);
        const run_id = planSelection([axiom_first, missing, prism_first]);

        // Live before check settles: opens on Axiom, switching sends zero messages and suppresses Prism recommendation while running.
        expect(latest().display_ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect(latest().ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('axiom-first');
        const messageCount = () => workers.reduce((sum, worker) => sum + worker.messages.length, 0);
        const before_live_switch = messageCount();
        call(hook => hook.selectDisplayRankingModel('prism-1-0'));
        expect(messageCount()).toBe(before_live_switch);
        expect(latest().display_ranking_model).toBe('prism-1-0');
        expect(latest().ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect(latest().recommended_index).toBeNull();
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('prism-first');
        expect(latest().blueprint_string).toBe('bp-prism-first');

        // Finish automatic check on Axiom's winner: Axiom's winner passed, Prism's first is still unchecked -> Prism recommended_index stays null.
        const sent = new Map<object, number>();
        expect(finishCheck(run_id, { answer: 'holds' }, sent)).toBe(10);
        expect(latest().is_running).toBe(false);
        expect(latest().display_ranking_model).toBe('prism-1-0');
        expect(latest().ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect(latest().recommended_index).toBeNull();
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('prism-first');

        // Switch back to Axiom without an explicit choice -> follows Axiom's first clock; switch back to Prism -> follows Prism's first.
        const before_finished_switch = messageCount();
        call(hook => hook.selectDisplayRankingModel('axiom-1-0'));
        expect(messageCount()).toBe(before_finished_switch);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('axiom-first');
        expect(latest().recommended_index).toBe(latest().alternatives.findIndex(clock => clock.id === 'axiom-first'));
        expect(latest().blueprint_string).toBe('bp-axiom-first');

        // Deliberate choice of 'missing' survives switching both ways with zero worker messages.
        const missing_index = latest().alternatives.findIndex(clock => clock.id === 'missing');
        call(hook => hook.selectAlternative(missing_index));
        call(hook => hook.selectDisplayRankingModel('prism-1-0'));
        expect(messageCount()).toBe(before_finished_switch);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('missing');
        expect(latest().blueprint_string).toBe('bp-missing');

        // Reopen from storage: opens on Axiom every time, keeps Axiom attribution, preserves saved pick across switch with zero worker work.
        const key = latest().generated_for!.key;
        await flush();
        expect(store.entries()[0].ranking_model).toBe(ORDINARY_MODEL_VERSION);
        call(hook => hook.clearResults());
        expect(latest().display_ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect(await act(() => latest().restoreResultsFor(key, 'replace'))).toBe(true);
        expect(latest().display_ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect(latest().ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('missing');
        const before_reopen_switch = messageCount();
        call(hook => hook.selectDisplayRankingModel('prism-1-0'));
        expect(messageCount()).toBe(before_reopen_switch);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('missing');
        expect(latest().blueprint_string).toBe('bp-missing');
    });

    it('emits identical automatic priced-proof identities after choosing a proof-eligible runner-up during Backward Scheduling under either model', async () => {
        const last = task('backward-scheduling', 'Backward Scheduling', { runs_last: true });
        await initialize();
        const runFor = (switch_to_prism: boolean) => {
            generate(config, true);
            const winner = { ...selectionClock('winner', 5), proofIdentity: { id: 'winner', clock_sha256: 'hash-winner' } };
            const runner_up = { ...selectionClock('runner-up', 10), proofIdentity: { id: 'runner-up', clock_sha256: 'hash-runner-up' } };
            const backward = { ...selectionClock('backward', 1), proofIdentity: { id: 'backward', clock_sha256: 'hash-backward' } };
            const run_id = answerPlan([remaining, last], { signature: 'primary', alternatives: [winner, runner_up] });
            finishTask(run_id, remaining.id, null);
            expect(latest().pending_alternatives).toEqual(['Backward Scheduling']);
            if (switch_to_prism) call(hook => hook.selectDisplayRankingModel('prism-1-0'));
            const runner_index = latest().alternatives.findIndex(clock => clock.id === 'runner-up');
            call(hook => hook.selectAlternative(runner_index));
            finishTask(run_id, last.id, { signature: 'backward', alternatives: [backward] });
            expect(latest().is_running).toBe(false);
            expect(latest().alternatives[latest().selected_alternative_index].id).toBe('runner-up');
            const proof_requests = allRequests('priced-proof').filter(request => request.runId === run_id).map(request => request.identity);
            const proof_worker = workers.find(worker => worker.requests('priced-proof').some(request => request.runId === run_id));
            if (proof_worker && proof_requests[0]) {
                proof_worker.send({
                    type: 'priced-proof-completed',
                    runId: run_id,
                    identity: proof_requests[0],
                    proof: { proof_ledger: [], priced_proof: { pilot: 'proved', rerun_ticks: 1, fork_ticks: 2 } },
                });
            }
            call(hook => hook.clearResults());
            return proof_requests;
        };

        const axiom_proofs = runFor(false);
        const prism_proofs = runFor(true);
        expect(axiom_proofs).toEqual([{ id: 'runner-up', clock_sha256: 'hash-runner-up' }]);
        expect(prism_proofs).toEqual(axiom_proofs);
    });

    it('ranks, displays and copies qualifying clocks under Prism and restores Axiom display default during a live output-swing pass before the wait report', async () => {
        const countsFor = (priced_overrides: Partial<Record<PrismPartId, number>> = {}): PrismClockCounts => ({
            priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
            unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, 0])) as Record<PrismUnpricedItemId, number>,
            borrowed: [],
            start_count: 1,
        });
        const withPrism = (id: string, wake_ups: number, judged_output_wait: number, counts: PrismClockCounts): ClockAlternativeView => ({
            ...selectionClock(id, wake_ups),
            insights: [],
            judged_output_wait,
            blueprintString: `bp-${id}`,
            transferHistory: { total_duration_ticks: 60, entities: [] },
            stateTransitionHistory: { total_duration_ticks: 60, entities: [], reasons: [] },
            prism_counts: counts,
            prism_estimate: estimatePrismClock(counts),
        });

        await initialize();
        // Seed a finished previous result with a single clock at index 0 so Cancel-to-previous also checks against stale live indices.
        generate();
        answerPlan([], { signature: 'prev', alternatives: [withPrism('previous-only', 15, 100, countsFor({ deciders: 2, counters: 1 }))] });
        expect(latest().is_running).toBe(false);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('previous-only');

        // Start a live output-swing pass (wait = 300) before any wait report arrives.
        // fast-fail ranks first in plain Axiom table and has lowest Prism cost, but fails wait 300.
        // qualifying-axiom wins Axiom among wait-300 qualifiers; qualifying-prism is cheaper under Prism among wait-300 qualifiers.
        generate();
        const fast_fail = withPrism('fast-fail', 10, 600, countsFor({ deciders: 1, counters: 1 }));
        const qualifying_axiom = withPrism('qualifying-axiom', 20, 200, countsFor({ deciders: 6, counters: 1 }));
        const qualifying_prism = withPrism('qualifying-prism', 40, 250, countsFor({ deciders: 2, counters: 1 }));
        const run_id = answerPlan([task('one', 'One'), remaining],
            { signature: 'primary', alternatives: [fast_fail, qualifying_axiom, qualifying_prism] },
            { context: regionsAtWait(300) });

        expect(latest().is_running).toBe(true);
        expect(latest().output_wait).toBeUndefined();
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('qualifying-axiom');
        expect(latest().blueprint_string).toBe('bp-qualifying-axiom');

        // Without any new publication, Axiom -> Prism must rank qualifying clocks ahead of cheaper fast-fail and select qualifying-prism.
        const messageCount = () => workers.reduce((sum, worker) => sum + worker.messages.length, 0);
        const before_switch = messageCount();
        call(hook => hook.selectDisplayRankingModel('prism-1-0'));
        expect(messageCount()).toBe(before_switch);
        expect(rankOrderOf(latest().alternatives, 'prism-1-0').map(i => latest().alternatives[i].id))
            .toEqual(['qualifying-prism', 'qualifying-axiom', 'fast-fail']);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('qualifying-prism');
        expect(latest().blueprint_string).toBe('bp-qualifying-prism');

        // Prism -> Axiom must restore qualifying-axiom and its Copy with zero worker messages.
        call(hook => hook.selectDisplayRankingModel('axiom-1-0'));
        expect(messageCount()).toBe(before_switch);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('qualifying-axiom');
        expect(latest().blueprint_string).toBe('bp-qualifying-axiom');

        // A subsequent identical publication (task finishes with null) must not flip the displayed clock or Copy.
        finishTask(run_id, 'one', null);
        expect(latest().is_running).toBe(true);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('qualifying-axiom');
        expect(latest().blueprint_string).toBe('bp-qualifying-axiom');

        // Cancelling back to the previous 1-clock result must clear the live output-swing default index (no stale index).
        call(hook => hook.cancel());
        expect(latest().last_stop?.kept).toBe('previous');
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('previous-only');
        call(hook => hook.selectDisplayRankingModel('prism-1-0'));
        call(hook => hook.selectDisplayRankingModel('axiom-1-0'));
        expect(latest().selected_alternative_index).toBe(0);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('previous-only');
        expect(latest().blueprint_string).toBe('bp-previous-only');
    });

    it('preserves a visible explicit choice across ranking model switches during an in-flight output-swing pass transition', async () => {
        const countsFor = (priced_overrides: Partial<Record<PrismPartId, number>> = {}): PrismClockCounts => ({
            priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
            unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, 0])) as Record<PrismUnpricedItemId, number>,
            borrowed: [],
            start_count: 1,
        });
        const withPrism = (id: string, wake_ups: number, counts: PrismClockCounts): ClockAlternativeView => ({
            ...selectionClock(id, wake_ups),
            insights: [],
            judged_output_wait: 300,
            blueprintString: `bp-${id}`,
            prism_counts: counts,
            prism_estimate: estimatePrismClock(counts),
        });

        await startGeneration();
        // primary is cheapest under Prism too, so losing the explicit pick of other would jump back to primary.
        const primary_clock = withPrism('primary', 10, countsFor({ deciders: 1, counters: 1 }));
        const other_clock = withPrism('other', 20, countsFor({ deciders: 6, counters: 1 }));
        const run_id = answerPlan([repeated_groups], { signature: 'primary', alternatives: [primary_clock, other_clock] }, { context: regionsAtWait(0) });
        call(hook => hook.selectAlternative(1));
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('other');

        // Trigger the wait-300 next pass while pass 0 rows remain visible on screen.
        finishTask(run_id, repeated_groups.id, null);
        expect(allRequests('plan').at(-1)?.outputSwingWait).toBe(300);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('other');

        // Switching models before the wait-300 plan replies must keep the visible explicit choice and Copy.
        call(hook => hook.selectDisplayRankingModel('prism-1-0'));
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('other');
        expect(latest().blueprint_string).toBe('bp-other');
        call(hook => hook.selectDisplayRankingModel('axiom-1-0'));
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('other');
        expect(latest().blueprint_string).toBe('bp-other');

        // Once the second pass actually publishes its own listing, selection resets cleanly without pick_gone.
        const planner = workers.find(worker => worker.requests('plan').some(request => request.outputSwingWait === 300))!;
        answerPlan([], { signature: 'second', alternatives: [withPrism('second', 5, countsFor({ deciders: 2, counters: 1 }))] },
            { planner, context: regionsAtWait(300) });
        expect(latest().is_running).toBe(false);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('second');
        expect(latest().pick_gone).toBeNull();
    });

    it.each(['full', 'reduced'] as const)('preserves Prism output-wait order and Copy after cancelling before report and reopening a %s cloned save', async save_mode => {
        const countsFor = (priced_overrides: Partial<Record<PrismPartId, number>> = {}): PrismClockCounts => ({
            priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
            unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, 0])) as Record<PrismUnpricedItemId, number>,
            borrowed: [],
            start_count: 1,
        });
        const withPrism = (id: string, wake_ups: number, judged_output_wait: number, counts: PrismClockCounts): ClockAlternativeView => ({
            ...selectionClock(id, wake_ups),
            insights: [],
            judged_output_wait,
            blueprintString: `bp-${id}`,
            transferHistory: { total_duration_ticks: 60, entities: [] },
            stateTransitionHistory: { total_duration_ticks: 60, entities: [], reasons: [] },
            prism_counts: counts,
            prism_estimate: estimatePrismClock(counts),
        });

        // Wrap memory store with structuredClone (and leanResults for reduced save) so array identity never leaks from live memory.
        const base_store = createMemoryResultsStore();
        const cloned_store = {
            ...base_store,
            put: (results: Parameters<typeof base_store.put>[0], pick: Parameters<typeof base_store.put>[1], shown_at: number) => {
                const payload = save_mode === 'reduced' ? leanResults(structuredClone(results)) : structuredClone(results);
                return base_store.put(payload, structuredClone(pick), shown_at);
            },
            get: async (key: string) => {
                const record = await base_store.get(key);
                return record === null ? null : structuredClone(record);
            },
        };
        vi.spyOn(storage, 'open').mockResolvedValue(cloned_store);

        await initialize();
        generate();
        const fast_fail = withPrism('fast-fail', 10, 600, countsFor({ deciders: 1, counters: 1 }));
        const qualifying_axiom = withPrism('qualifying-axiom', 20, 200, countsFor({ deciders: 6, counters: 1 }));
        const qualifying_prism = withPrism('qualifying-prism', 40, 250, countsFor({ deciders: 2, counters: 1 }));
        answerPlan([task('one', 'One'), remaining],
            { signature: 'primary', alternatives: [fast_fail, qualifying_axiom, qualifying_prism] },
            { context: regionsAtWait(300) });

        // Cancel before output_swing_report with no prior complete run so partial results are persisted.
        expect(latest().output_wait).toBeUndefined();
        call(hook => hook.cancel());
        expect(latest().last_stop?.kept).toBe('partial');
        expect(latest().stopped_early).toBe(true);
        const key = latest().generated_for!.key;
        await flush();

        // Clear and reopen from cloned storage: must open on Axiom, then switch to Prism with zero worker messages and identical wait-qualified order/Copy.
        call(hook => hook.clearResults());
        expect(await act(() => latest().restoreResultsFor(key, 'replace'))).toBe(true);
        expect(latest().display_ranking_model).toBe(ORDINARY_MODEL_VERSION);

        const messageCount = () => workers.reduce((sum, worker) => sum + worker.messages.length, 0);
        const before_switch = messageCount();
        call(hook => hook.selectDisplayRankingModel('prism-1-0'));
        expect(messageCount()).toBe(before_switch);
        expect(rankOrderOf(latest().alternatives, 'prism-1-0').map(i => latest().alternatives[i].id))
            .toEqual(['qualifying-prism', 'qualifying-axiom', 'fast-fail']);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('qualifying-prism');
        expect(latest().blueprint_string).toBe('bp-qualifying-prism');
    });

    it.each([true, false])('on pass-transition Cancel retaining partial rows, persists an explicit choice (%s) without pinning an implicit default', async explicit_pick => {
        const countsFor = (priced_overrides: Partial<Record<PrismPartId, number>> = {}): PrismClockCounts => ({
            priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
            unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, 0])) as Record<PrismUnpricedItemId, number>,
            borrowed: [],
            start_count: 1,
        });
        const withPrism = (id: string, wake_ups: number, counts: PrismClockCounts): ClockAlternativeView => ({
            ...selectionClock(id, wake_ups),
            insights: [],
            judged_output_wait: 300,
            blueprintString: `bp-${id}`,
            prism_counts: counts,
            prism_estimate: estimatePrismClock(counts),
        });

        const base_store = createMemoryResultsStore();
        const cloned_store = {
            ...base_store,
            put: (results: Parameters<typeof base_store.put>[0], pick: Parameters<typeof base_store.put>[1], shown_at: number) =>
                base_store.put(structuredClone(results), structuredClone(pick), shown_at),
            get: async (key: string) => {
                const record = await base_store.get(key);
                return record === null ? null : structuredClone(record);
            },
        };
        vi.spyOn(storage, 'open').mockResolvedValue(cloned_store);

        await initialize();
        generate();
        // primary wins Axiom (10 wk) and other wins Prism (fewer deciders) so switching distinguishes explicit vs implicit cleanly.
        const primary_clock = withPrism('primary', 10, countsFor({ deciders: 6, counters: 1 }));
        const other_clock = withPrism('other', 20, countsFor({ deciders: 1, counters: 1 }));
        const run_id = answerPlan([repeated_groups], { signature: 'primary', alternatives: [primary_clock, other_clock] }, { context: regionsAtWait(0) });
        if (explicit_pick) call(hook => hook.selectAlternative(1));

        // Transition to wait-300 pass 1 (which clears the planner's user_selection_ref) then Cancel with no prior complete run.
        finishTask(run_id, repeated_groups.id, null);
        expect(allRequests('plan').at(-1)?.outputSwingWait).toBe(300);
        call(hook => hook.cancel());
        expect(latest().last_stop?.kept).toBe('partial');
        const key = latest().generated_for!.key;
        await flush();

        if (explicit_pick) {
            expect(base_store.entries()[0].pick).toMatchObject({ id: 'other' });
        } else {
            expect(base_store.entries()[0].pick).toBeNull();
        }

        // Reopen from cloned storage and switch Axiom -> Prism.
        call(hook => hook.clearResults());
        expect(await act(() => latest().restoreResultsFor(key, 'replace'))).toBe(true);
        expect(latest().display_ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe(explicit_pick ? 'other' : 'primary');

        call(hook => hook.selectDisplayRankingModel('prism-1-0'));
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('other');
        expect(latest().blueprint_string).toBe('bp-other');
        call(hook => hook.selectDisplayRankingModel('axiom-1-0'));
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe(explicit_pick ? 'other' : 'primary');
        expect(latest().blueprint_string).toBe(explicit_pick ? 'bp-other' : 'bp-primary');
    });
});

describe('the selected clock tightening task', () => {
    const winner = { ...selectionClock('winner', 10), tightenInput: { id: 'winner', period: 72, wake_ups: 10,
        as_built_holds: true } as NonNullable<ClockAlternativeView['tightenInput']> };
    const ownerOf = (run_id: number) => workers.find(worker => worker.requests('tighten-selected').some(request => request.runId === run_id));

    it('replaces the winner in an also run and completes after one tightening task', async () => {
        await startGeneration();
        const run_id = planSelection([selectionClock('primary', 20)], true);
        expect(ownerOf(run_id)).toBeUndefined();
        finishTask(run_id, remaining.id, { signature: 'other', alternatives: [selectionClock('other', 40)],
            also: [{ signature: 'winner-before', alternatives: [winner] }] });
        const owner = ownerOf(run_id)!;
        expect(owner.requests('tighten-selected')).toMatchObject([{ runId: run_id, input: { id: winner.id } }]);
        finishTightening(owner, run_id, { signature: 'winner-after', alternatives: [selectionClock(winner.id, 4)] });
        expect(shownIds()).toEqual(['primary', 'other', 'winner']);
        expect(latest().alternatives[latest().selected_alternative_index].assessment.wake_ups_per_minute).toBe(4);
        expect(latest().is_running).toBe(false);
        expect(owner.requests('tighten-selected')).toHaveLength(1);
    });

    it('sends the unmerged winner and its verified merge to tightening, then ships the merge if tightening finds nothing', async () => {
        const window_merge_cost = { deciders: 1, plain_count: 8, export_count: 9, groups: [['inserter:1', 'inserter:2']],
            wake_ups_per_minute: 6, signals_per_minute: 50, inserter_signals_per_minute: 50 };
        const merged = { ...selectionClock(winner.id, 6), windowMergeCost: window_merge_cost };
        await startGeneration();
        const run_id = planSelection([selectionClock('primary', 20)], true);
        finishTask(run_id, remaining.id, { signature: 'other', alternatives: [selectionClock('other', 40)],
            also: [{ signature: 'winner-before', alternatives: [winner], merged_windows: { 0: merged } }] });
        const owner = ownerOf(run_id)!;
        expect(owner.requests('tighten-selected'))
            .toMatchObject([{ runId: run_id, input: { id: winner.id, wake_ups: 10, merged_baseline: window_merge_cost } }]);
        finishTightening(owner, run_id, null);
        expect(latest().alternatives[latest().selected_alternative_index].assessment.wake_ups_per_minute).toBe(6);
    });

    const counts = (judged: number, task_ms: number): CoreTaskCounts => ({ session: true, answered: 0, answered_by: {}, panics: 0, core_ms: 0,
        task_ms, open_ms: 0, memory_bytes: 0, ticks: { prepare: 1, warm_up: 0, judged } });
    /** A generation whose plan and one task post their counts; the task makes `other` and, listed after it, the winner */
    async function countedUntilTightening() {
        await startGeneration();
        const { planner, runId } = openRun();
        sendPlanned(planner, runId, [remaining]);
        planner.send({ type: 'core-counts', runId, counts: counts(100, 10) });
        planner.send({ type: 'primary-completed', runId, primary: { signature: 'primary', alternatives: [selectionClock('primary', 20)] } });
        const runner = workers.find(w => w.requests('task').some(m => m.runId === runId && m.taskId === remaining.id))!;
        runner.send({ type: 'core-counts', runId, counts: counts(200, 20) });
        finishTask(runId, remaining.id, { signature: 'other', alternatives: [selectionClock('other', 40)],
            also: [{ signature: 'winner-before', alternatives: [{ ...winner }] }] });
        const owner = ownerOf(runId)!;
        owner.send({ type: 'core-counts', runId, counts: counts(300, 30) });
        return { runId, owner };
    }
    const byId = () => Object.fromEntries(latest().alternatives.map(it => [it.id, it]));
    const shared = { ticks: { prepare: 1, warm_up: 0, judged: 200 }, ms: 20, clocks: 2 };
    const tried = { ticks: { prepare: 1, warm_up: 0, judged: 300 }, ms: 30, clocks: 1, tightening: true };

    it('keeps on each clock the ticks of the request that made it, the tightening added, and every request in the run total', async () => {
        const { runId, owner } = await countedUntilTightening();
        finishTightening(owner, runId, { signature: 'winner-after', alternatives: [selectionClock(winner.id, 4)] });
        expect(byId().winner.assessment.wake_ups_per_minute).toBe(4);
        expect(byId().primary.madeBy).toEqual([{ ticks: { prepare: 1, warm_up: 0, judged: 100 }, ms: 10, clocks: 1, planning: true }]);
        expect(byId().other.madeBy).toEqual([shared]);
        expect(byId().winner.madeBy).toEqual([shared, tried]);
        const previous = latest().run_stats;
        expect(previous).toMatchObject({ ticks: { prepare: 3, warm_up: 0, judged: 600 }, requests: 3 });

        generate();
        expect(latest().run_stats).toBeUndefined();
        call(hook => hook.cancel());
        expect(latest().run_stats).toEqual(previous);
    });

    it('keeps a tightening that returned no clock on the clock it was tried on', async () => {
        const { runId, owner } = await countedUntilTightening();
        finishTightening(owner, runId, null);
        expect(byId().winner.assessment.wake_ups_per_minute).toBe(10);
        expect(byId().winner.madeBy).toEqual([shared, tried]);
        expect(byId().other.madeBy).toEqual([shared]);
        expect(latest().run_stats).toMatchObject({ ticks: { prepare: 3, warm_up: 0, judged: 600 }, requests: 3 });
        expect(latest().is_running).toBe(false);
    });

    it('discards a tightening result received after cancellation', async () => {
        await startGeneration();
        const run_id = planSelection([winner]);
        const owner = ownerOf(run_id)!;
        expect(owner).toBeDefined();
        call(hook => hook.cancel());
        expect(owner.terminate).toHaveBeenCalled();
        finishTightening(owner, run_id, { signature: 'late', alternatives: [selectionClock(winner.id, 1)] });
        expect(latest().alternatives).toEqual([{ ...winner, planner: 'ordinary', ordinary: expect.any(Object), occurrence: expect.any(String), longer_check: { answer: 'unchecked' } }]);
        expect(latest().is_running).toBe(false);
    });
});

describe('the blueprint of the selected clock', () => {
    const withBlueprint = (id: string, no_windows: boolean) => {
        const view = selectionClock(id, 1);
        return { ...view, blueprintString: `blueprint of ${id}`, ranking: { ...view.ranking, ...(no_windows && { no_enable_windows: true }) } } as ClockAlternativeView;
    };

    it('is none for a clock with no enable windows, and its own for a clock with enable windows', async () => {
        await startGeneration();
        planSelection([withBlueprint('none', true)]);
        expect(shownIds()).toEqual(['none']);
        expect(latest().blueprint_string).toBeNull();
        generate();
        planSelection([withBlueprint('windows', false)]);
        expect(latest().blueprint_string).toBe('blueprint of windows');
    });
});

describe('worker startup failure recovery through the hook', () => {
    /**
     * A Check pending while a generation runs: Cancel replaces the busy worker 0 and resends that same check once, to a
     * worker that fails to start this way. The check settles as crashed; gives that worker back
     */
    async function failReplacement(failure: 'crash' | 'initialize-error' | 'data-load' = 'crash') {
        generate();
        const pending = call(hook => hook.validate(config));
        if (failure === 'data-load') loadData.mockRejectedValueOnce(new Error('data unavailable'));
        call(hook => hook.cancel());
        const replacement = workers[2];
        expect(replacement.requests('validate')).toHaveLength(1);
        if (failure === 'crash') replacement.crash();
        if (failure === 'initialize-error') replacement.send({ type: 'error', message: 'initialization failed' });
        await flush();
        expect(await pending).toEqual({ kind: 'invalid', message: CHECK_TEXT.crashText });
        expect(latest().validation).toMatchObject({ status: 'invalid', crashed: true });
        return replacement;
    }

    it('carries typed repeated-unit recovery only for the matching Check/run and retires it on Cancel, crash and replacement', async () => {
        await initialize();
        const recovery: RepeatedUnitsRecovery = { kind: 'repeated-units', sourceConfigKey: JSON.stringify(config),
            detectedCopies: 8, configuredCopies: 0.5, units: [{ machine_ids: [1] }], conversion: { kind: 'available', multiplicity: 8, copies: 4 } };
        const pending = call(hook => hook.validate(config));
        const request_id = workers[0].requests('validate').at(-1)!.requestId;
        const diagnostics = [{ kind: 'field' as const, path: ['setpoint', 'copies'], message: 'Actual Copies refusal' }];
        workers[0].send({ type: 'validation-failed', requestId: request_id, message: 'Actual Copies refusal', recovery, diagnostics });
        expect(await pending).toEqual({ kind: 'invalid', message: 'Actual Copies refusal', recovery });
        expect(latest().validation).toMatchObject({ status: 'invalid', recovery, diagnostics });
        const replacement = call(hook => hook.validate(config));
        workers[0].send({ type: 'validation-failed', requestId: request_id, message: 'Old refusal', recovery });
        expect(latest().validation.status).toBe('running');
        call(hook => hook.clearResults());
        expect(await replacement).toEqual({ kind: 'dropped' });
        const current = workers.at(-1)!;
        current.send({ type: 'initialized' });
        generate();
        const first_run = current.requests('plan').at(-1)!.runId;
        current.send({ type: 'error', runId: first_run, message: 'Actual generation Copies refusal', recovery });
        expect(latest().error_recovery).toEqual(recovery);
        call(hook => hook.cancel());
        expect(latest().error_recovery).toBeNull();
        generate();
        current.send({ type: 'error', runId: first_run, message: 'Old generation', recovery });
        expect(latest().error_recovery).toBeNull();
        current.crash();
        expect(latest().error_recovery).toBeNull();
        expect(latest().error).toBe(CHECK_TEXT.generationCrashed);
    });
    it('keeps worker-owned assumptions with complete, cancelled and restored results instead of later config flags', async () => {
        await startGeneration();
        const primary = { signature: 'a', alternatives: [selectionClock('a', 1)] };
        answerPlan([], primary);
        expect(latest().generation_assumptions).toEqual({ startDependenceRequested: false, complete: true });
        const requested_config = { ...config, overrides: { check_start_dependence: true } };
        generate(requested_config);
        expect(latest().generation_assumptions).toBeNull();
        call(hook => hook.cancel());
        expect(latest().generation_assumptions).toEqual({ startDependenceRequested: false, complete: true });
        const planner = workers.at(-1)!;
        planner.send({ type: 'initialized' });
        generate(requested_config);
        answerPlan([remaining], primary, { planner, startDependenceRequested: true });
        expect(latest().generation_assumptions).toEqual({ startDependenceRequested: true, complete: false });
        call(hook => hook.cancel());
        expect(latest().stopped_early).toBe(true);
        expect(latest().generation_assumptions).toEqual({ startDependenceRequested: true, complete: false });
        const key = latest().generated_for!.key;
        call(hook => hook.clearResults({ form_key: key }));
        expect(latest().generation_assumptions).toBeNull();
        expect(await act(() => latest().restoreResultsFor(key, 'replace'))).toBe(true);
        expect(latest().generation_assumptions).toEqual({ startDependenceRequested: true, complete: false });
        expect(latest().alternatives[0].assessment.start_dependence).toBeNull();
    });
    it('settles the crashed check, then repairs once for the next Check only, which Generate asks for first, and completes Generate', async () => {
        await initialize();
        const failed = await failReplacement();
        expect(failed.terminate).toHaveBeenCalledOnce();
        expect(workers).toHaveLength(3);
        const shown = latest();
        expect(decideGenerate({ initialized: shown.is_initialized, generating: shown.is_running,
            check_status: shown.validation.status, problems: [], last_check_crashed: shown.validation.status === 'invalid' && shown.validation.crashed })).toEqual({ kind: 'check-first' });
        const pending = call(hook => hook.validate(config)), repaired = workers[3];
        expect(workers).toHaveLength(4);
        expect(repaired.requests('validate')).toHaveLength(1);
        expect(failed.requests('validate')).toHaveLength(1);
        startAndPass(repaired);
        const checked = await pending;
        expect(checked).toEqual({ kind: 'valid', validation });
        expect(afterCheck(checked)).toBe('generate');
        expect(latest().validation.status).toBe('valid');
        generate(); finishGeneration(repaired);
    });
    it('does not automatically retry repeated startup failures or settle twice from stale callbacks', async () => {
        await initialize();
        const settle = vi.spyOn(PendingChecks.prototype, 'settle'), failed = await failReplacement();
        const pending = call(hook => hook.validate(config)), again = workers[3];
        again.crash(); await flush();
        expect(await pending).toMatchObject({ kind: 'invalid' });
        expect(workers).toHaveLength(4);
        for (const stale of [failed, again]) {
            startAndPass(stale);
            stale.send({ type: 'validation-failed', requestId: stale.requests('validate')[0].requestId, message: 'late gate failure' });
            stale.crash();
        }
        await flush();
        expect(settle).toHaveBeenCalledTimes(2);
        expect(latest().validation).toMatchObject({ status: 'invalid', crashed: true, message: CHECK_TEXT.crashText });
        expect(workers).toHaveLength(4);
        expect(await checkOnNewWorker(4)).toMatchObject({ kind: 'valid' });
        expect(settle).toHaveBeenCalledTimes(3);
    });
    it.each(['initialize-error', 'data-load'] as const)('recovers from %s rejection and ignores late callbacks', async failure => {
        await initialize();
        const replacement = await failReplacement(failure);
        replacement.send({ type: 'validation-failed', requestId: 1, message: 'late gate failure' });
        expect(latest().validation).toMatchObject({ status: 'invalid', crashed: true, message: CHECK_TEXT.crashText });
        expect(await checkOnNewWorker(3)).toMatchObject({ kind: 'valid' });
    });
    it('ends a generation on nonzero startup failure, resends its pending check once, and repairs that slot for Generate', async () => {
        await startGeneration(); answerPlan(two_tasks);
        call(hook => hook.cancel()); // replaces both busy slots
        const [check_worker, other_worker] = workers.slice(2);
        check_worker.send({ type: 'initialized' });
        generate();
        const pending = call(hook => hook.validate(config));
        other_worker.crash(); await flush();
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBe(CHECK_TEXT.generationCrashed);
        const resent = workers[4];
        expect(resent.requests('validate')).toHaveLength(1);
        startAndPass(resent);
        expect(await pending).toMatchObject({ kind: 'valid' });
        expect(workers).toHaveLength(5); // no automatic retry of failed nonzero slot
        generate();
        const repaired_other = workers[5];
        repaired_other.send({ type: 'initialized' });
        expect(other_worker.terminate).toHaveBeenCalled();
        finishGeneration(resent);
        expect(repaired_other.requests('task')).toHaveLength(1);
        expect(other_worker.requests('task')).toHaveLength(0);
    });

    it('drops a pending Check when unmount terminates its worker', async () => {
        await initialize();
        const pending = call(hook => hook.validate(config));
        rendered.unmount();
        expect(await Promise.race([pending, Promise.resolve('unsettled')])).toEqual({ kind: 'dropped' });
    });

    it('rejects the right Check number from a different live worker', async () => {
        await initialize();
        const pending = call(hook => hook.validate(config));
        const { requestId } = workers[0].requests('validate')[0];
        workers[1].send({ type: 'validation-failed', requestId, message: 'unrelated failure' });
        workers[1].send({ type: 'validated', requestId, validation });
        expect(latest().validation.status).toBe('running');
        workers[0].send({ type: 'validated', requestId, validation });
        expect(await pending).toEqual({ kind: 'valid', validation });
    });

    it.each(['cancel', 'engine-error', 'other-worker-crash'] as const)('resends and settles one Check after %s', async action => {
        await startGeneration();
        const settled = vi.spyOn(PendingChecks.prototype, 'settle'), pending = call(hook => hook.validate(config));
        if (action === 'cancel') call(hook => hook.cancel());
        else if (action === 'engine-error') {
            // Give this worker an actual outstanding request before it reports the failure.
            sendPlanned(workers[0], 1, [remaining], null);
            workers[1].send({ type: 'error', runId: 1, message: 'engine failure' });
        }
        else workers[1].crash();
        const replacement = workers[2];
        expect(replacement.requests('validate')).toHaveLength(1);
        const { requestId } = workers[0].requests('validate')[0];
        expect(replacement.requests('validate')[0].requestId).toBe(requestId);
        workers[0].send({ type: 'validation-failed', requestId, message: 'obsolete' });
        workers[0].send({ type: 'validated', requestId, validation });
        expect(settled).not.toHaveBeenCalled();
        startAndPass(replacement);
        expect(await pending).toMatchObject({ kind: 'valid' });
        expect(settled).toHaveBeenCalledOnce();
    });
});

describe('clearing the results while a check is pending', () => {
    const check = () => call(hook => hook.validate(config));
    const clear = () => call(hook => hook.clearResults());

    it.each(['check', 'generation'] as const)('gives the next %s a free worker, and ignores the old one', async next => {
        await initialize();
        const [old, other] = workers;
        const dropped = check();
        clear();
        expect(await dropped).toEqual({ kind: 'dropped' });
        expect(old.terminate).toHaveBeenCalledOnce();
        expect(other.terminate).not.toHaveBeenCalled();
        expect(workers).toHaveLength(3);
        const free = workers[2];
        free.send({ type: 'initialized' });
        await flush();
        expect(free.requests('validate')).toEqual([]);

        const pending = next === 'check' ? check() : generate();
        expect(allRequests('validate')).toHaveLength(next === 'check' ? 2 : 1);
        expect(free.requests(next === 'check' ? 'validate' : 'plan')).toHaveLength(1);
        const before = latest();
        const { requestId } = old.requests('validate')[0];
        old.send({ type: 'validated', requestId, validation });
        old.send({ type: 'validation-failed', requestId, message: 'late' });
        old.crash();
        const { validation: shown_check, is_running, error, logs } = latest();
        expect({ shown_check, is_running, error, logs }).toEqual({ shown_check: before.validation, is_running: next === 'generation', error: null, logs: [] });
        expect(workers).toHaveLength(3);
        if (next === 'generation') return finishGeneration(free);
        startAndPass(free);
        expect(await pending).toEqual({ kind: 'valid', validation });
    });

    it.each([
        ['also holds a finished proof', 'deeper', 1, () => {
            planSelection([{ ...selectionClock('selected', 10), proofIdentity: { id: 'selected', clock_sha256: 'hash' } }]);
            expect(workers[0].requests('priced-proof')).toHaveLength(1);
        }],
        ['plans the running generation', 'ordinary', 1, () => {}],
        ['is idle in the running generation', 'ordinary', 2, () => {
            const run_id = answerPlan(two_tasks);
            finishTask(run_id, workers[0].requests('task')[0].taskId, null);
            expect(witnessWorker(run_id)).toBeUndefined();
        }],
    ] as const)('replaces a worker once that %s', async (_, search, replaced, arrange) => {
        await startGeneration(search);
        const [old] = workers;
        const dropped = check();
        arrange();
        clear();
        expect(await dropped).toEqual({ kind: 'dropped' });
        expect(old.terminate).toHaveBeenCalledOnce();
        expect(workers).toHaveLength(2 + replaced);
        expect(allRequests('validate')).toHaveLength(1);
        expect(latest().is_running).toBe(false);
        generate();
        expect(workers).toHaveLength(2 + replaced);
        expect(workers[2].requests('plan')).toHaveLength(1);
    });

    it('replaces only the busy workers of a generation when no check is pending', async () => {
        await initialize();
        clear();
        const checked = check();
        startAndPass(workers[0]);
        await checked;
        clear();
        expect(workers).toHaveLength(2);
        generate();
        clear();
        expect(workers).toHaveLength(3);
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        expect(workers[1].terminate).not.toHaveBeenCalled();
    });
});

describe('smaller Time Study slot placement', () => {
    it('places the smaller Time Study run after the last ordinary task and before composition', async () => {
        await startGeneration();
        const derived_task = task('derived', 'Time-Study Windows');
        const later_ordinary = task('swings-2', 'Takt Batches: 2 output swings in a row');
        const clock = (id: string, wake_ups: number, strategy_id: string): ClockAlternativeView => ({
            ...selectionClock(id, wake_ups),
            strategy: { id: strategy_id, tuning_method: null, settings: { window_cycle: [], output_count: 'auto', shared_windows: 'none', loops: 'none', drill_windows: 'none', belt_pickup: 'none' }, router: 'default' },
        } as unknown as ClockAlternativeView);
        const primary_clock = clock('takt_batches', 90, 'batched_swings');
        const derived_clock = clock('time_study_windows', 80, 'time_study_windows');
        const later_clock = clock('takt_batches_2', 70, 'batched_swings');
        const smaller_clock = clock('time_study_windows_lcm_5_subtick', 50, 'time_study_windows');
        const composed_clock = clock('coordinated_sources', 60, 'coordinated_sources');
        const smaller_part = { name: smaller_clock.id, alternative_id: smaller_clock.id, verdict: 'stable' as const, holds: true, wake_ups_per_minute: 50,
            window_cycle_ticks: 640, windows: { 'inserter:1': [{ start: 0, end: 5 }] }, counted: true };

        const run_id = answerPlan([derived_task, later_ordinary, per_branch], { signature: 'primary', alternatives: [primary_clock] });
        finishTask(run_id, 'derived', { signature: 'derived', alternatives: [derived_clock] },
            { smallerTimeStudy: { run: { signature: 'smaller', alternatives: [smaller_clock], parts: [smaller_part] } } } as Pick<TaskCompletedResponse, 'smallerTimeStudy'>);
        finishTask(run_id, 'swings-2', { signature: 'swings-2', alternatives: [later_clock] });

        const comp_request = allRequests('task').find(m => m.runId === run_id && m.taskId === 'per-branch');
        expect(comp_request?.assessedSignatures).toContain('smaller');
        expect(comp_request?.coordinatedSources?.parts.some(part => part.alternative_id === smaller_clock.id)).toBe(true);

        finishTask(run_id, 'per-branch', { signature: 'per-branch', alternatives: [composed_clock] });

        expect(latest().is_running).toBe(false);
        expect(shownIds()).toEqual([
            'takt_batches',
            'time_study_windows',
            'takt_batches_2',
            'time_study_windows_lcm_5_subtick',
            'coordinated_sources',
        ]);
        expect(latest().alternatives[latest().selected_alternative_index]?.id).toBe('time_study_windows_lcm_5_subtick');
    });

    it('carries the smaller Time Study allowance across output-swing passes and sends earlier listed IDs', async () => {
        await startGeneration();
        const derived_task = task('derived', 'Time-Study Windows', { only_when_needed: true });
        const pass0 = {
            limit: { through_count: 12, wait: 10, swing_ticks: 24,
                placement: { ...placement, copy: 2 } },
            wait: 0,
        };
        const pass1 = { ...pass0, wait: 10 };
        const unqualifying_primary: ClockAlternativeView = {
            ...selectionClock('takt_batches', 90),
            insights: [],
            verdict: 'unstable',
            judged_output_wait: 10,
            ranking: { ...selectionClock('takt_batches', 90).ranking, meets_target_rate: false, holds_expected_output: false },
        };
        const unqualifying_derived: ClockAlternativeView = { ...selectionClock('time_study_windows', 80), insights: [], judged_output_wait: 10 };
        const allowance = { decided: true, tried: ['4×25', '2×5'] };

        const run_id = answerPlan([derived_task], { signature: 'primary-0', alternatives: [unqualifying_primary] },
            { context: { swings: 6, primary_stable: false, window_cycle_ticks: 100, output_swing_pass: pass0 } as ClockAlternativeContext });
        const first_derived = allRequests('task').find(m => m.runId === run_id && m.taskId === 'derived')!;
        expect(first_derived.smallerTimeStudyAllowance).toBeUndefined();
        expect(first_derived.listedIds).toEqual(['takt_batches']);
        /** The worker sent this request for the derived task finishes it without a qualifying clock, reporting the allowance */
        const finishDerived = (request: typeof first_derived, signature: string) =>
            workers.find(w => w.requests('task').includes(request))!.send({ type: 'task-completed', runId: run_id, taskId: 'derived',
                run: { signature, alternatives: [unqualifying_derived] }, smallerTimeStudyAllowance: allowance } as TaskCompletedResponse);
        finishDerived(first_derived, 'derived-0');

        // Pass 0 did not qualify at wait = 0, so the coordinator starts pass 1 (wait = 10).
        const plans = allRequests('plan').filter(m => m.runId === run_id);
        expect(plans).toHaveLength(2);
        expect(plans[1].outputSwingWait).toBe(10);
        const planner1 = workers.find(w => w.requests('plan').includes(plans[1]))!;
        sendPlanned(planner1, run_id, [derived_task], 'primary-1',
            { swings: 6, primary_stable: false, window_cycle_ticks: 100, output_swing_pass: pass1 } as ClockAlternativeContext);
        planner1.send({
            type: 'primary-completed',
            runId: run_id,
            primary: { signature: 'primary-1', alternatives: [unqualifying_primary] },
        });

        const derived_requests = allRequests('task').filter(m => m.runId === run_id && m.taskId === 'derived');
        expect(derived_requests).toHaveLength(2);
        expect(derived_requests[1].smallerTimeStudyAllowance).toEqual(allowance);
        expect(derived_requests[1].listedIds).toEqual(['takt_batches']);

        finishDerived(derived_requests[1], 'derived-1');
        expect(latest().is_running).toBe(false);

        // A new generation starts with a fresh allowance.
        generate();
        const run_id2 = answerPlan([derived_task], { signature: 'primary-new', alternatives: [unqualifying_primary] });
        const next_gen_derived = allRequests('task').find(m => m.runId === run_id2 && m.taskId === 'derived')!;
        expect(next_gen_derived.smallerTimeStudyAllowance).toBeUndefined();
    });
});

describe('ordinary worker ownership', () => {
    it('keeps the specific failure when no worker can take the next task', async () => {
        const { admitBrowser } = await import('clock-generator/search-route');
        const generation = {
            original: config, config, run_id: 99, find_pass: 0, data_revision: 'data', searched_deeper: false,
            tickets: new Map(), core: newCoreTally(performance.now()),
        } as unknown as Generation;
        acceptPlan(generation, {
            type: 'planned', runId: 99, tasks: [], primarySignature: 'p',
            admission: admitBrowser({ run: '99', stage: 'default', pass: 0, original: config, effective: config,
                normalized: config, data: 'data', model: (await import('clock-generator/light')).ORDINARY_MODEL_VERSION,
                engine: ORDINARY_ENGINE_REVISION, available: true, verification: true, options: {} }),
            context: { window_cycle_ticks: 60 } as ClockAlternativeContext,
            assumptions: { startDependenceRequested: false },
        });
        const message = 'No simulation worker available';
        endCore(generation, [], 'failed', message);
        expect(generation.search?.status).toBe('failed');
        expect(generation.search?.receipts).toMatchObject([{ kind: 'failure', reason: message, work: null }]);
        expect(generation.search?.unknown).toBe(true);
    });

    it.each(['plan', 'controls', 'proof', 'model', 'engine', 'wait', 'task plan'])('refuses changed primary %s on deeper resume', async field => {
        await startGeneration();
        const { planner: worker, runId } = openRun();
        const row = { controls: '{}', plan: 'full', proof: null, origin: 'p', lineage: ['p'], ordinal: 0, required: false, priceable: false };
        const saved = savedEvidence({ rows: [row] });
        const deeper = field === 'task plan' ? { ...saved, plan: 'changed' } : field in row ? { ...saved, rows: [{ ...row, [field]: 'changed' }] } : { ...saved, [field]: 'changed' };
        sendPlanned(worker, runId, [task('region', 'Region', { region_layer: true })], 'primary', with_regions);
        completePrimary(worker, runId, { signature: 'primary', alternatives: [selectionClock('p', 1)] }, saved, deeper);
        expect(latest().is_running).toBe(false);
        expect(latest().skipped_searches.length).toBeGreaterThan(0);
        generate(config, true);
        expect(allRequests('plan')).toHaveLength(2);
        expect(latest().alternatives).toEqual([]);
        call(hook => hook.cancel());
    });

    it('keeps missing work pending across duplicate primary, wrong owner and repeated task replies', async () => {
        await startGeneration();
        const run_id = answerPlan(two_tasks);
        const owner = (id: string) => workers.find(w => w.requests('task').some(r => r.taskId === id))!;
        const one = owner('one'), two = owner('two');
        const stale = { signature: 'late', alternatives: [selectionClock('late', 1)] };
        workers[0].send({ type: 'primary-completed', runId: run_id, primary: stale });
        one.send({ type: 'task-completed', runId: run_id, taskId: 'two', run: stale });
        finishTask(run_id, 'two', null);
        two.send({ type: 'task-completed', runId: run_id, taskId: 'two', run: stale });
        expect(latest().alternatives).toEqual([]);
        expect(latest().pending_alternatives).toEqual(['One']);
        expect(latest().is_running).toBe(true);
        call(hook => hook.clearResults());
        one.send({ type: 'task-completed', runId: run_id, taskId: 'one', run: stale });
        expect(latest().alternatives).toEqual([]);
        expect(latest().is_running).toBe(false);
    });

    it('rejects a mismatched pass, attempt, slot, try or older dispatch before accepting work or errors', async () => {
        await startGeneration();
        const run_id = answerPlan([remaining]);
        const owner = workers.find(w => w.requests('task').length)!;
        const request = owner.requests('task')[0];
        expect(request.ticket).toMatchObject({ run: String(run_id), attempt: 1, pass: 0, slot: 1, try: 1 });
        const dispatch = request.ticket!.dispatch!;
        expect(dispatch).toBeGreaterThan(1);
        for (const field of ['run', 'attempt', 'pass', 'slot', 'try', 'dispatch']) {
            // An older dispatch matches every ordinary slot field.
            const ticket = { ...request.ticket!, [field]: field === 'dispatch' ? dispatch - 1 : 999 };
            owner.send(Object.assign({ type: 'error' as const, runId: run_id, message: 'retired' }, { ticket }));
            owner.send(Object.assign({ type: 'task-completed' as const, runId: run_id, taskId: remaining.id, run: null }, { ticket }));
            expect(latest().error).toBeNull();
            expect(latest().pending_alternatives).toEqual(['Remaining']);
        }
        owner.crash();
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBeTruthy();
        generate();
        const retry = allRequests('plan').at(-1)!;
        expect(retry.runId).toBeGreaterThan(run_id);
        owner.send({ type: 'task-completed', runId: run_id, taskId: remaining.id, run: null });
        expect(latest().is_running).toBe(true);
        call(hook => hook.cancel());
    });

    it('keeps the second occurrence selected during a partial update', async () => {
        await startGeneration();
        const run_id = answerPlan(two_tasks, { signature: 'p', alternatives: [selectionClock('same', 1), selectionClock('same', 2)] });
        call(hook => hook.selectAlternative(1));
        finishTask(run_id, 'two', null);
        expect(latest().selected_alternative_index).toBe(1);
        expect(latest().is_running).toBe(true);
        call(hook => hook.cancel());
    });
});

describe('ordinary transport boundaries', () => {
    it('rejects an old dispatch even when all ordinary slot fields match', async () => {
        cores(2);
        await startGeneration();
        const run_id = answerPlan(two_tasks);
        const worker = workers[0];
        const { ticket } = worker.requests('task')[0] as { ticket: import('clock-generator/light').OrdinaryTicket & { dispatch?: number } };
        worker.send(Object.assign({ type: 'error' as const, runId: run_id, message: 'old dispatch' },
            { ticket: { ...ticket, dispatch: 0 } }));
        expect(latest().is_running).toBe(true);
        expect(ticket?.dispatch).toBeGreaterThan(1);
        call(hook => hook.cancel());
    });

    it('accepts one counted reply per original ticket even after the worker starts another slot', async () => {
        cores(2);
        await startGeneration();
        const run_id = answerPlan(two_tasks);
        const worker = workers[0];
        const first = worker.requests('task')[0];
        const ticket = first.ticket;
        expect(ticket).toBeDefined();
        const counts: CoreTaskCounts = { session: true, answered: 0, answered_by: {}, panics: 0, core_ms: 0,
            task_ms: 2, open_ms: 0, memory_bytes: 0, ticks: { prepare: 1, warm_up: 2, judged: 3 } };
        const counted = Object.assign({ type: 'core-counts' as const, runId: run_id, counts }, { ticket });
        worker.send(counted);
        worker.send(counted);
        const reply = Object.assign({ type: 'task-completed' as const, runId: run_id, taskId: 'one', run: null }, { ticket });
        worker.send(reply);
        worker.send(reply);
        worker.send(counted);
        worker.send(Object.assign({ type: 'task-completed' as const, runId: run_id, taskId: 'two', run: null }, { ticket: undefined }));
        expect(latest().pending_alternatives).toEqual(['Two']);
        finishTask(run_id, 'two', { signature: 'two', alternatives: [selectionClock('two', 1)] });
        expect(latest().run_stats).toMatchObject({ requests: 1, ticks: counts.ticks });
    });

    it('retires a running generation without caching its partial results for cancel', async () => {
        await startGeneration();
        planSelection([selectionClock('partial', 1)], true);
        generate(config, true);
        expect(allRequests('plan')).toHaveLength(2);
        call(hook => hook.cancel());
        expect(latest().alternatives).toEqual([]);
    });

    it('executes the derived slot again after a Find that stopped on its parent', async () => {
        cores(2);
        await initialize(true);
        generate();
        const run_id = answerPlan([task('derived', 'Derived'), remaining]);
        finishTask(run_id, 'derived', { signature: 'parent', alternatives: [selectionClock('parent', 1)] });
        generate(config, true);
        expect(workers[0].requests('task').at(-1)).toMatchObject({ taskId: 'derived' });
        expect(workers[0].requests('task').at(-1)?.runId).not.toBe(run_id);
        call(hook => hook.cancel());
    });

    it('does not enrich another occurrence with identical proof identity', async () => {
        await startGeneration('deeper');
        const identity = { id: 'same', clock_sha256: 'same' };
        const row = { ...selectionClock('same', 1), proofIdentity: identity };
        const run_id = planSelection([row, { ...row }]);
        call(hook => hook.selectAlternative(1));
        const before = latest().alternatives;
        workers[0].send({ type: 'priced-proof-completed', runId: run_id, identity: { ...identity }, proof: { proof_ledger: [], priced_proof: { pilot: 'proved', rerun_ticks: 1, fork_ticks: 2 } } });
        expect(latest().alternatives[1]).toBe(before[1]);
        expect(latest().alternatives[0].assessment.proof_ledger).toEqual([]);
        expect(latest().selected_alternative_index).toBe(1);
    });
});

describe('retirement between output passes', () => {
    it.each(['cancel', 'error', 'idle-crash'])('retires a requested wait before preparation finishes on %s', async reason => {
        await startGeneration();
        const pass = { wait: 0, limit: { wait: 3, swing_ticks: 8, through_count: 1, placement } };
        const context = { output_swing_pass: pass, swings: 1, window_cycle_ticks: 60 } as ClockAlternativeContext;
        const run_id = answerPlan([], { signature: 'p', alternatives: [
            { ...selectionClock('p', 1), judged_output_wait: 3, insights: [] },
        ] }, { context });
        const planner = workers.find(w => w.requests('plan').some(request => request.outputSwingWait === 3))!;
        expect(planner).toBeDefined();
        if (reason === 'cancel') call(hook => hook.cancel());
        else if (reason === 'error') planner.send({ type: 'error', runId: run_id, message: 'failed pass' });
        else workers.find(w => w !== planner)!.crash();
        expect(latest().is_running).toBe(false);
        if (reason !== 'cancel') expect(latest().error).toBeTruthy();
        expect(probe.terminal).toEqual([{
            kind: reason === 'cancel' ? 'cancel' : reason === 'error' ? 'crash' : 'failure',
            status: reason === 'cancel' ? 'cancelled' : 'failed',
        }]);
        const before = latest().alternatives;
        sendPlanned(planner, run_id, [], null, context);
        expect(latest().alternatives).toBe(before);
    });

    it.each([null, { signature: 'empty', alternatives: [] }])('checks the plan of an empty primary before reuse (%j)', async primary => {
        await initialize(true);
        generate();
        const { planner: worker, runId } = openRun();
        sendPlanned(worker, runId, two_tasks, null);
        const saved = savedEvidence({ plan: 'old', rows: [] });
        completePrimary(worker, runId, primary, saved, { ...saved, plan: 'new' });
        expect(latest().pending_alternatives).toEqual(['One', 'Two']);
        finishTask(runId, 'one', { signature: 'first', alternatives: [selectionClock('first', 4)] });
        expect(latest().is_running).toBe(false);
        generate(config, true);
        expect(worker.requests('plan')).toHaveLength(2);
        call(hook => hook.cancel());
    });
});

describe('rejected reuse falls back once', () => {
    const region = task('region-layer', 'Region', { region_layer: true });
    const context = { regions: {}, swings: 1, window_cycle_ticks: 60 } as ClockAlternativeContext;
    const run = (id: string) => ({ signature: id, alternatives: [selectionClock(id, 4)] });

    it.each(['primary', 'one'])('dispatches a fresh %s without publishing its rejected result', async id => {
        cores(2);
        await startGeneration();
        const worker = workers[0];
        const tasks = [two_tasks[0], region];
        const initial = answerPlan(tasks, run('old'), { context });
        finishTask(initial, 'one', run('old-task'));
        expect(latest().is_running).toBe(false);
        expect(latest().skipped_searches.length).toBeGreaterThan(0);
        const routing = await import('clock-generator/search-route');
        const admission = vi.spyOn(routing, 'admitBrowser');
        const { BrowserAttempt } = await import('./browserAttempt');
        const opening = vi.spyOn(BrowserAttempt.prototype, 'start');
        probe.reject = '0/' + id;
        probe.atRejection = () => {
            const progress = latest().progress_store.get();
            if (id === 'primary') expect(progress).toBeNull();
            else expect(progress?.step).not.toContain('One');
        };
        generate(config, true);
        expect(probe.refused).toEqual([probe.reject]);
        expect(admission).toHaveBeenCalledTimes(id === 'primary' ? 0 : 1);
        expect(opening).toHaveBeenCalledTimes(id === 'primary' ? 0 : 1);
        if (id === 'primary') {
            expect(latest().alternatives).toEqual([]);
            expect(worker.requests('plan')).toHaveLength(2);
            const fresh = answerPlan(tasks, run('new'), { context });
            expect(admission).toHaveBeenCalledOnce();
            expect(opening).toHaveBeenCalledOnce();
            finishTask(fresh, 'one', null);
        } else {
            expect(shownIds()).not.toContain('old-task');
            const fresh = worker.requests('task').filter(r => r.taskId === 'one' && r.runId !== initial);
            expect(fresh).toHaveLength(1);
            finishTask(fresh[0].runId, 'one', run('new-task'));
        }
        const regions = worker.requests('task').filter(r => r.taskId === region.id);
        expect(regions).toHaveLength(1);
        finishTask(regions[0].runId, region.id, null);
        expect(probe.refused).toEqual([probe.reject]);
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBeNull();
    });

    it('leaves the old wait resumable until the replacement primary is accepted', async () => {
        cores(2);
        await initialize();
        const primary = { signature: 'p', alternatives: [{ ...selectionClock('p', 10), insights: [], judged_output_wait: 300 }] };
        generate();
        const first = answerPlan([region], primary, { context: regionsAtWait(0) });
        finishTask(first, region.id, null);
        answerPlan([region], primary, { context: regionsAtWait(300) });
        expect(latest().is_running).toBe(false);
        const routing = await import('clock-generator/search-route');
        const choose = vi.spyOn(routing, 'admitBrowser');
        const resume = vi.spyOn(routing, 'continueBrowser');
        probe.reject = '1/primary';
        generate(config, true);
        const worker = workers[0];
        const fresh = worker.requests('task').at(-1)!.runId;
        const before = latest().progress_store.get();
        probe.atRejection = () => expect(latest().progress_store.get()).toBe(before);
        finishTask(fresh, region.id, null);
        expect(probe.refused).toEqual(['1/primary']);
        expect(worker.requests('plan').filter(r => r.runId === fresh)).toMatchObject([{ outputSwingWait: 300 }]);
        answerPlan([region], primary, { context: regionsAtWait(300) });
        expect(choose).toHaveBeenCalledOnce();
        expect(resume).toHaveBeenCalledOnce();
        expect(resume.mock.calls[0][1]).toEqual(choose.mock.results[0].value.owner);
        expect(worker.requests('task').filter(r => r.runId === fresh)).toHaveLength(2);
        worker.send({ type: 'task-completed', runId: fresh, taskId: region.id, run: null });
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBeNull();
    });

    it('ignores an unscoped error from a retired worker and fails on a live pool error', async () => {
        await startGeneration();
        const old = workers[0];
        generate();
        old.send({ type: 'error', message: 'retired' });
        expect(latest().is_running).toBe(true);
        workers[1].send({ type: 'error', message: 'live pool failure' });
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBeTruthy();
    });

    it('keeps the ranking model version with recommendations and refuses to restore results without a known model', async () => {
        const store = createMemoryResultsStore();
        const open = vi.spyOn(storage, 'open').mockResolvedValue(store);
        cores(2);
        await initialize();
        generate();
        const primary = { signature: 'p', alternatives: [selectionClock('p', 10)] };
        answerPlan([], primary);
        expect(latest().is_running).toBe(false);
        expect(latest().ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect((latest().alternatives[0] as { ordinary?: { ranking_model?: string } }).ordinary?.ranking_model).toBe(ORDINARY_MODEL_VERSION);
        await flush();
        const key = latest().generated_for!.key;
        expect(store.entries()[0].ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect((await store.get(key))?.ranking_model).toBe(ORDINARY_MODEL_VERSION);

        // A stored result predating model versioning or carrying an unknown model is never shown as chosen by the current model.
        const stale_key = 'stale-key';
        const stale_store = {
            ...store,
            entries: () => [{ format: 'ordinary/1' as const, key: stale_key, schema: RESULTS_SCHEMA_VERSION, appVersion: APP_VERSION,
                ranking_model: 'ordinary-v1', savedAt: 0, shownAt: 0, bytes: 1, stopped: false, pick: null }],
            has: (k: string) => k === stale_key,
            get: async (k: string) => k === stale_key ? {
                ...(await store.get(key))!,
                ranking_model: 'ordinary-v1',
                generatedFor: { ...latest().generated_for!, key: stale_key },
            } : null,
        };
        open.mockResolvedValue(stale_store);
        vi.spyOn(storage, 'readShownMarker').mockReturnValue(stale_key);
        await initialize();
        expect(await call(hook => hook.restoreResultsFor(stale_key, 'load'))).toBe(false);
        expect(latest().alternatives).toEqual([]);
        expect(latest().ranking_model).toBeNull();
    });
});
