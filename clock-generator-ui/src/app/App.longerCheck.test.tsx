// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigSchema, type ConfigValidation } from 'clock-generator/browser';
import {
    estimatePrismClock,
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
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
import { openResultsStore } from '@/utils/resultsStore';
import { belt, build, infinityChest, inserter, machine } from '@/test/fixtures';
import { LEGACY_BUILD_KEY } from '@/utils/buildLibrary';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { EngineQuery, LongerCheckRequest, WorkerRequest, WorkerResponse } from '@/worker/types';
import type { ResultsStore } from '@/features/results/storage/keptResults';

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
): PrismClockCounts {
    const priced = Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>;
    const unpriced = Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>;
    return { priced, unpriced, borrowed: [], start_count: 1 };
}

function makeClock(base: ClockAlternativeView, overrides: {
    id: string;
    label: string;
    wake_ups: number;
    blueprint: string;
    counts: PrismClockCounts;
}): ClockAlternativeView {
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
        finished: {
            clock_windows: { 'inserter:1': [{ start: 0, end: 10 }] },
            window_cycle_ticks: 60,
            counter: { ticks: 60, scale: 1 },
            expected_output_items: 2,
            swings: {},
            wired_inserters: [1],
            planned: { terminal_swing_count: overrides.wake_ups },
        },
        prism_counts: overrides.counts,
        prism_estimate: estimatePrismClock(overrides.counts),
        longer_check: undefined,
    };
}

