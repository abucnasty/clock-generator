// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { itemRef, placeEntities, removeEntities, withConfigFormat } from 'clock-generator/light';
import automationScaffold from 'clock-generator/resources/config-samples/science/automation/automation-240.scaffold?raw';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { pageWidth } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { encodeShareLink } from '@/test/shareLink';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, LOAD_OTHER_TAB_LABEL, OPENED_BESIDE_MESSAGE, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const { build: cableBuild, edit_data, text: cable_text, factorio_data } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let cable_config: Extract<ReturnType<typeof engine.readLayoutBuild>, { kind: 'read'; status: 'ready' }>['config'];
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { layout: Form['layout']; updateSetpoint: Form['updateSetpoint'] | null } => ({ layout: null, updateSetpoint: null }));

vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => {
        const form = original.useConfigForm(...args);
        page.layout = form.layout;
        page.updateSetpoint = form.updateSetpoint;
        return form;
    } };
});
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return structuredClone(response.answer);
    },
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                const send = (data: WorkerResponse) => {
                    if ('ticket' in message && 'runId' in data) Object.assign(data, { ticket: message.ticket });
                    queueMicrotask(() => port.onmessage?.({ data }));
                };
                if (message.type === 'initialize') send({ type: 'initialized' });
                else if (message.type === 'plan') {
                    send({ type: 'planned', runId: message.runId, primarySignature: 'primary', admission: planAdmission(message),
                        context: { swings: 2, primary_stable: true, window_cycle_ticks: 60 }, assumptions: { startDependenceRequested: false }, tasks: [] });
                    send({ type: 'primary-completed', runId: message.runId, primary: { signature: 'primary', alternatives: [] } });
                } else if (message.type === 'validate') void worker(message).then(send);
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => [], put: () => {}, setPick: async () => {} }), readShownMarker: () => null, writeShownMarker: () => {},
} }));

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const header = () => within(document.querySelector('header')!);
const editor = () => document.querySelector('[data-layout-editor]');
const tabBuild = () => sessionStorage.getItem(TAB_BUILD_KEY)!;
const saved = () => JSON.parse(localStorage.getItem(buildKey(tabBuild()))!) as Record<string, unknown>;
const message = () => document.querySelector('[data-message]')?.textContent ?? '';
const offeredUndo = () => waitFor(() => within(document.querySelector<HTMLElement>('[data-message]')!).getByText('Undo', { selector: 'button' }), SLOW);
const menuItem = (name: string) => within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText(name);
const layoutButton = () => screen.getByText('Build in the Layout view', { selector: 'button' });

type OpenKind = 'form blank' | 'form filled' | 'layout empty' | 'layout empty with a past' | 'layout filled';
type WayKind = 'paste' | 'section' | 'file' | 'example' | 'empty layout' | 'shared link' | 'other tab';
type Outcome = 'replace' | 'beside' | 'noop';

const openFile = (text: string) => act(async () => {
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [new File([text], 'build.json')] } });
});
const openBuildInLayoutCard = async () => {
    if (!screen.queryByText('Build in the Layout view', { selector: 'button' })) {
        await click(header().getByLabelText('More options'));
        await click(menuItem('Getting started'));
    }
    await click(layoutButton());
};

async function openPage() {
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    await waitFor(() => expect(page.updateSetpoint).not.toBeNull(), SLOW);
}

