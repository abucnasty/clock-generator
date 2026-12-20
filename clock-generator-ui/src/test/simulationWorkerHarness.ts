import { admitBrowser, continueBrowser } from 'search-route';
import { canonicalVerificationJson } from 'clock-generator/light';
import { proofClocksOf } from '../worker/types';
import { act, renderHook, type RenderHookResult } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { ClockAlternativeContext, ClockAlternativeTask } from 'clock-generator/browser';
import type { ClockAlternativeRunView, ClockAlternativeView, TaskCompletedResponse, WorkerRequest, WorkerResponse } from '../worker/types';
import { formDataToConfig } from '../utils/configForm/configMapping';
import { createDefaultConfig } from '../utils/configForm/formData';
import { useSimulationWorker } from '../hooks/useSimulationWorker';

const { createWorker, loadData } = vi.hoisted(() => ({ createWorker: vi.fn<() => Worker>(), loadData: vi.fn<() => Promise<string>>() }));
vi.mock('../worker/coreClient', () => ({ generationCore: () => Promise.resolve({ module: 'test' }) }));
vi.mock('../worker/engineClient', () => ({
    createSimulationWorker: createWorker, loadFactorioData: loadData,
    askEngine: async () => ({ recipeNames: [], hiddenRecipes: [], itemNames: [], resourceNames: [], names: {}, recipes: new Map() }),
}));
vi.mock('../utils/resultsStore', () => ({
    openResultsStore: async () => ({ entries: () => [], put: async () => {}, setPick: async () => {} }),
    readShownMarker: () => null, writeShownMarker: () => {},
}));