function createCloningIndexedDb() {
    const stores: Record<string, Map<string, unknown>> = { entries: new Map(), records: new Map() };
    return {
        open() {
            const req = { result: undefined as unknown, onupgradeneeded: null as (() => void) | null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
            const db = {
                objectStoreNames: { contains: () => true },
                close: vi.fn(),
                transaction() {
                    let pending = 0;
                    let completed = false;
                    let aborted = false;
                    const scheduleComplete = () => {
                        queueMicrotask(() => {
                            if (pending === 0 && !completed && !aborted) {
                                completed = true;
                                tx.oncomplete?.();
                            }
                        });
                    };
                    const tx = {
                        oncomplete: null as (() => void) | null,
                        onabort: null as (() => void) | null,
                        abort() {
                            if (aborted || completed) return;
                            aborted = true;
                            queueMicrotask(() => tx.onabort?.());
                        },
                        objectStore(name: string) {
                            const map = stores[name];
                            return {
                                get(key: string) {
                                    pending++;
                                    const value = map.has(key) ? structuredClone(map.get(key)) : undefined;
                                    const r = { result: value, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                                    queueMicrotask(() => {
                                        if (!aborted) r.onsuccess?.();
                                        pending--;
                                        if (pending === 0) scheduleComplete();
                                    });
                                    return r;
                                },
                                delete(key: string) { map.delete(key); },
                                put(value: { key: string }) { map.set(value.key, structuredClone(value)); },
                                openCursor() {
                                    pending++;
                                    const items = [...map.values()].map(item => structuredClone(item));
                                    let idx = 0;
                                    const r = { result: null as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                                    const step = () => {
                                        if (aborted) return;
                                        if (idx < items.length) {
                                            const value = items[idx++];
                                            r.result = { value, continue: () => queueMicrotask(step) };
                                            r.onsuccess?.();
                                        } else {
                                            r.result = null;
                                            r.onsuccess?.();
                                            pending--;
                                            if (pending === 0) scheduleComplete();
                                        }
                                    };
                                    queueMicrotask(step);
                                    return r;
                                },
                            };
                        },
                    };
                    scheduleComplete();
                    return tx;
                },
            };
            req.result = db;
            queueMicrotask(() => req.onsuccess?.());
            return req;
        },
    } as unknown as IDBFactory;
}

let queryWorker: (query: EngineQuery) => Promise<unknown>;
let idb_factory = createCloningIndexedDb();
let shown_marker: string | null = null;
let hold_validation = false;
const pending_validations: { reply: () => void }[] = [];
let coverageDone = () => {};
let coverage_settled = new Promise<void>(resolve => { coverageDone = resolve; });
const posted_requests: WorkerRequest[] = [];
const pending_manual_checks: {
    request: LongerCheckRequest;
    reply: (check: SelectedClockCheck<RatedClockLoss>) => void;
    sendRaw: (response: WorkerResponse) => void;
    terminated: () => boolean;
}[] = [];
let primary_clocks: ClockAlternativeView[] = [];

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
                if (message.type === 'validate') {
                    if (hold_validation) {
                        pending_validations.push({ reply: () => send({ type: 'validated', requestId: message.requestId, validation: VALIDATION }) });
                    } else {
                        send({ type: 'validated', requestId: message.requestId, validation: VALIDATION });
                    }
                }
                if (message.type === 'plan') {
                    send({
                        type: 'planned', runId: message.runId, primarySignature: 'primary',
                        context: { swings: 2, primary_stable: true, window_cycle_ticks: 60 },
                        assumptions: { startDependenceRequested: false },
                        tasks: [],
                    });
                    send({
                        type: 'primary-completed',
                        runId: message.runId,
                        primary: { signature: 'primary', alternatives: primary_clocks },
                    });
                }
                if (message.type === 'check-selected') {
                    send({ type: 'task-completed', runId: message.runId, taskId: 'check-selected', run: null, check: { answer: 'holds' } });
                }
                if (message.type === 'longer-check') {
                    pending_manual_checks.push({
                        request: message,
                        reply: check => send({ type: 'longer-check-completed', requestId: message.requestId, check }),
                        sendRaw: data => queueMicrotask(() => { port.onmessage?.({ data }); }),
                        terminated: () => terminated,
                    });
                }
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({
    page_results: {
        open: (): Promise<ResultsStore> => openResultsStore({ indexedDB: idb_factory }, APP_VERSION),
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
    idb_factory = createCloningIndexedDb();
    shown_marker = null;
    hold_validation = false;
    pending_validations.length = 0;
    posted_requests.length = 0;
    pending_manual_checks.length = 0;
    primary_clocks = [];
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

describe('manual longer stability check on the results page', () => {
    const base = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];

    it('runs, stops, persists passed and unstable outcomes across IndexedDB reloads, and preserves selection and Copy', async () => {
        const axiom_best = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 80,
            blueprint: 'bp-takt',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, deciders: 6, counters: 1 }),
        });
        const prism_best = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 140,
            blueprint: 'bp-euclidean',
            counts: countsFor({ input_wake_ups: 360, switches: 600, deciders: 1, counters: 1 }),
        });
        const third_clock = makeClock(base, {
            id: 'time_study_windows',
            label: 'Time-Study Windows',
            wake_ups: 160,
            blueprint: 'bp-windows',
            counts: countsFor({ input_wake_ups: 360, switches: 1200, deciders: 2, counters: 1 }),
        });
        primary_clocks = [axiom_best, prism_best, third_clock];

        const user = await openApp();
        const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));

        // Switch to Prism: Euclidean Swings is first and unchecked, so not Recommended yet.
        await screen.findByRole('combobox', { name: 'Ranking model' });
        await chooseModel(user, 'Prism 1.0 (experimental)');
        const header = () => document.querySelector<HTMLElement>('[data-clock-header]')!;
        expect(within(header()).getByText('Euclidean Swings')).toBeTruthy();
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).not.toContain('Recommended');

        // Click Run longer check, verify progress & Stop, then Stop -> clock stays unchecked.
        await user.click(within(header()).getByRole('button', { name: 'Run longer check' }));
        expect(pending_manual_checks).toHaveLength(1);
        expect(pending_manual_checks[0].request.clock).toEqual(prism_best.finished);
        expect(within(header()).getByRole('status').textContent).toContain('Checking');
        await user.click(within(header()).getByRole('button', { name: /Stop/i }));
        expect(pending_manual_checks[0].terminated()).toBe(true);
        expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unchecked');

        // Run again and pass -> Euclidean Swings qualifies as Recommended under Prism.
        await user.click(within(header()).getByRole('button', { name: 'Run longer check' }));
        expect(pending_manual_checks).toHaveLength(2);
        await act(async () => { pending_manual_checks[1].reply({ answer: 'holds' }); });
        await waitFor(() => expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('passed longer stability check'));
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('Recommended');

        // Reload page from IndexedDB (no generation!): passed check persists and we can check another unchecked clock after reload.
        cleanup();
        posted_requests.length = 0;
        const user2 = await openApp();
        await waitFor(() => expect(screen.getByRole('button', { name: /^Copy blueprint$/ })).toBeTruthy());
        await user2.click(screen.getByRole('button', { name: /^Results$/ }));
        await chooseModel(user2, 'Prism 1.0 (experimental)');
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('passed longer stability check');
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('Recommended');
        // Zero new generation requests after reload.
        expect(posted_requests.filter(req => req.type === 'plan')).toHaveLength(0);

        // Explicitly select Time-Study Windows, run manual check after reload -> falls_short!
        await user2.click(document.querySelector<HTMLElement>('[data-rail-clock="time_study_windows"]')!);
        expect(within(header()).getByText('Time-Study Windows')).toBeTruthy();
        await user2.click(within(header()).getByRole('button', { name: 'Run longer check' }));
        const reload_check = pending_manual_checks.at(-1)!;
        expect(reload_check.request.clock).toEqual(third_clock.finished);
        const loss: RatedClockLoss = {
            start: 'full',
            clock_tick: 10,
            output_items_per_window_cycle: 1,
            expected_output_items: 2,
            items_per_second: 1,
            rate_off_target: -1,
        };
        await act(async () => { reload_check.reply({ answer: 'falls_short', loss }); });
        await waitFor(() => expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unstable'));
        // Chosen clock stays selected and Copy copies its blueprint.
        expect(within(header()).getByText('Time-Study Windows')).toBeTruthy();
        const rail_ids_prism = [...document.querySelectorAll<HTMLElement>('[data-rail-clock]')].map(el => el.dataset.railClock);
        expect(rail_ids_prism.at(-1)).toBe('time_study_windows');

        // Switch to Axiom: Time-Study Windows stays selected and is ranked last under Axiom too.
        await chooseModel(user2, 'Axiom 1.0');
        expect(within(header()).getByText('Time-Study Windows')).toBeTruthy();
        const rail_ids_axiom = [...document.querySelectorAll<HTMLElement>('[data-rail-clock]')].map(el => el.dataset.railClock);
        expect(rail_ids_axiom.at(-1)).toBe('time_study_windows');
        writeText.mockClear();
        await user2.click(screen.getByRole('button', { name: /^Copy blueprint$/ }));
        expect(writeText).toHaveBeenCalledWith('bp-windows');

        // Reload a second time: both orders and chosen unstable clock survive!
        cleanup();
        const user3 = await openApp();
        await waitFor(() => expect(screen.getByRole('button', { name: /^Copy blueprint$/ })).toBeTruthy());
        await user3.click(screen.getByRole('button', { name: /^Results$/ }));
        expect(within(header()).getByText('Time-Study Windows')).toBeTruthy();
        expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unstable');
        expect([...document.querySelectorAll<HTMLElement>('[data-rail-clock]')].map(el => el.dataset.railClock).at(-1)).toBe('time_study_windows');
        await chooseModel(user3, 'Prism 1.0 (experimental)');
        expect(within(header()).getByText('Time-Study Windows')).toBeTruthy();
        expect([...document.querySelectorAll<HTMLElement>('[data-rail-clock]')].map(el => el.dataset.railClock).at(-1)).toBe('time_study_windows');
    });

    it('shows a check without an answer separately, never counts it as passed, and cancels on Generate again', async () => {
        const axiom_best = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 80,
            blueprint: 'bp-takt',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, deciders: 6, counters: 1 }),
        });
        const prism_best = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 140,
            blueprint: 'bp-euclidean',
            counts: countsFor({ input_wake_ups: 360, switches: 600, deciders: 1, counters: 1 }),
        });
        primary_clocks = [axiom_best, prism_best];

        const user = await openApp();
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await screen.findByRole('combobox', { name: 'Ranking model' });
        await chooseModel(user, 'Prism 1.0 (experimental)');
        const header = () => document.querySelector<HTMLElement>('[data-clock-header]')!;

        // Start check, then click Generate again -> cancels check, leaves clock unchecked, ignores late reply.
        await user.click(within(header()).getByRole('button', { name: 'Run longer check' }));
        const cancelled_check = pending_manual_checks.at(-1)!;
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await waitFor(() => expect(cancelled_check.terminated()).toBe(true));
        await act(async () => {
            cancelled_check.sendRaw({ type: 'longer-check-completed', requestId: cancelled_check.request.requestId, check: { answer: 'holds' } });
        });
        await chooseModel(user, 'Prism 1.0 (experimental)');
        expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unchecked');
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).not.toContain('Recommended');

        // Run check and return no answer: shown distinctly and never recommended under Prism.
        await user.click(within(header()).getByRole('button', { name: 'Run longer check' }));
        const no_answer_check = pending_manual_checks.at(-1)!;
        await act(async () => { no_answer_check.reply({ answer: 'none' }); });
        await waitFor(() => expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('no-answer'));
        expect(within(header()).getByText('Longer check: no answer')).toBeTruthy();
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).not.toContain('Recommended');

        // Diagnostics shows the engine's no-answer wording.
        await user.click(within(header()).getByRole('button', { name: 'Diagnostics' }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).toContain('The longer run gave no answer, so this check says nothing about this clock.');
    });

    it('retires a running manual check immediately when Generate is pressed after reload while validation is held, ignores late replies, and leaves the clock unchecked after Cancel', async () => {
        const axiom_best = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 80,
            blueprint: 'bp-takt',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, deciders: 6, counters: 1 }),
        });
        const prism_best = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 140,
            blueprint: 'bp-euclidean',
            counts: countsFor({ input_wake_ups: 360, switches: 600, deciders: 1, counters: 1 }),
        });
        primary_clocks = [axiom_best, prism_best];

        const user = await openApp();
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await screen.findByRole('combobox', { name: 'Ranking model' });

        // Reopen after reload (validation starts at 'none'), hold validation, start manual check, then press Generate.
        cleanup();
        hold_validation = true;
        const user2 = await openApp();
        await waitFor(() => expect(screen.getByRole('button', { name: /^Copy blueprint$/ })).toBeTruthy());
        await user2.click(screen.getByRole('button', { name: /^Results$/ }));
        await chooseModel(user2, 'Prism 1.0 (experimental)');
        const header = () => document.querySelector<HTMLElement>('[data-clock-header]')!;

        await user2.click(within(header()).getByRole('button', { name: 'Run longer check' }));
        const active_check = pending_manual_checks.at(-1)!;
        expect(within(header()).getByRole('status').textContent).toContain('Checking');

        // Press Generate while validation is held: manual check retires at once, before runSimulation starts,
        // and Run longer check is disabled while validation is pending.
        await user2.click(screen.getByRole('button', { name: /^Generate$/ }));
        await waitFor(() => expect(active_check.terminated()).toBe(true));
        expect(pending_validations).toHaveLength(1);
        expect(within(header()).queryByRole('status')).toBeNull();
        expect(within(header()).getByRole('button', { name: 'Run longer check' }).hasAttribute('disabled')).toBe(true);

        // Late reply from the cancelled manual check is ignored while validation is held.
        await act(async () => {
            active_check.sendRaw({ type: 'longer-check-completed', requestId: active_check.request.requestId, check: { answer: 'holds' } });
        });
        expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unchecked');

        // Cancel validation: Checking is not stuck, Run longer check is enabled again, and the clock remains unchecked.
        await user2.click(screen.getByRole('button', { name: /^Cancel$/ }));
        await waitFor(() => expect(screen.getByRole('button', { name: /^Generate$/ })).toBeTruthy());
        expect(within(header()).queryByRole('status')).toBeNull();
        expect(within(header()).getByRole('button', { name: 'Run longer check' }).hasAttribute('disabled')).toBe(false);
        expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unchecked');
    });

    it('keeps cost comparison, explicit selection, Copy bytes, and manual longer checks aligned across reranking and reload with zero worker work from opening costs', async () => {
        const axiom_best = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 80,
            blueprint: 'bp-takt-combined',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, deciders: 6, counters: 1 }),
        });
        const prism_best = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 140,
            blueprint: 'bp-euclidean-combined',
            counts: countsFor({ input_wake_ups: 360, switches: 600, deciders: 1, counters: 1 }, { belt_wake_ups: 24 }),
        });
        const prism_second = makeClock(base, {
            id: 'time_study_windows',
            label: 'Time-Study Windows',
            wake_ups: 160,
            blueprint: 'bp-windows-combined',
            counts: countsFor({ input_wake_ups: 360, switches: 1200, deciders: 2, counters: 1 }),
        });
        primary_clocks = [axiom_best, prism_best, prism_second];

        const user = await openApp();
        const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await screen.findByRole('combobox', { name: 'Ranking model' });
        await chooseModel(user, 'Prism 1.0 (experimental)');
        const header = () => document.querySelector<HTMLElement>('[data-clock-header]')!;

        // Wait for generation cleanup to finish before recording baseline worker request count.
        await waitFor(() => expect(within(header()).getByRole('button', { name: 'Run longer check' })).toBeTruthy());
        // Explicitly select Euclidean Swings (Prism #1, unchecked) and open Estimated cost + What Prism does not know.
        await user.click(document.querySelector<HTMLElement>('[data-rail-clock="euclidean_swings"]')!);
        const openCosts = async () => {
            await user.click(screen.getByRole('button', { name: 'Diagnostics' }));
            return screen.getByRole('region', { name: 'Estimated cost details' });
        };
        const closeCosts = async () => {
            await user.keyboard('{Escape}');
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        };
        const requests_before_costs = posted_requests.length;
        await openCosts();
        expect(screen.getByRole('region', { name: 'Estimated cost details' })).toBeTruthy();
        expect(screen.getByText('Total of priced costs (ns/tick)')).toBeTruthy();
        expect(screen.getByText('Unpriced work (not in total)')).toBeTruthy();
        expect(screen.getByRole('region', { name: 'What Prism does not know' })).toBeTruthy();
        await closeCosts();
        // Opening Diagnostics must not start worker requests.
        expect(posted_requests.slice(requests_before_costs)).toEqual([]);

        // Shift-click Time-Study Windows to compare A (Euclidean Swings) vs B (Time-Study Windows).
        await user.keyboard('{Shift>}');
        await user.click(document.querySelector<HTMLElement>('[data-rail-clock="time_study_windows"]')!);
        await user.keyboard('{/Shift}');
        expect((await openCosts()).textContent).toMatch(/Comparing #1 · Euclidean Swings with #2 · Time-Study Windows \(compared clock\)/);
        // Comparing clocks starts no generation or longer-check work, and reopening Diagnostics starts no worker work at all.
        expect(posted_requests.slice(requests_before_costs).filter(req => req.type === 'longer-check' || req.type === 'plan' || req.type === 'validate')).toEqual([]);
        const requests_before_reopen_costs = posted_requests.length;
        await closeCosts();
        await openCosts();
        await closeCosts();
        expect(posted_requests.slice(requests_before_reopen_costs)).toEqual([]);

        // Copy copies selected clock A (NOT compared clock B).
        writeText.mockClear();
        await user.click(screen.getByRole('button', { name: /^Copy blueprint$/ }));
        expect(writeText).toHaveBeenCalledWith('bp-euclidean-combined');

        // Run longer check while comparing: sends exactly one request for selected clock A (Euclidean Swings), not B.
        await user.click(within(header()).getByRole('button', { name: 'Run longer check' }));
        expect(pending_manual_checks).toHaveLength(1);
        expect(pending_manual_checks[0].request.clock).toEqual(prism_best.finished);

        // Fail selected clock A -> moves down under both Prism and Axiom, stays selected, Copy still copies A, cost comparison stays available.
        const loss: RatedClockLoss = {
            start: 'full',
            clock_tick: 12,
            output_items_per_window_cycle: 1,
            expected_output_items: 2,
            items_per_second: 1,
            rate_off_target: -1,
        };
        await act(async () => { pending_manual_checks[0].reply({ answer: 'falls_short', loss }); });
        await waitFor(() => expect(header().querySelector('[data-clock-heading="A"] [data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unstable'));
        expect(header().querySelector('[data-clock-heading="A"] [data-clock-name]')?.textContent).toBe('Euclidean Swings');
        expect(header().querySelector('[data-clock-heading="B"] [data-clock-name]')?.textContent).toBe('Time-Study Windows');
        expect((await openCosts()).textContent).toContain('Total of priced costs (ns/tick)');
        await closeCosts();
        expect([...document.querySelectorAll<HTMLElement>('[data-rail-clock]')].map(el => el.dataset.railClock).at(-1)).toBe('euclidean_swings');
        writeText.mockClear();
        await user.click(screen.getByRole('button', { name: /^Copy blueprint$/ }));
        expect(writeText).toHaveBeenCalledWith('bp-euclidean-combined');

        // Switch explicit selection to Time-Study Windows (now Prism #1), compare against Takt Batches, pass its longer check.
        await user.click(document.querySelector<HTMLElement>('[data-rail-clock="time_study_windows"]')!);
        await user.keyboard('{Shift>}');
        await user.click(document.querySelector<HTMLElement>('[data-rail-clock="takt_batches"]')!);
        await user.keyboard('{/Shift}');
        expect((await openCosts()).textContent).toMatch(/Comparing #1 · Time-Study Windows with #2 · Takt Batches \(compared clock\)/);
        await closeCosts();
        writeText.mockClear();
        await user.click(screen.getByRole('button', { name: /^Copy blueprint$/ }));
        expect(writeText).toHaveBeenCalledWith('bp-windows-combined');

        await user.click(within(header()).getByRole('button', { name: 'Run longer check' }));
        expect(pending_manual_checks).toHaveLength(2);
        expect(pending_manual_checks[1].request.clock).toEqual(prism_second.finished);
        await act(async () => { pending_manual_checks[1].reply({ answer: 'holds' }); });
        await waitFor(() => expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('passed longer stability check'));
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('Recommended');

        // Reload from IndexedDB: explicit selection, Copy bytes, both rankings, both longer-check outcomes, and cost breakdown survive with zero worker work.
        cleanup();
        posted_requests.length = 0;
        const user2 = await openApp();
        await waitFor(() => expect(screen.getByRole('button', { name: /^Copy blueprint$/ })).toBeTruthy());
        await user2.click(screen.getByRole('button', { name: /^Results$/ }));
        // Axiom view after reload: Time-Study Windows stays selected, Euclidean Swings is last (unstable), Copy copies Time-Study Windows.
        expect(within(header()).getByText('Time-Study Windows')).toBeTruthy();
        expect([...document.querySelectorAll<HTMLElement>('[data-rail-clock]')].map(el => el.dataset.railClock).at(-1)).toBe('euclidean_swings');
        writeText.mockClear();
        await user2.click(screen.getByRole('button', { name: /^Copy blueprint$/ }));
        expect(writeText).toHaveBeenCalledWith('bp-windows-combined');

        // Switch to Prism after reload: Time-Study Windows stays selected and Recommended, open Estimated cost triggers zero worker work.
        await chooseModel(user2, 'Prism 1.0 (experimental)');
        expect(within(header()).getByText('Time-Study Windows')).toBeTruthy();
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('passed longer stability check');
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('Recommended');
        expect([...document.querySelectorAll<HTMLElement>('[data-rail-clock]')].map(el => el.dataset.railClock).at(-1)).toBe('euclidean_swings');
        const reload_requests = posted_requests.length;
        await user2.click(screen.getByRole('button', { name: 'Diagnostics' }));
        expect(screen.getByText('Total of priced costs (ns/tick)')).toBeTruthy();
        expect(posted_requests.length).toBe(reload_requests);
    });

    it('retires a running manual check when the user edits the build on Configure, ignores its late reply, and keeps the clock unchecked after undo and reload', async () => {
        const axiom_best = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 80,
            blueprint: 'bp-takt-edit',
            counts: countsFor({ input_wake_ups: 360, switches: 3600, deciders: 6, counters: 1 }),
        });
        const prism_best = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 140,
            blueprint: 'bp-euclidean-edit',
            counts: countsFor({ input_wake_ups: 360, switches: 600, deciders: 1, counters: 1 }),
        });
        primary_clocks = [axiom_best, prism_best];

        const user = await openApp();
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await screen.findByRole('combobox', { name: 'Ranking model' });
        await chooseModel(user, 'Prism 1.0 (experimental)');
        const header = () => document.querySelector<HTMLElement>('[data-clock-header]')!;

        // Start manual longer check on the unchecked Prism #1 clock.
        await user.click(within(header()).getByRole('button', { name: 'Run longer check' }));
        const edited_check = pending_manual_checks.at(-1)!;
        expect(edited_check.terminated()).toBe(false);

        // Switch to Configure and edit the target rate (this marks results stale without calling clearResults).
        await user.click(screen.getByRole('button', { name: /^Configure$/ }));
        const rate_input = screen.getByRole('textbox', { name: /Items per Second/i });
        await user.clear(rate_input);
        await user.type(rate_input, '2');

        // Editing the build must immediately terminate the running manual check worker.
        await waitFor(() => expect(edited_check.terminated()).toBe(true));

        // Deliver a late "holds" reply from the terminated worker -> must be ignored.
        await act(async () => {
            edited_check.sendRaw({ type: 'longer-check-completed', requestId: edited_check.request.requestId, check: { answer: 'holds' } });
        });

        // Switch back to Results while still edited: clock is unchecked and Run longer check is disabled while stale.
        await user.click(screen.getByRole('button', { name: /^Results$/ }));
        expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unchecked');
        expect(within(header()).getByRole('button', { name: 'Run longer check' }).hasAttribute('disabled')).toBe(true);

        // Undo the edit by restoring target rate to 1: clock stays unchecked and Run longer check becomes enabled again.
        await user.click(screen.getByRole('button', { name: /^Configure$/ }));
        await user.clear(rate_input);
        await user.type(rate_input, '1');
        await user.click(screen.getByRole('button', { name: /^Results$/ }));
        expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unchecked');
        expect(within(header()).getByRole('button', { name: 'Run longer check' }).hasAttribute('disabled')).toBe(false);

        // Reload from IndexedDB: saved clock is still unchecked.
        cleanup();
        const user2 = await openApp();
        await waitFor(() => expect(screen.getByRole('button', { name: /^Copy blueprint$/ })).toBeTruthy());
        await user2.click(screen.getByRole('button', { name: /^Results$/ }));
        await chooseModel(user2, 'Prism 1.0 (experimental)');
        expect(header().querySelector('[data-longer-check-status]')?.getAttribute('data-longer-check-status')).toBe('unchecked');
    });
});
