// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, moveEntities, placeEntities, setBeltAdditions, setValues, type LayoutEdit, type NewEntity } from 'clock-generator/light';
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
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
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

const gearBuild = (entities: NewEntity[], ...edits: LayoutEdit[]): LayoutBuild =>
    ({ ...makeBuild(entities, ...edits), setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 } });
/** A machine that takes from belt 1 and drops on belt 5, which runs south: the drop from the west lands on its lane 1 */
const turnedBuild = () => gearBuild([
    at('turbo-transport-belt', -3.5, 0.5, { direction: 4 }),
    at('fast-inserter', -2.5, 0.5, { direction: 12 }),
    at('assembling-machine-2', -0.5, 0.5),
    at('fast-inserter', 1.5, 0.5, { direction: 12 }),
    at('turbo-transport-belt', 2.5, 0.5, { direction: 8 }),
], setValues([3], { recipe: 'iron-gear-wheel' }), setBeltAdditions(1, { lane_2: { item: null } }));

async function uploadBuild(build: LayoutBuild) {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const { format, ...rest } = build;
    const file = new File([JSON.stringify({ format, name: 'Test build', ...rest })], 'build.json', { type: 'application/json' });
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
}

async function openBuild(build: LayoutBuild): Promise<() => Editor> {
    let seen: Editor | null = null;
    function Probe() { seen = useEditor(); return null; }
    (EDITOR_PARTS as EditorPart[]).push({ key: 'probe', overlays: [{ key: 'probe', content: Probe }] } as EditorPart);
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    await uploadBuild(build);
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

const followGroup = () => within(inSettings().getByRole('group', { name: 'Follow belt lane' }));
const summary = () => inSettings().queryByRole('status')?.textContent ?? null;
/** The lane that the picture shows; null for a whole belt, and where there is no route */
const tracedLane = () => document.querySelector('[data-belt-lane-trace]')?.getAttribute('data-belt-lane-trace') ?? null;
async function selectBelt(now: () => Editor, entity_number: number) {
    await act(async () => { now().select([entity_number]); });
    await click(inSettings().getByRole('tab', { name: 'Lanes' }));
}
/** Follows a lane by its button, and gives what the settings say of it */
async function follow(lane: 1 | 2): Promise<string | null> {
    await click(followGroup().getByRole('button', { name: `Lane ${lane}` }));
    expect(tracedLane()).toBe(String(lane));
    return summary();
}
/** The picture's surface, and the pointer's place over a point of the build */
function overPicture(now: () => Editor) {
    const surface = document.querySelector<HTMLElement>('[data-route-surface]')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) });
    const { x: left, y: top, zoom } = now().picture()!.camera();
    return { surface, pointAt: (x: number, y: number) => ({ clientX: x * zoom * LAYOUT_TILE_PX + left, clientY: y * zoom * LAYOUT_TILE_PX + top }) };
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
    const now = await openBuild(turnedBuild());
    await click(screen.getByRole('button', { name: 'Layers' }));
    const motion = within(screen.getByRole('dialog', { name: 'Layers' })).getByRole('checkbox', { name: 'Moving arrows' }) as HTMLInputElement;
    expect(motion.checked).toBe(true);
    await click(motion);
    await waitFor(() => expect(now().layers_on.has('moving-arrows')).toBe(false), SLOW);

    const reloaded = await reloadPage();
    expect(reloaded().layers_on.has('moving-arrows')).toBe(false);
    await click(screen.getByRole('button', { name: 'Layers' }));
    await click(within(screen.getByRole('dialog', { name: 'Layers' })).getByRole('button', { name: 'Reset layers' }));
    await waitFor(() => expect(reloaded().layers_on.has('moving-arrows')).toBe(true), SLOW);
});

it('follows a lane by the keyboard: a known drop is on its lane alone, and the words stay on every tab', async () => {
    const user = userEvent.setup();
    const now = await openBuild(turnedBuild());
    await selectBelt(now, 5);
    await focus(followGroup().getByRole('button', { name: 'Lane 1' }));
    await user.keyboard('{Enter}');
    expect(tracedLane()).toBe('1');
    expect(summary()).toBe('Lane 1: 1 inserter · 1 machine');

    await click(inSettings().getByRole('tab', { name: 'General' }));
    expect(summary()).toBe('Lane 1: 1 inserter · 1 machine');

    await click(inSettings().getByRole('tab', { name: 'Lanes' }));
    await focus(followGroup().getByRole('button', { name: 'Lane 2' }));
    await user.keyboard(' ');
    expect(tracedLane()).toBe('2');
    expect(summary()).toBe('Lane 2: 0 inserters · 0 machines');

    await click(followGroup().getByRole('button', { name: 'Whole belt' }));
    expect(tracedLane()).toBeNull();
    expect(summary()).toBeNull();
});

