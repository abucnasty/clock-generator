// @vitest-environment happy-dom
import { answerPlan, call, config, cores, finishTask, flush, generate, initialize, latest, loadData, mount, rendered, selectionClock, setAutoFinish, taskRequests, workers, type WorkerTransport } from '../test/simulationWorkerHarness';
import { evidence, proof } from '../test/proofFixture';
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ClockAlternativeContext, ClockAlternativeTask, ConfigValidation } from 'clock-generator/browser';
import { canonicalVerificationJson, observeFills, type FillReport } from 'clock-generator/light';
import type {
    ClockAlternativeRunView, ClockAlternativeView, RepeatedUnitsRecovery, TaskCompletedResponse,
} from '../worker/types';
import { afterCheck, CHECK_TEXT, decideGenerate, PendingChecks } from '../utils/checkThenGenerate';
import { pendingClockName } from '../utils/strategyNames';
import { acceptPlan, endCore, type Generation } from './simulationWorkerState';
import { newCoreTally, type CoreTaskCounts } from '../worker/coreTally';
import { statusOf } from '../utils/clockSummary';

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
/** Check only, sent to a new worker (the one at this index), which starts and passes it: what the check gives back */
function checkOnNewWorker(index: number) {
    const check = call(hook => hook.validate(config));
    startAndPass(workers[index]);
    return check;
}

/** A task of a plan, which runs on every build unless the fields say otherwise */
const task = (id: string, label: string, fields: Pick<Partial<ClockAlternativeTask>, 'only_when_needed' | 'deferred_lower_swings' | 'fallback' | 'wake_less_fallback' | 'coordinated_sources' | 'region_layer'> = {}): ClockAlternativeTask =>
    ({ id, label, only_when_needed: false, ...fields });
const two_tasks = [task('one', 'One'), task('two', 'Two')];
const remaining = task('remaining', 'Remaining');

it.each([1, 3])('issues each ticket once with %i synchronous replies during dispatch', async count => {
    let replies = 0;
    cores(6);
    await initialize();
    for (const worker of workers) {
        const post = worker.postMessage.bind(worker);
        worker.postMessage = message => {
            post(message);
            if (message.type === 'takt-witness') {
                worker.send({ type: 'task-completed', taskId: 'takt-witness', runId: message.runId,
                    run: { signature: 'timed', alternatives: [selectionClock('takt_batches_observed_witness', 10)] } });
            }
            if (message.type === 'task' && replies++ < count)
                worker.send({ type: 'task-completed', taskId: message.taskId, runId: message.runId, run: null });
        };
    }
    generate();
    const run = answerPlan([...two_tasks, remaining]);
    const issued = taskRequests(run);
    expect(issued.map(m => m.taskId)).toEqual(['one', 'two', 'remaining']);
    expect(issued.map(m => m.ticket?.id)).toEqual(['one', 'two', 'remaining']);
    if (count === 1) {
        finishTask(run, 'remaining', null);
        finishTask(run, 'two', null);
    }
    expect(workers.flatMap(w => w.requests('takt-witness'))).toHaveLength(1);
    expect(latest().progress_store.get()).toBeNull();
    expect(latest().alternatives.map(clock => clock.id)).toEqual(['takt_batches_observed_witness']);
    expect(latest().selected_alternative_index).toBe(0);
    expect(latest().is_running).toBe(false);
    expect(latest().error).toBeNull();
});

const witnessWorker = (run_id: number) => workers.find(worker =>
    worker.requests('takt-witness').some(request => request.runId === run_id));
function finishWitness(run_id: number, run: ClockAlternativeRunView | null = null) {
    witnessWorker(run_id)!.send({ type: 'task-completed', runId: run_id, taskId: 'takt-witness', run });
}

