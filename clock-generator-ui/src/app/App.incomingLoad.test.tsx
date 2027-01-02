// @vitest-environment happy-dom
import { planAdmission } from '@/test/planAdmission';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { ConfigSchema, type ConfigValidation, type LayoutBuild } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import App from './App';
import { MessageHost, MessageProvider } from '@/components/Messages';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { core_assets } from '@/test/coreWasm';
import { belt, build, infinityChest, inserter, machine } from '@/test/fixtures';
import { cableLayout, layoutBuildOfEntities, seedLayoutBuild, seedLayoutBuilds } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { ANNOUNCER_ATTRIBUTE } from '@/utils/announcer';
import { buildKey, LIBRARY_KEY, LOAD_OTHER_TAB_LABEL, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { parseFormConfig } from '@/utils/configForm/formConfig';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import { DEEPER_SEARCH_BUTTON, DEEPER_SEARCH_SEARCHING } from '@/utils/deeperSearch';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { LOADING_INDICATOR_DELAY_MS } from '@/utils/incomingBuildLoad';
import { configKeyOf, STALE_GENERATE_AGAIN } from '@/utils/resultsStaleness';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { EngineAnswers, EngineQuery, RepeatedUnitsRecovery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const { build: cableBuild, text: cable_text, factorio_data, inputs: cable_inputs } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({
    entity_number, name, position: { x, y }, ...fields,
});
const supply = (item: string) => ({
    infinity_settings: { filters: [{ index: 1, name: item, quality: 'normal', count: 100, mode: 'at-least' }] },
});
const sink = { infinity_settings: { filters: [], remove_unfiltered_items: true } };

const gear_layout: LayoutBuild = layoutBuildOfEntities(
    engine,
    factorio_data,
    cable_inputs.research,
    [
        at(1, 'infinity-chest', 0.5, 0.5, supply('iron-plate')),
        at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
        at(3, 'assembling-machine-3', 3.5, 0.5, { recipe: 'iron-gear-wheel' }),
        at(4, 'bulk-inserter', 5.5, 0.5, { direction: 12 }),
        at(5, 'infinity-chest', 6.5, 0.5, sink),
    ],
    { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
);
const grenade_layout: LayoutBuild = layoutBuildOfEntities(
    engine,
    factorio_data,
    cable_inputs.research,
    [
        at(1, 'infinity-chest', 0.5, 0.5, supply('iron-plate')),
        at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
        at(3, 'infinity-chest', 0.5, 2.5, supply('coal')),
        at(4, 'bulk-inserter', 1.5, 2.5, { direction: 12 }),
        at(5, 'assembling-machine-3', 3.5, 1.5, { recipe: 'grenade' }),
        at(6, 'bulk-inserter', 5.5, 1.5, { direction: 12 }),
        at(7, 'infinity-chest', 6.5, 1.5, sink),
    ],
    { item: itemRef('grenade'), items_per_second: 0.1, copies: 1 },
);
const circuit_layout: LayoutBuild = layoutBuildOfEntities(
    engine,
    factorio_data,
    cable_inputs.research,
    [
        at(1, 'infinity-chest', 0.5, 0.5, supply('iron-plate')),
        at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
        at(3, 'infinity-chest', 0.5, 2.5, supply('copper-cable')),
        at(4, 'bulk-inserter', 1.5, 2.5, { direction: 12 }),
        at(5, 'assembling-machine-3', 3.5, 1.5, { recipe: 'electronic-circuit' }),
        at(6, 'bulk-inserter', 5.5, 1.5, { direction: 12 }),
        at(7, 'infinity-chest', 6.5, 1.5, sink),
    ],
    { item: itemRef('electronic-circuit'), items_per_second: 1, copies: 1 },
);
const steel_layout: LayoutBuild = layoutBuildOfEntities(
    engine,
    factorio_data,
    cable_inputs.research,
    [
        at(1, 'infinity-chest', 0.5, 0.5, supply('iron-plate')),
        at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
        at(3, 'electric-furnace', 3.5, 0.5, { recipe: 'steel-plate' }),
        at(4, 'bulk-inserter', 5.5, 0.5, { direction: 12 }),
        at(5, 'infinity-chest', 6.5, 0.5, sink),
    ],
    { item: itemRef('steel-plate'), items_per_second: 0.1, copies: 1 },
);
const gear_layout_json = JSON.stringify(gear_layout);
const grenade_layout_json = JSON.stringify(grenade_layout);
const layoutItemOf = (query: EngineQuery) =>
    query.kind === 'layout-read' ? (query.build as LayoutBuild).setpoint.item?.name ?? null : null;

const VALIDATION: ConfigValidation = {
    counts: 'made',
    output_swings_per_cycle: 2,
    cycle_ticks: 60,
    used_lcm: 1,
    window_cycle_ticks: 60,
    transfer_plan: { entities: [], computed_lcm: 1 },
};

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let queryGate: ((query: EngineQuery) => Promise<void> | void) | undefined;
let validateHandler: ((message: Extract<WorkerRequest, { type: 'validate' }>, send: (data: WorkerResponse) => void) => void) | undefined;
let validateGate: (() => Promise<void> | void) | undefined;
let planHandler: ((send: (data: WorkerResponse) => void, message: Extract<WorkerRequest, { type: 'plan' }>) => void) | undefined;
const validate_calls: string[] = [];
const plan_calls: string[] = [];

vi.mock('@/utils/previewBuild', () => ({ IS_PREVIEW_BUILD: false }));
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (queryGate) await queryGate(query);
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
        if (
            query.kind === 'lookups'
            || query.kind === 'layout-read'
            || query.kind === 'layout-paste'
            || query.kind === 'inserter-coverage'
            || query.kind === 'target-rate-max'
            || query.kind === 'machine-facts'
            || query.kind === 'repeated-unit-conversion'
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
                if (message.type === 'validate') {
                    validate_calls.push(message.config.setpoint.item.name);
                    if (validateHandler) {
                        validateHandler(message, send);
                    } else {
                        void Promise.resolve(validateGate?.()).then(() => {
                            send({ type: 'validated', requestId: message.requestId, validation: VALIDATION });
                        });
                    }
                }
                if (message.type === 'plan') {
                    plan_calls.push(message.config.setpoint.item.name);
                    planHandler?.(send, message);
                }
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({
    page_results: {
        open: async () => ({ entries: () => [], put: async () => {}, updateMatching: async () => false, setPick: async () => {} }),
        readShownMarker: () => null, writeShownMarker: () => {},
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
    let last: Promise<unknown> = Promise.resolve();
    worker = data => {
        const answer = last.then(async () => {
            const key = 'requestId' in data ? data.requestId : undefined;
            await port.onmessage!({ data });
            const response = responses.get(key);
            if (!response) throw new Error(`No worker response for ${data.type}`);
            responses.delete(key);
            return response;
        });
        last = answer.catch(() => {});
        return answer;
    };
    expect(await worker({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });
});

let next_query_id = 0;
async function queryWorker<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = await worker({ type: 'query', requestId: --next_query_id, query });
    if (response.type !== 'answer') throw new Error(JSON.stringify(response));
    return structuredClone(response.answer) as EngineAnswers[K];
}

const MANIFEST = [
    {
        id: 'grenade',
        file: 'grenade.json',
        item: itemRef('grenade'),
        items_per_second: 240,
        copies: 1,
        machines: 1,
        inserters: 2,
        belts: 1,
        chests: 1,
        layout: { file: 'grenade-layout.json', copies: 1, machines: 1, inserters: 2, belts: 1, chests: 1 },
    },
    {
        id: 'copper-cable',
        file: 'copper-cable.json',
        item: itemRef('copper-cable'),
        items_per_second: 4,
        copies: 1,
        machines: 1,
        inserters: 2,
        belts: 2,
        chests: 0,
        layout: { file: 'copper-cable-layout.json', copies: 1, machines: 1, inserters: 2, belts: 2, chests: 0 },
    },
];

function saveGearBuild() {
    seedLayoutBuild(gear_layout);
}

const header = () => within(document.querySelector('header')!);
const click = (el: Element) => act(async () => { fireEvent.click(el); });
const genBtn = () => header().getByText('Generate', { selector: 'button' }) as HTMLButtonElement;
const checkBtn = () => header().getByText('Check only', { selector: 'button' }) as HTMLButtonElement;
const describedText = (el: HTMLElement) => {
    const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    return ids.map(id => document.getElementById(id)?.textContent ?? '').join(' ');
};
const announcerText = () => [...document.querySelectorAll(`[${ANNOUNCER_ATTRIBUTE}]`)].map(el => el.textContent).join(' ');

async function mountApp(wait_ready = true) {
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(header().queryByText('Generate', { selector: 'button' })).not.toBeNull(), SLOW);
    if (wait_ready) await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
}

async function openExamplesFromMenu() {
    await click(header().getByLabelText('More options'));
    await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
    return screen.findByRole('dialog', { name: 'Try an example' });
}

async function pickLayoutExample(dialog: HTMLElement, name: RegExp) {
    await within(dialog).findByRole('button', { name });
    await click(within(dialog).getByRole('radio', { name: 'Layout view' }));
    await click(within(dialog).getByRole('button', { name }));
}

beforeEach(() => {
    pointerHits();
    localStorage.clear();
    sessionStorage.clear();
    queryGate = undefined;
    validateGate = undefined;
    planHandler = undefined;
    validate_calls.length = 0;
    plan_calls.length = 0;
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('incoming build loading disables Generate and Check only with a shared reason', () => {
    it('blocks Generate and Check only while an example loads from a ready build, shows why to screen readers, and runs once after arrival', async () => {
        let releaseFetch!: (text: string) => void;
        let releaseLayoutRead: (() => void) | null = null;
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: () => new Promise<string>(r => { releaseFetch = r; }) };
        }));

        saveGearBuild();
        await mountApp();
        expect(genBtn().disabled).toBe(false);
        expect(checkBtn().disabled).toBe(false);

        queryGate = async (q) => {
            if (layoutItemOf(q) === 'grenade') await new Promise<void>(r => { releaseLayoutRead = r; });
        };
        const dialog = await openExamplesFromMenu();
        await pickLayoutExample(dialog, /Grenade/);
        await waitFor(() => expect(releaseFetch).toBeTypeOf('function'), SLOW);

        // Immediately disabled (0 ms), with accessible description explaining why, and no run of the old build
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        expect(describedText(genBtn())).toContain(CHECK_TEXT.loadingBuildTooltip);
        expect(describedText(checkBtn())).toContain(CHECK_TEXT.loadingBuildTooltip);
        await click(genBtn());
        await click(checkBtn());
        expect(validate_calls).toEqual([]);
        expect(plan_calls).toEqual([]);

        // Visible status badge appears for a slow load and is announced through the permanent announcer (no dynamic role="status" in header)
        await waitFor(() => expect(document.querySelector('[data-incoming-load-status]')?.textContent).toContain(CHECK_TEXT.loadingBuild), SLOW);
        expect(header().queryByRole('status')).toBeNull();
        await waitFor(() => expect(announcerText()).toContain(CHECK_TEXT.loadingBuild), SLOW);

        // Still disabled while engine reads the fetched Layout file
        await act(async () => { releaseFetch(grenade_layout_json); });
        await waitFor(() => expect(releaseLayoutRead).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);

        // Once loaded, indicator clears, buttons re-enable, and one press starts exactly one run of Grenade
        queryGate = undefined;
        await act(async () => { releaseLayoutRead!(); });
        await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
        expect(header().queryByRole('status')).toBeNull();

        await click(genBtn());
        await waitFor(() => expect(plan_calls).toEqual(['grenade']), SLOW);
        expect(validate_calls).toEqual(['grenade']);
    });

    it('keeps Generate and Check only off continuously across fetch, layout-read, and first live queries for a Layout example, then runs once', async () => {
        const layout_json = JSON.stringify(cableBuild());
        let releaseFetch!: (text: string) => void;
        let releaseLayoutRead: (() => void) | null = null;
        let releaseCoverage: (() => void) | null = null;
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: () => new Promise<string>(r => { releaseFetch = r; }) };
        }));

        saveGearBuild();
        await mountApp();
        queryGate = async (q) => {
            if (layoutItemOf(q) === 'copper-cable') await new Promise<void>(r => { releaseLayoutRead = r; });
            if (q.kind === 'inserter-coverage' && q.config.setpoint.item?.name === 'copper-cable') await new Promise<void>(r => { releaseCoverage = r; });
        };
        const dialog = await openExamplesFromMenu();
        await pickLayoutExample(dialog, /Copper cable/);
        await waitFor(() => expect(releaseFetch).toBeTypeOf('function'), SLOW);

        // Phase A: fetch held back
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        expect(describedText(genBtn())).toContain(CHECK_TEXT.loadingBuildTooltip);

        // Phase B: layout-read inside importConfigText held back
        await act(async () => { releaseFetch(layout_json); });
        await waitFor(() => expect(releaseLayoutRead).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);

        // Phase C: opened in Layout view, first live queries still pending -> seamlessly stays disabled
        await act(async () => { releaseLayoutRead!(); });
        await waitFor(() => expect(releaseCoverage).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        expect(validate_calls).toEqual([]);
        expect(plan_calls).toEqual([]);

        // Phase D: settled -> Generate enabled, one press starts exactly one run of copper-cable
        queryGate = undefined;
        await act(async () => { releaseCoverage!(); });
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        await click(genBtn());
        await waitFor(() => expect(plan_calls).toEqual(['copper-cable']), SLOW);
        expect(validate_calls).toEqual(['copper-cable']);
    });

    it('blocks Generate and Check only while Open build file and Paste from Factorio are reading, and does not flicker on instant loads', async () => {
        saveGearBuild();
        await mountApp();

        // Control setTimeout deterministically so instant-load checks never race a slow CI runner's wall clock.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const flushMicrotasks = () => act(async () => {
            for (let turn = 0; turn < 12; turn++) await Promise.resolve();
        });

        // 1. Open build file held back and resolved before the 150 ms status delay -> never flickers the status badge
        let releaseFile!: (text: string) => void;
        const slow_file = { name: 'grenade.json', text: () => new Promise<string>(r => { releaseFile = r; }) } as unknown as File;
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await act(async () => { fireEvent.change(input, { target: { files: [slow_file] } }); });
        await flushMicrotasks();
        expect(releaseFile).toBeTypeOf('function');
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        // Right up to 1 ms before the delay threshold, no visible status badge has appeared
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS - 1); });
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
        expect(header().queryByRole('status')).toBeNull();
        // Resolve before the delay elapses -> finishes cleanly and never shows the status badge even after the delay passes
        await act(async () => { releaseFile(grenade_layout_json); });
        await flushMicrotasks();
        expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade');
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS); });
        await flushMicrotasks();
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
        expect(header().queryByRole('status')).toBeNull();
        // Flush any post-read live query debounce on the newly opened Layout build, still without ever showing the status badge
        act(() => { vi.advanceTimersByTime(500); });
        await flushMicrotasks();
        expect(genBtn().disabled).toBe(false);
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
        expect(header().queryByRole('status')).toBeNull();

        // 2. Paste from Factorio: a pending clipboard permission prompt (readText unresolved) leaves the open build usable with no loading status;
        //    once the text arrives, Generate and Check only disable while the blueprint is read until it opens.
        let releaseClip!: (text: string) => void;
        vi.spyOn(navigator.clipboard, 'readText').mockImplementation(() => new Promise<string>(r => { releaseClip = r; }));
        let releasePasteWorker: (() => void) | null = null;
        queryGate = async (q) => {
            if (q.kind === 'layout-paste') await new Promise<void>(r => { releasePasteWorker = r; });
        };

        await click(header().getByText('Paste from Factorio', { selector: 'button' }));
        await flushMicrotasks();
        expect(releaseClip).toBeTypeOf('function');
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS + 50); });
        expect(genBtn().disabled).toBe(false);
        expect(checkBtn().disabled).toBe(false);
        expect(header().queryByRole('status')).toBeNull();
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();

        await act(async () => { releaseClip(cable_text); });
        await flushMicrotasks();
        expect(releasePasteWorker).toBeTypeOf('function');
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        expect(describedText(genBtn())).toContain(CHECK_TEXT.loadingBuildTooltip);
        expect(validate_calls).toEqual([]);
        expect(plan_calls).toEqual([]);
        // Status stays hidden until the 150 ms threshold, then appears on tick
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS - 1); });
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
        act(() => { vi.advanceTimersByTime(1); });
        expect(document.querySelector('[data-incoming-load-status]')?.textContent).toContain(CHECK_TEXT.loadingBuild);
        expect(header().queryByRole('status')).toBeNull();
        expect(document.querySelector(`[${ANNOUNCER_ATTRIBUTE}]`)?.textContent).toBe(CHECK_TEXT.loadingBuild);

        // Loading ends with the opened build, and the buttons come back for it
        vi.useRealTimers();
        queryGate = undefined;
        await act(async () => { releasePasteWorker!(); });
        await waitFor(() => expect(document.querySelector('[data-layout-editor]')).not.toBeNull(), SLOW);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(genBtn().disabled).toBe(false);
        expect(checkBtn().disabled).toBe(false);
    });

    it('restores Generate and Check only after failed, replaced, undone, retired, stopped, and switcher-switched loads', async () => {
        let mode: 'fail' | 'hang' | 'ok' = 'fail';
        let releaseHung: ((text: string) => void) | null = null;
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            if (mode === 'fail') return { ok: false, status: 500, text: async () => '' };
            if (mode === 'hang') return { ok: true, status: 200, text: () => new Promise<string>(r => { releaseHung = r; }) };
            return { ok: true, status: 200, text: async () => grenade_layout_json };
        }));

        saveGearBuild();
        await mountApp();

        // 1. Failed example fetch restores buttons for the open build
        let dialog = await openExamplesFromMenu();
        await pickLayoutExample(dialog, /Grenade/);
        await waitFor(() => expect(document.querySelector('[data-message]')?.textContent).toContain('Could not load the example'), SLOW);
        expect(genBtn().disabled).toBe(false);
        expect(checkBtn().disabled).toBe(false);

        // 2. Replaced load: hung load #1 superseded by load #2 which succeeds -> buttons return even while #1 never settles
        mode = 'hang';
        dialog = await openExamplesFromMenu();
        await pickLayoutExample(dialog, /Copper cable/);
        await waitFor(() => expect(releaseHung).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);

        mode = 'ok';
        dialog = await openExamplesFromMenu();
        await pickLayoutExample(dialog, /Grenade/);
        await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);

        // 3. UNDO while a newer load is hung -> retires the hung load and restores buttons immediately
        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Reset build'));
        const undo_btn = await waitFor(() => within(document.querySelector<HTMLElement>('[data-message]')!).getByRole('button', { name: 'Undo' }), SLOW);
        mode = 'hang';
        releaseHung = null;
        dialog = await openExamplesFromMenu();
        await pickLayoutExample(dialog, /Copper cable/);
        await waitFor(() => expect(releaseHung).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);

        await click(undo_btn);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);

        // 4. Failed clipboard read restores buttons
        vi.spyOn(navigator.clipboard, 'readText').mockRejectedValue(new Error('denied'));
        await click(header().getByText('Paste from Factorio', { selector: 'button' }));
        const paste_dlg = await screen.findByRole('dialog');
        expect(genBtn().disabled).toBe(false);
        await click(within(paste_dlg).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);

        // 5. Switching saved builds via BuildSwitcher disables Generate while layout-read is checked, then restores it
        queryGate = undefined;
        const other_id = 'other-saved-build';
        cleanup();
        localStorage.clear();
        sessionStorage.clear();
        seedLayoutBuilds([
            { id: 'start-gear', name: 'Start build', build: gear_layout, created_at: 2, opened_at: 2 },
            { id: other_id, name: 'Other build', build: circuit_layout, created_at: 1, opened_at: 1 },
        ], 'start-gear');

        await mountApp();
        let releaseSavedCheck: (() => void) | null = null;
        queryGate = async (q) => {
            if (layoutItemOf(q) === 'electronic-circuit') await new Promise<void>(r => { releaseSavedCheck = r; });
        };
        const switcher_btn = header().getByRole('button', { name: /Build: Start build/i });
        await click(switcher_btn);
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
        await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        queryGate = undefined;
        await act(async () => { releaseSavedCheck!(); });
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);
    });

    it('disables Generate on a blank build until the example arrives, and restores buttons on Undo and Reset', async () => {
        let releaseFetch!: (text: string) => void;
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: () => new Promise<string>(r => { releaseFetch = r; }) };
        }));

        seedLayoutBuild(emptyLayoutForm(cable_inputs.research)._layout!.build);
        await mountApp(false);
        const dialog = await openExamplesFromMenu();
        await pickLayoutExample(dialog, /Grenade/);
        await waitFor(() => expect(releaseFetch).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);

        // Once the example arrives, Generate enables and one press runs Grenade
        await act(async () => { releaseFetch(grenade_layout_json); });
        await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        await click(genBtn());
        await waitFor(() => expect(plan_calls).toEqual(['grenade']), SLOW);
        await click(header().getByRole('button', { name: CHECK_TEXT.cancel }));
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);

        // Reset offers Undo; start a hung load and press Undo -> retires the hung load and restores buttons
        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Reset build'));
        const edit_undo = await waitFor(() => within(document.querySelector<HTMLElement>('[data-message]')!).getByRole('button', { name: 'Undo' }), SLOW);

        releaseFetch = undefined as unknown as (text: string) => void;
        const dlg2 = await openExamplesFromMenu();
        await pickLayoutExample(dlg2, /Copper cable/);
        await waitFor(() => expect(releaseFetch).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);

        await click(edit_undo);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);

        // Start another hung load and retire it via Reset build
        releaseFetch = undefined as unknown as (text: string) => void;
        const dlg3 = await openExamplesFromMenu();
        await pickLayoutExample(dlg3, /Copper cable/);
        await waitFor(() => expect(releaseFetch).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);

        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Reset build'));
        await waitFor(() => expect(document.querySelector('[data-incoming-load-status]')).toBeNull(), SLOW);
        expect(describedText(genBtn())).not.toContain(CHECK_TEXT.loadingBuildTooltip);
        expect(describedText(checkBtn())).not.toContain(CHECK_TEXT.loadingBuildTooltip);
    });

    it('re-enables Generate and Check only immediately when Duplicate build supersedes a held saved-build read', async () => {
        const other_id = 'other-saved-build-dup';
        seedLayoutBuilds([
            { id: 'start-gear', name: 'Start build', build: gear_layout, created_at: 2, opened_at: 2 },
            { id: other_id, name: 'Other build', build: circuit_layout, created_at: 1, opened_at: 1 },
        ], 'start-gear');
        await mountApp();

        let releaseSavedCheck: (() => void) | null = null;
        queryGate = async (q) => {
            if (layoutItemOf(q) === 'electronic-circuit') await new Promise<void>(r => { releaseSavedCheck = r; });
        };

        const switcherBtn = () => header().getByRole('button', { name: /Build: /i });
        await click(switcherBtn());
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
        await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);

        // Before releasing the obsolete layout-read answer, duplicate the ready build synchronously
        await click(switcherBtn());
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Duplicate build'));
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);
        const copy_id = sessionStorage.getItem(TAB_BUILD_KEY);
        expect(copy_id).not.toBe(other_id);

        // The ready copy can Generate immediately while the stale read is still outstanding
        await click(genBtn());
        await waitFor(() => expect(plan_calls).toEqual(['iron-gear-wheel']), SLOW);
        expect(validate_calls).toEqual(['iron-gear-wheel']);

        // Releasing the stale layout-read answer later changes nothing on the copy
        queryGate = undefined;
        await act(async () => { releaseSavedCheck!(); });
        expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(copy_id);
        expect(header().queryByText('Other build')).toBeNull();
    });

    it('keeps the visible Loading build… status when a second slow example replaces the first', async () => {
        const releases: ((text: string) => void)[] = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: () => new Promise<string>(r => { releases.push(r); }) };
        }));

        saveGearBuild();
        await mountApp();

        // Start first slow example and wait until Loading build… appears (> 150 ms)
        let dialog = await openExamplesFromMenu();
        await pickLayoutExample(dialog, /Copper cable/);
        await waitFor(() => expect(releases).toHaveLength(1), SLOW);
        await waitFor(() => expect(document.querySelector('[data-incoming-load-status]')?.textContent).toContain(CHECK_TEXT.loadingBuild), SLOW);
        expect(header().queryByRole('status')).toBeNull();

        // Replace with a second slow example while the first is still held
        dialog = await openExamplesFromMenu();
        await pickLayoutExample(dialog, /Grenade/);
        await waitFor(() => expect(releases).toHaveLength(2), SLOW);

        // Loading build… stays visible immediately and past another delay window while the second example is held
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        expect(document.querySelector('[data-incoming-load-status]')?.textContent).toContain(CHECK_TEXT.loadingBuild);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        expect(describedText(genBtn())).toContain(CHECK_TEXT.loadingBuildTooltip);
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS + 100); });
        expect(document.querySelector('[data-incoming-load-status]')?.textContent).toContain(CHECK_TEXT.loadingBuild);
        vi.useRealTimers();

        // Resolving the second example finishes cleanly and clears the status even while the first never settles
        await act(async () => { releases[1](grenade_layout_json); });
        await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
        expect(header().queryByRole('status')).toBeNull();
    });

    it('keeps Generate and Check only off when a Layout read settles during a held saved-build switch', async () => {
        const layout_id = 'layout-copper-build';
        const other_id = 'other-saved-build-layout';
        seedLayoutBuilds([
            { id: layout_id, name: 'Copper layout', build: cableBuild(), created_at: 2, opened_at: 2 },
            { id: other_id, name: 'Other build', build: gear_layout, created_at: 1, opened_at: 1 },
        ], layout_id);

        await mountApp();

        let releaseLayoutRead: (() => void) | null = null;
        let releaseSavedCheck: (() => void) | null = null;
        queryGate = async (q) => {
            if (layoutItemOf(q) === 'copper-cable') await new Promise<void>(r => { releaseLayoutRead = r; });
            if (layoutItemOf(q) === 'iron-gear-wheel') await new Promise<void>(r => { releaseSavedCheck = r; });
        };

        // Edit the Layout rate from 4 to 1.5 so a layout-read is in flight
        const rate_input = document.getElementById('target-items-per-second') as HTMLInputElement;
        await act(async () => { fireEvent.change(rate_input, { target: { value: '1.5' } }); });
        await waitFor(() => expect(releaseLayoutRead).toBeTypeOf('function'), SLOW);

        // Select Other build while layout-read is still held -> hold other build's layout-read too
        await click(header().getByRole('button', { name: /Build: Copper layout/i }));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
        await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);

        // Release ONLY the open build's layout-read and wait for its derived queries to settle without any real-time sleep
        let post_read_coverage = false;
        let post_read_rate = false;
        queryGate = (q) => {
            if (q.kind === 'inserter-coverage') post_read_coverage = true;
            if (q.kind === 'target-rate-max') post_read_rate = true;
        };
        await act(async () => { releaseLayoutRead!(); });
        await waitFor(() => expect(post_read_coverage && post_read_rate).toBe(true), SLOW);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });

        // Generate and Check only must stay disabled while Other build can still commit
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        await click(genBtn());
        expect(validate_calls).toEqual([]);
        expect(plan_calls).toEqual([]);

        // Releasing Other build's layout-read opens Other build and restores Generate
        queryGate = undefined;
        await act(async () => { releaseSavedCheck!(); });
        await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(other_id), SLOW);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);
    });

    it('lets the newer choice win and discards the older reply across overlapping example and saved-build loads', async () => {
        const seedTwoBuilds = async () => {
            const other_id = 'other-saved-build-overlap';
            seedLayoutBuilds([
                { id: 'start-gear', name: 'Start build', build: gear_layout, created_at: 2, opened_at: 2 },
                { id: other_id, name: 'Other build', build: circuit_layout, created_at: 1, opened_at: 1 },
            ], 'start-gear');
            await mountApp();
            return other_id;
        };

        // 1. Hold Other build -> pick Grenade whose fetch fails -> buttons return and late Other build is discarded
        {
            const other_id = await seedTwoBuilds();
            vi.stubGlobal('fetch', vi.fn(async (url: string) => {
                if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
                return { ok: false, status: 500, text: async () => '' };
            }));
            let releaseSavedCheck: (() => void) | null = null;
            queryGate = async (q) => {
                if (layoutItemOf(q) === 'electronic-circuit') await new Promise<void>(r => { releaseSavedCheck = r; });
            };
            await click(header().getByRole('button', { name: /Build: Start build/i }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);

            const dialog = await openExamplesFromMenu();
            await pickLayoutExample(dialog, /Grenade/);
            await waitFor(() => expect(document.querySelector('[data-message]')?.textContent).toContain('Could not load the example'), SLOW);
            expect(genBtn().disabled).toBe(false);

            // Releasing the superseded layout-read answer must NOT switch builds
            queryGate = undefined;
            await act(async () => { releaseSavedCheck!(); });
            expect(sessionStorage.getItem(TAB_BUILD_KEY)).not.toBe(other_id);
            cleanup();
            localStorage.clear(); sessionStorage.clear();
        }

        // 2. Hold Other build -> pick Grenade (held) -> release Other build first -> Other build discarded, Grenade opens
        {
            const other_id = await seedTwoBuilds();
            let releaseExample!: (text: string) => void;
            vi.stubGlobal('fetch', vi.fn(async (url: string) => {
                if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
                return { ok: true, status: 200, text: () => new Promise<string>(r => { releaseExample = r; }) };
            }));
            let releaseSavedCheck: (() => void) | null = null;
            queryGate = async (q) => {
                if (layoutItemOf(q) === 'electronic-circuit') await new Promise<void>(r => { releaseSavedCheck = r; });
            };
            await click(header().getByRole('button', { name: /Build: Start build/i }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);

            const dialog = await openExamplesFromMenu();
            await pickLayoutExample(dialog, /Grenade/);
            await waitFor(() => expect(releaseExample).toBeTypeOf('function'), SLOW);

            // Release superseded Other build first: must be discarded and Generate stays disabled for Grenade
            queryGate = undefined;
            await act(async () => { releaseSavedCheck!(); });
            expect(sessionStorage.getItem(TAB_BUILD_KEY)).not.toBe(other_id);
            expect(genBtn().disabled).toBe(true);

            // Release Grenade: opens cleanly and re-enables Generate
            await act(async () => { releaseExample(grenade_layout_json); });
            await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
            await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
            cleanup();
            localStorage.clear(); sessionStorage.clear();
        }

        // 3. Reverse: Hold Grenade -> select Other build (held) -> release Grenade first -> Grenade discarded, Other build opens
        {
            const other_id = await seedTwoBuilds();
            let releaseExample!: (text: string) => void;
            vi.stubGlobal('fetch', vi.fn(async (url: string) => {
                if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
                return { ok: true, status: 200, text: () => new Promise<string>(r => { releaseExample = r; }) };
            }));
            const dialog = await openExamplesFromMenu();
            await pickLayoutExample(dialog, /Grenade/);
            await waitFor(() => expect(releaseExample).toBeTypeOf('function'), SLOW);

            let releaseSavedCheck: (() => void) | null = null;
            queryGate = async (q) => {
                if (layoutItemOf(q) === 'electronic-circuit') await new Promise<void>(r => { releaseSavedCheck = r; });
            };
            await click(header().getByRole('button', { name: /Build: Start build/i }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);

            // Release superseded Grenade first: must be discarded and Generate stays disabled for Other build
            await act(async () => { releaseExample(grenade_layout_json); });
            expect((document.getElementById('target-item') as HTMLInputElement)?.value).not.toContain('Grenade');
            expect(genBtn().disabled).toBe(true);

            // Release Other build: opens cleanly and re-enables Generate
            queryGate = undefined;
            await act(async () => { releaseSavedCheck!(); });
            await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(other_id), SLOW);
            await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        }
    });

    it('keeps a newer saved-build switch, delete, or reload winning when an older clipboard read resolves first', async () => {
        const seedTwoBuilds = async () => {
            const other_id = 'other-saved-build-clip';
            seedLayoutBuilds([
                { id: 'start-gear', name: 'Start build', build: gear_layout, created_at: 2, opened_at: 2 },
                { id: other_id, name: 'Other build', build: circuit_layout, created_at: 1, opened_at: 1 },
            ], 'start-gear');
            await mountApp();
            return other_id;
        };

        const flushMicrotasks = () => act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        // 1. Paste (clipboard held) -> Open Other build (layout-read held) -> clipboard resolves first
        {
            const other_id = await seedTwoBuilds();
            let releaseClip!: (text: string) => void;
            vi.spyOn(navigator.clipboard, 'readText').mockImplementation(() => new Promise<string>(r => { releaseClip = r; }));
            let releaseSavedCheck: (() => void) | null = null;
            let blueprint_asked = false;
            queryGate = async (q) => {
                if (layoutItemOf(q) === 'electronic-circuit') await new Promise<void>(r => { releaseSavedCheck = r; });
                if (q.kind === 'layout-paste') blueprint_asked = true;
            };

            await click(header().getByText('Paste from Factorio', { selector: 'button' }));
            await waitFor(() => expect(releaseClip).toBeTypeOf('function'), SLOW);
            expect(genBtn().disabled).toBe(false);

            await click(header().getByRole('button', { name: /Build: Start build/i }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);
            expect(genBtn().disabled).toBe(true);
            expect(checkBtn().disabled).toBe(true);

            // Resolve the older clipboard reply first: no paste dialog opens, no blueprint query runs, and Generate stays disabled
            await act(async () => { releaseClip(cable_text); });
            await flushMicrotasks();
            expect(blueprint_asked).toBe(false);
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(genBtn().disabled).toBe(true);
            expect(checkBtn().disabled).toBe(true);
            await click(genBtn());
            expect(validate_calls).toEqual([]);
            expect(plan_calls).toEqual([]);

            // Releasing the layout-read answer opens Other build and restores Generate
            queryGate = undefined;
            await act(async () => { releaseSavedCheck!(); });
            await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(other_id), SLOW);
            await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
            expect(checkBtn().disabled).toBe(false);
            expect(screen.queryByRole('dialog')).toBeNull();
            cleanup();
            localStorage.clear();
            sessionStorage.clear();
        }

        // 2. Paste (clipboard held) -> Delete build (layout-read held) -> clipboard resolves first
        {
            const other_id = await seedTwoBuilds();
            const start_id = sessionStorage.getItem(TAB_BUILD_KEY)!;
            let releaseClip!: (text: string) => void;
            vi.spyOn(navigator.clipboard, 'readText').mockImplementation(() => new Promise<string>(r => { releaseClip = r; }));
            let releaseSavedCheck: (() => void) | null = null;
            let blueprint_asked = false;
            queryGate = async (q) => {
                if (layoutItemOf(q) === 'electronic-circuit') await new Promise<void>(r => { releaseSavedCheck = r; });
                if (q.kind === 'layout-paste') blueprint_asked = true;
            };

            await click(header().getByText('Paste from Factorio', { selector: 'button' }));
            await waitFor(() => expect(releaseClip).toBeTypeOf('function'), SLOW);

            await click(header().getByRole('button', { name: /Build: Start build/i }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Delete build'));
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);
            expect(genBtn().disabled).toBe(true);

            await act(async () => { releaseClip(cable_text); });
            await flushMicrotasks();
            expect(blueprint_asked).toBe(false);
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(genBtn().disabled).toBe(true);

            queryGate = undefined;
            await act(async () => { releaseSavedCheck!(); });
            await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(other_id), SLOW);
            expect(localStorage.getItem(buildKey(start_id))).toBeNull();
            await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
            cleanup();
            localStorage.clear();
            sessionStorage.clear();
        }

        // 3. Paste (clipboard held) -> Load the other tab's version (layout-read held) -> clipboard resolves first
        {
            await seedTwoBuilds();
            const start_id = sessionStorage.getItem(TAB_BUILD_KEY)!;
            const other_tab_text = JSON.stringify(steel_layout);
            localStorage.setItem(buildKey(start_id), other_tab_text);
            act(() => {
                window.dispatchEvent(new StorageEvent('storage', { key: buildKey(start_id), newValue: other_tab_text, storageArea: window.localStorage }));
            });
            const load_btn = await screen.findByRole('button', { name: LOAD_OTHER_TAB_LABEL }, SLOW);

            let releaseClip!: (text: string) => void;
            vi.spyOn(navigator.clipboard, 'readText').mockImplementation(() => new Promise<string>(r => { releaseClip = r; }));
            let releaseSavedCheck: (() => void) | null = null;
            let blueprint_asked = false;
            queryGate = async (q) => {
                if (layoutItemOf(q) === 'steel-plate') await new Promise<void>(r => { releaseSavedCheck = r; });
                if (q.kind === 'layout-paste') blueprint_asked = true;
            };

            await click(header().getByText('Paste from Factorio', { selector: 'button' }));
            await waitFor(() => expect(releaseClip).toBeTypeOf('function'), SLOW);
            await click(load_btn);
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);
            expect(genBtn().disabled).toBe(true);

            await act(async () => { releaseClip(cable_text); });
            await flushMicrotasks();
            expect(blueprint_asked).toBe(false);
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(genBtn().disabled).toBe(true);

            queryGate = undefined;
            await act(async () => { releaseSavedCheck!(); });
            await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toMatch(/steel/i), SLOW);
            await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
            cleanup();
            localStorage.clear();
            sessionStorage.clear();
        }
    });

    it('cancelling Paste while a post-conversion check is running preserves the announcement and jump to a failed check', async () => {
        // Two identical independent iron-gear-wheel copies on separate belts/chests so repeated-unit-conversion finds 2 copies
        const two_copies = build({
            setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 4, copies: 1 },
            machines: [machine(1), machine(2)],
            belts: [belt(1), belt(2)],
            chests: [infinityChest(1), infinityChest(2)],
            inserters: [
                inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }),
                inserter(2, { source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } }),
                inserter(3, { source: { type: 'belt', id: 2 }, sink: { type: 'machine', id: 2 } }),
                inserter(4, { source: { type: 'machine', id: 2 }, sink: { type: 'chest', id: 2 } }),
            ],
        });
        const id = 'two-copies';
        const saved_text = serializeConfig(two_copies);
        localStorage.setItem(buildKey(id), saved_text);
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [{ id, name: 'Two copies', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 }],
        }));
        sessionStorage.setItem(TAB_BUILD_KEY, id);

        let releasePostCheck: (() => void) | null = null;
        let check_count = 0;
        validateHandler = (message, send) => {
            check_count++;
            if (check_count === 1) {
                const recovery: RepeatedUnitsRecovery = {
                    kind: 'repeated-units',
                    sourceConfigKey: configKeyOf(message.config),
                    detectedCopies: 2,
                    configuredCopies: 1,
                    units: [{ machine_ids: [1] }, { machine_ids: [2] }],
                    conversion: { kind: 'available', multiplicity: 2, copies: 2 },
                };
                send({ type: 'validation-failed', requestId: message.requestId, message: 'Too many entities', recovery });
                return;
            }
            // Hold the post-conversion check until Paste has been opened and cancelled
            releasePostCheck = () => send({ type: 'validation-failed', requestId: message.requestId, message: 'Post-conversion check failed' });
        };

        try {
            render(<MessageProvider><MessageHost /><App /></MessageProvider>);
            await waitFor(() => expect(header().queryByText('Generate', { selector: 'button' })).not.toBeNull(), SLOW);
            await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toMatch(/iron gear/i), SLOW);
            await waitFor(() => expect(checkBtn().disabled).toBe(false), SLOW);

            await click(checkBtn());
            const convert_btn = await screen.findByRole('button', { name: /Use 1 machine × 2 copies/i }, SLOW);
            await click(convert_btn);

            // Wait for the conversion to commit and start its post-conversion check
            await waitFor(() => expect(releasePostCheck).not.toBeNull(), SLOW);

            // Open Paste from Factorio while the post-conversion check is running, then cancel it
            vi.spyOn(navigator.clipboard, 'readText').mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
            await click(header().getByText('Paste from Factorio', { selector: 'button' }));
            const paste_dialog = await screen.findByRole('dialog', {}, SLOW);
            await click(within(paste_dialog).getByRole('button', { name: 'Cancel' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);

            // Resolve the post-conversion check as invalid
            await act(async () => { releasePostCheck!(); });

            // The conversion's completion announcement and jump to the failed check must still fire
            await waitFor(() => {
                const announcer = document.querySelector(`[${ANNOUNCER_ATTRIBUTE}]`);
                expect(announcer?.textContent).toContain('The check failed. Review the reason in Configure.');
            }, SLOW);
            await waitFor(() => {
                const panel = document.getElementById('build-validation');
                expect(panel).not.toBeNull();
                expect(document.activeElement).toBe(panel);
            }, SLOW);
        } finally {
            validateHandler = undefined;
        }
    });

    const startHeldFileLoad = async (name = 'grenade.json') => {
        let release!: (text: string) => void;
        let reject!: (reason: unknown) => void;
        const slow_file = {
            name,
            text: () => new Promise<string>((resolve, fail) => { release = resolve; reject = fail; }),
        } as unknown as File;
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await act(async () => { fireEvent.change(input, { target: { files: [slow_file] } }); });
        await waitFor(() => expect(release).toBeTypeOf('function'), SLOW);
        return { release, reject };
    };

    it('returns focus to Generate after Cancel during a load once Generate is enabled, unless the user moved focus meanwhile', async () => {
        saveGearBuild();
        await mountApp();

        // 1. User cancels a run while an incoming load holds Generate disabled, then waits -> focus moves to Generate once enabled
        const generate_btn = genBtn();
        await click(generate_btn);
        const cancel_btn = await header().findByRole('button', { name: CHECK_TEXT.cancel }, SLOW);
        act(() => { cancel_btn.focus(); });
        expect(document.activeElement).toBe(cancel_btn);

        const load_one = await startHeldFileLoad();
        expect(generate_btn.disabled).toBe(true);
        await click(cancel_btn);
        expect(header().queryByRole('button', { name: CHECK_TEXT.cancel })).toBeNull();
        expect(genBtn().disabled).toBe(true);
        expect(document.activeElement).toBe(document.body);

        await act(async () => { load_one.release(gear_layout_json); });
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(document.activeElement).toBe(genBtn());

        // 2. User cancels a run during a load, then moves focus to Results before the load finishes -> focus stays on Results
        await click(genBtn());
        const cancel_two = await header().findByRole('button', { name: CHECK_TEXT.cancel }, SLOW);
        act(() => { cancel_two.focus(); });
        expect(document.activeElement).toBe(cancel_two);

        const load_two = await startHeldFileLoad();
        await click(cancel_two);
        expect(genBtn().disabled).toBe(true);

        const results_btn = header().getByRole('button', { name: 'Results' });
        act(() => { results_btn.focus(); });
        expect(document.activeElement).toBe(results_btn);

        await act(async () => { load_two.release(gear_layout_json); });
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(document.activeElement).toBe(results_btn);
    });

    it('does not jump focus to Generate or Check only when the user presses elsewhere during a load', async () => {
        saveGearBuild();
        await mountApp();

        // 1. After Cancel during a load, a pointer press on non-focusable page text (or a button in Safari) counts as moved on
        await click(genBtn());
        const cancel_btn = await header().findByRole('button', { name: CHECK_TEXT.cancel }, SLOW);
        act(() => { cancel_btn.focus(); });
        expect(document.activeElement).toBe(cancel_btn);

        const load_one = await startHeldFileLoad();
        await click(cancel_btn);
        expect(genBtn().disabled).toBe(true);
        expect(document.activeElement).toBe(document.body);

        const page_text = document.querySelector('main')!;
        act(() => {
            fireEvent.pointerDown(page_text);
            fireEvent.mouseDown(page_text);
            fireEvent.click(page_text);
        });
        expect(document.activeElement).toBe(document.body);

        await act(async () => { load_one.release(gear_layout_json); });
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(document.activeElement).toBe(document.body);

        // 2. Same when Check only finishes during a load and the user clicks elsewhere before it ends
        let releaseValidate!: () => void;
        validateGate = () => new Promise<void>(resolve => { releaseValidate = resolve; });
        const check_btn = checkBtn();
        await click(check_btn);
        await waitFor(() => expect(releaseValidate).toBeTypeOf('function'), SLOW);
        expect(document.activeElement).toBe(document.body);

        const load_two = await startHeldFileLoad();
        await act(async () => { releaseValidate(); });
        await waitFor(() => expect(check_btn.textContent).toBe(CHECK_TEXT.checkOnly), SLOW);
        expect(check_btn.disabled).toBe(true);

        act(() => {
            fireEvent.pointerDown(page_text);
            fireEvent.mouseDown(page_text);
            fireEvent.click(page_text);
        });
        expect(document.activeElement).toBe(document.body);

        await act(async () => { load_two.release(gear_layout_json); });
        await waitFor(() => expect(check_btn.disabled).toBe(false), SLOW);
        expect(document.activeElement).toBe(document.body);
    });

    it('returns focus to Check only when its check finishes during a load once Check only is enabled, unless the user moved focus meanwhile', async () => {
        saveGearBuild();
        await mountApp();

        // 1. Check only finishes while an incoming load keeps it disabled, user does not move focus -> focus returns once enabled
        let releaseValidate!: () => void;
        validateGate = () => new Promise<void>(resolve => { releaseValidate = resolve; });
        const check_btn = checkBtn();
        await click(check_btn);
        await waitFor(() => expect(releaseValidate).toBeTypeOf('function'), SLOW);
        expect(check_btn.disabled).toBe(true);
        expect(document.activeElement).toBe(document.body);

        const load_one = await startHeldFileLoad();
        await act(async () => { releaseValidate(); });
        await waitFor(() => expect(check_btn.textContent).toBe(CHECK_TEXT.checkOnly), SLOW);
        expect(check_btn.disabled).toBe(true);
        expect(document.activeElement).toBe(document.body);

        await act(async () => { load_one.release(gear_layout_json); });
        await waitFor(() => expect(check_btn.disabled).toBe(false), SLOW);
        expect(document.activeElement).toBe(check_btn);

        // 2. Check only finishes during a load, user moves focus to Results before the load finishes -> focus stays on Results
        let releaseValidateTwo!: () => void;
        validateGate = () => new Promise<void>(resolve => { releaseValidateTwo = resolve; });
        act(() => { check_btn.blur(); });
        expect(document.activeElement).toBe(document.body);
        await click(check_btn);
        await waitFor(() => expect(releaseValidateTwo).toBeTypeOf('function'), SLOW);
        expect(document.activeElement).toBe(document.body);

        const load_two = await startHeldFileLoad();
        await act(async () => { releaseValidateTwo(); });
        await waitFor(() => expect(check_btn.textContent).toBe(CHECK_TEXT.checkOnly), SLOW);
        expect(check_btn.disabled).toBe(true);

        const results_btn = header().getByRole('button', { name: 'Results' });
        act(() => { results_btn.focus(); });
        expect(document.activeElement).toBe(results_btn);

        await act(async () => { load_two.release(gear_layout_json); });
        await waitFor(() => expect(check_btn.disabled).toBe(false), SLOW);
        expect(document.activeElement).toBe(results_btn);
    });

    it('returns focus to Generate after Cancel once a Layout import finishes coverage', async () => {
        const layout_json = JSON.stringify(cableBuild());
        saveGearBuild();
        await mountApp();

        const generate_btn = genBtn();
        await click(generate_btn);
        const cancel_btn = await header().findByRole('button', { name: CHECK_TEXT.cancel }, SLOW);
        act(() => { cancel_btn.focus(); });

        let releaseCoverage: (() => void) | null = null;
        queryGate = async (q) => {
            if (q.kind === 'inserter-coverage') await new Promise<void>(resolve => { releaseCoverage = resolve; });
        };
        const load = await startHeldFileLoad('cable-layout.json');
        await click(cancel_btn);
        expect(document.activeElement).toBe(document.body);

        await act(async () => { load.release(layout_json); });
        await waitFor(() => expect(releaseCoverage).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(document.activeElement).toBe(document.body);

        queryGate = undefined;
        await act(async () => { releaseCoverage!(); });
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(document.activeElement).toBe(genBtn());
    });

    it('returns focus to Check only after its check ends once a Layout import finishes coverage', async () => {
        const layout_json = JSON.stringify(cableBuild());
        saveGearBuild();
        await mountApp();

        let releaseValidate!: () => void;
        validateGate = () => new Promise<void>(resolve => { releaseValidate = resolve; });
        const check_btn = checkBtn();
        await click(check_btn);
        await waitFor(() => expect(releaseValidate).toBeTypeOf('function'), SLOW);
        expect(document.activeElement).toBe(document.body);

        let releaseCoverage: (() => void) | null = null;
        queryGate = async (q) => {
            if (q.kind === 'inserter-coverage') await new Promise<void>(resolve => { releaseCoverage = resolve; });
        };
        const load = await startHeldFileLoad('cable-layout.json');
        await act(async () => { releaseValidate(); });
        await waitFor(() => expect(check_btn.textContent).toBe(CHECK_TEXT.checkOnly), SLOW);
        expect(check_btn.disabled).toBe(true);

        await act(async () => { load.release(layout_json); });
        await waitFor(() => expect(releaseCoverage).toBeTypeOf('function'), SLOW);
        expect(check_btn.disabled).toBe(true);
        expect(document.activeElement).toBe(document.body);

        queryGate = undefined;
        await act(async () => { releaseCoverage!(); });
        await waitFor(() => expect(check_btn.disabled).toBe(false), SLOW);
        expect(document.activeElement).toBe(check_btn);
    });

    it('announces Loading build… once through the permanent announcer for each shown load and stays silent for a quick load', async () => {
        saveGearBuild();
        await mountApp();

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const flushMicrotasks = () => act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });
        const announcer = () => document.querySelector<HTMLElement>(`[${ANNOUNCER_ATTRIBUTE}]`)!;
        expect(announcer()).not.toBeNull();
        expect(announcer().textContent).toBe('');

        const startFile = async () => {
            let release!: (text: string) => void;
            const file = { name: 'gear.json', text: () => new Promise<string>(resolve => { release = resolve; }) } as unknown as File;
            const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
            await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
            await flushMicrotasks();
            return release;
        };

        // 1. Quick load (< delay): never shows the badge, never announces
        const releaseQuick = await startFile();
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS - 1); });
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
        expect(announcer().textContent).toBe('');
        await act(async () => { releaseQuick(gear_layout_json); });
        await flushMicrotasks();
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS); });
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
        expect(announcer().textContent).not.toContain(CHECK_TEXT.loadingBuild);

        // 2. First shown load: no conditional role="status" in the header; permanent announcer speaks once
        const releaseFirst = await startFile();
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS); });
        expect(document.querySelector('[data-incoming-load-status]')?.textContent).toContain(CHECK_TEXT.loadingBuild);
        expect(header().queryByRole('status')).toBeNull();
        expect(announcer().textContent).toBe(CHECK_TEXT.loadingBuild);
        const first_span = announcer().firstElementChild;
        expect(first_span).not.toBeNull();
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS); });
        expect(announcer().firstElementChild).toBe(first_span);
        await act(async () => { releaseFirst(gear_layout_json); });
        await flushMicrotasks();
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();

        // 3. Second shown load following the first: announces once again with a fresh node
        const releaseSecond = await startFile();
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS); });
        expect(document.querySelector('[data-incoming-load-status]')?.textContent).toContain(CHECK_TEXT.loadingBuild);
        expect(header().queryByRole('status')).toBeNull();
        expect(announcer().textContent).toBe(CHECK_TEXT.loadingBuild);
        const second_span = announcer().firstElementChild;
        expect(second_span).not.toBeNull();
        expect(second_span).not.toBe(first_span);
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS); });
        expect(announcer().firstElementChild).toBe(second_span);
        await act(async () => { releaseSecond(gear_layout_json); });
        await flushMicrotasks();
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
    });

    it('gives Search deeper and the stale-results Generate button the loading reason as tooltip and description while a build loads', async () => {
        const base = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];
        const history = { total_duration_ticks: 60, entities: [] };
        const stable_zero = {
            ...base,
            blueprintString: '0eNoBAAAA',
            install: { book: false, wiring: [], drills: [], lines: {} },
            transferHistory: history,
            stateTransitionHistory: history,
            clockWindows: { 'inserter:1': [{ start: 0, end: 5 }] },
            qualification: { qualifies: true, labels: [] },
            assessment: { ...base.assessment, wake_ups_per_minute: 0 },
            ranking: { ...base.ranking, wake_ups_per_minute: 0 },
        } as unknown as ClockAlternativeView;

        planHandler = (send, message) => {
            send({
                type: 'planned',
                runId: message.runId,
                primarySignature: 'primary',
                context: { swings: 2, primary_stable: true, window_cycle_ticks: 60 },
                assumptions: { startDependenceRequested: false },
                tasks: [{ id: 'planned-moving-belt', label: 'Time-Study Windows', only_when_needed: true }],
            });
            send({
                type: 'primary-completed',
                runId: message.runId,
                primary: { signature: 'primary', alternatives: [stable_zero] },
            });
        };

        saveGearBuild();
        await mountApp();
        await click(genBtn());

        const hasTooltip = (text: string) => screen.queryAllByRole('tooltip').some(el => el.textContent === text);
        const expectTooltip = (button: HTMLButtonElement, text: string = CHECK_TEXT.loadingBuildTooltip) => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            try {
                act(() => { fireEvent.mouseOver(button.parentElement!); });
                act(() => { vi.advanceTimersByTime(300); });
                expect(hasTooltip(text)).toBe(true);
                act(() => { fireEvent.mouseLeave(button.parentElement!); });
                act(() => { vi.advanceTimersByTime(300); });
                act(() => { vi.advanceTimersByTime(300); });
                expect(hasTooltip(text)).toBe(false);
            } finally {
                vi.useRealTimers();
            }
        };

        // 1. Fresh Results: Search deeper is offered; while a build loads it disables with tooltip and aria-describedby
        const search_deeper = await screen.findByRole('button', { name: DEEPER_SEARCH_BUTTON }, SLOW) as HTMLButtonElement;
        expect(search_deeper.disabled).toBe(false);

        const load_one = await startHeldFileLoad('broken.json');
        expect(search_deeper.disabled).toBe(true);
        expect(describedText(search_deeper)).toContain(CHECK_TEXT.loadingBuildTooltip);
        expectTooltip(search_deeper);

        await act(async () => { load_one.reject(new Error('read failed')); });
        await waitFor(() => expect(search_deeper.disabled).toBe(false), SLOW);
        expect(describedText(search_deeper)).not.toContain(CHECK_TEXT.loadingBuildTooltip);

        // 2. Stale Results: edit Copies to show the stale-results banner; while a build loads Generate disables with tooltip and aria-describedby
        await click(header().getByRole('button', { name: 'Configure' }));
        const copies = document.getElementById(ELEMENT_IDS.targetCopies) as HTMLInputElement;
        await act(async () => {
            fireEvent.change(copies, { target: { value: '2' } });
            fireEvent.blur(copies);
        });
        await click(header().getByRole('button', { name: 'Results' }));

        const stale_banner = document.querySelector<HTMLElement>('[data-stale-banner]')!;
        expect(stale_banner).not.toBeNull();
        const stale_generate = within(stale_banner).getByRole('button', { name: STALE_GENERATE_AGAIN }) as HTMLButtonElement;
        await waitFor(() => expect(stale_generate.disabled).toBe(false), SLOW);

        const load_two = await startHeldFileLoad('broken.json');
        expect(stale_generate.disabled).toBe(true);
        expect(describedText(stale_generate)).toContain(CHECK_TEXT.loadingBuildTooltip);
        expectTooltip(stale_generate);

        await act(async () => { load_two.reject(new Error('read failed')); });
        await waitFor(() => expect(stale_generate.disabled).toBe(false), SLOW);
        expect(describedText(stale_generate)).not.toContain(CHECK_TEXT.loadingBuildTooltip);

        // 3. Active deeper search (kind === 'searching'): the search alone keeps Search deeper off, so it names the search, not the load
        await click(header().getByRole('button', { name: 'Configure' }));
        const copies_again = document.getElementById(ELEMENT_IDS.targetCopies) as HTMLInputElement;
        await act(async () => {
            fireEvent.change(copies_again, { target: { value: '1' } });
            fireEvent.blur(copies_again);
        });
        await click(header().getByRole('button', { name: 'Results' }));
        const search_offer = await screen.findByRole('button', { name: DEEPER_SEARCH_BUTTON }, SLOW) as HTMLButtonElement;
        await waitFor(() => expect(search_offer.disabled).toBe(false), SLOW);
        let finishDeeperSearch!: () => void;
        planHandler = (send, message) => {
            finishDeeperSearch = () => {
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
                    primary: { signature: 'primary', alternatives: [stable_zero] },
                });
            };
        };
        await click(search_offer);
        const search_running = await waitFor(() => {
            const btn = screen.getByRole('button', { name: DEEPER_SEARCH_BUTTON }) as HTMLButtonElement;
            expect(btn.disabled).toBe(true);
            return btn;
        }, SLOW);

        const load_searching = await startHeldFileLoad('broken.json');
        expect(search_running.disabled).toBe(true);
        expect(describedText(search_running)).toContain(DEEPER_SEARCH_SEARCHING);
        expect(describedText(search_running)).not.toContain(CHECK_TEXT.loadingBuildTooltip);
        expect(search_running.closest('[role="note"]')!.textContent).not.toContain(CHECK_TEXT.loadingBuildTooltip);
        expectTooltip(search_running, DEEPER_SEARCH_SEARCHING);

        await act(async () => { load_searching.reject(new Error('read failed')); });
        await waitFor(() => expect(describedText(checkBtn())).not.toContain(CHECK_TEXT.loadingBuildTooltip), SLOW);
        expect(describedText(search_running)).toContain(DEEPER_SEARCH_SEARCHING);

        // 4. Finished deeper search (kind === 'searched-once'): no button, so no hidden loading reason text in the notice
        await act(async () => { finishDeeperSearch(); });
        await waitFor(() => expect(screen.queryByRole('button', { name: DEEPER_SEARCH_BUTTON })).toBeNull(), SLOW);
        const finished_note = await waitFor(() => {
            const note = screen.getAllByRole('note').find(el => /Searched deeper/i.test(el.textContent ?? ''));
            expect(note).toBeDefined();
            return note!;
        }, SLOW);

        const load_finished = await startHeldFileLoad('broken.json');
        expect(within(finished_note).queryByRole('button', { name: DEEPER_SEARCH_BUTTON })).toBeNull();
        expect(finished_note.textContent).not.toContain(CHECK_TEXT.loadingBuildTooltip);

        await act(async () => { load_finished.reject(new Error('read failed')); });
        await waitFor(() => expect(describedText(checkBtn())).not.toContain(CHECK_TEXT.loadingBuildTooltip), SLOW);
    });
});
