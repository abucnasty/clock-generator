// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigSchema, type ConfigValidation } from 'clock-generator/browser';
import {
    estimatePrismClock,
    ORDINARY_MODEL_VERSION,
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
    withLongerRun,
    type PrismClockCounts,
    type PrismPartId,
    type PrismUnpricedItemId,
    type RatedClockLoss,
    type SelectedClockCheck,
} from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { planAdmission } from '@/test/planAdmission';
import { parseFormConfig } from '@/utils/configForm/formConfig';
import { createMemoryResultsStore } from '@/utils/resultsStore';
import { belt, build, infinityChest, inserter, machine } from '@/test/fixtures';
import { LEGACY_BUILD_KEY } from '@/utils/buildLibrary';
import { COPY_CURRENT_BEST_TOOLTIP } from '@/utils/rateWarning';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';
import { page_results } from './pageResults';

vi.setConfig({ testTimeout: 20_000 });

const VALIDATION: ConfigValidation = {
    counts: 'made', output_swings_per_cycle: 2, cycle_ticks: 60, used_lcm: 1, window_cycle_ticks: 60,
    transfer_plan: { entities: [], computed_lcm: 1 },
};

const sample_build = build({
    machines: [machine(1)],
    belts: [belt(1)],
    chests: [infinityChest(1)],
    inserters: [
        inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }),
        inserter(2),
    ],
});

function countsFor(
    priced_overrides: Partial<Record<PrismPartId, number>> = {},
    unpriced_overrides: Partial<Record<PrismUnpricedItemId, number>> = {},
    borrowed: PrismClockCounts['borrowed'] = [],
): PrismClockCounts {
    const priced = Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>;
    const unpriced = Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>;
    return { priced, unpriced, borrowed, start_count: 1 };
}

function makeClock(base: ClockAlternativeView, overrides: {
    id: string;
    label: string;
    wake_ups: number;
    blueprint: string;
    counts?: PrismClockCounts | null;
}): ClockAlternativeView {
    const estimate = overrides.counts == null ? null : estimatePrismClock(overrides.counts);
    return {
        ...base,
        id: overrides.id,
        label: overrides.label,
        strategy: undefined,
        blueprintString: overrides.blueprint,
        clockWindows: { 'inserter:1': [{ start: 0, end: 10 }] },
        stateTransitionHistory: { total_duration_ticks: base.simulationDurationTicks, entities: [], reasons: [] },
        install: { book: false, wiring: [[1]], drills: [], lines: {} },
        ranking: { ...base.ranking, meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: overrides.wake_ups, window_count: 2 },
        assessment: { ...base.assessment, holds: true, wake_ups_per_minute: overrides.wake_ups, signals_per_minute: 30, longer_run: undefined },
        verdict: 'stable',
        finished: { id: overrides.id, wake_ups: overrides.wake_ups } as unknown as ClockAlternativeView['finished'],
        prism_counts: overrides.counts ?? null,
        prism_estimate: estimate,
        longer_check: undefined,
    };
}

let queryWorker: (query: EngineQuery) => Promise<unknown>;
let active_store = createMemoryResultsStore();
let shown_marker: string | null = null;
let coverageDone = () => {};
let coverage_settled = new Promise<void>(resolve => { coverageDone = resolve; });
const posted_requests: WorkerRequest[] = [];
const pending_replies: { send: (override?: WorkerResponse) => void; request: WorkerRequest }[] = [];
let primary_clocks: ClockAlternativeView[] = [];
let secondary_clocks: ClockAlternativeView[] = [];
let extra_tasks: { id: string; label: string; signature: string; clocks: ClockAlternativeView[]; hold?: boolean }[] = [];
let check_answer: SelectedClockCheck<RatedClockLoss> = { answer: 'holds' };
let hold_secondary = false;