function finishShortPeriod(run_id: number, clock: ClockAlternativeView) {
    const worker = workers.find(worker => worker.requests('short-period').some(request => request.runId === run_id))!;
    worker.send({ type: 'short-period-completed', runId: run_id, run: { signature: 'short', alternatives: [clock] } });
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

    it('strips a stray pricing identity from a ticketed short clock', async () => {
        await initialize();
        setAutoFinish(false);
        generate(config, true);
        const id = answerPlan([remaining], { signature: 'primary', alternatives: [selectionClock('ordinary', 10)] });
        finishShortPeriod(id, { ...target(), id: 'short_period', proofIdentity: { id: 'short_period', clock_sha256: 'stray' } });
        const short = latest().alternatives.find(clock => clock.id === 'short_period');
        expect(short).toBeDefined();
        expect(short?.proofIdentity).toBeUndefined();
        expect(workers.flatMap(worker => worker.requests('priced-proof'))).toEqual([]);
    });

    it('keeps the sample and ends every worker without a proof request on default Generate', async () => {
        await initialize();
        generate();
        const count = workers.length;
        planSelection([target()]);
        expect(latest().is_running).toBe(false);
        expect(workers).toHaveLength(count);
        expect(workers.flatMap(worker => worker.requests('priced-proof'))).toEqual([]);
        expect(workers.flatMap(worker => worker.requests('core-end'))).toEqual(workers.map(() => ({ type: 'core-end' })));
        const selected = latest().alternatives[latest().selected_alternative_index];
        expect(statusOf(selected).proof?.text).toBe('Held in 4 sampled window cycles. Not proved for longer.');
    });

    it('publishes the sample, then merges only the selected ledger after Search deeper', async () => {
        vi.stubEnv('VITE_KEPLER_COMPARE', '1');
        onTestFinished(() => { vi.unstubAllEnvs(); });
        await initialize();
        generate(config, true);
        const run_id = planSelection([target(), selectionClock('other', 20)]);
        expect(latest().is_running).toBe(false);
        const requests = workers.flatMap(worker => worker.requests('priced-proof'));
        expect(requests).toEqual([{ type: 'priced-proof', runId: run_id, identity: target().proofIdentity }]);
        const index = latest().selected_alternative_index;
        const before = latest().alternatives;
        call(hook => hook.kepler!.compare());
        expect(statusOf(before[index]).proof?.status).toBe('sampled');
        workers[0].send({ type: 'priced-proof-completed', runId: run_id, identity: { ...target().proofIdentity, clock_sha256: 'other-hash' }, proof });
        expect(latest().alternatives).toBe(before);
        workers[0].send({ type: 'priced-proof-completed', runId: run_id, identity: target().proofIdentity, proof });
        expect(latest().kepler?.status).toBe('pending');
        expect(latest().selected_alternative_index).toBe(index);
        expect(latest().alternatives[1]).toBe(before[1]);
        expect(latest().alternatives[index]).toEqual({ ...before[index], assessment: { ...before[index].assessment, ...proof } });
        expect(statusOf(latest().alternatives[index]).proof?.text).toBe('Proved to repeat. Safe for 10 hours and more.');
    });

    it('retires a pending Find preview before the selected proof can contradict the sample', async () => {
        await initialize();
        generate(config, true);
        const worker = workers[0];
        const { runId } = worker.requests('plan').at(-1)!;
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
        await initialize();
        generate(config, true);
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
            await initialize();
            generate();
            const worker = workers[0];
            const { runId } = worker.requests('plan')[0];
            const { proofIdentity: identity, ...sample } = target();
            const ledger = mode === 'proved' ? proof.proof_ledger : mode === 'not tried'
                ? [sample.assessment.proof_ledger[0], { part: 'recovery', status: 'not_tried' }] as const
                : sample.assessment.proof_ledger;
            const clock = { ...sample, assessment: { ...sample.assessment, proof_ledger: ledger } };
            const region = task('region-layer', 'Repeated groups', { region_layer: true });
            worker.send({ type: 'planned', runId, context: { regions: {} } as ClockAlternativeContext,
                primarySignature: 'primary', tasks: [region], assumptions: { startDependenceRequested: false } });
            const priceable = mode === 'missing replay' || mode === 'missing pilot' || mode === 'empty owner';
            const absent = mode === 'missing evidence';
            const row = { controls: '{}', plan: 'full', required: !absent, priceable, proof: absent ? null : canonicalVerificationJson(ledger),
                origin: clock.id, lineage: [clock.id], ordinal: 0 };
            const saved = { wait: null, engine: mode === 'old engine' ? (ORDINARY_ENGINE_REVISION.startsWith('a') ? 'b' : 'a').repeat(64) : ORDINARY_ENGINE_REVISION, model: mode === 'old model' ? 'ordinary-1' : 'ordinary-v1',
                plan: 'full', rows: [row] };
            worker.send(Object.assign({ type: 'primary-completed' as const, runId,
                primary: { signature: 'primary', alternatives: [clock] },
                ...(mode === 'missing pilot' && { proofReplays: { 0: { identity, recipes: [null, null] } } }),
                ...(mode === 'empty owner' && { proofReplays: { 0: { identity: { ...identity, clock_sha256: '' },
                    recipes: [null, { request: 'recovery', baseline: true, witness: false }] } } }) },
            { resumeEvidence: { saved, deeper: structuredClone(saved) } }));
            expect(latest().skipped_searches.length).toBeGreaterThan(0);
            generate(config, true);
            const fresh = priceable || absent || mode === 'old model' || mode === 'old engine';
            expect(worker.requests('plan')).toHaveLength(fresh ? 2 : 1);
            if (fresh) {
                expect(latest().alternatives).toEqual([]);
                call(hook => hook.cancel());
            } else {
                const request = worker.requests('task').at(-1)!;
                expect(request.taskId).toBe(region.id);
                finishTask(request.runId, region.id, null);
                expect(latest().is_running).toBe(false);
                expect(latest().alternatives[0].assessment.proof_ledger).toEqual(ledger);
            }
            expect(worker.requests('priced-proof')).toHaveLength(0);
        });

    it('does not publish a refused proof replay or reuse its confirmation', async () => {
        cores(2);
        await initialize();
        const { proofIdentity: identity, ...sample } = target();
        const worker = workers[0];
        const context = { regions: {} } as ClockAlternativeContext;
        const region = task('region-layer', 'Repeated groups', { region_layer: true });
        generate();
        const { runId } = worker.requests('plan')[0];
        worker.send({ type: 'planned', runId, context, tasks: [region], primarySignature: 'p',
            assumptions: { startDependenceRequested: false } });
        worker.send({ type: 'find-confirmed', runId, confirmation: { clock: sample.id, windows: 'confirmed', ticks: 500 } });
        worker.send({ type: 'primary-completed', runId, primary: { signature: 'p', alternatives: [sample] },
            proofReplays: { 0: { identity, recipes: [null, { request: 'recovery', baseline: true, witness: false }] } } });
        probe.reject = '0/primary';
        generate(config, true);
        expect(probe.refused).toEqual(['0/primary']);
        expect(worker.requests('plan')).toHaveLength(2);
        const fresh = answerPlan([region], { signature: 'p', alternatives: [sample] }, { context });
        expect(worker.requests('task').at(-1)?.findPreviewPass).toBe(0);
        finishTask(fresh, region.id, null);
        expect(latest().alternatives[0].proofIdentity).toBeUndefined();
        expect(worker.requests('priced-proof')).toHaveLength(0);
        expect(latest().is_running).toBe(false);
    });

    it.each(['owner', 'recipe', 'ledger'])('rejects a changed %s after the worker captured proof evidence', async field => {
        cores(2);
        await initialize();
        const clock = structuredClone(target());
        const { proofIdentity: identity, ...sampled } = clock;
        const primary = { signature: 'primary', alternatives: [sampled] };
        const context = { regions: {} } as ClockAlternativeContext;
        const region = task('region-layer', 'Repeated groups', { region_layer: true });
        const recipes = [null, { request: 'recovery', baseline: true, witness: false }];
        generate();
        const original = workers[0];
        const default_id = original.requests('plan').at(-1)!.runId;
        expect(original.requests('plan').at(-1)?.keepProofReplay).toBe(true);
        original.send({ type: 'planned', runId: default_id, context, tasks: [region], primarySignature: primary.signature,
            assumptions: { startDependenceRequested: false } });
        original.send({ type: 'find-confirmed', runId: default_id, confirmation: { clock: clock.id, windows: 'confirmed', ticks: 500 } });
        const saved = { engine: ORDINARY_ENGINE_REVISION, model: 'ordinary-v1', wait: null, plan: 'full',
            rows: [{ origin: clock.id, ordinal: 0, lineage: [clock.id], controls: '{}', plan: 'full', priceable: true,
                required: true, proof: canonicalVerificationJson({ identity, recipes, ledger: sampled.assessment.proof_ledger }) }] };
        // Change the attachment in transit, before the hook clones the response.
        if (field === 'owner') Object.assign(identity, { clock_sha256: 'another-owner' });
        if (field === 'recipe') recipes[1]!.request = 'another-request';
        if (field === 'ledger') Object.assign(sampled.assessment, { proof_ledger: [...sampled.assessment.proof_ledger].reverse() });
        original.send({ type: 'primary-completed', runId: default_id, primary, proofReplays: { 0: { identity, recipes } },
            resumeEvidence: { saved, deeper: structuredClone(saved) } });
        generate(config, true);
        expect(original.requests('plan')).toHaveLength(2);
        expect(original.requests('priced-proof')).toHaveLength(0);
        expect(latest().alternatives).toEqual([]);
        call(hook => hook.cancel());
    });

    it('prices the same selected clock on Search deeper using the sample saved by default Generate', async () => {
        cores(2);
        await initialize();
        const clock = target();
        const { proofIdentity: identity, ...sampled } = clock;
        const primary = { signature: 'primary', alternatives: [sampled] };
        const context = { regions: {} } as ClockAlternativeContext;
        const region = task('region-layer', 'Repeated groups', { region_layer: true });
        const recipes = [null, { request: 'recovery', baseline: true, witness: false }];
        generate();
        const original = workers[0];
        const default_id = original.requests('plan').at(-1)!.runId;
        expect(original.requests('plan').at(-1)?.keepProofReplay).toBe(true);
        original.send({ type: 'planned', runId: default_id, context, tasks: [region], primarySignature: primary.signature,
            assumptions: { startDependenceRequested: false } });
        original.send({ type: 'find-confirmed', runId: default_id, confirmation: { clock: clock.id, windows: 'confirmed', ticks: 500 } });
        original.send({ type: 'primary-completed', runId: default_id, primary, proofReplays: { 0: { identity, recipes } } });
        expect(original.requests('priced-proof')).toHaveLength(0);
        expect(original.requests('core-end')).toEqual([{ type: 'core-end' }]);
        expect(latest().alternatives[0].proofIdentity).toBeUndefined();

        generate(config, true);
        expect(original.requests('plan')).toHaveLength(1);
        const resumed_task = original.requests('task').at(-1)!;
        expect(resumed_task.findPreviewPass).toBeUndefined();
        const resume_id = resumed_task.runId;
        finishTask(resume_id, region.id, null);
        expect(original.requests('priced-proof')).toEqual([{
            type: 'priced-proof', runId: resume_id, identity, replay: { ledger: clock.assessment.proof_ledger, recipes },
        }]);
        original.send({ type: 'priced-proof-completed', runId: resume_id, identity, proof });
        const resumed = latest().alternatives;

        generate(config, true);
        const fresh_primary = { ...primary, alternatives: [{ ...clock, assumptions: { ...clock.assumptions,
            overrides: { search_for_fewer_wake_ups: true } } }] };
        const fresh_id = answerPlan([region], fresh_primary, { planner: original, context });
        finishTask(fresh_id, region.id, null);
        expect(original.requests('priced-proof').at(-1)).toEqual({ type: 'priced-proof', runId: fresh_id, identity });
        original.send({ type: 'priced-proof-completed', runId: fresh_id, identity, proof });
        expect(comparable(latest().alternatives)).toEqual(comparable(resumed));
    });

    it('runs a check on a replacement while the former check worker is pricing a proof', async () => {
        await initialize();
        generate(config, true);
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
    it('publishes the ordinary clock before requesting a copyable short clock', async () => {
        await initialize();
        setAutoFinish(false);
        generate();
        expect(workers.flatMap(worker => worker.requests('short-period'))).toHaveLength(0);
        const run_id = answerPlan([remaining], { signature: 'primary', alternatives: [selectionClock('ordinary', 10)] });
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary']);
        expect(workers.flatMap(worker => worker.requests('short-period'))).toHaveLength(1);
        finishShortPeriod(run_id, { ...selectionClock('short_period', 0), blueprintString: 'short-blueprint' });
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary', 'short_period']);
        expect(latest().is_running).toBe(true);
        call(hook => hook.selectAlternative(1));
        expect(latest().blueprint_string).toBe('short-blueprint');
        expect(latest().alternatives[latest().recommended_index!]?.id).toBe('ordinary');
    });

    it('leaves the only clock unselected when the run completes with just a short clock', async () => {
        await initialize();
        setAutoFinish(false);
        generate();
        const run_id = answerPlan([]);
        finishWitness(run_id);
        finishShortPeriod(run_id, selectionClock('short_period', 0));
        expect(latest().is_running).toBe(false);
        expect(latest().selected_alternative_index).toBe(-1);
    });

    it('requests the short clock after the first ordinary clock even when that clock does not hold', async () => {
        await initialize();
        setAutoFinish(false);
        generate();
        const primary = selectionClock('ordinary', 10);
        const run_id = answerPlan([remaining], { signature: 'primary', alternatives: [
            { ...primary, verdict: 'unstable', assessment: { ...primary.assessment, holds: false } },
        ] });
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary']);
        expect(workers.flatMap(worker => worker.requests('short-period'))).toHaveLength(1);
        finishShortPeriod(run_id, selectionClock('short_period', 0));
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary', 'short_period']);
        expect(latest().alternatives[latest().recommended_index!]?.id).toBe('ordinary');
        finishTask(run_id, remaining.id, { signature: 'next', alternatives: [selectionClock('holding', 4)] });
        expect(workers.flatMap(worker => worker.requests('short-period'))).toHaveLength(1);
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary', 'holding', 'short_period']);
        expect(latest().alternatives[latest().recommended_index!]?.id).toBe('holding');
    });

    it('requests the short clock once after the ordinary search when no ordinary clock has enable windows', async () => {
        await initialize();
        setAutoFinish(false);
        generate();
        const primary = selectionClock('ordinary', 10);
        const unclocked: ClockAlternativeView = { ...primary, verdict: 'unstable', assessment: { ...primary.assessment, holds: false },
            ranking: { ...primary.ranking, no_enable_windows: true, meets_target_rate: false, holds_expected_output: false } };
        const shortRequests = () => workers.flatMap(worker => worker.requests('short-period'));
        const run_id = answerPlan([remaining], { signature: 'primary', alternatives: [unclocked] });
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary']);
        expect(shortRequests()).toHaveLength(0);
        finishTask(run_id, remaining.id, { signature: 'next', alternatives: [{ ...unclocked, id: 'second' }] });
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary', 'second']);
        expect(shortRequests()).toHaveLength(0);
        finishWitness(run_id);
        expect(shortRequests()).toHaveLength(1);
        expect(latest().is_running).toBe(true);
        finishShortPeriod(run_id, selectionClock('short_period', 0));
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary', 'second', 'short_period']);
        expect(shortRequests()).toHaveLength(1);
        expect(latest().is_running).toBe(false);
    });

    it('requests the short clock after a task publishes a holding clock while the primary is pending', async () => {
        await initialize();
        setAutoFinish(false);
        generate();
        const planner = workers[0];
        const { runId } = planner.requests('plan').at(-1)!;
        planner.send({ type: 'planned', runId, primarySignature: 'primary', context: {} as ClockAlternativeContext,
            assumptions: { startDependenceRequested: false }, tasks: [remaining] });
        expect(workers.flatMap(worker => worker.requests('short-period'))).toHaveLength(0);
        finishTask(runId, remaining.id, { signature: 'first', alternatives: [selectionClock('ordinary', 10)] });
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary']);
        expect(workers.flatMap(worker => worker.requests('short-period'))).toHaveLength(1);
        finishShortPeriod(runId, selectionClock('short_period', 0));
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['ordinary', 'short_period']);
        expect(latest().is_running).toBe(true);
    });

    it.each([false, true])('takes the same conditional search with a short row present=%s', async present => {
        await initialize();
        setAutoFinish(!present);
        generate();
        const primary = selectionClock('ordinary', 10);
        const run_id = answerPlan([task('conditional', 'Conditional', { only_when_needed: true })], {
            signature: 'primary',
            alternatives: [{ ...primary, qualification: { qualifies: false, labels: [] }, verdict: 'no recovery', ranking: { ...primary.ranking, meets_target_rate: false } }],
        });
        if (present) finishShortPeriod(run_id, selectionClock('short_period', 0));
        expect(workers.flatMap(worker => worker.requests('task')).map(request => request.taskId)).toEqual(['conditional']);
        finishTask(run_id, 'conditional', { signature: 'found', alternatives: [selectionClock('found', 4)] });
        expect(latest().alternatives.filter(clock => clock.id !== 'short_period').map(({ id, verdict }) => ({ id, verdict })))
            .toEqual([{ id: 'ordinary', verdict: 'no recovery' }, { id: 'found', verdict: 'stable' }]);
    });

    it('keeps progress cleared when the next output pass fails synchronously', async () => {
        await initialize();
        generate();
        for (const worker of workers) {
            const post = worker.postMessage.bind(worker);
            worker.postMessage = message => {
                post(message);
                if (message.type === 'plan' && message.outputSwingWait === 300)
                    worker.send({ type: 'error', runId: message.runId, message: 'retry failed' });
            };
        }
        const pass = { limit: { through_count: 4, wait: 900, swing_ticks: 1200, placement: 'after' }, wait: 0 };
        const clock = { ...selectionClock('ordinary', 10), judged_output_wait: 300 };
        answerPlan([], { signature: 'primary', alternatives: [clock] }, {
            context: { output_swing_pass: pass, swings: 1, window_cycle_ticks: 60 } as unknown as ClockAlternativeContext,
        });
        expect(latest().error).toBe('retry failed');
        expect(latest().progress_store.get()).toBeNull();
    });

    it.each([false, true])('retries the same output wait with a qualifying short row present=%s', async present => {
        await initialize();
        setAutoFinish(!present);
        generate();
        const pass = { limit: { through_count: 4, wait: 900, swing_ticks: 1200, placement: 'after' }, wait: 0 };
        const legacy = { ...selectionClock('ordinary', 10), judged_output_wait: 300 };
        const run_id = answerPlan([], { signature: 'primary', alternatives: [legacy] }, {
            context: { output_swing_pass: pass, swings: 1, window_cycle_ticks: 60 } as unknown as ClockAlternativeContext,
        });
        if (present) finishShortPeriod(run_id, { ...selectionClock('short_period', 0), judged_output_wait: 0 });
        const retry = workers.flatMap(worker => worker.requests('plan')).find(request => request.outputSwingWait === 300);
        expect(retry).toMatchObject({ runId: run_id, outputSwingWait: 300 });
        expect(workers.flatMap(worker => worker.requests('short-period'))).toHaveLength(1);
    });

    it('keeps the clocks that could not be made in the order of their tasks, whichever finishes first', async () => {
        await initialize();
        generate();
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
        await initialize();
        generate();
        const run_id = answerPlan([task('first', 'First'), task('second', 'Second')]);
        const finish = (task_id: string) => finishTask(run_id, task_id, { signature: 'same-clock', alternatives: [selectionClock(task_id, 1)] });
        finish('second');
        expect(latest().is_running).toBe(true);
        finish('first');
        expect(latest().is_running).toBe(false);
        expect(latest().alternatives.map(alternative => alternative.id)).toEqual(['first']);
    });
    it('shares completed assessments without hiding an earlier display alias', async () => {
        for (const later_first of [false, true]) {
            cores(2);
            await initialize();
            generate();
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
            expect(latest().alternatives.map(alternative => alternative.id)).toEqual(['first']);
            rendered.unmount();
            workers.length = 0;
        }
    });
    it.each(['different build', 'deeper search'])('selects the new recommendation instead of a reused clock id for %s', async kind => {
        await initialize();
        const recommended = selectionClock('recommended', 1), other = selectionClock('other', 10);
        generate();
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
        await initialize();
        generate();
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

    it('keeps the manual choice through consecutive intermediate publications before another render', async () => {
        await initialize();
        generate();
        const run_id = answerPlan([...two_tasks, task('three', 'Three')],
            { signature: 'primary', alternatives: [selectionClock('initial-best', 5), selectionClock('inspected', 10)] });
        call(hook => hook.selectAlternative(1));
        const running = workers.flatMap(worker => worker.requests('task')).filter(request => request.runId === run_id);
        act(() => running.forEach(({ taskId }, index) =>
            finishTask(run_id, taskId, { signature: `arrival-${index}`, alternatives: [selectionClock(`better-${index}`, index + 1)] })));
        const shown = latest();
        expect(shown.is_running).toBe(true);
        expect(shown.alternatives[shown.selected_alternative_index].id).toBe('inspected');
        expect(shown.pending_alternatives).toEqual(['Three']);
        expect(shown.generation_assumptions?.complete).toBe(false);
    });

    it('clears the entire result view and starts the next generation with fresh metadata', async () => {
        await initialize();
        generate(config, true);
        planSelection([selectionClock('partial', 1)], true);
        call(hook => hook.cancel());
        expect(latest()).toMatchObject({ stopped_early: true, searched_deeper: true });
        call(hook => hook.clearResults());
        expect(latest()).toMatchObject({ generation_assumptions: null, alternatives: [], selected_alternative_index: 0,
            pending_alternatives: [], skipped_searches: [], searched_deeper: false, pick_rule: null,
            generated_for: null, stopped_early: false, pick_gone: null });
        generate();
        expect(latest()).toMatchObject({ generation_assumptions: null, alternatives: [], selected_alternative_index: 0,
            pending_alternatives: [], skipped_searches: [], searched_deeper: false, stopped_early: false, pick_gone: null });
        expect(latest().generated_for).not.toBeNull();
        expect(latest().pick_rule).not.toBeNull();
    });

    it('restores the previous manual pick when cancelling with partial results', async () => {
        await initialize();
        const clocks = [selectionClock('recommended', 1), selectionClock('other', 10)];
        generate();
        planSelection(clocks);
        call(hook => hook.selectAlternative(1));
        generate();
        const { runId } = workers[0].requests('plan').at(-1)!;
        const id = { run: String(runId), task: 'primary', pass: 0, attempt: 1, windows: 'test windows' };
        workers[0].send({ type: 'find-preview', runId, preview: { type: 'issued', id, copies: 1, items_per_second: 2, ticks: 10 } });
        expect(latest().find_previews).toHaveLength(1);
        planSelection(clocks, true);
        call(hook => hook.cancel());
        expect(latest().selected_alternative_index).toBe(1);
        expect(latest().alternatives[1].id).toBe('other');
        expect(latest().last_stop?.kept).toBe('previous');
        expect(latest().find_previews).toEqual([]);
    });

    it('shows the current preview or the last withdrawal until a confirmed clock is listed', async () => {
        await initialize();
        generate();
        const worker = workers[0];
        const { runId } = worker.requests('plan').at(-1)!;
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
        worker.send({ type: 'find-confirmed', runId, confirmation: { clock: 'qualifying', windows: 'confirmed', ticks: 500 } });
        answerPlan(two_tasks, { signature: 'qualifying', alternatives: [selectionClock('qualifying', 1)] });
        expect(latest().is_running).toBe(true);
        expect(latest().find_previews).toEqual([]);
    });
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
        expect(latest().alternatives.map(a => a.id)).toEqual(['swings-1']);
        expect(latest().is_running).toBe(true);
        expect(latest().generation_assumptions?.complete).toBe(false);
        expect(latest().pending_alternatives).toEqual(['Euclidean Swings', '2 output swings per output cycle']);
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
        await initialize();
        generate();
        const planner = workers[0];
        const { runId } = planner.requests('plan').at(-1)!;
        // a primary clock whose planning run moved nothing is not listed: the planner sends no signature for it
        planner.send({ type: 'planned', runId, primarySignature: null, context: {} as ClockAlternativeContext,
            assumptions: { startDependenceRequested: false }, tasks: [task('one', 'One')] });
        const request = workers.flatMap(w => w.requests('task')).find(m => m.runId === runId);
        expect(request?.taskId).toBe('one');
        expect(request!.assessedSignatures).toEqual([]);
    });

    it('reports both kinds of work and finishes after both in either order', async () => {
        for (const first of ['task', 'primary'] as const) {
            await initialize();
            generate();
            const planner = workers[0];
            const { runId } = planner.requests('plan').at(-1)!;
            planner.send({ type: 'planned', runId, primarySignature: 'primary-clock', context: {} as ClockAlternativeContext,
                assumptions: { startDependenceRequested: false }, tasks: [task('one', 'One')] });
            // the planning worker is still busy: the task goes to another one, told which clock the primary assesses
            expect(planner.requests('task')).toHaveLength(0);
            const request = workers.flatMap(w => w.requests('task')).find(m => m.runId === runId)!;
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
            const done = latest();
            expect(done.is_running).toBe(false);
            expect(done.alternatives.map(it => it.id)).toEqual(['primary']);
            rendered.unmount();
            workers.length = 0;
        }
    });

    describe('a fallback, a clock for another belt than the config\'s', () => {
        const unstable = (id: string) => {
            const clock = selectionClock(id, 1);
            return { ...clock, qualification: { qualifies: false, labels: [] }, verdict: 'unstable', ranking: { ...clock.ranking, meets_target_rate: false } } as ClockAlternativeView;
        };
        const fallback = task('planned-moving-belt', 'Batched swings, moving belt', { only_when_needed: true, fallback: true });
        /** A search on every build, then one only when needed, then the fallback */
        const searches = [task('one', 'One'), task('derived', 'Observed windows', { only_when_needed: true }), fallback];
        /** Generates with these tasks: the ids of those sent to a worker so far, and a task's end with this clock (none when null) */
        const start = (tasks: ClockAlternativeTask[]) => {
            generate();
            const run_id = answerPlan(tasks);
            const requested = () => taskRequests(run_id).map(m => m.taskId);
            const finish = (task_id: string, clock: ClockAlternativeView | null) => finishTask(run_id, task_id, clock && { signature: task_id, alternatives: [clock] });
            return { requested, finish };
        };

        it('runs after the searches, while no clock made before it can be selected as stable', async () => {
            await initialize();
            const { requested, finish } = start(searches);
            expect(requested()).not.toContain('derived');
            finish('one', unstable('one'));
            expect(requested()).toContain('derived');
            expect(requested()).not.toContain('planned-moving-belt');
            finish('derived', null);
            expect(requested()).toContain('planned-moving-belt');
            finish('planned-moving-belt', selectionClock('planned-moving-belt', 1));
            const done = latest();
            expect(done.is_running).toBe(false);
            expect(done.skipped_searches).toEqual([]);
            expect(done.alternatives[done.selected_alternative_index].id).toBe('planned-moving-belt');
        });

        it('is left out with the searches, and not listed among them, when a clock made before it is stable', async () => {
            await initialize();
            const { requested, finish } = start(searches);
            // of no wake-ups: no search can improve on it (a stable clock with wake-ups on a short window cycle is searched past)
            finish('one', selectionClock('one', 0));
            const done = latest();
            expect(requested()).not.toContain('derived');
            expect(requested()).not.toContain('planned-moving-belt');
            expect(done.is_running).toBe(false);
            expect(done.pending_alternatives).toEqual([]);
            expect(done.skipped_searches).toEqual(['Time-Study Windows']);
        });

        it('waits for the searches the config runs on every build, and is left out when one of them is stable', async () => {
            await initialize();
            const { requested, finish } = start([task('derived', 'Observed windows'), fallback]);
            expect(requested()).toEqual(['derived']);
            finish('derived', selectionClock('derived', 1));
            expect(requested()).toEqual(['derived']);
            expect(latest().is_running).toBe(false);
            expect(latest().skipped_searches).toEqual([]);
        });
    });

    describe('a swing count whose wake-ups the long run cannot count', () => {
        const unstable = (id: string) => {
            const clock = selectionClock(id, 1);
            return { ...clock, qualification: { qualifies: false, labels: [] }, verdict: 'unstable', ranking: { ...clock.ranking, meets_target_rate: false } } as ClockAlternativeView;
        };
        const uncounted = (id: string) => {
            const clock = selectionClock(id, 1);
            return { ...clock, ranking: { ...clock.ranking, wake_ups_per_minute: null }, assessment: { ...clock.assessment, wake_ups_per_minute: null } } as ClockAlternativeView;
        };
        const fallback = task('planned-moving-belt', 'Batched swings, moving belt', { only_when_needed: true, fallback: true });
        const wake_less = task('swings-99', 'Takt Batches: 99 output swings each output cycle', { only_when_needed: true, fallback: true, wake_less_fallback: true });
        const start = (tasks: ClockAlternativeTask[], context = {} as ClockAlternativeContext) => {
            generate();
            const run_id = answerPlan(tasks, null, { context });
            const requested = () => taskRequests(run_id).map(m => m.taskId);
            const finish = (task_id: string, clocks: ClockAlternativeView[] | null) => finishTask(run_id, task_id, clocks && { signature: task_id, alternatives: clocks });
            return { requested, finish };
        };

        it('runs after the other fallbacks, while no stable clock with counted wake-ups is on offer', async () => {
            await initialize();
            const { requested, finish } = start([task('one', 'One'), fallback, wake_less]);
            finish('one', [unstable('one')]);
            expect(requested()).toContain('planned-moving-belt');
            expect(requested()).not.toContain('swings-99');
            finish('planned-moving-belt', null);
            expect(requested()).toContain('swings-99');
            finish('swings-99', [selectionClock('swings-99', 1)]);
            expect(latest().skipped_searches).toEqual([]);
        });

        it('runs where the only stable clock counts no wake-ups, and is left out, not listed as skipped, where one counts them', async () => {
            await initialize();
            const first = start([task('one', 'One'), wake_less]);
            first.finish('one', [uncounted('one')]);
            expect(first.requested()).toContain('swings-99');
            first.finish('swings-99', [uncounted('swings-99')]);
            const second = start([task('one', 'One'), wake_less]);
            second.finish('one', [selectionClock('one', 1)]);
            expect(second.requested()).toEqual(['one']);
            const done = latest();
            expect(done.skipped_searches).toEqual([]);
            expect(done.pending_alternatives).toEqual([]);
            expect(done.alternatives.map(it => it.id)).not.toContain('swings-99');
        });

        it('runs in an output swing pass where the clock with counted wake-ups does not qualify at its wait', async () => {
            await initialize();
            const pass = { limit: { through_count: 4, wait: 600, swing_ticks: 1200, placement: 'after' }, wait: 600 };
            const { requested } = start([task('one', 'One'), wake_less], { output_swing_pass: pass } as unknown as ClockAlternativeContext);
            const late = { ...selectionClock('one', 1), judged_output_wait: 900, insights: [] } as unknown as ClockAlternativeView;
            const early = { ...uncounted('one-long'), judged_output_wait: 300, insights: [] } as unknown as ClockAlternativeView;
            finishTask(workers.flatMap(w => w.requests('task')).at(-1)!.runId, 'one', { signature: 'one', alternatives: [late, early] });
            expect(requested()).toContain('swings-99');
        });
    });

    describe('deferred lower output swing counts', () => {
        const unstable = (id: string) => {
            const clock = selectionClock(id, 1);
            return { ...clock, qualification: { qualifies: false, labels: [] }, verdict: 'unstable', ranking: { ...clock.ranking, meets_target_rate: false } } as ClockAlternativeView;
        };
        const uncounted = (id: string) => {
            const clock = selectionClock(id, 1);
            return { ...clock, ranking: { ...clock.ranking, wake_ups_per_minute: null }, assessment: { ...clock.assessment, wake_ups_per_minute: null } } as ClockAlternativeView;
        };
        const first_batch = task('one', 'One');
        const deferred_one = task('swings-100', 'Takt Batches: 100 output swings each output cycle', { only_when_needed: true, deferred_lower_swings: true });
        const deferred_two = task('swings-96', 'Takt Batches: 96 output swings each output cycle', { only_when_needed: true, deferred_lower_swings: true });
        const search = task('full-hand', 'Pitch Pickups', { only_when_needed: true });
        const fallback = task('planned-moving-belt', 'Batched swings, moving belt', { only_when_needed: true, fallback: true });
        const wake_less = task('swings-99', 'Takt Batches: 99 output swings each output cycle', { only_when_needed: true, fallback: true, wake_less_fallback: true });
        const per_branch = task('per-branch', 'Coordinated sources', { coordinated_sources: true });
        const full_tasks = [first_batch, deferred_one, deferred_two, search, fallback, wake_less, per_branch];

        const start = (tasks: ClockAlternativeTask[] = full_tasks, context = { window_cycle_ticks: 1200 } as ClockAlternativeContext) => {
            generate();
            const run_id = answerPlan(tasks, null, { context });
            const requests = () => taskRequests(run_id);
            const requested = () => requests().map(m => m.taskId);
            const finish = (task_id: string, clocks: ClockAlternativeView[] | null) => finishTask(run_id, task_id, clocks && { signature: task_id, alternatives: clocks });
            return { run_id, requests, requested, finish };
        };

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
            finish('two', [{ ...selectionClock('two', 1), qualification: { qualifies: false, failed_clause: 'one_copy_recovery', labels: [] } }]);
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
            finish('one', [{ ...selectionClock('first', 1), qualification: { qualifies: false, failed_clause: 'one_copy_recovery', labels: [] } }]);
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

        it.each([true, false])('keeps the same stop and aliases with the short reply first: %s', async early => {
            cores(4);
            setAutoFinish(early);
            await initialize(true);
            const { run_id, finish, requests } = start(two_tasks, { initial_task_ids: ['two', 'one'] } as ClockAlternativeContext);
            finish('two', [{ ...selectionClock('two', 1), qualification: { qualifies: false, failed_clause: 'one_copy_recovery', labels: [] } }]);
            expect(requests().find(r => r.taskId === 'one')?.assessedSignatures).toEqual(['primary', 'two']);
            finish('one', [selectionClock('one', 4)]);
            if (!early) workers.forEach(w => w.finishEmptyShortPeriod());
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
            finishTask(run_id, 'one', { signature: 'one', alternatives: [{ ...clock, qualification: { qualifies: false, failed_clause: 'one_copy_recovery', labels: [] } }] });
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
            const pass = { limit: { through_count: 4, wait: 600, swing_ticks: 1200, placement: 'after' }, wait: 600 };
            const { requests, requested } = start(full_tasks, { window_cycle_ticks: 1200, output_swing_pass: pass } as unknown as ClockAlternativeContext);
            const late = { ...selectionClock('one', 1), judged_output_wait: 900, insights: [] } as unknown as ClockAlternativeView;
            const early = { ...uncounted('one-long'), judged_output_wait: 300, insights: [] } as unknown as ClockAlternativeView;
            finishTask(workers.flatMap(w => w.requests('task')).at(-1)!.runId, 'one', { signature: 'one', alternatives: [late, early] });
            expect(requested()).toEqual(['one', deferred_one.id, deferred_two.id]);
            expect(requests().filter(it => it.taskId === deferred_one.id || it.taskId === deferred_two.id).every(it => it.confirmationCut === undefined)).toBe(true);
        });
    });

    describe('the stable clock a search is cut against', () => {
        const unstable = (id: string) => {
            const clock = selectionClock(id, 1);
            return { ...clock, qualification: { qualifies: false, labels: [] }, verdict: 'unstable', ranking: { ...clock.ranking, meets_target_rate: false } } as ClockAlternativeView;
        };
        const tasks = [task('one', 'One'), task('derived', 'Observed windows', { only_when_needed: true }),
            task('shifted-swings', 'Shifted swings', { only_when_needed: true }),
            task('planned-moving-belt', 'Batched swings, moving belt', { only_when_needed: true, fallback: true }),
            task('per-branch', 'Coordinated sources', { coordinated_sources: true }), task('region-layer', 'One group\'s clock', { region_layer: true })];
        const search_ids = ['derived', 'shifted-swings'];
        /** Generates with `tasks` on a build with repeated groups: the requests sent so far, and a task's end with this clock */
        const start = () => {
            generate();
            const run_id = answerPlan(tasks, null, { context: { regions: {} } as ClockAlternativeContext });
            const requests = () => taskRequests(run_id);
            const finish = (task_id: string, clock: ClockAlternativeView) => finishTask(run_id, task_id, { signature: task_id, alternatives: [clock] });
            return { requests, finish };
        };

        // 2 cores run the searches one after another, 4 side by side
        it.each([2, 4] as const)(
            'is the stable clock on offer when the searches start, sent to each search whatever order they finish in, and to no other task (%i cores)',
            async (count) => {
                cores(count);
                await initialize();
                const { requests, finish } = start();
                expect(requests().map(it => it.taskId)).toEqual(['one']);
                finish('one', selectionClock('one', 10));
                // each search that finishes lists a stable clock with fewer wake-ups than the one on offer when they started; the
                // last one sent finishes first (side by side, the later search finishes before the earlier one)
                const finished: string[] = [];
                for (let at = 0; at < search_ids.length; at++) {
                    const pending = requests().map(it => it.taskId).filter(id => search_ids.includes(id) && !finished.includes(id));
                    const id = pending[pending.length - 1];
                    finish(id, selectionClock(id, 5 - at));
                    finished.push(id);
                }
                // Then the per-branch clock decides whether there is still a reason to run the region step.
                finish('per-branch', selectionClock('per-branch', 2));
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
            cores(2);
            await initialize();
            const { requests, finish } = start();
            finish('one', unstable('one'));
            for (let at = 0; at < search_ids.length; at++) {
                const next = requests().at(-1)!.taskId;
                expect(search_ids).toContain(next);
                finish(next, unstable(next));
            }
            expect(requests().map(it => it.taskId)).toContain('planned-moving-belt');
            expect(requests().every(it => it.confirmationCut === undefined)).toBe(true);
        });

        it('sends the assessed signatures whose runs list only stable clocks', async () => {
            cores(2);
            await initialize();
            const { requests, finish } = start();
            finish('one', selectionClock('one', 10));
            const first = requests().at(-1)!;
            expect(first.confirmationCut?.stableSignatures).toEqual(['one']);
            finish(first.taskId, unstable(first.taskId));
            const second = requests().at(-1)!;
            expect(search_ids).toContain(second.taskId);
            expect(second.assessedSignatures).toEqual(expect.arrayContaining(['one']));
            // the first search lists a clock that is not stable: it is assessed (where it comes before), never sent as stable
            expect(second.confirmationCut?.stableSignatures).toEqual(['one']);
        });
    });

    describe('the per-branch clock', () => {
        const coordinated_sources = task('per-branch', 'Coordinated sources', { coordinated_sources: true });
        const part = (alternative_id: string) => ({ name: alternative_id, alternative_id, verdict: 'stable' as const, window_cycle_ticks: 10,
            windows: { 'inserter:1': [{ start: 0, end: alternative_id.length }] }, counted: true });

        it('uses refused parts in task order without listing or assessing either refused task', async () => {
            await initialize();
            generate();
            const run_id = answerPlan(two_tasks.concat(coordinated_sources), {
                signature: 'primary', alternatives: [selectionClock('primary', 3)], parts: [part('primary')],
            });
            const way = (name: string, start: number) => ({ name, window_cycle_ticks: 5, counted: false,
                windows: { 'inserter:1': [{ start, end: start + 1 }] } });
            const first = way('staged', 1), second = way('compact', 3);
            const refusal = { id: 'two', label: 'Two', reason: 'Original planning refusal' };
            finishTask(run_id, 'two', null, { compositionParts: [second], notMade: [refusal] });
            finishTask(run_id, 'one', null, { compositionParts: [first] });
            const request = workers.flatMap(w => w.requests('task')).find(m => m.taskId === 'per-branch');
            expect(request?.coordinatedSources?.parts).toMatchObject([part('primary'), first, second]);
            expect(request?.assessedSignatures).toEqual(['primary']);
            finishTask(run_id, 'per-branch', null);
            expect(latest().alternatives.map(it => it.id)).toEqual(['primary']);
            expect(latest().not_made).toContainEqual(refusal);
        });

        it('runs last, after the searches, with the parts of every run and the clock they recommend, and is not a skipped search', async () => {
            await initialize();
            generate();
            const run_id = answerPlan([task('one', 'One'), task('derived', 'Observed windows', { only_when_needed: true }), coordinated_sources]);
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
            await initialize();
            generate();
            const run_id = answerPlan([task('one', 'One'), task('two', 'Two'), coordinated_sources]);
            const requests = () => taskRequests(run_id);
            const on = (id: string, ticks: number) => ({ ...part(id), window_cycle_ticks: ticks });
            finishTask(run_id, 'two', { signature: 'two', alternatives: [selectionClock('two', 5)], parts: [on('two', 5)] });
            finishTask(run_id, 'one', { signature: 'one', alternatives: [selectionClock('one', 3)], parts: [on('one', 10)] });
            const sent = requests().find(m => m.taskId === 'per-branch');
            expect(sent?.coordinatedSources).toEqual({ recommended_id: 'one', window_cycle_ids: ['one', 'two'], parts: [on('one', 10), on('two', 5)] });
        });

        it('runs the region step in deeper mode, from the clock every run before it recommends', async () => {
            await initialize();
            generate(config, true);
            const regions = { orbits: [{ kind: 'orbit' as const, orbit: { group: 'machine:4', anchor: ['machine:4'], regions: [], maps: [{}, {}] } }],
                copies_conversion: 'not-repeated' as const };
            const run_id = answerPlan([task('one', 'One'), coordinated_sources, task('region-layer', 'One group\'s clock on every repeated group', { region_layer: true })],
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

        it('offers a deferred region step and resumes with the independent slots already made', async () => {
            cores(2);
            await initialize();
            generate();
            const label = "One group's clock on every repeated group";
            const region = task('region-layer', label, { region_layer: true });
            const context = { regions: {} } as ClockAlternativeContext;
            const signature = (clock: string, deeper = false) => JSON.stringify({ clock, config: {
                overrides: { lcm: 2, ...(deeper && { search_for_fewer_wake_ups: true }) },
            } });
            const primary = { signature: signature('primary'), alternatives: [selectionClock('primary', 10)] };
            const run_id = answerPlan([remaining, region], primary, { context });
            expect(workers[0].requests('task').at(-1)?.findPreviewPass).toBe(0);
            workers[0].send({ type: 'find-confirmed', runId: run_id, confirmation: { clock: 'fast', windows: 'confirmed', ticks: 500 } });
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
            expect(latest().alternatives.map(clock => clock.id)).toEqual(['primary', 'fast', 'clock_region']);
        });

        it('keeps a confirmation when Search deeper reuses an earlier slot with the same signature', async () => {
            cores(2);
            await initialize();
            const earlier = task('swings-4', 'Four swings');
            const confirms_first = task('swings-1', 'One swing');
            const region = task('region-layer', 'Repeated groups', { region_layer: true });
            const context = { regions: {} } as ClockAlternativeContext;
            const signature = 'shared-clock';
            const worker = workers[0];

            generate();
            const default_id = answerPlan([earlier, confirms_first, region], null, { context });
            expect(worker.requests('task').map(request => request.taskId)).toEqual([confirms_first.id]);
            const one_swing = selectionClock('one-swing', 5);
            worker.send({ type: 'find-confirmed', runId: default_id, confirmation: { clock: one_swing.id, windows: 'confirmed', ticks: 500 } });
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
            expect(latest().alternatives.map(clock => clock.id)).toEqual([four_swings.id]);
            // With its signature already assessed, the worker merges this task away without confirming again.
            finishTask(resumed.runId, confirms_first.id, { signature, alternatives: [] });
            const lifted = worker.requests('task').at(-1)!;
            expect(lifted).toMatchObject({ runId: resumed.runId, taskId: region.id });
            expect(lifted.findPreviewPass).toBeUndefined();
            finishTask(resumed.runId, region.id, null);
            expect(latest().is_running).toBe(false);
        });

        it('matches fresh deeper results after out-of-order replies and a short attempt triggered by an unstable clock', async () => {
            cores(4);
            await initialize();
            setAutoFinish(false);
            const [first, second] = two_tasks;
            const region = task('region-layer', 'Repeated groups', { region_layer: true });
            const tasks = [first, second, region];
            const context = { regions: {} } as ClockAlternativeContext;
            const unstable = (id: string) => {
                const clock = selectionClock(id, 10);
                return { ...clock, verdict: 'unstable' as const, assessment: { ...clock.assessment, holds: false },
                    ranking: { ...clock.ranking, meets_target_rate: false, holds_expected_output: false } };
            };
            const run = (clock: ClockAlternativeView, deeper = false) => ({
                signature: clock.id,
                alternatives: [{ ...clock, assumptions: { ...clock.assumptions,
                    ...(deeper && { overrides: { search_for_fewer_wake_ups: true } }) } }],
            });
            const primary = unstable('primary');
            const later = unstable('later');
            const earlier = selectionClock('earlier', 5);
            const short = { ...selectionClock('short_period', 0), blueprintString: 'short-blueprint' };
            const lifted = { ...selectionClock('earlier_region', 2), blueprintString: 'region-blueprint' };
            const requests = () => workers.flatMap(worker => worker.requests('task'));
            const shortRequests = () => workers.flatMap(worker => worker.requests('short-period'));
            const view = () => {
                expect(latest().is_running).toBe(false);
                const { alternatives, blueprint_string, selected_alternative_index, recommended_index,
                    skipped_searches, not_made, generation_assumptions, searched_deeper } = latest();
                return { alternatives: comparable(alternatives), blueprintString: blueprint_string, selectedAlternativeIndex: selected_alternative_index, recommendedIndex: recommended_index,
                    skippedSearches: skipped_searches, notMade: not_made, generationAssumptions: generation_assumptions, searchedDeeper: searched_deeper };
            };

            generate();
            const planner = workers[0];
            const default_id = planner.requests('plan').at(-1)!.runId;
            planner.send({ type: 'planned', runId: default_id, context, tasks, primarySignature: primary.id,
                assumptions: { startDependenceRequested: false } });
            expect(workers.filter(worker => worker.requests('task').some(request => request.runId === default_id))).toHaveLength(2);
            expect(requests().filter(request => request.runId === default_id).map(request => request.assessedSignatures))
                .toEqual([[primary.id], [primary.id]]);
            finishTask(default_id, second.id, run(later));
            expect(shortRequests().map(request => request.runId)).toEqual([default_id]);
            finishShortPeriod(default_id, short);
            planner.send({ type: 'primary-completed', runId: default_id, primary: run(primary) });
            finishTask(default_id, first.id, run(earlier));
            expect(view().skippedSearches).toEqual(["One group's clock on every repeated group"]);

            generate(config, true);
            const resumed_request = requests().find(request => request.runId !== default_id)!;
            const resumed_id = resumed_request.runId;
            expect(resumed_request).toMatchObject({ taskId: second.id, assessedSignatures: [primary.id, earlier.id] });
            expect(shortRequests().map(request => request.runId)).toEqual([default_id]);
            expect(latest().alternatives.map(clock => clock.id)).toContain(short.id);
            finishTask(resumed_id, second.id, run(later, true));
            finishTask(resumed_id, region.id, run(lifted, true));
            const resumed = view();

            generate(config, true);
            const fresh_id = answerPlan(tasks, run(primary, true), { context });
            finishTask(fresh_id, first.id, run(earlier, true));
            finishShortPeriod(fresh_id, run(short, true).alternatives[0]);
            finishTask(fresh_id, second.id, run(later, true));
            finishTask(fresh_id, region.id, run(lifted, true));
            expect(view()).toEqual(resumed);
        });

        it('reports the fresh deeper progress stages and counts when slots are reused', async () => {
            cores(2);
            await initialize();
            const first = task('swings-1', 'One swing');
            const derived = task('derived', 'Observed', { only_when_needed: true });
            const second = task('swings-2', 'Two swings');
            const region = task('region-layer', 'Repeated groups', { region_layer: true });
            const context = { window_cycle_ticks: 1000, regions: {} } as ClockAlternativeContext;
            const primary = { signature: 'primary', alternatives: [selectionClock('primary', 10)] };
            const one = { signature: 'one', alternatives: [selectionClock('one', 9)] };
            const two = { signature: 'two', alternatives: [selectionClock('two', 8)] };
            const plan = [first, derived, second, region];
            const target_plan = [first, { ...derived, only_when_needed: false }, second, region];
            const followProgress = () => {
                const store = latest().progress_store;
                const values: ReturnType<typeof store.get>[] = [];
                const stop = store.subscribe(() => values.push(store.get()));
                return { values, stop };
            };

            const fresh = followProgress();
            generate(config, true);
            const fresh_id = answerPlan(target_plan, primary, { context });
            finishTask(fresh_id, first.id, one);
            finishTask(fresh_id, derived.id, null);
            finishTask(fresh_id, second.id, two);
            finishTask(fresh_id, region.id, null);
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
            finishTask(reused_id, region.id, null);
            resumed.stop();

            const stages = (values: typeof fresh.values) => values.map(progress => progress && ({
                step: progress.step, completed: progress.completed, total: progress.total,
            }));
            expect(stages(fresh.values)).toContainEqual({ step: pendingClockName(first), completed: 1, total: 5 });
            expect(stages(fresh.values)).toContainEqual({ step: pendingClockName(second), completed: 3, total: 5 });
            expect(stages(resumed.values)).toEqual(stages(fresh.values));
        });

        it('resumes Search deeper with a skipped deferred lower count, reuses earlier slots, reruns dependent later slots and matches fresh deeper', async () => {
            cores(2);
            await initialize();
            const early = task('swings-1', 'Takt Batches: 1 output swing each output cycle');
            const search = task('full-hand', 'Pitch Pickups', { only_when_needed: true });
            const deferred = task('swings-100', 'Takt Batches: 100 output swings each output cycle', { only_when_needed: true, deferred_lower_swings: true });
            const later = task('swings-2', 'Takt Batches: 2 output swings each output cycle');
            const context = { window_cycle_ticks: 1200 } as ClockAlternativeContext;
            const run = (id: string, wake_ups: number, deeper = false) => ({
                signature: id,
                parts: [part(id)],
                alternatives: [{ ...selectionClock(id, wake_ups), assumptions: { ...selectionClock(id, wake_ups).assumptions,
                    ...(deeper && { overrides: { search_for_fewer_wake_ups: true } }) } }],
            });
            const default_plan = [early, search, deferred, later, coordinated_sources];
            const fresh_deeper_plan = [
                early,
                { id: search.id, label: search.label, only_when_needed: false },
                { id: deferred.id, label: deferred.label, only_when_needed: false },
                later,
                coordinated_sources,
            ];
            const followProgress = () => {
                const store = latest().progress_store;
                const values: ReturnType<typeof store.get>[] = [];
                const stop = store.subscribe(() => values.push(store.get()));
                return { values, stop };
            };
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
            finishTask(fresh_id, coordinated_sources.id, run('composed', 2, true));
            fresh.stop();
            const fresh_view = view();

            const plans_before = workers[0].requests('plan').length;
            generate();
            const default_id = answerPlan(default_plan, run('primary', 10), { context });
            finishTask(default_id, early.id, run('early', 8));
            finishTask(default_id, later.id, run('later', 6));
            finishTask(default_id, coordinated_sources.id, run('composed-default', 5));
            expect(latest().is_running).toBe(false);
            expect(latest().skipped_searches).toEqual([pendingClockName(search)]);
            expect(workers[0].requests('plan')).toHaveLength(plans_before + 1);

            const resumed = followProgress();
            generate(config, true);
            expect(workers[0].requests('plan')).toHaveLength(plans_before + 1);
            const resumedRequests = () => workers.flatMap(w => w.requests('task')).filter(r => r.runId !== fresh_id && r.runId !== default_id);
            const resumed_id = resumedRequests().at(-1)!.runId;
            expect(resumedRequests().map(r => r.taskId)).toEqual([search.id]);
            finishTask(resumed_id, search.id, null);
            expect(resumedRequests().map(r => r.taskId)).toEqual([search.id, deferred.id]);
            finishTask(resumed_id, deferred.id, run('deferred', 4, true));
            expect(resumedRequests().map(r => r.taskId)).toEqual([search.id, deferred.id, later.id]);
            expect(resumedRequests().at(-1)?.assessedSignatures).toEqual(['primary', 'early', 'deferred']);
            finishTask(resumed_id, later.id, run('later', 6, true));
            expect(resumedRequests().map(r => r.taskId)).toEqual([search.id, deferred.id, later.id, coordinated_sources.id]);
            expect(resumedRequests().at(-1)?.coordinatedSources?.recommended_id).toBe('deferred');
            finishTask(resumed_id, coordinated_sources.id, run('composed', 2, true));
            resumed.stop();

            expect(resumedRequests().map(r => r.taskId)).not.toContain(early.id);
            const stages = (values: typeof fresh.values) => values.map(progress => progress && ({
                step: progress.step, completed: progress.completed, total: progress.total,
            }));
            expect(stages(resumed.values)).toEqual(stages(fresh.values));
            expect(view()).toEqual(fresh_view);

            // Verify acceptPlan strips deferred_lower_swings on resume so tasks match a fresh deeper plan by value.
            const generation = {
                original: config, config, run_id: 99, find_pass: 0, data_revision: "data", searched_deeper: true,
                reused_pass: {},
                resume: {},
                assumptions: null,
                context: null,
                tasks: [],
                smaller_time_study_slot: 0,
                runs: [],
                composition_parts: [],
                not_made: [],
                waiting: [],
                primary_pending: false,
                assessed_signatures: [],
            } as unknown as Generation;
            acceptPlan(generation, {
                type: 'planned',
                runId: 99,
                primarySignature: 'primary',
                context,
                assumptions: { startDependenceRequested: false },
                tasks: default_plan,
            });
            expect(generation.tasks).toEqual(fresh_deeper_plan);
            expect(generation.tasks.every(it => !Object.prototype.hasOwnProperty.call(it, 'deferred_lower_swings'))).toBe(true);
        });

        it('delivers the same fill rows with an observer after the default run as on fresh Search deeper', async () => {
            cores(2);
            await initialize();
            const region = task('region-layer', 'Repeated groups', { region_layer: true });
            const context = { regions: {} } as ClockAlternativeContext;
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
                    answerPlan([remaining, region], primary, { context });
                    expect(workers[0].requests('task').at(-1)).toMatchObject({ taskId: remaining.id, streamFills: true });
                    sendFill(fast_fill);
                    finishTask(runId, remaining.id, fast);
                    finishTask(runId, region.id, null);
                    return rows;
                } finally {
                    stop();
                }
            };

            const fresh = withObservedRows();
            generate();
            const default_id = answerPlan([remaining, region], primary, { context });
            finishTask(default_id, remaining.id, fast);
            expect(latest().is_running).toBe(false);
            expect(fresh).toEqual([primary_fill, fast_fill]);
            expect(withObservedRows()).toEqual(fresh);
        });

        it('reposts cut and skipped searches in slot order, recomputes composition, and ignores replies after Stop', async () => {
            cores(2);
            await initialize();
            generate();
            const region = task('region-layer', 'Repeated groups', { region_layer: true });
            const observed = task('derived', 'Observed', { only_when_needed: true });
            const moved = task('uneven-output', 'Moved', { only_when_needed: true });
            const context = { window_cycle_ticks: 120, regions: {} } as ClockAlternativeContext;
            const primary = { signature: 'primary', alternatives: [selectionClock('primary', 10)] };
            const run_id = answerPlan([remaining, observed, moved, coordinated_sources, region], primary, { context });
            const requests = () => workers.flatMap(worker => worker.requests('task'));
            finishTask(run_id, remaining.id, { signature: 'fast', alternatives: [selectionClock('fast', 9)], parts: [part('fast')] });
            expect(requests().at(-1)?.confirmationCut?.incumbent.id).toBe('fast');
            finishTask(run_id, observed.id, { signature: 'observed', alternatives: [selectionClock('observed', 6)], parts: [part('observed')] });
            expect(requests().at(-1)?.coordinatedSources?.recommended_id).toBe('observed');
            finishTask(run_id, coordinated_sources.id, null);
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
            finishTask(resumed.runId, coordinated_sources.id, { signature: 'late', alternatives: [selectionClock('late', 0)] });
            expect(latest().is_running).toBe(false);
            expect(latest().alternatives.map(clock => clock.id)).toEqual(['primary', 'fast', 'observed']);

            generate({ ...config, setpoint: { ...config.setpoint, items_per_second: 2 } }, true);
            expect(workers.flatMap(worker => worker.requests('plan')).at(-1)?.config).toMatchObject({
                setpoint: { items_per_second: 2 }, overrides: { search_for_fewer_wake_ups: true },
            });
        });

        it('stops cleanly while deferred lower counts are running and starts a fresh Search deeper plan afterwards', async () => {
            cores(4);
            await initialize();
            const unstable = (id: string) => {
                const clock = selectionClock(id, 1);
                return { ...clock, qualification: { qualifies: false, labels: [] }, verdict: 'unstable', ranking: { ...clock.ranking, meets_target_rate: false } } as ClockAlternativeView;
            };
            const first_batch = task('one', 'One');
            const deferred_one = task('swings-100', 'Takt Batches: 100 output swings each output cycle', { only_when_needed: true, deferred_lower_swings: true });
            const deferred_two = task('swings-96', 'Takt Batches: 96 output swings each output cycle', { only_when_needed: true, deferred_lower_swings: true });
            const search = task('full-hand', 'Pitch Pickups', { only_when_needed: true });

            generate();
            const run_id = answerPlan([first_batch, deferred_one, deferred_two, search, coordinated_sources], null, { context: { window_cycle_ticks: 1200 } as ClockAlternativeContext });
            finishTask(run_id, first_batch.id, { signature: 'one', alternatives: [unstable('one')] });
            const requested_before_stop = workers.flatMap(w => w.requests('task')).filter(r => r.runId === run_id).map(r => r.taskId);
            expect(requested_before_stop).toContain(deferred_one.id);
            expect(requested_before_stop).not.toContain(search.id);
            expect(latest().pending_alternatives).toContain(pendingClockName(deferred_one));

            call(hook => hook.cancel());
            expect(latest().is_running).toBe(false);
            expect(latest().pending_alternatives).toEqual([]);

            finishTask(run_id, deferred_one.id, { signature: 'late', alternatives: [selectionClock('late', 0)] });
            expect(latest().is_running).toBe(false);
            expect(latest().alternatives.map(clock => clock.id)).not.toContain('late');

            const plans_before = workers.flatMap(worker => worker.requests('plan')).length;
            generate(config, true);
            const plans_after = workers.flatMap(worker => worker.requests('plan'));
            expect(plans_after).toHaveLength(plans_before + 1);
            expect(plans_after.at(-1)?.config.overrides?.search_for_fewer_wake_ups).toBe(true);
            const deeper_plan = [
                first_batch,
                { id: deferred_one.id, label: deferred_one.label, only_when_needed: false },
                { id: deferred_two.id, label: deferred_two.label, only_when_needed: false },
                { id: search.id, label: search.label, only_when_needed: false },
                coordinated_sources,
            ];
            const deeper_id = answerPlan(deeper_plan, null, {
                planner: workers.find(w => w.requests('plan').some(r => r.runId === plans_after.at(-1)!.runId))!,
                context: { window_cycle_ticks: 1200 } as ClockAlternativeContext,
            });
            const deeper_requests = workers.flatMap(w => w.requests('task')).filter(r => r.runId === deeper_id).map(r => r.taskId);
            expect(deeper_requests).toContain(deferred_one.id);
        });

        it.each([false, true])('has no region input with only the short clock in deeper mode=%s', async deeper => {
            await initialize();
            setAutoFinish(false);
            generate(config, deeper);
            const run_id = answerPlan([task('region-layer', 'Repeated groups', { region_layer: true })], null,
                { context: { regions: {} } as ClockAlternativeContext });
            finishWitness(run_id);
            finishShortPeriod(run_id, selectionClock('short_period', 0));
            expect(workers.flatMap(worker => worker.requests('task'))).toEqual([]);
            expect(latest().skipped_searches).toEqual([]);
        });

        it('runs the region fallback before retrying the output wait and plans a new wait on resume', async () => {
            cores(2);
            await initialize();
            generate();
            const region = task('region-layer', 'Repeated groups', { region_layer: true });
            const placement = { belt: 1, tiles: 1, sender: 'a', receiver: 'b', copy: 1, upstream_copy: 1 };
            const contextAt = (wait: number) => ({ regions: {}, output_swing_pass: { limit: { through_count: 4, wait: 900,
                swing_ticks: 1200, placement }, wait }, swings: 1, window_cycle_ticks: 60 } as unknown as ClockAlternativeContext);
            const primary = { signature: 'primary', alternatives: [{ ...selectionClock('primary', 10), insights: [], judged_output_wait: 300 }] };
            const run_id = answerPlan([region], primary, { context: contextAt(0) });
            finishTask(run_id, region.id, null);
            expect(workers[0].requests('plan').at(-1)?.outputSwingWait).toBe(300);
            answerPlan([region], primary, { context: contextAt(300) });
            expect(latest().skipped_searches).toContain("One group's clock on every repeated group");
            generate(config, true);
            const resumed = workers[0].requests('task').at(-1)!;
            expect(resumed.context.output_swing_pass?.wait).toBe(0);
            finishTask(resumed.runId, region.id, { signature: 'region', alternatives: [{ ...selectionClock('region', 5), insights: [], judged_output_wait: 150 }] });
            expect(workers[0].requests('plan').at(-1)).toMatchObject({ runId: resumed.runId, outputSwingWait: 150 });
        });

        it('is followed by no region step where the worker plans none', async () => {
            await initialize();
            generate();
            const run_id = answerPlan([task('one', 'One'), coordinated_sources]);
            finishTask(run_id, 'one', { signature: 'one', alternatives: [selectionClock('one', 3)], parts: [part('one')] });
            finishTask(run_id, 'per-branch', null);
            expect(taskRequests(run_id).map(m => m.taskId)).toEqual(['one', 'per-branch']);
            expect(latest().is_running).toBe(false);
        });

        it('is not run where no clock was made to start from', async () => {
            await initialize();
            generate();
            const run_id = answerPlan([task('one', 'One'), coordinated_sources]);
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
    const per_branch = task('per-branch', 'Coordinated sources', { coordinated_sources: true });
    const region = task('region-layer', 'Repeated groups', { region_layer: true });
    const context = { regions: { orbits: [] } } as unknown as ClockAlternativeContext;
    const short = { ...selectionClock('short', 1), verdict: 'unstable' as const,
        ranking: { ...selectionClock('short', 1).ranking, meets_target_rate: false, holds_expected_output: false },
        assessment: { ...selectionClock('short', 1).assessment, holds: false } };

    it('waits for ordinary and composed tasks, then lists the separate output clock', async () => {
        await initialize();
        generate();
        const run_id = answerPlan([ordinary, per_branch, region], { signature: 'short', alternatives: [short] }, { context });
        expect(witnessWorker(run_id)).toBeUndefined();
        finishTask(run_id, ordinary.id, null);
        expect(witnessWorker(run_id)).toBeUndefined();
        finishTask(run_id, per_branch.id, null);
        expect(witnessWorker(run_id)).toBeUndefined();
        finishTask(run_id, region.id, null);
        const dispatched = witnessWorker(run_id)?.requests('takt-witness');
        expect(dispatched).toHaveLength(1);
        expect(dispatched?.[0].assessedSignatures).toEqual(['short']);
        finishWitness(run_id, { signature: 'timed', alternatives: [selectionClock('takt_batches_observed_witness', 10)] });
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('takt_batches_observed_witness');
        expect(latest().is_running).toBe(false);
    });

    it('skips when any shipped listing holds, even with a failed recovery verdict', async () => {
        await initialize();
        generate();
        const run_id = answerPlan([ordinary], { signature: 'short', alternatives: [short] });
        const held = selectionClock('holds', 5);
        finishTask(run_id, ordinary.id, { signature: 'empty', alternatives: [], also: [{ signature: 'holds',
            alternatives: [{ ...held, verdict: 'no recovery' }] }] });
        expect(witnessWorker(run_id)).toBeUndefined();
        expect(latest().is_running).toBe(false);
    });

    it('discards a late witness response to a cancelled generation', async () => {
        await initialize();
        generate();
        const run_id = answerPlan([], { signature: 'short', alternatives: [short] });
        const owner = witnessWorker(run_id)!;
        expect(owner).toBeDefined();
        call(hook => hook.cancel());
        expect(owner.terminate).toHaveBeenCalled();
        owner.send({ type: 'task-completed', runId: run_id, taskId: 'takt-witness',
            run: { signature: 'late', alternatives: [selectionClock('takt_batches_observed_witness', 10)] } });
        expect(latest().alternatives.map(clock => clock.id)).toEqual(['short']);
        expect(latest().is_running).toBe(false);
    });
});

describe('the selected clock tightening task', () => {
    const winner = { ...selectionClock('winner', 10), tightenInput: { id: 'winner', period: 72, wake_ups: 10,
        as_built_holds: true } as NonNullable<ClockAlternativeView['tightenInput']> };
    const ownerOf = (run_id: number) => workers.find(worker => worker.requests('tighten-selected').some(request => request.runId === run_id));

    it('replaces the winner in an also run and completes after one tightening task', async () => {
        await initialize();
        generate();
        const run_id = answerPlan([remaining], { signature: 'primary', alternatives: [selectionClock('primary', 20)] });
        expect(ownerOf(run_id)).toBeUndefined();
        finishTask(run_id, remaining.id, { signature: 'other', alternatives: [selectionClock('other', 40)],
            also: [{ signature: 'winner-before', alternatives: [winner] }] });
        const owner = ownerOf(run_id)!;
        expect(owner.requests('tighten-selected')).toMatchObject([{ runId: run_id, input: { id: winner.id } }]);
        owner.send({ type: 'task-completed', runId: run_id, taskId: 'tighten-selected',
            run: { signature: 'winner-after', alternatives: [selectionClock(winner.id, 4)] } });
        expect(latest().alternatives.map(it => it.id)).toEqual(['primary', 'other', 'winner']);
        expect(latest().alternatives[latest().selected_alternative_index].assessment.wake_ups_per_minute).toBe(4);
        expect(latest().is_running).toBe(false);
        expect(owner.requests('tighten-selected')).toHaveLength(1);
    });

    it('sends the unmerged winner and its verified merge to tightening, then ships the merge if tightening finds nothing', async () => {
        const window_merge_cost = { deciders: 1, plain_count: 8, export_count: 9, groups: [['inserter:1', 'inserter:2']],
            wake_ups_per_minute: 6, signals_per_minute: 50, inserter_signals_per_minute: 50 };
        const merged = { ...selectionClock(winner.id, 6), windowMergeCost: window_merge_cost };
        await initialize();
        generate();
        const run_id = answerPlan([remaining], { signature: 'primary', alternatives: [selectionClock('primary', 20)] });
        finishTask(run_id, remaining.id, { signature: 'other', alternatives: [selectionClock('other', 40)],
            also: [{ signature: 'winner-before', alternatives: [winner], merged_windows: { 0: merged } }] });
        const owner = ownerOf(run_id)!;
        expect(owner.requests('tighten-selected')).toMatchObject([{ runId: run_id, input: {
            id: winner.id, wake_ups: 10, merged_baseline: window_merge_cost,
        } }]);
        owner.send({ type: 'task-completed', runId: run_id, taskId: 'tighten-selected', run: null });
        expect(latest().alternatives[latest().selected_alternative_index].assessment.wake_ups_per_minute).toBe(6);
    });

    const counts = (judged: number, task_ms: number): CoreTaskCounts => ({ session: true, answered: 0, answered_by: {}, panics: 0, core_ms: 0,
        task_ms, open_ms: 0, memory_bytes: 0, ticks: { prepare: 1, warm_up: 0, judged } });
    /** A generation whose plan and one task post their counts; the task makes `other` and, listed after it, the winner */
    async function countedUntilTightening() {
        await initialize();
        generate();
        const planner = workers[0];
        const { runId } = planner.requests('plan').at(-1)!;
        planner.send({ type: 'planned', runId, primarySignature: 'primary', context: {} as ClockAlternativeContext,
            assumptions: { startDependenceRequested: false }, tasks: [remaining] });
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
        owner.send({ type: 'task-completed', runId, taskId: 'tighten-selected',
            run: { signature: 'winner-after', alternatives: [selectionClock(winner.id, 4)] } });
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
        owner.send({ type: 'task-completed', runId, taskId: 'tighten-selected', run: null });
        expect(byId().winner.assessment.wake_ups_per_minute).toBe(10);
        expect(byId().winner.madeBy).toEqual([shared, tried]);
        expect(byId().other.madeBy).toEqual([shared]);
        expect(latest().run_stats).toMatchObject({ ticks: { prepare: 3, warm_up: 0, judged: 600 }, requests: 3 });
        expect(latest().is_running).toBe(false);
    });

    it('discards a tightening result received after cancellation', async () => {
        await initialize();
        generate();
        const run_id = answerPlan([], { signature: 'primary', alternatives: [winner] });
        const owner = ownerOf(run_id)!;
        expect(owner).toBeDefined();
        call(hook => hook.cancel());
        expect(owner.terminate).toHaveBeenCalled();
        owner.send({ type: 'task-completed', runId: run_id, taskId: 'tighten-selected',
            run: { signature: 'late', alternatives: [selectionClock(winner.id, 1)] } });
        expect(latest().alternatives).toEqual([{ ...winner, planner: 'ordinary', ordinary: expect.any(Object), occurrence: expect.any(String) }]);
        expect(latest().is_running).toBe(false);
    });
});

describe('the blueprint of the selected clock', () => {
    const withBlueprint = (id: string, no_windows: boolean) => {
        const view = selectionClock(id, 1);
        return { ...view, blueprintString: `blueprint of ${id}`, ranking: { ...view.ranking, ...(no_windows && { no_enable_windows: true }) } } as ClockAlternativeView;
    };

    it('is none for a clock with no enable windows, and its own for a clock with enable windows', async () => {
        await initialize();
        generate();
        planSelection([withBlueprint('none', true)]);
        expect(latest().alternatives.map(it => it.id)).toEqual(['none']);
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
        generate();
        const first_run = workers[0].requests('plan').at(-1)!.runId;
        workers[0].send({ type: 'error', runId: first_run, message: 'Actual generation Copies refusal', recovery });
        expect(latest().error_recovery).toEqual(recovery);
        call(hook => hook.cancel());
        expect(latest().error_recovery).toBeNull();
        generate();
        workers[0].send({ type: 'error', runId: first_run, message: 'Old generation', recovery });
        expect(latest().error_recovery).toBeNull();
        workers[0].crash();
        expect(latest().error_recovery).toBeNull();
        expect(latest().error).toBe(CHECK_TEXT.generationCrashed);
    });
    it('keeps worker-owned assumptions with complete, cancelled and restored results instead of later config flags', async () => {
        await initialize();
        const primary = { signature: 'a', alternatives: [selectionClock('a', 1)] };
        generate();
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
    it('recovers from initialization and data-load rejection and ignores late callbacks', async () => {
        for (const failure of ['initialize-error', 'data-load'] as const) {
            await initialize();
            const replacement = await failReplacement(failure);
            replacement.send({ type: 'validation-failed', requestId: 1, message: 'late gate failure' });
            expect(latest().validation).toMatchObject({ status: 'invalid', crashed: true, message: CHECK_TEXT.crashText });
            expect(await checkOnNewWorker(3)).toMatchObject({ kind: 'valid' });
            rendered.unmount();
            workers.length = 0;
        }
    });
    it('ends a generation on nonzero startup failure, resends its pending check once, and repairs that slot for Generate', async () => {
        await initialize();
        generate(); answerPlan(two_tasks);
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

    it('resends and settles one Check after Cancel, error or another worker crash', async () => {
        for (const action of ['cancel', 'engine-error', 'other-worker-crash'] as const) {
            await initialize();
            generate();
            const settled = vi.spyOn(PendingChecks.prototype, 'settle'), pending = call(hook => hook.validate(config));
            if (action === 'cancel') call(hook => hook.cancel());
            else if (action === 'engine-error') {
                // Give this worker an actual outstanding request before it reports the failure.
                workers[0].send({ type: 'planned', runId: 1, context: {} as ClockAlternativeContext,
                    tasks: [remaining], primarySignature: null, assumptions: { startDependenceRequested: false } });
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
            rendered.unmount();
            workers.length = 0;
            settled.mockRestore();
        }
    });
});

describe('smaller Time Study slot placement', () => {
    it('places the smaller Time Study run after the last ordinary task and before composition', async () => {
        await initialize();
        const derived_task = task('derived', 'Time-Study Windows');
        const later_ordinary = task('swings-2', 'Takt Batches: 2 output swings each output cycle');
        const per_branch = task('per-branch', 'Coordinated sources', { coordinated_sources: true });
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

        generate();
        const run_id = answerPlan([derived_task, later_ordinary, per_branch], { signature: 'primary', alternatives: [primary_clock] });
        const derived_worker = workers.find(w => w.requests('task').some(m => m.runId === run_id && m.taskId === 'derived'))!;
        derived_worker.send({
            type: 'task-completed',
            runId: run_id,
            taskId: 'derived',
            run: { signature: 'derived', alternatives: [derived_clock] },
            smallerTimeStudy: { run: { signature: 'smaller', alternatives: [smaller_clock], parts: [smaller_part] } },
        } as TaskCompletedResponse);
        finishTask(run_id, 'swings-2', { signature: 'swings-2', alternatives: [later_clock] });

        const comp_request = workers.flatMap(w => w.requests('task')).find(m => m.runId === run_id && m.taskId === 'per-branch');
        expect(comp_request?.assessedSignatures).toContain('smaller');
        expect(comp_request?.coordinatedSources?.parts.some(part => part.alternative_id === smaller_clock.id)).toBe(true);

        finishTask(run_id, 'per-branch', { signature: 'per-branch', alternatives: [composed_clock] });

        expect(latest().is_running).toBe(false);
        expect(latest().alternatives.map(it => it.id)).toEqual([
            'takt_batches',
            'time_study_windows',
            'takt_batches_2',
            'time_study_windows_lcm_5_subtick',
            'coordinated_sources',
        ]);
        expect(latest().alternatives[latest().selected_alternative_index]?.id).toBe('time_study_windows_lcm_5_subtick');
    });

    it('carries the smaller Time Study allowance across output-swing passes and sends earlier listed IDs', async () => {
        await initialize();
        const derived_task = task('derived', 'Time-Study Windows', { only_when_needed: true });
        const pass0 = {
            limit: { through_count: 12, wait: 10, swing_ticks: 24,
                placement: { belt: 1, tiles: 1, sender: 'a', receiver: 'b', copy: 2, upstream_copy: 1 } },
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

        generate();
        const run_id = answerPlan([derived_task], { signature: 'primary-0', alternatives: [unqualifying_primary] },
            { context: { swings: 6, primary_stable: false, window_cycle_ticks: 100, output_swing_pass: pass0 } as ClockAlternativeContext });
        const first_derived = workers.flatMap(w => w.requests('task')).find(m => m.runId === run_id && m.taskId === 'derived')!;
        expect(first_derived.smallerTimeStudyAllowance).toBeUndefined();
        expect(first_derived.listedIds).toEqual(['takt_batches']);

        const worker0 = workers.find(w => w.requests('task').includes(first_derived))!;
        worker0.send({
            type: 'task-completed',
            runId: run_id,
            taskId: 'derived',
            run: { signature: 'derived-0', alternatives: [unqualifying_derived] },
            smallerTimeStudyAllowance: allowance,
        } as TaskCompletedResponse);

        // Pass 0 did not qualify at wait = 0, so the coordinator starts pass 1 (wait = 10).
        const plans = workers.flatMap(w => w.requests('plan')).filter(m => m.runId === run_id);
        expect(plans).toHaveLength(2);
        expect(plans[1].outputSwingWait).toBe(10);
        const planner1 = workers.find(w => w.requests('plan').includes(plans[1]))!;
        planner1.send({
            type: 'planned',
            runId: run_id,
            context: { swings: 6, primary_stable: false, window_cycle_ticks: 100, output_swing_pass: pass1 } as ClockAlternativeContext,
            tasks: [derived_task],
            assumptions: { startDependenceRequested: false },
            primarySignature: 'primary-1',
        });
        planner1.send({
            type: 'primary-completed',
            runId: run_id,
            primary: { signature: 'primary-1', alternatives: [unqualifying_primary] },
        });

        const derived_requests = workers.flatMap(w => w.requests('task')).filter(m => m.runId === run_id && m.taskId === 'derived');
        expect(derived_requests).toHaveLength(2);
        expect(derived_requests[1].smallerTimeStudyAllowance).toEqual(allowance);
        expect(derived_requests[1].listedIds).toEqual(['takt_batches']);

        const worker1 = workers.find(w => w.requests('task').includes(derived_requests[1]))!;
        worker1.send({
            type: 'task-completed',
            runId: run_id,
            taskId: 'derived',
            run: { signature: 'derived-1', alternatives: [unqualifying_derived] },
            smallerTimeStudyAllowance: allowance,
        } as TaskCompletedResponse);
        expect(latest().is_running).toBe(false);

        // A new generation starts with a fresh allowance.
        generate();
        const run_id2 = answerPlan([derived_task], { signature: 'primary-new', alternatives: [unqualifying_primary] });
        const next_gen_derived = workers.flatMap(w => w.requests('task')).find(m => m.runId === run_id2 && m.taskId === 'derived')!;
        expect(next_gen_derived.smallerTimeStudyAllowance).toBeUndefined();
    });
});

describe('Kepler publication', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('offers only the final qualified result after tightening and withdraws on deeper search', async () => {
        vi.stubEnv('VITE_KEPLER_COMPARE', '1');
        await initialize();
        generate();
        const clock = selectionClock('winner', 10);
        const run_id = planSelection([{ ...clock, tightenInput: { id: clock.id, period: 72, wake_ups: 10,
            as_built_holds: true } as NonNullable<ClockAlternativeView['tightenInput']> }]);
        expect(latest().kepler).toBeNull();
        const owner = workers.find(w => w.requests('tighten-selected').length)!;
        owner.send({ type: 'task-completed', runId: run_id, taskId: 'tighten-selected',
            run: { signature: 'after', alternatives: [selectionClock(clock.id, 4)] } });
        expect(latest().kepler?.ordinary.wakesPerMinute).toBe(4);
        call(hook => hook.kepler!.compare());
        expect(latest().kepler?.status).toBe('pending');
        expect(workers.flatMap(w => w.messages).some(m => String(m.type) === 'kepler-compare')).toBe(false);
        generate(config, true);
        expect(latest().kepler).toBeNull();
    });

    it('withdraws a completed result on initialize', async () => {
        vi.stubEnv('VITE_KEPLER_COMPARE', '1');
        await initialize();
        generate();
        planSelection([selectionClock('winner', 4)]);
        expect(latest().kepler).not.toBeNull();
        call(hook => { void hook.initialize(); });
        expect(latest().kepler).toBeNull();
    });

    it('requires opt-in and qualification', async () => {
        vi.stubEnv('VITE_KEPLER_COMPARE', '0');
        await initialize();
        generate();
        planSelection([selectionClock('winner', 1)]);
        expect(latest().kepler).toBeNull();
        vi.stubEnv('VITE_KEPLER_COMPARE', '1');
        generate();
        planSelection([{ ...selectionClock('miss', 1), qualification: { qualifies: false, labels: [] } }]);
        expect(latest().kepler).toBeNull();
    });
});

describe('ordinary worker ownership', () => {
    it('keeps the specific failure when no worker can take the next task', async () => {
        const { admitBrowser } = await import('search-route');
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
        await initialize();
        generate();
        const worker = workers[0];
        const { runId } = worker.requests('plan')[0];
        const row = { controls: '{}', plan: 'full', proof: null, origin: 'p', lineage: ['p'], ordinal: 0, required: false, priceable: false };
        const saved = { wait: null, engine: ORDINARY_ENGINE_REVISION, model: 'ordinary-v1', plan: 'full', rows: [row] };
        const deeper = field === 'task plan' ? { ...saved, plan: 'changed' } : field in row ? { ...saved, rows: [{ ...row, [field]: 'changed' }] } : { ...saved, [field]: 'changed' };
        worker.send({ type: 'planned', runId, primarySignature: 'primary', context: { regions: {} } as ClockAlternativeContext,
            assumptions: { startDependenceRequested: false }, tasks: [task('region', 'Region', { region_layer: true })] });
        worker.send(Object.assign({ type: 'primary-completed' as const, runId,
            primary: { signature: 'primary', alternatives: [selectionClock('p', 1)] } },
            { resumeEvidence: { saved, deeper } }));
        expect(latest().is_running).toBe(false);
        expect(latest().skipped_searches.length).toBeGreaterThan(0);
        generate(config, true);
        expect(workers.flatMap(w => w.requests('plan'))).toHaveLength(2);
        expect(latest().alternatives).toEqual([]);
        call(hook => hook.cancel());
    });

    it('keeps missing work pending across duplicate primary, wrong owner and repeated task replies', async () => {
        await initialize();
        generate();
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

    it('rejects a mismatched pass, attempt, slot or try before accepting work or errors', async () => {
        await initialize();
        generate();
        const run_id = answerPlan([remaining]);
        const owner = workers.find(w => w.requests('task').length)!;
        const request = owner.requests('task')[0];
        expect(request.ticket).toMatchObject({ run: String(run_id), attempt: 1, pass: 0, slot: 1, try: 1 });
        for (const field of ['run', 'attempt', 'pass', 'slot', 'try']) {
            const ticket = { ...request.ticket!, [field]: 999 };
            owner.send(Object.assign({ type: 'error' as const, runId: run_id, message: 'retired' }, { ticket }));
            owner.send(Object.assign({ type: 'task-completed' as const, runId: run_id, taskId: remaining.id, run: null }, { ticket }));
            expect(latest().error).toBeNull();
            expect(latest().pending_alternatives).toEqual(['Remaining']);
        }
        owner.crash();
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBeTruthy();
        generate();
        const retry = workers.flatMap(w => w.requests('plan')).at(-1)!;
        expect(retry.runId).toBeGreaterThan(run_id);
        owner.send({ type: 'task-completed', runId: run_id, taskId: remaining.id, run: null });
        expect(latest().is_running).toBe(true);
        call(hook => hook.cancel());
    });

    it('keeps the second occurrence selected during a partial update', async () => {
        await initialize();
        generate();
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
        await initialize();
        generate();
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
        await initialize();
        generate();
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

    it('keeps every short row separate from the nullable ordinary recommendation', async () => {
        await initialize();
        setAutoFinish(false);
        generate();
        const run_id = planSelection([{ ...selectionClock('p', 5), qualification: { qualifies: false, labels: [] } }]);
        const owner = workers.find(w => w.requests('short-period').length)!;
        owner.send({ type: 'short-period-completed', runId: run_id, run: { signature: 'short',
            alternatives: [selectionClock('short_period', 1), selectionClock('short_period', 2)] } });
        const rows = latest().alternatives as (ClockAlternativeView & { occurrence: string })[];
        expect(rows).toHaveLength(3);
        expect(rows.slice(1).map(row => JSON.parse(row.occurrence)[4])).toEqual([-1, -1]);
        expect(rows[1].occurrence).not.toBe(rows[2].occurrence);
        expect(latest().recommendation).toBeNull();
        expect(latest().recommended_index).toBe(0);
    });

    it('retires a running generation without caching its partial results for cancel', async () => {
        await initialize();
        generate();
        planSelection([selectionClock('partial', 1)], true);
        generate(config, true);
        expect(workers.flatMap(w => w.requests('plan'))).toHaveLength(2);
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
        await initialize();
        generate(config, true);
        const identity = { id: 'same', clock_sha256: 'same' };
        const row = { ...selectionClock('same', 1), proofIdentity: identity };
        const run_id = planSelection([row, { ...row }]);
        call(hook => hook.selectAlternative(1));
        const before = latest().alternatives;
        workers[0].send({ type: 'priced-proof-completed', runId: run_id, identity: { ...identity }, proof: { proof_ledger: [], priced_proof: { pilot: 'proved', rerun_ticks: 1, fork_ticks: 2 } } });
        expect(latest().alternatives).toBe(before);
        expect(latest().selected_alternative_index).toBe(1);
    });
});

describe('retirement between output passes', () => {
    it.each(['cancel', 'error', 'idle-crash'])('retires a requested wait before preparation finishes on %s', async reason => {
        await initialize();
        generate();
        const pass = { wait: 0, limit: { wait: 3, swing_ticks: 8, through_count: 1,
            placement: { belt: 1, tiles: 1, sender: 'a', receiver: 'b', copy: 1, upstream_copy: 1 } } };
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
        planner.send({ type: 'planned', runId: run_id, context, tasks: [], primarySignature: null,
            assumptions: { startDependenceRequested: false } });
        expect(latest().alternatives).toBe(before);
    });

    it.each([null, { signature: 'empty', alternatives: [] }])('checks the plan of an empty primary before reuse (%j)', async primary => {
        await initialize(true);
        generate();
        const worker = workers[0];
        const { runId } = worker.requests('plan')[0];
        worker.send({ type: 'planned', runId, context: {} as ClockAlternativeContext, tasks: two_tasks,
            primarySignature: null, assumptions: { startDependenceRequested: false } });
        const saved = { wait: null, model: 'ordinary-v1', engine: ORDINARY_ENGINE_REVISION, plan: 'old', rows: [] };
        worker.send(Object.assign({ type: 'primary-completed' as const, runId, primary },
            { resumeEvidence: { saved, deeper: { ...saved, plan: 'new' } } }));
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

    it.each(['primary', 'one', 'short_period'])('dispatches a fresh %s without publishing its rejected result', async id => {
        cores(2);
        await initialize();
        setAutoFinish(false);
        generate();
        const worker = workers[0];
        const tasks = [two_tasks[0], region];
        const initial = answerPlan(tasks, run('old'), { context });
        finishShortPeriod(initial, selectionClock('short_period', 9));
        finishTask(initial, 'one', run('old-task'));
        expect(latest().is_running).toBe(false);
        expect(latest().skipped_searches.length).toBeGreaterThan(0);
        const routing = await import('search-route');
        const admission = vi.spyOn(routing, 'admitBrowser');
        const { BrowserAttempt } = await import('./browserAttempt');
        const opening = vi.spyOn(BrowserAttempt.prototype, 'start');
        probe.reject = '0/' + id;
        probe.atRejection = () => {
            const progress = latest().progress_store.get();
            if (id === 'primary') expect(progress).toBeNull();
            else expect(progress?.step).not.toContain(id === 'one' ? 'One' : 'Short-period clock');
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
        } else if (id === 'short_period') {
            expect(latest().alternatives.map(row => row.id)).toEqual(['old']);
            expect(worker.requests('short-period')).toHaveLength(2);
            finishShortPeriod(worker.requests('short-period').at(-1)!.runId, selectionClock('short_period', 8));
        } else {
            expect(latest().alternatives.map(row => row.id)).not.toContain('old-task');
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
        const at = (wait: number) => ({ ...context, output_swing_pass: { wait,
            limit: { through_count: 4, wait: 900, swing_ticks: 1200,
                placement: { belt: 1, tiles: 1, sender: 'a', receiver: 'b', copy: 1, upstream_copy: 1 } } } });
        const primary = { signature: 'p', alternatives: [{ ...selectionClock('p', 10), insights: [], judged_output_wait: 300 }] };
        generate();
        const first = answerPlan([region], primary, { context: at(0) });
        finishTask(first, region.id, null);
        answerPlan([region], primary, { context: at(300) });
        expect(latest().is_running).toBe(false);
        const routing = await import('search-route');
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
        answerPlan([region], primary, { context: at(300) });
        expect(choose).toHaveBeenCalledOnce();
        expect(resume).toHaveBeenCalledOnce();
        expect(resume.mock.calls[0][1]).toEqual(choose.mock.results[0].value.owner);
        expect(worker.requests('task').filter(r => r.runId === fresh)).toHaveLength(2);
        worker.send({ type: 'task-completed', runId: fresh, taskId: region.id, run: null });
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBeNull();
    });

    it('ignores an unscoped error from a retired worker and fails on a live pool error', async () => {
        await initialize();
        generate();
        const old = workers[0];
        generate();
        old.send({ type: 'error', message: 'retired' });
        expect(latest().is_running).toBe(true);
        workers[1].send({ type: 'error', message: 'live pool failure' });
        expect(latest().is_running).toBe(false);
        expect(latest().error).toBeTruthy();
    });
});
