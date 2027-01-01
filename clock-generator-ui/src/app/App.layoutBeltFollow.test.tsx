// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, setBeltAdditions, setValues, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const { edit_data, inputs } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;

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

const own_parts = EDITOR_PARTS.length;
const header = () => within(document.querySelector('header')!);
const inSettings = () => within(document.getElementById('layout-settings')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const focus = (element: HTMLElement) => act(async () => { element.focus(); });
const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });

function makeBuild(entities: NewEntity[], ...edits: LayoutEdit[]): LayoutBuild {
    const start = emptyLayoutForm(inputs.research)._layout!.build;
    const placed = placeEntities(entities)(start, edit_data);
    if (placed.kind === 'refused') throw new Error(placed.reason);
    return edits.reduce((open, edit) => {
        const outcome = edit(open, edit_data);
        if (outcome.kind === 'refused') throw new Error(outcome.reason);
        return outcome.build;
    }, placed.build);
}

async function openBuild(build: LayoutBuild): Promise<() => Editor> {
    let seen: Editor | null = null;
    function Probe() { seen = useEditor(); return null; }
    (EDITOR_PARTS as EditorPart[]).push({ key: 'probe', overlays: [{ key: 'probe', content: Probe }] } as EditorPart);
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const { format, ...rest } = build;
    const file = new File([JSON.stringify({ format, name: 'Test build', ...rest })], 'build.json', { type: 'application/json' });
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
    await waitFor(() => expect(document.querySelector('[data-layout-editor]')).not.toBeNull(), SLOW);
    await waitFor(() => expect(seen?.facts.read_state).toBe('current'), SLOW);
    await waitFor(() => expect(seen?.edit_data).not.toBeNull(), SLOW);
    return () => seen!;
}

async function reloadPage(): Promise<() => Editor> {
    cleanup();
    let seen: Editor | null = null;
    function Probe() { seen = useEditor(); return null; }
    (EDITOR_PARTS as EditorPart[]).splice(own_parts);
    (EDITOR_PARTS as EditorPart[]).push({ key: 'probe', overlays: [{ key: 'probe', content: Probe }] } as EditorPart);
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(seen?.facts.read_state).toBe('current'), SLOW);
    await waitFor(() => expect(seen?.edit_data).not.toBeNull(), SLOW);
    return () => seen!;
}

beforeAll(async () => {
    const start = await startWorker([]);
    vi.unstubAllGlobals();
    let last: Promise<unknown> = Promise.resolve();
    worker = request => {
        const answer = last.then(() => start(request));
        last = answer.catch(() => {});
        return answer;
    };
}, 30_000);

beforeEach(() => {
    pointerHits();
    localStorage.clear();
    sessionStorage.clear();
    pageWidth(1440);
});

afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).splice(own_parts);
    vi.useRealTimers();
});