vi.mock('@/utils/previewBuild', () => ({ IS_PREVIEW_BUILD: false }));
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'config-file') {
            const read = parseFormConfig(ConfigSchema, query.config);
            if (!read.success) throw read.error;
            return read.data;
        }
        if (query.kind === 'saved-config') {
            const { format: _format, ...form } = query.config as Record<string, unknown>;
            void _format;
            return { problem: null, form };
        }
        if (query.kind === 'lookups') return queryWorker(query);
        if (query.kind === 'inserter-coverage') {
            const answer = await queryWorker(query);
            coverageDone();
            return answer;
        }
        return new Promise(() => {});
    },
    createSimulationWorker: () => {
        let terminated = false;
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void),
            onerror: null,
            terminate() {
                terminated = true;
                port.onmessage = null;
            },
            postMessage(message: WorkerRequest) {
                if (terminated) return;
                posted_requests.push(message);
                const send = (data: WorkerResponse) => {
                    if (message.type === 'plan' && data.type === 'planned') data.admission = planAdmission(message);
                    if ('ticket' in message && 'runId' in data) Object.assign(data, { ticket: message.ticket });
                    queueMicrotask(() => { if (!terminated) port.onmessage?.({ data }); });
                };
                if (message.type === 'initialize') send({ type: 'initialized' });
                if (message.type === 'validate') send({ type: 'validated', requestId: message.requestId, validation: VALIDATION });
                if (message.type === 'plan') {
                    const planned_tasks = extra_tasks.length > 0
                        ? extra_tasks.map(task => ({ id: task.id, label: task.label, only_when_needed: false }))
                        : secondary_clocks.length > 0
                            ? [{ id: 'secondary', label: 'Secondary', only_when_needed: false }]
                            : [];
                    send({
                        type: 'planned', runId: message.runId, primarySignature: 'primary',
                        context: { swings: 2, primary_stable: true, window_cycle_ticks: 60 },
                        assumptions: { startDependenceRequested: false },
                        tasks: planned_tasks,
                    });
                    send({
                        type: 'primary-completed',
                        runId: message.runId,
                        primary: primary_clocks.length > 0 ? { signature: 'primary', alternatives: primary_clocks } : null,
                    });
                }
                if (message.type === 'task') {
                    const extra = extra_tasks.find(task => task.id === message.taskId);
                    if (extra) {
                        const deliver = () => send({
                            type: 'task-completed', runId: message.runId, taskId: extra.id,
                            run: { signature: extra.signature, alternatives: extra.clocks },
                        });
                        if (extra.hold) pending_replies.push({ send: () => deliver(), request: message });
                        else deliver();
                    } else if (message.taskId === 'secondary') {
                        const deliver = () => send({
                            type: 'task-completed', runId: message.runId, taskId: 'secondary',
                            run: { signature: 'secondary', alternatives: secondary_clocks },
                        });
                        if (hold_secondary) pending_replies.push({ send: (override?: WorkerResponse) => override ? send(override) : deliver(), request: message });
                        else deliver();
                    }
                }
                if (message.type === 'check-selected') {
                    send({ type: 'task-completed', runId: message.runId, taskId: 'check-selected', run: null, check: check_answer });
                }
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({
    page_results: {
        open: async () => active_store,
        readShownMarker: () => shown_marker,
        writeShownMarker: (key: string | null) => { shown_marker = key; },
    },
}));

beforeAll(async () => {
    const responses = new Map<number | undefined, WorkerResponse>();
    const port = {
        postMessage: (response: WorkerResponse) => responses.set('requestId' in response ? response.requestId : undefined, response),
        onmessage: null as null | ((event: { data: WorkerRequest }) => Promise<void>),
    };
    vi.stubGlobal('self', port);
    try {
        await import('@/worker/simulation.worker');
    } finally {
        vi.unstubAllGlobals();
    }
    await port.onmessage!({ data: { type: 'initialize', factorioData } });
    let next_query_id = 0;
    queryWorker = async (query: EngineQuery) => {
        const key = --next_query_id;
        await port.onmessage!({ data: { type: 'query', requestId: key, query } });
        const reply = responses.get(key);
        responses.delete(key);
        if (reply?.type !== 'answer') throw new Error(`Unexpected reply: ${reply?.type}`);
        return reply.answer;
    };
});

beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(sample_build));
    active_store = createMemoryResultsStore();
    shown_marker = null;
    posted_requests.length = 0;
    pending_replies.length = 0;
    primary_clocks = [];
    secondary_clocks = [];
    extra_tasks = [];
    check_answer = { answer: 'holds' };
    hold_secondary = false;
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function openApp() {
    coverage_settled = new Promise<void>(resolve => { coverageDone = resolve; });
    const user = userEvent.setup();
    render(<MessageProvider><App /></MessageProvider>);
    await screen.findByRole('button', { name: /^Generate$/ });
    await coverage_settled;
    await act(async () => {});
    return user;
}

async function chooseModel(user: ReturnType<typeof userEvent.setup>, option_name: string) {
    const selector = screen.getByRole('combobox', { name: 'Ranking model' });
    await user.click(selector);
    const listbox = await screen.findByRole('listbox', { name: 'Ranking model' });
    await user.click(within(listbox).getByRole('option', { name: option_name }));
}

