// @vitest-environment happy-dom
import { planAdmission } from '@/test/planAdmission';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { ConfigSchema, type ConfigValidation } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import grenadeSample from 'clock-generator/resources/config-samples/intermediates/grenade/grenade-240-fills-belt-exactly.json?raw';
import App from './App';
import { MessageHost, MessageProvider } from '@/components/Messages';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { core_assets } from '@/test/coreWasm';
import { belt, build, infinityChest, inserter, machine } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { ANNOUNCER_ATTRIBUTE } from '@/utils/announcer';
import { buildKey, LEGACY_BUILD_KEY, LIBRARY_KEY, LOAD_OTHER_TAB_LABEL, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { parseFormConfig } from '@/utils/configForm/formConfig';
import { LOADING_INDICATOR_DELAY_MS } from '@/utils/incomingBuildLoad';
import { configKeyOf } from '@/utils/resultsStaleness';
import type { EngineAnswers, EngineQuery, RepeatedUnitsRecovery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const { build: cableBuild, text: cable_text } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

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
            || query.kind === 'pasted-blueprint'
            || query.kind === 'stored-blueprint'
            || query.kind === 'layout-of-paste'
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
                    if (validateHandler) validateHandler(message, send);
                    else send({ type: 'validated', requestId: message.requestId, validation: VALIDATION });
                }
                if (message.type === 'plan') {
                    plan_calls.push(message.config.setpoint.item.name);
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
    worker = async data => {
        const key = 'requestId' in data ? data.requestId : undefined;
        await port.onmessage!({ data });
        const response = responses.get(key);
        if (!response) throw new Error(`No worker response for ${data.type}`);
        responses.delete(key);
        return response;
    };
    expect(await worker({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });
});

let next_query_id = 0;
async function queryWorker<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = await worker({ type: 'query', requestId: --next_query_id, query });
    if (response.type !== 'answer') throw new Error(JSON.stringify(response));
    return response.answer as EngineAnswers[K];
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
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({
        machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
        inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
    })));
}

const header = () => within(document.querySelector('header')!);
const click = (el: Element) => act(async () => { fireEvent.click(el); });
const genBtn = () => header().getByText('Generate', { selector: 'button' }) as HTMLButtonElement;
const checkBtn = () => header().getByText('Check only', { selector: 'button' }) as HTMLButtonElement;
const describedText = (el: HTMLElement) => {
    const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    return ids.map(id => document.getElementById(id)?.textContent ?? '').join(' ');
};

async function mountApp() {
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(header().queryByText('Generate', { selector: 'button' })).not.toBeNull(), SLOW);
}

