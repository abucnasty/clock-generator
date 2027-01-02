// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as engine from 'clock-generator/browser';
import { ConfigSchema, type ConfigValidation, type TimelineRecording } from 'clock-generator/browser';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { core_assets } from '@/test/coreWasm';
import { cableLayout } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { parseFormConfig } from '@/utils/configForm/formConfig';
import { createMemoryResultsStore } from '@/utils/resultsStore';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const { build: cableBuild } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

const VALIDATION: ConfigValidation = {
    counts: 'made',
    output_swings_per_cycle: 2,
    cycle_ticks: 60,
    used_lcm: 1,
    window_cycle_ticks: 60,
    transfer_plan: { entities: [], computed_lcm: 1 },
};

const RECORDING: TimelineRecording = {
    version: 1,
    mode: 'clock',
    start_tick: 0,
    end_tick: 60,
    window_cycle_ticks: 60,
    requested_ticks: 60,
    ticks_before_recording: 0,
    ticks_per_second: 60,
    copies: 1,
    truncated: false,
    entities: [{ id: 'machine:1', type: 'machine', items: [], signals: [] }],
    events: [],
};

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let active_store = createMemoryResultsStore();
let shown_marker: string | null = null;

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
            const { format: _f, ...form } = query.config as Record<string, unknown>;
            void _f;
            return { problem: null, form };
        }
        if (query.kind === 'timeline-recording') return RECORDING;
        if (
            query.kind === 'lookups'
            || query.kind === 'layout-read'
            || query.kind === 'inserter-coverage'
            || query.kind === 'target-rate-max'
            || query.kind === 'machine-facts'
        ) {
            return queryWorker(query);
        }
        return new Promise(() => {});
    },
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void),
            onerror: null,
            terminate() {},
            postMessage(message: WorkerRequest) {
                const send = (data: WorkerResponse) => {
                    if (message.type === 'plan' && data.type === 'planned') data.admission = planAdmission(message);
                    if ('ticket' in message && 'runId' in data) Object.assign(data, { ticket: message.ticket });
                    queueMicrotask(() => port.onmessage?.({ data }));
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
                        primary: { signature: 'primary', alternatives: [clock_view] },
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
        open: async () => active_store,
        readShownMarker: () => shown_marker,
        writeShownMarker: (key: string | null) => { shown_marker = key; },
    },
}));

let cable_json = '';
let clock_view!: ClockAlternativeView;
const seeded_store = createMemoryResultsStore();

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
    worker = async data => {
        const key = 'requestId' in data ? data.requestId : undefined;
        await port.onmessage!({ data });
        const response = responses.get(key);
        if (!response) throw new Error(`No worker response for ${data.type}`);
        responses.delete(key);
        return response;
    };
    expect(await worker({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });

    cable_json = JSON.stringify(cableBuild());
    const base = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];
    const history = { total_duration_ticks: 60, entities: [] };
    clock_view = {
        ...base,
        blueprintString: '0eNoBAAAA',
        install: { book: false, wiring: [], drills: [], lines: {} },
        transferHistory: history,
        stateTransitionHistory: history,
        clockWindows: { 'inserter:1': [{ start: 0, end: 5 }] },
    } as unknown as ClockAlternativeView;

    // Generate once through App so seeded_store holds App's exact KeptResults entry for cable_json.
    localStorage.clear();
    sessionStorage.clear();
    shown_marker = null;
    active_store = seeded_store;
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(header().queryByText('Generate', { selector: 'button' })).not.toBeNull(), SLOW);
    const file = { name: 'cable-layout.json', text: async () => cable_json } as unknown as File;
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
    await waitFor(() => expect((header().getByText('Generate', { selector: 'button' }) as HTMLButtonElement).disabled).toBe(false), SLOW);
    await click(header().getByText('Generate', { selector: 'button' }));
    await waitFor(() => expect(seeded_store.entries().length).toBeGreaterThan(0), SLOW);
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    shown_marker = null;
});

let next_query_id = 0;
async function queryWorker<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = await worker({ type: 'query', requestId: --next_query_id, query });
    if (response.type !== 'answer') throw new Error(JSON.stringify(response));
    return response.answer as EngineAnswers[K];
}

const header = () => within(document.querySelector('header')!);
const click = (el: Element) => act(async () => { fireEvent.click(el); });