describe('ranking model selector on the results page', () => {
    const base = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];

    it('switches live, finished and reopened results without worker requests while keeping chosen clock and Copy synced', async () => {
        // Axiom ranks axiom-best first (100 wk/min), Prism ranks prism-best first (much lower ns/tick).
        // unestimated has no Prism counts so it stays listed last under Prism.
        const axiom_best = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 100,
            blueprint: 'bp-axiom-best',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, switch_ons_at_rest: 1800, wired_inserters: 6, deciders: 5, counters: 1 }),
        });
        const prism_best = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 200,
            blueprint: 'bp-prism-best',
            counts: countsFor({ input_wake_ups: 360, switches: 600, switch_ons_at_rest: 300, wired_inserters: 2, deciders: 1, counters: 1 }),
        });
        const unestimated = makeClock(base, {
            id: 'time_study_windows',
            label: 'Time-Study Windows',
            wake_ups: 150,
            blueprint: 'bp-unestimated',
            counts: null,
        });
        primary_clocks = [axiom_best, unestimated];
        secondary_clocks = [prism_best];
        hold_secondary = true;

        const user = await openApp();
        const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));

        // Live streaming: opens on Axiom 1.0 by default.
        const selector = await screen.findByRole('combobox', { name: 'Ranking model' });
        expect(selector.textContent).toBe('Axiom 1.0');
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Takt Batches');

        // Switch to Prism while still running: sends zero worker messages, no Prism recommendation during generation.
        const requests_before_live_switch = posted_requests.length;
        await chooseModel(user, 'Prism 1.0 (experimental)');
        expect(posted_requests.length).toBe(requests_before_live_switch);
        expect(screen.getByText(/does not predict your UPS/i)).toBeTruthy();
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).not.toContain('Recommended');

        // Deliver secondary task with prism_best: without an explicit choice, live view follows Prism's new first clock.
        const finish_secondary = pending_replies.shift()!;
        await act(async () => { finish_secondary.send(); });
        await waitFor(() => expect(screen.getByRole('button', { name: 'Copy blueprint' })).toBeTruthy());

        // Finished on Prism: prism_best is rank 1 and selected, unchecked -> NOT Recommended.
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Euclidean Swings');
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).not.toContain('Recommended');
        expect(screen.getAllByRole('option')).toHaveLength(3);
        expect(screen.getByText('No estimate')).toBeTruthy();

        // Copy copies the displayed Prism first clock.
        await user.click(screen.getByRole('button', { name: 'Copy blueprint' }));
        expect(writeText).toHaveBeenLastCalledWith('bp-prism-best');

        // Switch back to Axiom with no explicit choice -> follows Axiom's first clock (Takt Batches) and updates Copy.
        const requests_before_switch = posted_requests.length;
        await chooseModel(user, 'Axiom 1.0');
        expect(posted_requests.length).toBe(requests_before_switch);
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Takt Batches');
        await user.click(screen.getByRole('button', { name: 'Copy blueprint' }));
        expect(writeText).toHaveBeenLastCalledWith('bp-axiom-best');

        // Deliberately choose Time-Study Windows, then switch to Prism -> exact chosen clock and Copy stay intact.
        await user.click(document.querySelector('[data-rail-clock="time_study_windows"]')!);
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');
        await chooseModel(user, 'Prism 1.0 (experimental)');
        expect(posted_requests.length).toBe(requests_before_switch);
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');
        await user.click(screen.getByRole('button', { name: 'Copy blueprint' }));
        expect(writeText).toHaveBeenLastCalledWith('bp-unestimated');

        // Saved generation keeps Axiom attribution.
        const entry = active_store.entries()[0];
        expect(entry.ranking_model).toBe(ORDINARY_MODEL_VERSION);

        // Reopen saved results in a fresh App mount: always opens on Axiom 1.0 and preserves the saved pick.
        cleanup();
        const requests_before_reopen = posted_requests.length;
        const user2 = await openApp();
        const writeTextReopened = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        await screen.findByRole('button', { name: 'Copy blueprint' });
        await user2.click(screen.getByRole('button', { name: /^Results$/ }));
        const reopened_selector = await screen.findByRole('combobox', { name: 'Ranking model' });
        expect(reopened_selector.textContent).toBe('Axiom 1.0');
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');

        // Switch reopened results to Prism: zero generation/task/check requests, chosen clock and Copy stay synced.
        const requests_after_reopen = posted_requests.filter(r => r.type !== 'initialize').length;
        await chooseModel(user2, 'Prism 1.0 (experimental)');
        expect(posted_requests.filter(r => r.type !== 'initialize').length).toBe(requests_after_reopen);
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');
        await user2.click(screen.getByRole('button', { name: 'Copy blueprint' }));
        expect(writeTextReopened).toHaveBeenLastCalledWith('bp-unestimated');
        expect(requests_before_reopen).toBeGreaterThan(0);
    });

    it('marks Prism first clock Recommended only after generation when it passed the longer check', async () => {
        // Same clock wins both Axiom and Prism, and passes the automatic longer check -> Recommended under Prism.
        const winner = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 50,
            blueprint: 'bp-winner',
            counts: countsFor({ input_wake_ups: 180, switches: 300, switch_ons_at_rest: 150, wired_inserters: 2, deciders: 1, counters: 1 }),
        });
        const slower = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 200,
            blueprint: 'bp-slower',
            counts: countsFor({ input_wake_ups: 720, switches: 1800, switch_ons_at_rest: 900, wired_inserters: 6, deciders: 5, counters: 1 }),
        });
        primary_clocks = [winner, slower];
        check_answer = { answer: 'holds' };

        const user = await openApp();
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await screen.findByRole('button', { name: 'Copy blueprint' });
        await chooseModel(user, 'Prism 1.0 (experimental)');
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('Recommended');
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('passed longer stability check');
        expect(withLongerRun).toBeTypeOf('function');
        expect(page_results).toBeTruthy();
    });

    it('keeps clipboard bytes, Copy tooltip and selection synced in both directions while running', async () => {
        const axiom_best = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 100,
            blueprint: 'bp-axiom-best',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, switch_ons_at_rest: 1800, wired_inserters: 6, deciders: 5, counters: 1 }),
        });
        const windows = makeClock(base, {
            id: 'time_study_windows',
            label: 'Time-Study Windows',
            wake_ups: 150,
            blueprint: 'bp-windows',
            counts: null,
        });
        const prism_best = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 200,
            blueprint: 'bp-prism-best',
            counts: countsFor({ input_wake_ups: 360, switches: 600, switch_ons_at_rest: 300, wired_inserters: 2, deciders: 1, counters: 1 }),
        });
        primary_clocks = [axiom_best, windows];
        secondary_clocks = [prism_best];
        hold_secondary = true;

        const user = await openApp();
        const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await screen.findByRole('combobox', { name: 'Ranking model' });

        // Switch to Prism while running, explicitly pick Time-Study Windows, copy, then switch to Axiom.
        await chooseModel(user, 'Prism 1.0 (experimental)');
        await user.click(document.querySelector('[data-rail-clock="time_study_windows"]')!);
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');
        const prism_copy = screen.getByRole('button', { name: 'Copy blueprint' });
        await user.hover(prism_copy);
        await act(async () => {});
        expect(screen.queryByText(COPY_CURRENT_BEST_TOOLTIP)).toBeNull();
        await user.click(prism_copy);
        expect(writeText).toHaveBeenLastCalledWith('bp-windows');

        // Switch to Axiom while still running: header keeps Time-Study Windows and WorkflowBar copies it without pinning Takt Batches.
        await chooseModel(user, 'Axiom 1.0');
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');
        const axiom_copy = screen.getByRole('button', { name: /Copy blueprint|Copied/ });
        expect(screen.queryByRole('button', { name: 'Copy current best' })).toBeNull();
        await user.click(axiom_copy);
        expect(writeText).toHaveBeenLastCalledWith('bp-windows');
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');

        // Switch back to Prism while still running: selection and Copy remain Time-Study Windows.
        await chooseModel(user, 'Prism 1.0 (experimental)');
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');
        await user.click(screen.getByRole('button', { name: /Copy blueprint|Copied/ }));
        expect(writeText).toHaveBeenLastCalledWith('bp-windows');
    });

    it('never claims an unchecked Prism replacement first clock is recommended after a lost pick', async () => {
        const axiom_winner = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 50,
            blueprint: 'bp-axiom',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, switch_ons_at_rest: 1800, wired_inserters: 6, deciders: 5, counters: 1 }),
        });
        const picked = makeClock(base, {
            id: 'pitch_pickups',
            label: 'Pitch Pickups',
            wake_ups: 150,
            blueprint: 'bp-picked',
            counts: countsFor({ deciders: 4, counters: 1 }),
        });
        const replacement = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 200,
            blueprint: 'bp-replacement',
            counts: countsFor({ deciders: 1, counters: 1 }),
        });
        primary_clocks = [axiom_winner];
        extra_tasks = [
            { id: 'one', label: 'One', signature: 'same-clock', clocks: [replacement], hold: true },
            { id: 'two', label: 'Two', signature: 'same-clock', clocks: [picked], hold: false },
        ];

        const user = await openApp();
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await screen.findByRole('combobox', { name: 'Ranking model' });
        await chooseModel(user, 'Prism 1.0 (experimental)');
        await user.click(document.querySelector('[data-rail-clock="pitch_pickups"]')!);

        // Deliver the earlier task ('one') with the same clock signature so it replaces the picked clock.
        const finish_one = pending_replies.find(entry => entry.request.type === 'task' && entry.request.taskId === 'one')!;
        await act(async () => { finish_one.send({} as WorkerResponse); });
        await waitFor(() => expect(document.querySelector('[data-run-notes]')?.textContent).toContain('no longer in the list'));

        const expected_note = 'Pitch Pickups, the clock you picked, is no longer in the list, so the first clock is selected.';
        expect(document.querySelector('[data-run-notes]')?.textContent).toBe(expected_note);
        expect(document.querySelector('[data-run-notes]')?.textContent).not.toMatch(/recommended/i);
        const live_status = Array.from(document.querySelectorAll('[role="status"]')).map(node => node.textContent).join(' ');
        expect(live_status).toContain(expected_note);
        expect(live_status).not.toMatch(/recommended/i);
    });

    it.each(['{Enter}', ' '])('pins the focused implicit first clock with keyboard %s so switching models keeps it', async key => {
        const axiom_best = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 100,
            blueprint: 'bp-axiom-best',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, switch_ons_at_rest: 1800, wired_inserters: 6, deciders: 5, counters: 1 }),
        });
        const prism_best = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 200,
            blueprint: 'bp-prism-best',
            counts: countsFor({ input_wake_ups: 360, switches: 600, switch_ons_at_rest: 300, wired_inserters: 2, deciders: 1, counters: 1 }),
        });
        primary_clocks = [axiom_best, prism_best];

        const user = await openApp();
        const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await screen.findByRole('button', { name: 'Copy blueprint' });

        // Focus the implicit first clock directly and activate with Enter or Space without moving rows first.
        const first_option = document.querySelector<HTMLElement>('[data-rail-clock="takt_batches"]')!;
        first_option.focus();
        await user.keyboard(key);

        // Switching to Prism must preserve Takt Batches and Copy must copy its bytes.
        await chooseModel(user, 'Prism 1.0 (experimental)');
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Takt Batches');
        await user.click(screen.getByRole('button', { name: 'Copy blueprint' }));
        expect(writeText).toHaveBeenLastCalledWith('bp-axiom-best');
    });

    it('keeps a visible explicit choice and Copy across model switches after a worker error leaves partial rows on screen', async () => {
        const axiom_best = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 100,
            blueprint: 'bp-axiom-best',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, switch_ons_at_rest: 1800, wired_inserters: 6, deciders: 5, counters: 1 }),
        });
        const windows = makeClock(base, {
            id: 'time_study_windows',
            label: 'Time-Study Windows',
            wake_ups: 150,
            blueprint: 'bp-windows',
            counts: null,
        });
        primary_clocks = [axiom_best, windows];
        secondary_clocks = [axiom_best];
        hold_secondary = true;

        const user = await openApp();
        const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await screen.findByRole('combobox', { name: 'Ranking model' });

        await chooseModel(user, 'Prism 1.0 (experimental)');
        await user.click(document.querySelector('[data-rail-clock="time_study_windows"]')!);
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');

        // Fail the held secondary task: error alert appears while partial rows stay visible.
        const finish_secondary = pending_replies.shift()!;
        const run_id = 'runId' in finish_secondary.request ? finish_secondary.request.runId : 1;
        await act(async () => {
            finish_secondary.send({ type: 'error', runId: run_id, message: 'Secondary worker failed' });
        });
        await screen.findAllByText('Secondary worker failed');
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');

        // Switching to Axiom must keep Time-Study Windows displayed and copied.
        await chooseModel(user, 'Axiom 1.0');
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Time-Study Windows');
        await user.click(screen.getByRole('button', { name: 'Copy blueprint' }));
        expect(writeText).toHaveBeenLastCalledWith('bp-windows');
    });
});
