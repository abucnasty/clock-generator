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
import { routeFitOf } from '@/utils/layoutRouteCamera';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { LEGACY_BUILD_KEY } from '@/utils/buildLibrary';
import { createDefaultConfig } from '@/utils/configForm/formData';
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

it('keeps every picture control outside the picture surface below 900 px and restores them from 900 px', async () => {
    const floating_controls = 'button, a, [role="button"], [role="group"], [data-picture-cover], [data-route-locator], [data-edge-arrow]';
    const editor = await openBuild(cableBuild());
    const entity = editor.now().entities.find(it => it.kind === 'belt') ?? editor.now().entities.find(it => it.kind === 'machine')!;

    for (const width of [390, 899]) {
        await act(async () => { pageWidth(width); });
        expect(editor.now().narrow, `width ${width}`).toBe(true);
        await act(async () => {
            editor.now().select([entity.entity_number]);
            editor.now().setCamera({ x: 5000, y: 5000, zoom: 4 });
        });

        for (const view of ['Layout', 'List'] as const) {
            await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: view })[0]); });
            const picture = document.querySelector<HTMLElement>('[data-layout-picture]')!;
            expect(picture, `${view} at ${width}px`).not.toBeNull();
            expect(picture.querySelectorAll(floating_controls), `${view} at ${width}px`).toHaveLength(0);

            const strip = document.querySelector<HTMLElement>('[data-picture-strip]')!;
            expect(strip, `${view} strip at ${width}px`).not.toBeNull();
            expect(picture.contains(strip), `${view} strip outside picture at ${width}px`).toBe(false);
            expect(within(strip).getByRole('button', { name: 'Whole build' }), `${view} Whole build at ${width}px`).toBeTruthy();
            expect(within(strip).queryByRole('button', { name: 'Fit View' }), `${view} no duplicate Fit View at ${width}px`).toBeNull();
            expect(within(strip).getByRole('button', { name: 'Zoom in' }), `${view} Zoom in at ${width}px`).toBeTruthy();
            expect(within(strip).getByRole('button', { name: 'Zoom out' }), `${view} Zoom out at ${width}px`).toBeTruthy();
            if (view === 'List') expect(within(strip).getByRole('button', { name: 'Layers' }), `List Layers in strip at ${width}px`).toBeTruthy();
            else expect(within(strip).queryByRole('button', { name: 'Layers' }), `Layout Layers stays in toolbar at ${width}px`).toBeNull();
        }
    }

    await act(async () => { pageWidth(900); });
    expect(editor.now().narrow).toBe(false);
    expect(document.querySelector('[data-picture-strip]')).toBeNull();
    const wide_picture = document.querySelector<HTMLElement>('[data-layout-picture]')!;
    expect(wide_picture.querySelectorAll('[data-picture-cover]').length).toBeGreaterThan(0);
});

it('refits to the live scene after Remove and Undo below 900 px and keeps the centre point when resizing', async () => {
    const observers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = [];
    vi.stubGlobal('ResizeObserver', class {
        entry: { callback: ResizeObserverCallback; targets: Element[] };
        constructor(callback: ResizeObserverCallback) {
            this.entry = { callback, targets: [] };
            observers.push(this.entry);
        }
        observe(target: Element) { this.entry.targets.push(target); }
        unobserve(target: Element) { this.entry.targets = this.entry.targets.filter(item => item !== target); }
        disconnect() { this.entry.targets = []; }
    });
    const resizePicture = (width: number, height: number) => {
        for (const observer of observers) {
            for (const target of observer.targets) {
                if (target.hasAttribute('data-route-diagram') || target.hasAttribute('data-layout-picture')) {
                    observer.callback([{ target, contentRect: { width, height } } as ResizeObserverEntry], {} as ResizeObserver);
                }
            }
        }
    };
    const expectFitMatches = (editor: Editor, size: { width: number; height: number }, label: string) => {
        const expected = routeFitOf(editor.scene.bounds, size)!.camera;
        const shown = editor.shown_camera!;
        expect(shown.zoom, `${label} zoom`).toBeCloseTo(expected.zoom, 5);
        expect(shown.x, `${label} x`).toBeCloseTo(expected.x, 5);
        expect(shown.y, `${label} y`).toBeCloseTo(expected.y, 5);
    };

    // A fixed camera keeps the same world point at the centre when turning 844 -> 390 (before any keyboard focus ring)
    const start_camera = { x: 200, y: 120, zoom: 1.5 };
    pageWidth(844);
    const editor = await openBuild(cableBuild());
    await act(async () => { resizePicture(844, 338); });
    await act(async () => { editor.now().setCamera(start_camera); });
    const old_centre_world_x = (844 / 2 - start_camera.x) / start_camera.zoom;
    const old_centre_world_y = (338 / 2 - start_camera.y) / start_camera.zoom;
    await act(async () => {
        pageWidth(390);
        resizePicture(390, 338);
    });
    const next_camera = editor.now().camera!;
    expect(next_camera).not.toBeNull();
    expect(next_camera.zoom).toBe(start_camera.zoom);
    expect((390 / 2 - next_camera.x) / next_camera.zoom).toBeCloseTo(old_centre_world_x, 5);
    expect((338 / 2 - next_camera.y) / next_camera.zoom).toBeCloseTo(old_centre_world_y, 5);

    const narrow_size = { width: 390, height: 338 };
    const full_bounds = editor.now().scene.bounds;

    // Select an outermost entity so removing it changes scene bounds
    const outermost = editor.now().entities.reduce((best, item) => {
        const rect = editor.now().scene.by_key.get(item.key)?.rect;
        const best_rect = editor.now().scene.by_key.get(best.key)?.rect;
        return (rect?.max_x ?? -Infinity) > (best_rect?.max_x ?? -Infinity) ? item : best;
    });

    // Reviewer sequence: Remove -> Zoom in -> Fit -> Undo -> Fit
    await act(async () => { editor.now().select([outermost.entity_number]); });
    await act(async () => { editor.now().remove(); });
    await act(async () => { editor.now().setCamera({ x: 40, y: 30, zoom: 3 }); });
    const strip = document.querySelector<HTMLElement>('[data-picture-strip]')!;
    await act(async () => { fireEvent.click(within(strip).getByRole('button', { name: 'Whole build' })); });
    expect(editor.now().camera).toBeNull();
    expectFitMatches(editor.now(), narrow_size, 'after Remove + Fit');

    await act(async () => { editor.now().undo(); });
    expect(editor.now().scene.bounds).toEqual(full_bounds);
    expectFitMatches(editor.now(), narrow_size, 'after Undo (auto refit)');

    await act(async () => { fireEvent.click(within(strip).getByRole('button', { name: 'Whole build' })); });
    expectFitMatches(editor.now(), narrow_size, 'after Undo + Fit');

    // Remove then Undo with no Fit press
    await act(async () => { editor.now().select([outermost.entity_number]); });
    await act(async () => { editor.now().remove(); });
    expectFitMatches(editor.now(), narrow_size, 'after Remove (no Fit)');
    await act(async () => { editor.now().undo(); });
    expectFitMatches(editor.now(), narrow_size, 'after Undo (no Fit)');

    // Narrow to wide with null camera keeps present build bounds
    await act(async () => {
        pageWidth(1280);
        resizePicture(872, 600);
    });
    expect(editor.now().narrow).toBe(false);
    expect(editor.now().camera).toBeNull();
    expectFitMatches(editor.now(), { width: 872, height: 600 }, 'after narrow -> wide');
});