async function openExamplesFromMenu() {
    await click(header().getByLabelText('More options'));
    await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Try an example…'));
    return screen.findByRole('dialog', { name: 'Try an example' });
}

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    queryGate = undefined;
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
    it('blocks Generate and Check only while a form example loads from a ready build, shows why to screen readers, and runs once after arrival', async () => {
        let releaseFetch!: (text: string) => void;
        let releaseConfigFile: (() => void) | null = null;
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: () => new Promise<string>(r => { releaseFetch = r; }) };
        }));
        queryGate = async (q) => {
            if (q.kind === 'config-file') await new Promise<void>(r => { releaseConfigFile = r; });
        };

        saveGearBuild();
        await mountApp();
        expect(genBtn().disabled).toBe(false);
        expect(checkBtn().disabled).toBe(false);

        const dialog = await openExamplesFromMenu();
        await click(await within(dialog).findByRole('button', { name: /Grenade/ }));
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

        // Visible status badge appears for a slow load with role="status"
        await waitFor(() => expect(header().getByRole('status').textContent).toContain(CHECK_TEXT.loadingBuild), SLOW);

        // Still disabled while engine checks the fetched config-file
        await act(async () => { releaseFetch(grenadeSample); });
        await waitFor(() => expect(releaseConfigFile).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);

        // Once loaded, indicator clears, buttons re-enable, and one press starts exactly one run of Grenade
        await act(async () => { releaseConfigFile!(); });
        await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        expect(genBtn().disabled).toBe(false);
        expect(checkBtn().disabled).toBe(false);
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
        queryGate = async (q) => {
            if (q.kind === 'layout-read') await new Promise<void>(r => { releaseLayoutRead = r; });
            if (q.kind === 'inserter-coverage') await new Promise<void>(r => { releaseCoverage = r; });
        };

        saveGearBuild();
        await mountApp();
        const dialog = await openExamplesFromMenu();
        await within(dialog).findByRole('button', { name: /Copper cable/ });
        await click(within(dialog).getByRole('radio', { name: 'Layout view' }));
        await click(within(dialog).getByRole('button', { name: /Copper cable/ }));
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
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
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
        await act(async () => { releaseFile(grenadeSample); });
        await flushMicrotasks();
        expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade');
        expect(genBtn().disabled).toBe(false);
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS); });
        expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
        expect(header().queryByRole('status')).toBeNull();

        // 2. Paste from Factorio: a pending clipboard permission prompt (readText unresolved) leaves the open build usable with no loading status;
        //    once the text arrives, Generate and Check only disable while the blueprint is read until the confirm dialog opens.
        let releaseClip!: (text: string) => void;
        vi.spyOn(navigator.clipboard, 'readText').mockImplementation(() => new Promise<string>(r => { releaseClip = r; }));
        let releasePasteWorker: (() => void) | null = null;
        queryGate = async (q) => {
            if (q.kind === 'pasted-blueprint') await new Promise<void>(r => { releasePasteWorker = r; });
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
        expect(header().getByRole('status').textContent).toContain(CHECK_TEXT.loadingBuild);

        // Once confirm dialog opens, loading ends; cancelling brings buttons back cleanly
        vi.useRealTimers();
        queryGate = undefined;
        await act(async () => { releasePasteWorker!(); });
        const confirm_dlg = await screen.findByRole('dialog');
        await click(within(confirm_dlg).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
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
            return { ok: true, status: 200, text: async () => grenadeSample };
        }));

        saveGearBuild();
        await mountApp();

        // 1. Failed example fetch restores buttons for the open build
        let dialog = await openExamplesFromMenu();
        await click(await within(dialog).findByRole('button', { name: /Grenade/ }));
        await waitFor(() => expect(document.querySelector('[data-message]')?.textContent).toContain('Could not load the example'), SLOW);
        expect(genBtn().disabled).toBe(false);
        expect(checkBtn().disabled).toBe(false);

        // 2. Replaced load: hung load #1 superseded by load #2 which succeeds -> buttons return even while #1 never settles
        mode = 'hang';
        dialog = await openExamplesFromMenu();
        await click(await within(dialog).findByRole('button', { name: /Copper cable/ }));
        await waitFor(() => expect(releaseHung).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);

        mode = 'ok';
        dialog = await openExamplesFromMenu();
        await click(await within(dialog).findByRole('button', { name: /Grenade/ }));
        await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        expect(genBtn().disabled).toBe(false);
        expect(checkBtn().disabled).toBe(false);

        // 3. UNDO while a newer load is hung -> retires the hung load and restores buttons immediately
        const undo_btn = await screen.findByRole('button', { name: 'Undo' }, SLOW);
        mode = 'hang';
        releaseHung = null;
        dialog = await openExamplesFromMenu();
        await click(await within(dialog).findByRole('button', { name: /Copper cable/ }));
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

        // 5. stopImport during stored-blueprint wait restores buttons when dialog input changes
        vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(cable_text);
        let releaseStored: (() => void) | null = null;
        queryGate = async (q) => {
            if (q.kind === 'stored-blueprint') await new Promise<void>(r => { releaseStored = r; });
        };
        await click(header().getByText('Paste from Factorio', { selector: 'button' }));
        const confirm_dlg = await screen.findByRole('dialog');
        const import_btn = within(confirm_dlg).getByRole('button', { name: 'Import Selected' }) as HTMLButtonElement;
        await waitFor(() => expect(import_btn.disabled).toBe(false), SLOW);
        await click(import_btn);
        await waitFor(() => expect(releaseStored).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);

        // Editing a field inside the confirm dialog fires onChange -> stopImport() -> buttons come back
        const rate_input = within(confirm_dlg).getByLabelText(/Items per Second/i);
        await act(async () => { fireEvent.change(rate_input, { target: { value: '12' } }); });
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        await click(within(confirm_dlg).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);

        // 6. Switching saved builds via BuildSwitcher disables Generate while saved-config is checked, then restores it
        queryGate = undefined;
        const active_id = sessionStorage.getItem(TAB_BUILD_KEY)!;
        const other_id = 'other-saved-build';
        const other_text = serializeConfig(build({
            machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
            inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
        }));
        localStorage.setItem(buildKey(other_id), other_text);
        const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!);
        index.builds.push({ id: other_id, name: 'Other build', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 });
        localStorage.setItem(LIBRARY_KEY, JSON.stringify(index));
        expect(active_id).not.toBe(other_id);

        // Re-mount so switcher sees both builds, with saved-config gated on the switch
        cleanup();
        await mountApp();
        let releaseSavedCheck: (() => void) | null = null;
        queryGate = async (q) => {
            if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
        };
        const switcher_btn = header().getByRole('button', { name: /Switch build|Untitled|Iron gear/i });
        await click(switcher_btn);
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
        await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        await act(async () => { releaseSavedCheck!(); });
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);
    });

    it('disables Generate on a blank build until the example arrives, and restores buttons on ordinary edit Undo and Reset', async () => {
        let releaseFetch!: (text: string) => void;
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(MANIFEST) };
            return { ok: true, status: 200, text: () => new Promise<string>(r => { releaseFetch = r; }) };
        }));

        await mountApp();
        await click(screen.getByRole('button', { name: 'Try an example' }));
        const dialog = await screen.findByRole('dialog', { name: 'Try an example' });
        await click(await within(dialog).findByRole('button', { name: /Grenade/ }));
        await waitFor(() => expect(releaseFetch).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);

        // Once the example arrives, Generate enables and one press runs Grenade
        await act(async () => { releaseFetch(grenadeSample); });
        await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        expect(genBtn().disabled).toBe(false);
        await click(genBtn());
        await waitFor(() => expect(plan_calls).toEqual(['grenade']), SLOW);
        await click(header().getByRole('button', { name: CHECK_TEXT.cancel }));
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);

        // Make an ordinary edit (change target rate) so an ordinary edit Undo is offered, then start a hung load and press Undo
        await click(screen.getByRole('button', { name: 'Configure' }));
        const rate_input = document.getElementById('target-items-per-second') as HTMLInputElement;
        await act(async () => { fireEvent.change(rate_input, { target: { value: '120' } }); });
        const edit_undo = await screen.findByRole('button', { name: 'Undo' }, SLOW);

        releaseFetch = undefined as unknown as (text: string) => void;
        const dlg2 = await openExamplesFromMenu();
        await click(await within(dlg2).findByRole('button', { name: /Copper cable/ }));
        await waitFor(() => expect(releaseFetch).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);

        await click(edit_undo);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);

        // Start another hung load and retire it via Reset build
        releaseFetch = undefined as unknown as (text: string) => void;
        const dlg3 = await openExamplesFromMenu();
        await click(await within(dlg3).findByRole('button', { name: /Copper cable/ }));
        await waitFor(() => expect(releaseFetch).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);

        await click(header().getByLabelText('More options'));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Reset build'));
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);
    });

    it('re-enables Generate and Check only immediately when Duplicate build supersedes a held saved-build read', async () => {
        saveGearBuild();
        await mountApp();

        // Add a second saved build to the library and remount so the switcher lists both
        const other_id = 'other-saved-build-dup';
        const other_text = serializeConfig(build({
            machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
            inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
        }));
        localStorage.setItem(buildKey(other_id), other_text);
        const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!);
        index.builds.push({ id: other_id, name: 'Other build', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 });
        localStorage.setItem(LIBRARY_KEY, JSON.stringify(index));

        cleanup();
        await mountApp();

        let releaseSavedCheck: (() => void) | null = null;
        queryGate = async (q) => {
            if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
        };

        const switcherBtn = () => header().getByRole('button', { name: /Your builds:|Iron gear/i });
        await click(switcherBtn());
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
        await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);

        // Before releasing the obsolete saved-config answer, duplicate the ready build synchronously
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

        // Releasing the stale saved-config answer later changes nothing on the copy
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
        await click(await within(dialog).findByRole('button', { name: /Copper cable/ }));
        await waitFor(() => expect(releases).toHaveLength(1), SLOW);
        await waitFor(() => expect(header().getByRole('status').textContent).toContain(CHECK_TEXT.loadingBuild), SLOW);

        // Replace with a second slow example while the first is still held
        dialog = await openExamplesFromMenu();
        await click(await within(dialog).findByRole('button', { name: /Grenade/ }));
        await waitFor(() => expect(releases).toHaveLength(2), SLOW);

        // Loading build… stays visible immediately and past another delay window while the second example is held
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        expect(header().getByRole('status').textContent).toContain(CHECK_TEXT.loadingBuild);
        expect(genBtn().disabled).toBe(true);
        expect(checkBtn().disabled).toBe(true);
        expect(describedText(genBtn())).toContain(CHECK_TEXT.loadingBuildTooltip);
        act(() => { vi.advanceTimersByTime(LOADING_INDICATOR_DELAY_MS + 100); });
        expect(header().getByRole('status').textContent).toContain(CHECK_TEXT.loadingBuild);
        vi.useRealTimers();

        // Resolving the second example finishes cleanly and clears the status even while the first never settles
        await act(async () => { releases[1](grenadeSample); });
        await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
        expect(genBtn().disabled).toBe(false);
        expect(checkBtn().disabled).toBe(false);
        expect(header().queryByRole('status')).toBeNull();
    });

    it('keeps Generate and Check only off when a Layout read settles during a held saved-build switch', async () => {
        const layout_id = 'layout-copper-build';
        const other_id = 'other-saved-build-layout';
        const other_text = serializeConfig(build({
            machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
            inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
        }));
        localStorage.setItem(buildKey(layout_id), JSON.stringify(cableBuild()));
        localStorage.setItem(buildKey(other_id), other_text);
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [
                { id: layout_id, name: 'Copper layout', item: itemRef('copper-cable'), createdAt: 2, openedAt: 2 },
                { id: other_id, name: 'Other build', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 },
            ],
        }));
        sessionStorage.setItem(TAB_BUILD_KEY, layout_id);

        await mountApp();
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);

        let releaseLayoutRead: (() => void) | null = null;
        let releaseSavedCheck: (() => void) | null = null;
        queryGate = async (q) => {
            if (q.kind === 'layout-read') await new Promise<void>(r => { releaseLayoutRead = r; });
            if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
        };

        // Edit the Layout rate from 4 to 1.5 so a layout-read is in flight
        const rate_input = document.getElementById('target-items-per-second') as HTMLInputElement;
        await act(async () => { fireEvent.change(rate_input, { target: { value: '1.5' } }); });
        await waitFor(() => expect(releaseLayoutRead).toBeTypeOf('function'), SLOW);

        // Select Other build while layout-read is still held -> hold saved-config too
        await click(header().getByRole('button', { name: /Your builds:|Copper layout/i }));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
        await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);

        // Release ONLY layout-read and wait for Layout's derived queries to settle without any real-time sleep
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

        // Releasing saved-config opens Other build and restores Generate
        await act(async () => { releaseSavedCheck!(); });
        await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(other_id), SLOW);
        await waitFor(() => expect(genBtn().disabled).toBe(false), SLOW);
        expect(checkBtn().disabled).toBe(false);
    });

    it('lets the newer choice win and discards the older reply across overlapping example and saved-build loads', async () => {
        const seedTwoBuilds = () => {
            saveGearBuild();
            return mountApp().then(async () => {
                const other_id = 'other-saved-build-overlap';
                const other_text = serializeConfig(build({
                    machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
                    inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
                }));
                localStorage.setItem(buildKey(other_id), other_text);
                const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!);
                index.builds.push({ id: other_id, name: 'Other build', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 });
                localStorage.setItem(LIBRARY_KEY, JSON.stringify(index));
                cleanup();
                await mountApp();
                return other_id;
            });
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
                if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
            };
            await click(header().getByRole('button', { name: /Your builds:|Iron gear/i }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);

            const dialog = await openExamplesFromMenu();
            await click(await within(dialog).findByRole('button', { name: /Grenade/ }));
            await waitFor(() => expect(document.querySelector('[data-message]')?.textContent).toContain('Could not load the example'), SLOW);
            expect(genBtn().disabled).toBe(false);

            // Releasing the superseded saved-config answer must NOT switch builds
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
                if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
            };
            await click(header().getByRole('button', { name: /Your builds:|Iron gear/i }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);

            const dialog = await openExamplesFromMenu();
            await click(await within(dialog).findByRole('button', { name: /Grenade/ }));
            await waitFor(() => expect(releaseExample).toBeTypeOf('function'), SLOW);

            // Release superseded Other build first: must be discarded and Generate stays disabled for Grenade
            queryGate = undefined;
            await act(async () => { releaseSavedCheck!(); });
            expect(sessionStorage.getItem(TAB_BUILD_KEY)).not.toBe(other_id);
            expect(genBtn().disabled).toBe(true);

            // Release Grenade: opens cleanly and re-enables Generate
            await act(async () => { releaseExample(grenadeSample); });
            await waitFor(() => expect((document.getElementById('target-item') as HTMLInputElement)?.value).toContain('Grenade'), SLOW);
            expect(genBtn().disabled).toBe(false);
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
            await click(await within(dialog).findByRole('button', { name: /Grenade/ }));
            await waitFor(() => expect(releaseExample).toBeTypeOf('function'), SLOW);

            let releaseSavedCheck: (() => void) | null = null;
            queryGate = async (q) => {
                if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
            };
            await click(header().getByRole('button', { name: /Your builds:|Iron gear/i }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);

            // Release superseded Grenade first: must be discarded and Generate stays disabled for Other build
            await act(async () => { releaseExample(grenadeSample); });
            expect((document.getElementById('target-item') as HTMLInputElement)?.value).not.toContain('Grenade');
            expect(genBtn().disabled).toBe(true);

            // Release Other build: opens cleanly and re-enables Generate
            queryGate = undefined;
            await act(async () => { releaseSavedCheck!(); });
            await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(other_id), SLOW);
            expect(genBtn().disabled).toBe(false);
        }
    });

    it('keeps a newer saved-build switch, delete, or reload winning when an older clipboard read resolves first', async () => {
        const seedTwoBuilds = async () => {
            saveGearBuild();
            await mountApp();
            const other_id = 'other-saved-build-clip';
            const other_text = serializeConfig(build({
                setpoint: { item: itemRef('electronic-circuit'), items_per_second: 10, copies: 1 },
                machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
                inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
            }));
            localStorage.setItem(buildKey(other_id), other_text);
            const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!);
            index.builds.push({ id: other_id, name: 'Other build', item: itemRef('electronic-circuit'), createdAt: 1, openedAt: 1 });
            localStorage.setItem(LIBRARY_KEY, JSON.stringify(index));
            cleanup();
            await mountApp();
            return other_id;
        };

        const flushMicrotasks = () => act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        // 1. Paste (clipboard held) -> Open Other build (saved-config held) -> clipboard resolves first
        {
            const other_id = await seedTwoBuilds();
            let releaseClip!: (text: string) => void;
            vi.spyOn(navigator.clipboard, 'readText').mockImplementation(() => new Promise<string>(r => { releaseClip = r; }));
            let releaseSavedCheck: (() => void) | null = null;
            let blueprint_asked = false;
            queryGate = async (q) => {
                if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
                if (q.kind === 'pasted-blueprint') blueprint_asked = true;
            };

            await click(header().getByText('Paste from Factorio', { selector: 'button' }));
            await waitFor(() => expect(releaseClip).toBeTypeOf('function'), SLOW);
            expect(genBtn().disabled).toBe(false);

            await click(header().getByRole('button', { name: /Your builds:|Iron gear/i }));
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

            // Releasing the saved-config answer opens Other build and restores Generate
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

        // 2. Paste (clipboard held) -> Delete build (saved-config held) -> clipboard resolves first
        {
            const other_id = await seedTwoBuilds();
            const start_id = sessionStorage.getItem(TAB_BUILD_KEY)!;
            let releaseClip!: (text: string) => void;
            vi.spyOn(navigator.clipboard, 'readText').mockImplementation(() => new Promise<string>(r => { releaseClip = r; }));
            let releaseSavedCheck: (() => void) | null = null;
            let blueprint_asked = false;
            queryGate = async (q) => {
                if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
                if (q.kind === 'pasted-blueprint') blueprint_asked = true;
            };

            await click(header().getByText('Paste from Factorio', { selector: 'button' }));
            await waitFor(() => expect(releaseClip).toBeTypeOf('function'), SLOW);

            await click(header().getByRole('button', { name: /Your builds:|Iron gear/i }));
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

        // 3. Paste (clipboard held) -> Load the other tab's version (saved-config held) -> clipboard resolves first
        {
            await seedTwoBuilds();
            const start_id = sessionStorage.getItem(TAB_BUILD_KEY)!;
            const other_tab_text = serializeConfig(build({
                setpoint: { item: itemRef('steel-plate'), items_per_second: 10, copies: 1 },
                machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
                inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
            }));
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
                if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
                if (q.kind === 'pasted-blueprint') blueprint_asked = true;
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

        // 4. Already-open confirm dialog stays open while a saved-build switch starts (as on master)
        {
            const other_id = await seedTwoBuilds();
            vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(cable_text);
            await click(header().getByText('Paste from Factorio', { selector: 'button' }));
            await screen.findByRole('dialog');

            let releaseSavedCheck: (() => void) | null = null;
            queryGate = async (q) => {
                if (q.kind === 'saved-config') await new Promise<void>(r => { releaseSavedCheck = r; });
            };
            await click(header().getByRole('button', { name: /Your builds:|Iron gear/i, hidden: true }));
            await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Other build'));
            await waitFor(() => expect(releaseSavedCheck).toBeTypeOf('function'), SLOW);
            expect(screen.getByRole('button', { name: 'Import Selected' })).not.toBeNull();
            expect(genBtn().disabled).toBe(true);

            queryGate = undefined;
            await act(async () => { releaseSavedCheck!(); });
            await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(other_id), SLOW);
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
            expect(genBtn().disabled).toBe(false);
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
});
