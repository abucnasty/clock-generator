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
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/app/App';
import { MessageProvider } from '@/components/Messages';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { belt, build, infinityChest, inserter, machine } from '@/test/fixtures';
import { planAdmission } from '@/test/planAdmission';
import { LEGACY_BUILD_KEY } from '@/utils/buildLibrary';
import { parseFormConfig } from '@/utils/configForm/formConfig';
import { createMemoryResultsStore } from '@/utils/resultsStore';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 20_000 });

const VALIDATION: ConfigValidation = {
    counts: 'made',
    output_swings_per_cycle: 2,
    cycle_ticks: 60,
    used_lcm: 1,
    window_cycle_ticks: 60,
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
    return {
        priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
        unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>,
        borrowed: [],
        start_count: 1,
    };
}

// Worked example from docs/maintainer/ranking-model.md:
// Clock A (Axiom #1): 169.1 ns/tick, Clock B (Prism #1): 142.95 ns/tick, diff B - A = -26.15 ns/tick.
// Both combined price reversal (deciders 8.4 -> 31, extra pickups 68 -> 155) AND unpriced differences (belt wakeups & belt waits).
const WORKED_A_COUNTS = countsFor({
    input_wake_ups: 360,
    output_wake_ups_assembling_machine: 270,
    switches: 3600,
    switch_ons_at_rest: 1800,
    wired_inserters: 6,
    deciders: 4,
    counters: 1,
});
const WORKED_B_COUNTS = countsFor(
    {
        input_wake_ups: 720,
        extra_pickups: 900,
        switches: 1800,
        switch_ons_at_rest: 900,
        wired_inserters: 6,
        deciders: 5,
        counters: 1,
    },
    {
        belt_wake_ups: 12,
        belt_wait_ticks: 180,
    },
);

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
        finished: { id: overrides.id, wake_ups: overrides.wake_ups } as unknown as ClockAlternativeView['finished'],
        prism_counts: overrides.counts,
        prism_estimate: estimatePrismClock(overrides.counts),
        longer_check: undefined,
    };
}

let queryWorker: (query: EngineQuery) => Promise<unknown>;
let active_store = createMemoryResultsStore();
let shown_marker: string | null = null;
let coverageDone = () => {};
let coverage_settled = new Promise<void>(resolve => { coverageDone = resolve; });
const posted_requests: WorkerRequest[] = [];
let primary_clocks: ClockAlternativeView[] = [];
let check_answer: SelectedClockCheck<RatedClockLoss> = { answer: 'holds' };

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
                    send({
                        type: 'planned',
                        runId: message.runId,
                        primarySignature: 'primary',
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
                    send({ type: 'task-completed', runId: message.runId, taskId: 'check-selected', run: null, check: check_answer });
                }
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('@/app/pageResults', () => ({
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
    primary_clocks = [];
    check_answer = { answer: 'holds' };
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

describe('reopened Prism cost comparison through the results page', () => {
    const base = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];

    it('restores the doubtful pair from saved results, compares signed differences, keeps check status and copies actual blueprint bytes', async () => {
        const axiom_first = makeClock(base, {
            id: 'takt_batches',
            label: 'Takt Batches',
            wake_ups: 630,
            blueprint: 'bp-worked-a',
            counts: WORKED_A_COUNTS,
        });
        const prism_first = makeClock(base, {
            id: 'euclidean_swings',
            label: 'Euclidean Swings',
            wake_ups: 732,
            blueprint: 'bp-worked-b',
            counts: WORKED_B_COUNTS,
        });
        primary_clocks = [axiom_first, prism_first];

        // Generate and persist through the real App and results store.
        const user = await openApp();
        await user.click(screen.getByRole('button', { name: /^Generate$/ }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Copy blueprint' })).toBeTruthy());
        await waitFor(() => expect(active_store.entries()).toHaveLength(1));
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Takt Batches');

        // Unmount and reopen saved results in a fresh App mount.
        cleanup();
        const user2 = await openApp();
        const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
        await screen.findByRole('button', { name: 'Copy blueprint' });
        await user2.click(screen.getByRole('button', { name: /^Results$/ }));
        await screen.findByRole('combobox', { name: 'Ranking model' });

        // Switch reopened results to Prism 1.0: zero generation, task or check requests sent.
        const requests_before = posted_requests.filter(request => request.type !== 'initialize').length;
        await chooseModel(user2, 'Prism 1.0 (experimental)');
        expect(posted_requests.filter(request => request.type !== 'initialize').length).toBe(requests_before);

        // No deliberate pick saved -> follows Prism's #1 (Euclidean Swings), unchecked, doubtful for BOTH causes.
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Euclidean Swings');
        expect(document.querySelector('[data-longer-check-status="unchecked"]')).toBeNull();
        // Opening Diagnostics must not run the worker again.
        const openCosts = async () => {
            await user2.click(screen.getByRole('button', { name: 'Diagnostics' }));
            return screen.getByRole('region', { name: 'Estimated cost details' });
        };
        const closeCosts = async () => {
            await user2.keyboard('{Escape}');
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        };
        const cost_details = await openCosts();
        expect(screen.getByRole('dialog').textContent).toContain('Longer check: not checked');
        const reasons = document.querySelector<HTMLElement>('[data-prism-uncertainty-reasons]')!;
        expect(reasons.dataset.prismUncertaintyReasons).toBe('both');
        expect(reasons.textContent).toContain('Takt Batches');
        expect(reasons.textContent).toContain('Extra pickup at a machine or chest (68 → 155 ns)');
        expect(reasons.textContent).toContain('Decider or other combinator (8.4 → 31 ns)');
        expect(reasons.textContent).toContain('together');
        expect(reasons.textContent).toContain('Wakeups at a belt');
        expect(reasons.textContent).toContain('12/min');
        expect(reasons.textContent).toContain('Ticks waiting at a belt');
        expect(reasons.textContent).toContain('180 ticks/min');

        expect(posted_requests.filter(request => request.type !== 'initialize').length).toBe(requests_before);
        expect(cost_details.textContent).toContain('142.95');
        expect(cost_details.textContent).toContain('169.1');
        expect(cost_details.textContent).toContain('−26.15');

        await closeCosts();
        // Real Copy button copies Prism #1's blueprint.
        await user2.click(screen.getByRole('button', { name: 'Copy blueprint' }));
        expect(writeText).toHaveBeenLastCalledWith('bp-worked-b');

        // Select Axiom #1 (Takt Batches): keeps its passed longer check, flips signed difference to +26.15, updates real Copy.
        await user2.click(document.querySelector<HTMLElement>('[data-rail-clock="takt_batches"]')!);
        expect(document.querySelector('[data-clock-header] [data-clock-name]')?.textContent).toBe('Takt Batches');
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('passed longer stability check');
        expect((await openCosts()).textContent).toContain('+26.15');
        await closeCosts();
        await user2.click(screen.getByRole('button', { name: /Copy blueprint|Copied/ }));
        expect(writeText).toHaveBeenLastCalledWith('bp-worked-a');
    });
});