async function openLayoutReplayFullscreen() {
    const file = { name: 'cable-layout.json', text: async () => cable_json } as unknown as File;
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
    await waitFor(() => expect(document.querySelector('header [data-message]')?.textContent).toContain('Undo'), SLOW);

    await click(header().getByRole('button', { name: 'Results' }));
    const replay_tab = await waitFor(() => {
        const el = document.querySelector<HTMLButtonElement>('button[value="replay"]');
        expect(el).not.toBeNull();
        return el!;
    }, SLOW);
    await click(replay_tab);
    const fs_btn = await waitFor(() => {
        const el = document.querySelector<HTMLButtonElement>('[data-replay-fullscreen-button]');
        expect(el).not.toBeNull();
        return el!;
    }, SLOW);
    await click(fs_btn);
    return document.querySelector<HTMLElement>('[data-replay-fullscreen]')!;
}

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    shown_marker = null;
    active_store = seeded_store;
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('Layout replay full screen messages through App', () => {
    it('moves the Undo message into full screen and accepts Undo by pointer and by keyboard, ending full screen on build change', async () => {
        render(<MessageProvider><App /></MessageProvider>);
        await waitFor(() => expect(header().queryByText('Generate', { selector: 'button' })).not.toBeNull(), SLOW);

        // 1. Open a Layout build with kept results over the untouched page -> Undo moves into full screen; pointer click undoes and exits
        const full_one = await openLayoutReplayFullscreen();
        expect(document.querySelector('header [data-message]')).toBeNull();
        const msg_one = full_one.querySelector<HTMLElement>('[data-message]')!;
        expect(msg_one).not.toBeNull();
        await click(within(msg_one).getByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(document.querySelector('[data-replay-fullscreen]')).toBeNull(), SLOW);
        expect(document.documentElement.style.overflow).toBe('');
        expect(document.querySelector('[data-message]')).toBeNull();

        // 2. Open again -> keyboard Ctrl+Z inside full screen undoes and exits cleanly
        const full_two = await openLayoutReplayFullscreen();
        expect(document.querySelector('header [data-message]')).toBeNull();
        expect(full_two.querySelector('[data-message]')).not.toBeNull();
        await act(async () => { fireEvent.keyDown(full_two, { key: 'z', ctrlKey: true }); });
        await waitFor(() => expect(document.querySelector('[data-replay-fullscreen]')).toBeNull(), SLOW);
        expect(document.documentElement.style.overflow).toBe('');
        expect(document.querySelector('[data-message]')).toBeNull();
    });

    it('shows a message arriving during full screen and activates its button by pointer and keyboard without leaving full screen', async () => {
        const user = userEvent.setup();
        render(<MessageProvider><App /></MessageProvider>);
        await waitFor(() => expect(header().queryByText('Generate', { selector: 'button' })).not.toBeNull(), SLOW);

        // Open the Layout build (with kept results), dismiss the initial Undo message, and switch to Layout replay
        const file = { name: 'cable-layout.json', text: async () => cable_json } as unknown as File;
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
        await waitFor(() => expect(document.querySelector('header [data-message]')?.textContent).toContain('Undo'), SLOW);
        await click(within(document.querySelector<HTMLElement>('header [data-message]')!).getByRole('button', { name: 'Close' }));
        expect(document.querySelector('[data-message]')).toBeNull();

        await click(header().getByRole('button', { name: 'Results' }));
        const replay_tab = await waitFor(() => {
            const el = document.querySelector<HTMLButtonElement>('button[value="replay"]');
            expect(el).not.toBeNull();
            return el!;
        }, SLOW);
        await click(replay_tab);
        const fs_btn = await waitFor(() => {
            const el = document.querySelector<HTMLButtonElement>('[data-replay-fullscreen-button]');
            expect(el).not.toBeNull();
            return el!;
        }, SLOW);

        // 1. Start a delayed clipboard copy, enter full screen, then fail the copy -> message arrives while full screen is on; pointer click opens manual copy dialog
        let failCopyOne!: (err: unknown) => void;
        vi.spyOn(navigator.clipboard, 'writeText').mockImplementationOnce(() => new Promise<void>((_, reject) => { failCopyOne = reject; }));
        await click(header().getByRole('button', { name: /Copy blueprint/i }));
        await waitFor(() => expect(failCopyOne).toBeTypeOf('function'), SLOW);
        await click(fs_btn);
        const full_root = document.querySelector<HTMLElement>('[data-replay-fullscreen]')!;
        expect(full_root.querySelector('[data-message]')).toBeNull();

        await act(async () => { failCopyOne(new Error('clipboard blocked')); });
        const msg_one = await waitFor(() => {
            const el = full_root.querySelector<HTMLElement>('[data-message]');
            expect(el).not.toBeNull();
            return el!;
        }, SLOW);
        expect(document.querySelector('header [data-message]')).toBeNull();
        await click(within(msg_one).getByRole('button', { name: 'Select blueprint string' }));
        const manual_one = await screen.findByRole('dialog', { name: 'Blueprint string to copy' }, SLOW);
        await click(within(manual_one).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Blueprint string to copy' })).toBeNull(), SLOW);
        expect(document.querySelector('[data-replay-fullscreen]')).not.toBeNull();

        // Exit full screen, start a second delayed copy failure, re-enter full screen -> Tab to the arriving button and press Enter / Space
        await click(within(full_root).getByRole('button', { name: 'Exit full screen' }));
        let failCopyTwo!: (err: unknown) => void;
        vi.spyOn(navigator.clipboard, 'writeText').mockImplementationOnce(() => new Promise<void>((_, reject) => { failCopyTwo = reject; }));
        await click(header().getByRole('button', { name: /Copy blueprint/i }));
        await waitFor(() => expect(failCopyTwo).toBeTypeOf('function'), SLOW);
        await click(fs_btn);
        const full_two = document.querySelector<HTMLElement>('[data-replay-fullscreen]')!;
        await act(async () => { failCopyTwo(new Error('clipboard blocked')); });
        const select_btn = await waitFor(() => {
            const msg = full_two.querySelector<HTMLElement>('[data-message]');
            expect(msg).not.toBeNull();
            return within(msg!).getByRole('button', { name: 'Select blueprint string' });
        }, SLOW);

        // Tab from the full-screen root until the arriving button receives keyboard focus, then activate with Enter
        act(() => { full_two.focus(); });
        for (let step = 0; step < 12 && document.activeElement !== select_btn; step++) {
            await user.tab();
        }
        expect(document.activeElement).toBe(select_btn);
        await user.keyboard('{Enter}');
        const manual_two = await screen.findByRole('dialog', { name: 'Blueprint string to copy' }, SLOW);
        // Escape closes the manual copy dialog first, leaving full screen open
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Blueprint string to copy' })).toBeNull(), SLOW);
        expect(document.querySelector('[data-replay-fullscreen]')).not.toBeNull();
        expect(manual_two).toBeDefined();
    });
});