let prepared_wait: number | null = null;
class WorkerTransport {
    messages: WorkerRequest[] = [];
    private short_period_replies = new Set<number>();
    onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    terminate = vi.fn();
    postMessage(message: WorkerRequest) { this.messages.push(message); }
    // each message and crash reaches the page as its own event
    send(data: WorkerResponse) {
        if (data.type === 'planned') prepared_wait = data.context.output_swing_pass?.wait ?? null;
        if (data.type === 'planned' && !('admission' in data)) {
            const plan = this.requests('plan').at(-1);
            const ticket = plan?.ticket;
            if (plan?.binding && ticket) {
                const input = { run: ticket.run, stage: ticket.stage, pass: ticket.pass, original: plan.binding.original,
                    effective: plan.config, normalized: plan.config, data: '{}', model: plan.binding.model,
                    engine: ORDINARY_ENGINE_REVISION, available: true, verification: true,
                    options: { streamLogs: plan.streamLogs }, wait: plan.outputSwingWait, listing: plan.outputSwingListing };
                const owner = plan.binding.continuing;
                data = { ...data, admission: owner ? continueBrowser(input, owner) : admitBrowser(input) };
            }
        }
        // Echo the dispatch identity by default. Tests can replay an explicit older ticket.
        if ('runId' in data && !('ticket' in data)) {
            const run_id = data.runId;
            const sent = [...this.messages].reverse().find(m => 'runId' in m && m.runId === run_id && 'ticket' in m);
            if (sent && 'ticket' in sent) data = Object.assign({}, data, { ticket: sent.ticket });
        }
        if ((data.type === 'primary-completed' || data.type === 'task-completed' || data.type === 'short-period-completed')
            && !('resumeEvidence' in data)) {
            const runs = data.type === 'primary-completed' ? [data.primary] :
                [data.run, data.type === 'task-completed' ? data.smallerTimeStudy?.run ?? null : null];
            const rows = runs.flatMap(proofClocksOf);
            const replays = data.proofReplays;
            const saved = { wait: data.type === 'short-period-completed' ? null : prepared_wait, engine: ORDINARY_ENGINE_REVISION, model: 'ordinary-v1', plan: 'full',
                rows: rows.map((clock, ordinal) => ({ controls: JSON.stringify(clock.clockWindows ?? {}),
                    plan: 'full', required: !!clock.assessment.proof_ledger, priceable: !!replays?.[ordinal],
                    proof: clock.assessment.proof_ledger === undefined ? null : canonicalVerificationJson(replays?.[ordinal]
                        ? { ...replays[ordinal], ledger: clock.assessment.proof_ledger } : clock.assessment.proof_ledger),
                    origin: clock.id, lineage: [clock.id], ordinal })) };
            data = Object.assign({}, data, { resumeEvidence: { saved, deeper: structuredClone(saved) } });
        }
        if (data.type === 'short-period-completed') this.short_period_replies.add(data.runId);
        act(() => { this.onmessage?.({ data } as MessageEvent<WorkerResponse>); });
        if (auto_finish_short_period) workers.forEach(worker => worker.finishEmptyShortPeriod());
    }
    finishEmptyShortPeriod() {
        const pending = this.requests('short-period').find(request => !this.short_period_replies.has(request.runId));
        if (pending !== undefined) this.send({ type: 'short-period-completed', runId: pending.runId, run: null });
    }
    crash() { act(() => { this.onerror?.({ message: 'module script failed to load' } as ErrorEvent); }); }
    requests<T extends WorkerRequest['type']>(type: T) { return this.messages.filter((m): m is Extract<WorkerRequest, { type: T }> => m.type === type); }
}
/** Every worker the hook made, in the order made */
const workers: WorkerTransport[] = [];
let auto_finish_short_period: boolean;
const cores = (count: number) => vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(count);
beforeEach(() => {
    prepared_wait = null;
    workers.length = 0;
    auto_finish_short_period = true;
    createWorker.mockImplementation(() => {
        const worker = new WorkerTransport(); workers.push(worker); return worker as unknown as Worker;
    });
    loadData.mockResolvedValue('{}');
    cores(3);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

const config = formDataToConfig(createDefaultConfig());

type Hook = ReturnType<typeof useSimulationWorker>;
export let rendered: RenderHookResult<Hook, unknown>;
const latest = () => rendered.result.current;
/** An action on the hook as last rendered, as a click makes it, giving back what it returns */
const call = <T>(action: (hook: Hook) => T): T => { let value!: T; act(() => { value = action(latest()); }); return value; };
const generate = (next = config, search_deeper?: boolean) => call(hook => hook.runSimulation(next, false, search_deeper));
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
function mount(find = false) {
    rendered = renderHook(() => useSimulationWorker(find));
}
function setAutoFinish(enabled: boolean) {
    auto_finish_short_period = enabled;
}
async function initialize(find = false) {
    mount(find);
    await act(async () => {
        const initializing = latest().initialize();
        for (let i = 0; i < 5; i++) await Promise.resolve();
        workers.forEach(w => w.send({ type: 'initialized' }));
        await initializing;
    });
    expect(latest().is_initialized).toBe(true);
}

/** The planner answers its last plan as the planning worker does: the tasks first, then the primary alternative once it is assessed. Gives the run's id */
function answerPlan(tasks: ClockAlternativeTask[], primary: ClockAlternativeRunView | null = null,
    { planner = workers[0], startDependenceRequested = false, context = {} as ClockAlternativeContext, parsed = true } = {}) {
    const { runId, config } = planner.requests('plan').at(-1)!;
    planner.send({ type: 'planned', runId, comparisonConfig: parsed ? config : undefined, primarySignature: primary?.signature ?? 'primary', context,
        assumptions: { startDependenceRequested }, tasks });
    planner.send({ type: 'primary-completed', runId, primary });
    return runId;
}
/** The worker running this task of the run finishes it, with these clocks (none when null) */
function finishTask(run_id: number, task_id: string, run: ClockAlternativeRunView | null, extra: Pick<TaskCompletedResponse, 'notMade' | 'compositionParts' | 'smallerTimeStudy'> = {}) {
    const worker = workers.find(w => w.requests('task').some(m => m.runId === run_id && m.taskId === task_id))!;
    worker.send({ type: 'task-completed', runId: run_id, taskId: task_id, run, ...extra });
}
function selectionClock(id: string, wake_ups: number): ClockAlternativeView {
    return { id, blueprintString: 'blueprint-' + id, label: id, qualification: { qualifies: true, labels: [] }, verdict: 'stable', ranking: { meets_target_rate: true, rate_off_target: 0,
        holds_expected_output: true, wake_ups_per_minute: wake_ups, window_count: 1 },
        assessment: { holds: true, items_per_second: 1, wake_ups_per_minute: wake_ups,
            disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 1 }, start_dependence: null },
        deadlockRisk: null, beltLabel: '', assumptions: { kickStarts: [], outputDrops: [], machineFuel: [], overrides: undefined },
    } as unknown as ClockAlternativeView;
}

export { answerPlan, call, config, cores, finishTask, flush, generate, initialize, latest, loadData, mount, selectionClock, setAutoFinish, workers, WorkerTransport };