it('scrolls the settings heading to the start when opening settings from a register row below 900 px', async () => {
    const originalScroll = Element.prototype.scrollIntoView;
    const calls: Array<{ target: Element; options: unknown }> = [];
    Element.prototype.scrollIntoView = function scrollIntoView(options?: boolean | ScrollIntoViewOptions) {
        calls.push({ target: this, options });
    };
    try {
        pageWidth(390);
        await openBuild(cableBuild());
        const row = document.querySelector<HTMLElement>('[data-register-row]')!;
        await act(async () => { fireEvent.click(row); });
        const settings = document.getElementById('layout-settings');
        expect(settings).not.toBeNull();
        const call = calls.find(entry => entry.target === settings);
        expect(call?.options).toEqual({ block: 'start' });
    } finally {
        Element.prototype.scrollIntoView = originalScroll;
    }
});

it('reopens settings when tapping an already-selected entity after Back at both narrow and wide widths', async () => {
    for (const width of [390, 1280]) {
        cleanup();
        pageWidth(width);
        const editor = await openBuild(cableBuild());
        const machine = editor.now().entities.find(entity => entity.kind === 'machine')!;

        // First tap opens settings
        await act(async () => { editor.now().picture()!.select([machine.key]); });
        expect(document.getElementById('layout-settings'), `open at ${width}px`).not.toBeNull();

        // Back closes settings while keeping the entity selected
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back' })); });
        expect(document.getElementById('layout-settings'), `closed at ${width}px`).toBeNull();
        expect(editor.now().selection.has(machine.entity_number), `still selected at ${width}px`).toBe(true);

        // Second tap on the same already-selected entity reopens settings
        await act(async () => { editor.now().picture()!.select([machine.key]); });
        expect(document.getElementById('layout-settings'), `reopened at ${width}px`).not.toBeNull();

        // Tapping again while open keeps settings open and selection unchanged
        await act(async () => { editor.now().picture()!.select([machine.key]); });
        expect(document.getElementById('layout-settings'), `stays open at ${width}px`).not.toBeNull();
        expect([...editor.now().selection]).toEqual([machine.entity_number]);
    }
});

it('keeps the same header DOM nodes when switching between the form and a layout build and undoing back', async () => {
    pageWidth(390);
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(createDefaultConfig()));
    render(<MessageProvider><App /></MessageProvider>);
    const paste_before = await waitFor(() => within(document.querySelector('header')!).getByRole('button', { name: 'Paste from Factorio' }), SLOW);

    // Open a Layout build from the Form view (is_layout_build: false -> true)
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [new File([JSON.stringify(cableBuild())], 'build.json')] } }); });
    await waitFor(() => expect(document.querySelector('[data-layout-editor]')).not.toBeNull(), SLOW);

    const paste_in_layout = within(document.querySelector('header')!).getByRole('button', { name: 'Paste from Factorio' });
    expect(paste_in_layout).toBe(paste_before);

    // Undo back to the Form view (is_layout_build: true -> false)
    const undo_btn = await waitFor(() => within(document.querySelector('header')!).getByRole('button', { name: /^Undo$/i }), SLOW);
    await act(async () => { fireEvent.click(undo_btn); });
    await waitFor(() => expect(document.querySelector('[data-layout-editor]')).toBeNull(), SLOW);

    const paste_after_undo = within(document.querySelector('header')!).getByRole('button', { name: 'Paste from Factorio' });
    expect(paste_after_undo).toBe(paste_before);
});