interface Prepared { id: string; text: string; prior_msg: string }
async function prepareOpen(kind: OpenKind): Promise<Prepared> {
    await openPage();
    if (kind === 'form filled') {
        await act(async () => { page.updateSetpoint!('copies', 4); page.updateSetpoint!('items_per_second', 12); });
        await waitFor(() => expect(saved()).toMatchObject({ setpoint: { copies: 4, items_per_second: 12 } }), SLOW);
    } else if (kind === 'layout empty') {
        await click(layoutButton());
        await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    } else if (kind === 'layout empty with a past') {
        await click(layoutButton());
        await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
        await act(async () => { page.layout!.edit(build => placeEntities([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 } }])(build, edit_data)); });
        await waitFor(() => expect((saved().entities as unknown[]).length).toBe(1), SLOW);
        await act(async () => { page.layout!.edit(build => removeEntities([1])(build, edit_data)); });
        await waitFor(() => expect((saved().entities as unknown[]).length).toBe(0), SLOW);
        const copies = screen.getByLabelText<HTMLInputElement>(/^Copies/);
        await act(async () => { fireEvent.change(copies, { target: { value: '0' } }); });
    } else if (kind === 'layout filled') {
        await openFile(JSON.stringify(cableBuild()));
        await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
        await act(async () => { page.updateSetpoint!('items_per_second', 77); });
        await waitFor(() => expect(saved()).toMatchObject({ setpoint: { items_per_second: 77 } }), SLOW);
    }
    const id = tabBuild();
    return { id, text: localStorage.getItem(buildKey(id))!, prior_msg: message() };
}

const layout_file = cableBuild(2);
let real_form_file: Record<string, unknown>;
let share_hash: string;

const OPEN_KINDS: OpenKind[] = ['form blank', 'form filled', 'layout empty', 'layout empty with a past', 'layout filled'];
const WAY_KINDS: WayKind[] = ['paste', 'section', 'file', 'example', 'empty layout', 'shared link', 'other tab'];

const expectedOutcome = (way: WayKind, open: OpenKind): Outcome => {
    if (way === 'other tab') return 'replace';
    if (way === 'empty layout' && (open === 'layout empty' || open === 'layout empty with a past')) return 'noop';
    if (way === 'section' && open === 'form filled') return 'replace';
    if (open === 'form filled' || open === 'layout filled') return 'beside';
    return 'replace';
};

const CELLS = WAY_KINDS.flatMap(way => OPEN_KINDS.map(open => [way, open, expectedOutcome(way, open)] as const));

beforeAll(async () => {
    const read = engine.readLayoutBuild(cableBuild(), factorio_data);
    if (read.kind !== 'read' || read.status !== 'ready') throw new Error('expected readable cable layout');
    cable_config = read.config;
    real_form_file = withConfigFormat({ ...cable_config });
    share_hash = await encodeShareLink({ name: 'Shared', config: cable_config }, '');
    const start = await startWorker([]);
    vi.unstubAllGlobals();
    let last: Promise<unknown> = Promise.resolve();
    worker = request => {
        const answer = last.then(() => start(request));
        last = answer.catch(() => {});
        return answer;
    };
});

beforeEach(() => {
    pointerHits();
    page.layout = null;
    page.updateSetpoint = null;
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    pageWidth(1280);
    const manifest = [{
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
    }];
    const files: Record<string, string> = {
        '/examples/index.json': JSON.stringify(manifest),
        '/examples/copper-cable.json': JSON.stringify(real_form_file),
        '/examples/copper-cable-layout.json': JSON.stringify(layout_file),
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: url in files, status: url in files ? 200 : 404, text: async () => files[url] ?? '' })));
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