it('follows a clicked lane at once, until Escape, another belt or another build', async () => {
    const now = await openBuild(turnedBuild());
    const { surface, pointAt } = overPicture(now);
    // belt 5 runs south, so its lane 1 is on the east
    const on_lane = { ...pointAt(2.72, 0.5), button: 0, pointerId: 1 };
    const clickLane = () => act(async () => {
        fireEvent.pointerMove(surface, { ...on_lane, buttons: 0 });
        fireEvent.pointerDown(surface, { ...on_lane, buttons: 1 });
        fireEvent.pointerUp(surface, { ...on_lane, buttons: 0 });
    });
    await clickLane();
    expect(now().selected?.entity_number).toBe(5);
    expect(inSettings().getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');
    expect(tracedLane()).toBe('1');
    expect(summary()).toBe('Lane 1: 1 inserter · 1 machine');

    await act(async () => { fireEvent.pointerLeave(surface.closest('[data-layout-picture]')!); });
    const diagram = document.querySelector<HTMLElement>('[data-route-diagram]')!;
    await focus(diagram);
    await act(async () => { fireEvent.keyDown(diagram, { key: 'Escape' }); });
    expect(now().selection.size).toBe(0);
    expect(document.querySelector('[data-belt-route]')).toBeNull();
    await act(async () => { now().select([5]); });
    expect(tracedLane()).toBeNull();

    await clickLane();
    expect(tracedLane()).toBe('1');
    await act(async () => { fireEvent.pointerLeave(surface.closest('[data-layout-picture]')!); });
    await act(async () => { now().select([1]); });
    expect(tracedLane()).toBeNull();
    await act(async () => { now().select([5]); });
    expect(tracedLane()).toBeNull();

    await selectBelt(now, 5);
    await follow(1);
    const before = now().build;
    await uploadBuild(gearBuild([1, 2, 3, 4, 5].map(x => at('turbo-transport-belt', x + 0.5, 0.5, { direction: 4 }))));
    await waitFor(() => { expect(now().build).not.toBe(before); expect(now().entities).toHaveLength(5); expect(now().facts.read_state).toBe('current'); }, SLOW);
    expect(tracedLane()).toBeNull();
    await act(async () => { now().select([5]); });
    expect(document.querySelector('[data-belt-route]')).not.toBeNull();
    expect(tracedLane()).toBeNull();
});

/** One finger, or the mouse: its steps over points of the build, each moved on by pixels */
type Step = ['down' | 'move' | 'up', number, [x: number, y: number], by?: [x: number, y: number]];
// belt 5 runs south, so its lane 1 is on the east; machine 3 is selected before
const ON_LANE: [number, number] = [2.72, 0.5], ON_LINE: [number, number] = [2.5, 0.5], ASIDE: [number, number] = [4.5, 0.5];
it.each<{ name: string; type: 'touch' | 'mouse' | 'pen'; steps: Step[]; keys?: object; selected: number[]; lane: string | null; moves?: 'zoom' | 'x' }>([
    { name: 'a pinch whose second finger is lifted first', type: 'touch', selected: [3], lane: null, moves: 'zoom',
        steps: [['down', 1, ASIDE], ['down', 2, ON_LANE], ['move', 1, ASIDE, [100, 0]], ['up', 2, ON_LANE], ['up', 1, ASIDE, [100, 0]]] },
    { name: 'a pan out and back', type: 'touch', selected: [3], lane: null, steps: [['down', 1, ON_LANE], ['move', 1, ON_LANE, [60, 0]], ['move', 1, ON_LANE], ['up', 1, ON_LANE]] },
    { name: 'a pan out and back with the mouse', type: 'mouse', selected: [3], lane: null, steps: [['down', 1, ON_LANE], ['move', 1, ON_LANE, [0, 60]], ['move', 1, ON_LANE], ['up', 1, ON_LANE]] },
    { name: 'a tap that moves 5 pixels', type: 'touch', selected: [5], lane: '1', steps: [['down', 1, ON_LANE], ['move', 1, ON_LANE, [0, 5]], ['up', 1, ON_LANE, [0, 5]]] },
    { name: 'the mouse moved 5 pixels, which is a pan', type: 'mouse', selected: [3], lane: null, moves: 'x', steps: [['down', 1, ON_LANE], ['move', 1, ON_LANE, [5, 0]], ['up', 1, ON_LANE, [5, 0]]] },
    { name: 'a click with the pen', type: 'pen', selected: [5], lane: '1', steps: [['down', 1, ON_LANE], ['up', 1, ON_LANE]] },
    { name: 'a click with Shift', type: 'mouse', keys: { shiftKey: true }, selected: [3, 5], lane: null, steps: [['down', 1, ON_LANE], ['up', 1, ON_LANE]] },
    { name: 'a click with Ctrl', type: 'mouse', keys: { ctrlKey: true }, selected: [3, 5], lane: null, steps: [['down', 1, ON_LANE], ['up', 1, ON_LANE]] },
    { name: 'a click on the line between the lanes', type: 'mouse', selected: [5], lane: null, steps: [['down', 1, ON_LINE], ['up', 1, ON_LINE]] },
])('follows a lane by the clicks that the picture takes, and no others: $name', async ({ type, steps, keys, selected, lane, moves }) => {
    const now = await openBuild(turnedBuild());
    await act(async () => { now().select([3]); });
    const { surface, pointAt } = overPicture(now);
    const before = now().picture()!.camera();
    const places = steps.map(([, , [x, y], [by_x, by_y] = [0, 0]]) => { const { clientX, clientY } = pointAt(x, y); return { clientX: clientX + by_x, clientY: clientY + by_y }; });
    for (const [index, [phase, finger]] of steps.entries()) {
        const fire = { down: fireEvent.pointerDown, move: fireEvent.pointerMove, up: fireEvent.pointerUp }[phase];
        await act(async () => { fire(surface, { ...places[index], ...keys, pointerId: finger, pointerType: type, button: phase === 'move' ? -1 : 0, buttons: phase === 'up' ? 0 : 1 }); });
    }
    expect([...now().selection].sort()).toEqual(selected);
    expect([now().followed_lane, tracedLane()]).toEqual([lane === null ? null : Number(lane), lane]);
    if (moves !== undefined) expect(now().picture()!.camera()[moves]).not.toBeCloseTo(before[moves]);
});

it('follows the other lane of the same piece by a click, and no lane after a click between them or on a machine', async () => {
    const now = await openBuild(turnedBuild());
    const { surface, pointAt } = overPicture(now);
    const clickAt = (x: number, y: number) => act(async () => {
        const pointer = { ...pointAt(x, y), button: 0, pointerId: 1, pointerType: 'mouse' };
        fireEvent.pointerDown(surface, { ...pointer, buttons: 1 });
        fireEvent.pointerUp(surface, { ...pointer, buttons: 0 });
    });
    const shown = () => [now().selected?.entity_number, tracedLane(), summary()];
    await clickAt(2.72, 0.5);
    expect(shown()).toEqual([5, '1', 'Lane 1: 1 inserter · 1 machine']);
    await clickAt(2.28, 0.5);
    expect(shown()).toEqual([5, '2', 'Lane 2: 0 inserters · 0 machines']);
    // Enter selects the same piece again, and says nothing of a lane
    const diagram = document.querySelector<HTMLElement>('[data-route-diagram]')!;
    await focus(diagram);
    await act(async () => { fireEvent.keyDown(diagram, { key: 'Enter' }); });
    expect(shown()).toEqual([5, '2', 'Lane 2: 0 inserters · 0 machines']);
    await clickAt(2.5, 0.5);
    expect(shown()).toEqual([5, null, null]);
    await clickAt(2.72, 0.5);
    await clickAt(-0.5, 0.5);
    expect(now().selected?.entity_number).toBe(3);
    expect(document.querySelector('[data-belt-route]')).toBeNull();
    await act(async () => { now().select([5]); });
    expect(tracedLane()).toBeNull();
});

it.each([[11.9, null], [12, '1']] as const)('a click on a lane where a tile is %s pixels wide follows lane %s, and always selects the belt', async (tile_px, lane) => {
    const now = await openBuild(turnedBuild());
    await selectBelt(now, 5);
    await follow(2);
    await act(async () => { now().setCamera({ ...now().shown_camera!, zoom: tile_px / LAYOUT_TILE_PX }); });
    const { surface, pointAt } = overPicture(now);
    const pointer = { ...pointAt(2.72, 0.5), button: 0, pointerId: 1, pointerType: 'mouse' };
    await act(async () => {
        fireEvent.pointerDown(surface, { ...pointer, buttons: 1 });
        fireEvent.pointerUp(surface, { ...pointer, buttons: 0 });
    });
    expect([now().selected?.entity_number, tracedLane()]).toEqual([5, lane]);
    expect(document.querySelector('[data-belt-route]')).not.toBeNull();
});

/** Two belts to the east, one under the other; belt 1 is the upper one */
const twoBelts = () => gearBuild([0.5, 1.5].map(y => at('turbo-transport-belt', 0.5, y, { direction: 4 })));
/** What the picture shows, by the belt and the lane, and what the settings say */
const bothSay = (now: () => Editor) => ({
    picture: [document.querySelector('[data-belt-route]')?.getAttribute('data-belt-route') ?? null, tracedLane()],
    settings: [now().selected?.entity_number ?? null, document.getElementById('layout-settings') === null ? null : summary()],
});
const beltRoute = (now: () => Editor, entity_number: number) => `belt:${now().entityOf(entity_number)!.id}`;
it.each([['mouse', 'nothing selected', 3], ['mouse', 'a lane of the lower belt followed', 3], ['touch', 'nothing selected', 6]] as const)('shows the belt that a click took at once, where the %s crosses from one belt to the next with %s', async (input, before, moved) => {
    const now = await openBuild(twoBelts());
    if (before !== 'nothing selected') { await selectBelt(now, 2); await follow(2); }
    const { surface, pointAt } = overPicture(now);
    const edge = pointAt(0.5, 1), pointer = { pointerId: 1, pointerType: input };
    const from = { ...pointer, ...edge, clientY: edge.clientY - 1 }, to = { ...pointer, ...edge, clientY: edge.clientY - 1 + moved };
    await act(async () => { if (input === 'mouse') fireEvent.pointerMove(surface, { ...from, buttons: 0 }); });
    await act(async () => { fireEvent.pointerDown(surface, { ...from, button: 0, buttons: 1 }); });
    await act(async () => { fireEvent.pointerMove(surface, { ...to, button: -1, buttons: 1 }); });
    await act(async () => { fireEvent.pointerUp(surface, { ...to, button: 0, buttons: 0 }); });
    expect(bothSay(now)).toEqual({ picture: [beltRoute(now, 2), '1'], settings: [2, 'Lane 1: 0 inserters · 0 machines'] });
});

it.each([['another belt', 'over'], ['nothing', 'ground'], ['a place outside the picture', 'outside']] as const)('looks at what the pointer is on after a pan that ends over %s', async (_name, end) => {
    const now = await openBuild(twoBelts());
    await selectBelt(now, 2);
    await follow(2);
    const { surface, pointAt } = overPicture(now);
    const pointer = { pointerId: 1, pointerType: 'mouse' }, from = { ...pointer, ...pointAt(0.5, 0.5) };
    await act(async () => { fireEvent.pointerMove(surface, { ...from, buttons: 0 }); });
    await act(async () => { fireEvent.pointerDown(surface, { ...from, button: 0, buttons: 1 }); });
    const far = { ...from, clientX: from.clientX + 50 };
    await act(async () => { fireEvent.pointerMove(surface, { ...far, button: -1, buttons: 1 }); });
    // the picture follows the pointer, so what it ends on is moved there
    if (end !== 'over') await act(async () => { now().setCamera({ ...now().shown_camera!, x: -5000 }); });
    if (end === 'outside') { await act(async () => { now().setCamera({ ...now().shown_camera!, x: from.clientX }); }); pointerHits(document.body); }
    expect(tracedLane()).toBeNull();
    await act(async () => { fireEvent.pointerUp(surface, { ...far, button: 0, buttons: 0 }); });
    const settings = [2, 'Lane 2: 0 inserters · 0 machines'];
    expect(bothSay(now)).toEqual({ picture: end === 'over' ? [beltRoute(now, 1), null] : [beltRoute(now, 2), '2'], settings });
});

it('ends the look at another belt when that goes from under a pointer that rests', async () => {
    const now = await openBuild(twoBelts());
    await selectBelt(now, 2);
    await follow(2);
    const { surface, pointAt } = overPicture(now);
    const look = () => act(async () => { fireEvent.pointerMove(surface, { ...pointAt(0.5, 0.5), buttons: 0 }); });
    const own = [beltRoute(now, 2), '2'];
    await look();
    expect(bothSay(now).picture).toEqual([beltRoute(now, 1), null]);
    const camera = now().shown_camera!;
    await act(async () => { now().setCamera({ ...camera, x: camera.x - 5000 }); });
    expect(bothSay(now).picture).toEqual(own);
    await act(async () => { now().setCamera(camera); });
    await look();
    await act(async () => { now().edit(moveEntities([1], { by: { x: 10, y: 0 } })); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(bothSay(now).picture[1]).toBe('2');
    await act(async () => { now().undo(); });
    await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
    expect(bothSay(now)).toEqual({ picture: own, settings: [2, 'Lane 2: 0 inserters · 0 machines'] });
});

it('names who uses a lane while a question is open, stops at a side feed, and stays with the chosen stretch', async () => {
    const now = await openBuild(gearBuild([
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
    ], setValues([6], { recipe: 'iron-gear-wheel' }), setValues([8], { recipe: 'automation-science-pack' })));
    expect(now().open_questions.length).toBeGreaterThan(0);

    await selectBelt(now, 5);
    // a belt joins this one from the side, and its own lanes run on
    expect(await follow(1)).toBe('Lane 1: 0 inserters · 0 machines');
    expect(document.querySelector('[data-belt-side-feed-stop]')).toBeNull();
    expect(await follow(2)).toBe('Lane 2: 1 inserter · 1 machine');
    await selectBelt(now, 1);
    expect(await follow(1)).toBe('Lane 1: 0 inserters · 0 machines · Stopped at side feed.');
    const feeder = 'Lane 2: 1 inserter · 1 machine · Stopped at side feed.';
    expect(await follow(2)).toBe(feeder);
    expect(document.querySelector('[data-belt-side-feed-stop]')).not.toBeNull();

    // the pointer on the belt that this one feeds, which is the same belt by its number
    const { surface, pointAt } = overPicture(now);
    await act(async () => { fireEvent.pointerMove(surface, { ...pointAt(2.5, 1.5), buttons: 0 }); });
    expect(tracedLane()).toBe('2');
    expect(summary()).toBe(feeder);

    // another belt is shown whole while the pointer is on it
    await act(async () => { fireEvent.pointerMove(surface, { ...pointAt(-5.5, 1.5), buttons: 0 }); });
    expect(tracedLane()).toBeNull();
    await act(async () => { fireEvent.pointerLeave(surface.closest('[data-layout-picture]')!); });
    expect(tracedLane()).toBe('2');

    await selectBelt(now, 10);
    expect(await follow(1)).toBe('Lane 1: 0 inserters · 0 machines');
});

it('judges a pickup by its own tile, not by what a later drop brings', async () => {
    const now = await openBuild(gearBuild([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }),
        at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }),
        at('assembling-machine-2', 2.5, -2.5),
        at('bulk-inserter', 2.5, -0.5, { direction: 0 }),
        at('assembling-machine-2', 0.5, 3.5),
        at('bulk-inserter', 0.5, 1.5, { direction: 0 }),
    ], setValues([4], { recipe: 'iron-gear-wheel' }), setValues([6], { recipe: 'automation-science-pack' })));
    await selectBelt(now, 1);
    expect(await follow(2)).toBe('Lane 2: 1 inserter · 1 machine');
    expect(await follow(1)).toBe('Lane 1: 0 inserters · 0 machines');
});

it.each([['exit', 4.5, 4], ['entrance', 1.5, 3]] as const)('stops a lane at a side feed into an underground %s', async (_end, feed_y, receiver) => {
    const now = await openBuild(gearBuild([
        at('turbo-transport-belt', 0.5, feed_y, { direction: 4 }),
        at('turbo-transport-belt', 1.5, feed_y, { direction: 4 }),
        at('turbo-underground-belt', 2.5, 1.5, { direction: 8, type: 'input' }),
        at('turbo-underground-belt', 2.5, 4.5, { direction: 8, type: 'output' }),
        at('turbo-transport-belt', 2.5, 5.5, { direction: 8 }),
        at('assembling-machine-2', 0.5, feed_y - 3),
        at('bulk-inserter', 0.5, feed_y - 1, { direction: 0 }),
    ], setValues([6], { recipe: 'iron-gear-wheel' })));
    await selectBelt(now, 1);
    expect(await follow(2)).toBe('Lane 2: 1 inserter · 1 machine · Stopped at side feed.');
    await selectBelt(now, receiver);
    expect(await follow(2)).toBe('Lane 2: 0 inserters · 0 machines');
});
