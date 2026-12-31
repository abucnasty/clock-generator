// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import { pointerHits } from '@/test/pointerHits';
import { recordingContext } from '@/test/routeScenes';
import { startWorker } from '@/test/simulationWorker';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 20_000 });
const { build: cableBuild } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { layout: Form['layout'] } => ({ layout: null }));

vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => {
        const form = original.useConfigForm(...args);
        page.layout = form.layout;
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
    createSimulationWorker: () => ({
        onmessage: null, onerror: null, terminate() {}, postMessage(message: WorkerRequest) {
            if (message.type === 'initialize') queueMicrotask(() => (this.onmessage as ((e: { data: WorkerResponse }) => void) | null)?.({ data: { type: 'initialized' } }));
        },
    }),
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => [], put: () => {}, setPick: async () => {} }), readShownMarker: () => null, writeShownMarker: () => {},
} }));

const own_parts = EDITOR_PARTS.length;
const withPart = (part: EditorPart) => (EDITOR_PARTS as EditorPart[]).push(part);

beforeAll(async () => {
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
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => recordingContext() as never);
    localStorage.clear();
    sessionStorage.clear();
});
afterEach(() => {
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    pageWidth(1280);
});

async function openBuild(build: LayoutBuild) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ overlays: [{ key: 'spy', content: Spy }] });
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => within(document.querySelector('header')!).getByRole('button', { name: 'Paste from Factorio' }), SLOW);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [new File([JSON.stringify(build)], 'build.json')] } }); });
    await waitFor(() => expect(build.entities.length === 0 ? page.layout?.read !== null : page.layout?.read?.kind === 'read'), SLOW);
    await waitFor(() => expect(document.querySelector('[data-layout-editor]')).not.toBeNull(), SLOW);
    return { now: () => now };
}

it('shows Paste and the wider-screen notice without placing shortcuts on a narrow empty grid', async () => {
    const notice = 'To place, move or draw, use a wider screen.';
    pageWidth(390);
    await openBuild(emptyLayoutForm(cableBuild().research)._layout!.build);
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.queryByText('Place the first machine')).toBeNull();
    expect(screen.getAllByText(notice)).toHaveLength(1);
    const toolbar = within(screen.getByRole('toolbar', { name: 'Edit the layout' }));
    expect(toolbar.queryByRole('button', { name: /add entity/i })).toBeNull();
    expect(toolbar.queryByRole('button', { name: 'Move' })).toBeNull();
    expect(toolbar.queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(toolbar.queryByRole('button', { name: 'Turn' })).toBeNull();
});

it('drops a held tool and blocks placing, moving, copying and turning keys below md without changing the build', async () => {
    pageWidth(1280);
    const editor = await openBuild(cableBuild());
    const before = JSON.stringify(editor.now().build);

    // Take Move on wide screen
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move' })); });
    expect(editor.now().tool).toBe('move');

    // Resize below md: tool is put down and build stays unchanged
    await act(async () => { pageWidth(390); });
    expect(editor.now().narrow).toBe(true);
    expect(editor.now().tool).toBeNull();
    expect(JSON.stringify(editor.now().build)).toBe(before);

    // Select an entity and try every blocked keyboard command
    const machine = editor.now().entities.find(entity => entity.kind === 'machine')!;
    await act(async () => { editor.now().select([machine.entity_number]); });
    const diagram = document.querySelector<HTMLElement>('[data-route-diagram]')!;
    diagram.focus();
    for (const [key, more] of [['m', {}], ['c', {}], ['r', {}], ['r', { shiftKey: true }], ['q', {}]] as const) {
        await act(async () => { fireEvent.keyDown(diagram, { key, ...more }); });
        expect(editor.now().tool, `key ${key}`).toBeNull();
        expect(JSON.stringify(editor.now().build), `key ${key}`).toBe(before);
    }

    // List view also withholds Add entity on narrow
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'List' })[0]); });
    expect(screen.queryByRole('button', { name: /add entity/i })).toBeNull();

    // Widening again does not put Move back in hand
    await act(async () => { pageWidth(1280); });
    expect(editor.now().narrow).toBe(false);
    expect(editor.now().tool).toBeNull();
    expect(JSON.stringify(editor.now().build)).toBe(before);
});