it.each(CELLS)('incoming %s over %s -> %s', async (way, open, expected) => {
    const before = await prepareOpen(open);
    const clipboard = vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(cable_text);

    if (way === 'paste') {
        await click(header().getByText('Paste from Factorio'));
        const edit = () => screen.getByText('Edit in the Layout view', { selector: 'button' }) as HTMLButtonElement;
        await waitFor(() => expect(edit().disabled).toBe(false), SLOW);
        await click(edit());
    } else if (way === 'section') {
        clipboard.mockResolvedValue(automationScaffold);
        await click(header().getByText('Paste from Factorio'));
        const dialog = await screen.findByRole('dialog');
        await click(within(dialog).getByRole('button', { name: /^Import settings/ }));
        await click(within(dialog).getByRole('button', { name: 'Change the section to clock' }));
        await click(await within(dialog).findByRole('radio', { name: /^Section 2: / }, SLOW));
        const imp = screen.getByText<HTMLButtonElement>('Import Selected', { selector: 'button' });
        await waitFor(() => expect(imp.disabled).toBe(false), SLOW);
        await click(imp);
    } else if (way === 'file') {
        // Reopen the exact saved unnamed empty Layout file when testing layout empty with a past
        await openFile(open === 'layout empty with a past' ? before.text : JSON.stringify(layout_file));
    } else if (way === 'example') {
        await click(header().getByLabelText('More options'));
        await click(menuItem('Try an example…'));
        const dialog = await screen.findByRole('dialog', { name: 'Try an example' });
        await within(dialog).findByRole('button', { name: /Copper cable/ });
        await click(within(dialog).getByRole('radio', { name: 'Layout view' }));
        await click(within(dialog).getByRole('button', { name: /Copper cable/ }));
    } else if (way === 'empty layout') {
        await openBuildInLayoutCard();
    } else if (way === 'shared link') {
        window.history.replaceState(null, '', share_hash);
        await act(async () => { window.dispatchEvent(new Event('hashchange')); });
        await click(await waitFor(() => screen.getByText('Open build', { selector: 'button' }), SLOW));
    } else if (way === 'other tab') {
        // Different saved bytes are required for the browser storage event to raise the conflict notice
        const next_text = open === 'layout empty with a past'
            ? JSON.stringify({ ...JSON.parse(before.text), setpoint: { ...(JSON.parse(before.text).setpoint as object), copies: 5 } })
            : JSON.stringify(cableBuild(2));
        const key = buildKey(before.id);
        localStorage.setItem(key, next_text);
        act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: next_text })); });
        await click(await screen.findByRole('button', { name: LOAD_OTHER_TAB_LABEL }, SLOW));
    }

    if (expected === 'noop') {
        expect(tabBuild()).toBe(before.id);
        expect(message()).toBe(before.prior_msg);
        if (open === 'layout empty with a past') {
            expect(screen.getByLabelText<HTMLInputElement>(/^Copies/).value).toBe('0');
            expect(page.layout!.can_undo).toBe(true);
        }
        return;
    }

    if (expected === 'beside') {
        await waitFor(() => expect(tabBuild()).not.toBe(before.id), SLOW);
        expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
        if (way === 'shared link') {
            await click(await offeredUndo());
            await waitFor(() => expect(tabBuild()).toBe(before.id), SLOW);
            expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
        } else {
            expect(message()).toContain(OPENED_BESIDE_MESSAGE);
        }
        return;
    }

    // replace: same ID, Undo always offered, Undo restores prior state (including past and drafts)
    await waitFor(async () => expect(await offeredUndo()).toBeTruthy(), SLOW);
    expect(tabBuild()).toBe(before.id);
    if (way !== 'file' && way !== 'other tab' && open !== 'layout empty with a past') {
        await waitFor(() => expect(localStorage.getItem(buildKey(before.id))).not.toBe(before.text), SLOW);
    }
    await click(await offeredUndo());
    if (open === 'form blank' || open === 'form filled') {
        await waitFor(() => expect(editor()).toBeNull(), SLOW);
        if (open === 'form filled') expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
    } else if (open === 'layout empty') {
        await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
        await waitFor(() => expect((saved().entities as unknown[]).length).toBe(0), SLOW);
    } else if (open === 'layout empty with a past') {
        await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
        await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Copies/).value).toBe('0'), SLOW);
        expect(page.layout!.can_undo).toBe(true);
        await act(async () => { page.layout!.undo(); });
        await waitFor(() => expect((saved().entities as unknown[]).length).toBe(1), SLOW);
    } else {
        await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
        await waitFor(() => expect(localStorage.getItem(buildKey(before.id))).toBe(before.text), SLOW);
    }
});