it('toggles moving arrows in Layers, persists across reload, and resets to defaults', async () => {
    const build = makeBuild(
        [
            at('transport-belt', -3.5, 0.5, { direction: 4 }),
            at('fast-inserter', -2.5, 0.5, { direction: 12 }),
            at('assembling-machine-2', -0.5, 0.5),
            at('fast-inserter', 1.5, 0.5, { direction: 12 }),
            at('transport-belt', 2.5, 0.5, { direction: 4 }),
        ],
        setValues([3], { recipe: 'iron-gear-wheel' }),
    );
    const gear_build: LayoutBuild = {
        ...build,
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    };

    const now = await openBuild(gear_build);
    await click(screen.getByRole('button', { name: 'Layers' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Layers' }));
    const motion = dialog.getByRole('checkbox', { name: 'Moving arrows' }) as HTMLInputElement;
    expect(motion.checked).toBe(true);

    await click(motion);
    await waitFor(() => expect(now().layers_on.has('moving-arrows')).toBe(false), SLOW);

    const reloaded = await reloadPage();
    expect(reloaded().layers_on.has('moving-arrows')).toBe(false);

    await click(screen.getByRole('button', { name: 'Layers' }));
    await click(within(screen.getByRole('dialog', { name: 'Layers' })).getByRole('button', { name: 'Reset layers' }));
    await waitFor(() => expect(reloaded().layers_on.has('moving-arrows')).toBe(true), SLOW);
});

it('shows a known drop lane solid on its lane and absent on the other for a turned output belt', async () => {
    const user = userEvent.setup();
    const build = makeBuild(
        [
            at('turbo-transport-belt', -3.5, 0.5, { direction: 4 }),
            at('fast-inserter', -2.5, 0.5, { direction: 12 }),
            at('assembling-machine-2', -0.5, 0.5),
            at('fast-inserter', 1.5, 0.5, { direction: 12 }),
            // Output belt turned south: drop from west lands on physical Lane 1 (reported in `layout.drop_lanes`)
            at('turbo-transport-belt', 2.5, 0.5, { direction: 8 }),
        ],
        setValues([3], { recipe: 'iron-gear-wheel' }),
        setBeltAdditions(1, { lane_2: { item: null } }),
    );
    const gear_build: LayoutBuild = {
        ...build,
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    };

    const now = await openBuild(gear_build);
    expect(now().facts.drop_lanes).toContainEqual({ inserter: 4, piece: 5, line: 1 });

    await act(async () => { now().select([5]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    await click(inSettings().getByRole('tab', { name: 'Lanes' }));

    const follow_group = within(inSettings().getByRole('group', { name: 'Follow belt lane' }));
    await focus(follow_group.getByRole('button', { name: 'Lane 1' }));
    await user.keyboard('{Enter}');
    await waitFor(() => {
        expect(document.querySelector('[data-belt-lane-trace="1"]')).not.toBeNull();
        expect(inSettings().getByRole('status').textContent).toBe('Lane 1: 1 inserter · 1 machine');
    }, SLOW);

    // Summary stays under the heading even when switching to General
    await click(inSettings().getByRole('tab', { name: 'General' }));
    expect(inSettings().getByRole('status').textContent).toBe('Lane 1: 1 inserter · 1 machine');

    // Empty Lane 2 excludes the known Lane 1 drop
    await click(inSettings().getByRole('tab', { name: 'Lanes' }));
    await focus(within(inSettings().getByRole('group', { name: 'Follow belt lane' })).getByRole('button', { name: 'Lane 2' }));
    await user.keyboard(' ');
    await waitFor(() => {
        expect(document.querySelector('[data-belt-lane-trace="2"]')).not.toBeNull();
        expect(inSettings().getByRole('status').textContent).toBe('Lane 2: 0 inserters · 0 machines');
    }, SLOW);

    await focus(within(inSettings().getByRole('group', { name: 'Follow belt lane' })).getByRole('button', { name: 'Whole belt' }));
    await user.keyboard('{Enter}');
    await waitFor(() => {
        expect(document.querySelector('[data-belt-lane-trace]')).toBeNull();
        expect(document.querySelector('[data-belt-lane-summary]')).toBeNull();
    }, SLOW);
});

it('highlights the clicked lane immediately with General open and shows the summary under the heading', async () => {
    const build = makeBuild(
        [
            at('turbo-transport-belt', -3.5, 0.5, { direction: 4 }),
            at('fast-inserter', -2.5, 0.5, { direction: 12 }),
            at('assembling-machine-2', -0.5, 0.5),
            at('fast-inserter', 1.5, 0.5, { direction: 12 }),
            at('turbo-transport-belt', 2.5, 0.5, { direction: 8 }),
        ],
        setValues([3], { recipe: 'iron-gear-wheel' }),
        setBeltAdditions(1, { lane_2: { item: null } }),
    );
    const gear_build: LayoutBuild = {
        ...build,
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    };

    const now = await openBuild(gear_build);
    await act(async () => { now().select([5]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    // Keep General tab open (do not open Lanes)
    expect(inSettings().getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');

    const surface = document.querySelector<HTMLElement>('[data-route-surface]')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) });
    const camera = now().picture()!.camera();
    const scale = camera.zoom * 24;
    // Belt entity 5 faces south at (2.5, 0.5): Lane 1 is its left side (east, x + 0.22)
    const client_x = (2.5 + 0.22) * scale + camera.x;
    const client_y = 0.5 * scale + camera.y;
    await act(async () => {
        fireEvent.pointerMove(surface, { clientX: client_x, clientY: client_y, buttons: 0 });
        fireEvent.pointerDown(surface, { clientX: client_x, clientY: client_y, button: 0, buttons: 1, pointerId: 1 });
        fireEvent.pointerUp(surface, { clientX: client_x, clientY: client_y, button: 0, buttons: 0, pointerId: 1 });
    });
    // Pointer stays hovered on the belt, and General stays open
    await waitFor(() => {
        expect(document.querySelector('[data-belt-lane-trace="1"]')).not.toBeNull();
        expect(inSettings().getByRole('status').textContent).toBe('Lane 1: 1 inserter · 1 machine');
    }, SLOW);
});

it('stops at a straight side feed, stays anchored while hovering another stretch, previews another belt, and keeps plain belts unchanged', async () => {
    const build = makeBuild(
        [
            at('turbo-transport-belt', 0.5, 1.5, { direction: 4 }),
            at('turbo-transport-belt', 1.5, 1.5, { direction: 4 }),
            at('turbo-transport-belt', 2.5, 0.5, { direction: 8 }),
            at('turbo-transport-belt', 2.5, 1.5, { direction: 8 }),
            at('turbo-transport-belt', 2.5, 2.5, { direction: 8 }),
            at('assembling-machine-2', 0.5, -1.5),
            at('bulk-inserter', 0.5, 0.5, { direction: 0 }),
            at('assembling-machine-2', 5.5, 2.5),
            at('bulk-inserter', 3.5, 2.5, { direction: 4 }),
            at('turbo-transport-belt', -5.5, 1.5, { direction: 4 }),
        ],
        setValues([6], { recipe: 'iron-gear-wheel' }),
        setValues([8], { recipe: 'automation-science-pack' }),
        setBeltAdditions(5, { lane_1: { item: itemRef('copper-plate') }, lane_2: { item: itemRef('iron-gear-wheel') } }),
    );
    const side_build: LayoutBuild = {
        ...build,
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    };

    const now = await openBuild(side_build);
    await act(async () => { now().select([1]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    await click(inSettings().getByRole('tab', { name: 'Lanes' }));
    await click(within(inSettings().getByRole('group', { name: 'Follow belt lane' })).getByRole('button', { name: 'Lane 2' }));
    await waitFor(() => {
        expect(document.querySelector('[data-belt-lane-trace="2"]')).not.toBeNull();
        expect(document.querySelector('[data-belt-side-feed-stop]')).not.toBeNull();
        expect(inSettings().getByRole('status').textContent).toContain('Lane 2: 1 inserter · 1 machine');
        expect(inSettings().getByRole('status').textContent).toContain('Stopped at side feed.');
    }, SLOW);

    // Move pointer onto stretch 4 of the SAME belt (no click): stays anchored on piece 1 Lane 2
    const surface = document.querySelector<HTMLElement>('[data-route-surface]')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) });
    const camera = now().picture()!.camera();
    const scale = camera.zoom * 24;
    await act(async () => {
        fireEvent.pointerMove(surface, { clientX: 2.5 * scale + camera.x, clientY: 1.5 * scale + camera.y, buttons: 0 });
    });
    expect(document.querySelector('[data-belt-lane-trace="2"]')).not.toBeNull();
    expect(document.querySelector('[data-belt-side-feed-stop]')).not.toBeNull();
    expect(inSettings().getByRole('status').textContent).toContain('Stopped at side feed.');

    // Move pointer over a DIFFERENT belt (entity 10): previews it whole, then returns to piece 1 Lane 2 on leave
    await act(async () => {
        fireEvent.pointerMove(surface, { clientX: -5.5 * scale + camera.x, clientY: 1.5 * scale + camera.y, buttons: 0 });
    });
    await waitFor(() => expect(document.querySelector('[data-belt-lane-trace]')).toBeNull(), SLOW);
    await act(async () => {
        fireEvent.pointerLeave(surface.closest('[data-layout-picture]')!);
    });
    await waitFor(() => {
        expect(document.querySelector('[data-belt-lane-trace="2"]')).not.toBeNull();
        expect(document.querySelector('[data-belt-side-feed-stop]')).not.toBeNull();
    }, SLOW);

    // Plain belt without a side feed (entity 10) has no stop notice
    await act(async () => { now().select([10]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    await click(inSettings().getByRole('tab', { name: 'Lanes' }));
    await click(within(inSettings().getByRole('group', { name: 'Follow belt lane' })).getByRole('button', { name: 'Lane 1' }));
    await waitFor(() => expect(document.querySelector('[data-belt-lane-trace="1"]')).not.toBeNull(), SLOW);
    expect(document.querySelector('[data-belt-side-feed-stop]')).toBeNull();
    expect(inSettings().getByRole('status').textContent).not.toContain('Stopped at side feed.');
});

it('stops single-lane tracing at a side feed into an underground exit', async () => {
    const build = makeBuild(
        [
            at('turbo-transport-belt', 0.5, 4.5, { direction: 4 }),
            at('turbo-transport-belt', 1.5, 4.5, { direction: 4 }),
            at('turbo-underground-belt', 2.5, 1.5, { direction: 8, type: 'input' }),
            at('turbo-underground-belt', 2.5, 4.5, { direction: 8, type: 'output' }),
            at('turbo-transport-belt', 2.5, 5.5, { direction: 8 }),
            at('assembling-machine-2', 0.5, 1.5),
            at('bulk-inserter', 0.5, 3.5, { direction: 0 }),
        ],
        setValues([6], { recipe: 'iron-gear-wheel' }),
    );
    const ug_build: LayoutBuild = {
        ...build,
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    };

    const now = await openBuild(ug_build);
    await act(async () => { now().select([1]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    await click(inSettings().getByRole('tab', { name: 'Lanes' }));
    await click(within(inSettings().getByRole('group', { name: 'Follow belt lane' })).getByRole('button', { name: 'Lane 2' }));
    await waitFor(() => {
        expect(document.querySelector('[data-belt-lane-trace="2"]')).not.toBeNull();
        expect(document.querySelector('[data-belt-side-feed-stop]')).not.toBeNull();
        expect(inSettings().getByRole('status').textContent).toBe('Lane 2: 1 inserter · 1 machine · Stopped at side feed.');
    }, SLOW);

    await act(async () => { now().select([4]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    await click(within(inSettings().getByRole('group', { name: 'Follow belt lane' })).getByRole('button', { name: 'Lane 2' }));
    await waitFor(() => {
        expect(document.querySelector('[data-belt-side-feed-stop]')).not.toBeNull();
        expect(inSettings().getByRole('status').textContent).toBe('Lane 2: 0 inserters · 0 machines · Stopped at side feed.');
    }, SLOW);
});

it('stops single-lane tracing at a side feed into an underground entrance', async () => {
    const build = makeBuild(
        [
            at('turbo-transport-belt', 0.5, 1.5, { direction: 4 }),
            at('turbo-transport-belt', 1.5, 1.5, { direction: 4 }),
            at('turbo-underground-belt', 2.5, 1.5, { direction: 8, type: 'input' }),
            at('turbo-underground-belt', 2.5, 4.5, { direction: 8, type: 'output' }),
            at('turbo-transport-belt', 2.5, 5.5, { direction: 8 }),
            at('assembling-machine-2', 0.5, -1.5),
            at('bulk-inserter', 0.5, 0.5, { direction: 0 }),
        ],
        setValues([6], { recipe: 'iron-gear-wheel' }),
    );
    const ug_build: LayoutBuild = {
        ...build,
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    };

    const now = await openBuild(ug_build);
    await act(async () => { now().select([1]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    await click(inSettings().getByRole('tab', { name: 'Lanes' }));
    await click(within(inSettings().getByRole('group', { name: 'Follow belt lane' })).getByRole('button', { name: 'Lane 2' }));
    await waitFor(() => {
        expect(document.querySelector('[data-belt-lane-trace="2"]')).not.toBeNull();
        expect(document.querySelector('[data-belt-side-feed-stop]')).not.toBeNull();
        expect(inSettings().getByRole('status').textContent).toBe('Lane 2: 1 inserter · 1 machine · Stopped at side feed.');
    }, SLOW);

    await act(async () => { now().select([3]); });
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    await click(within(inSettings().getByRole('group', { name: 'Follow belt lane' })).getByRole('button', { name: 'Lane 2' }));
    await waitFor(() => {
        expect(document.querySelector('[data-belt-side-feed-stop]')).not.toBeNull();
        expect(inSettings().getByRole('status').textContent).toBe('Lane 2: 0 inserters · 0 machines · Stopped at side feed.');
    }, SLOW);
});
