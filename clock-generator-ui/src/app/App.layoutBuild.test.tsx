// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { copyEntities, itemRef, moveEntities, placeEntities, removeEntities, researchTemplateOf, setBeltAdditions, setEntityAdditions, setValues, turnEntities, withConfigFormat } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { EDITOR_PARTS, useEditor, type Editor, type EditorEntity, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout, recordIn } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { planAdmission } from '@/test/planAdmission';
import { encodeShareLink } from '@/test/shareLink';
import { startWorker } from '@/test/simulationWorker';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { DEFAULT_LOOK } from '@/utils/layoutLook';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { page_local } from '@/hooks/browserStorage';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { openProfileStore, PROFILES_KEY, STARTING_TEMPLATE_ID } from '@/utils/researchProfiles';
import { buildKey, CHANGED_ELSEWHERE_MESSAGE, CHANGED_ELSEWHERE_UNSAVED_MESSAGE, DELETED_ELSEWHERE_MESSAGE, LEGACY_BUILD_KEY, LIBRARY_KEY, LOAD_OTHER_TAB_LABEL, NEW_BUILD_NOT_SAVED_MESSAGE, PREVIOUS_STAYS_MESSAGE, SAVED_AGAIN_MESSAGE, STORAGE_FULL_MESSAGE, TAB_BUILD_KEY, UNSAVED_BUILD_STAYS_MESSAGE } from '@/utils/buildLibrary';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

// The whole page mounts on the real worker, which reads each build; only the clocks of a run are made up.
vi.setConfig({ testTimeout: 30_000 });
const { build: cableBuild, edit_data, inputs, factorio_data } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
/** What each read of the build waits for before the worker answers it */
let beforeRead: () => Promise<void>;
/** What the page gives its editor, which these edits go through */
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { layout: Form['layout']; renameBuild: Form['library']['renameBuild'] | null; updateSetpoint: Form['updateSetpoint'] | null } => ({ layout: null, renameBuild: null, updateSetpoint: null }));
vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => {
        const form = original.useConfigForm(...args);
        page.layout = form.layout;
        page.renameBuild = form.library.renameBuild;
        page.updateSetpoint = form.updateSetpoint;
        return form;
    } };
});
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'layout-read') await beforeRead();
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
                    send({ type: 'primary-completed', runId: message.runId, primary: { signature: 'primary', alternatives: [clock()] } });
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

function clock(): ClockAlternativeView {
    const history = { total_duration_ticks: 60, entities: [] };
    return { ...viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index], blueprintString: '0eNoBAAAA', install: { book: false, wiring: [], drills: [], lines: {} },
        transferHistory: history, stateTransitionHistory: history, clockWindows: { 'inserter:1': [{ start: 0, end: 5 }] } } as unknown as ClockAlternativeView;
}

beforeAll(async () => {
    const start = await startWorker([]);
    vi.unstubAllGlobals();
    // one request at a time, so that each is given its own answer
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
    localStorage.clear();
    sessionStorage.clear();
    beforeRead = async () => {};
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    pageWidth(1024);
});

const header = () => within(document.querySelector('header')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
/** Chooses `name` in the menu of the open build */
const openNew = async (name: string) => {
    await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
    await click(menuItem(name));
};
const saved = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!)) ?? '{}') as LayoutBuild;
const generateButton = () => header().getByText('Generate', { selector: 'button' }) as HTMLButtonElement;
const message = () => document.querySelector('[data-message]')?.textContent ?? '';
/** The Undo that a message offers; the bar above the picture has one of its own */
const offeredUndo = () => waitFor(() => within(document.querySelector<HTMLElement>('[data-message]')!).getByText('Undo', { selector: 'button' }), SLOW);
const stale = () => document.querySelector('[data-stale-banner]');
const setSpeed = (crafting_speed: number) => act(async () => { page.layout!.edit(build => setEntityAdditions([1], { crafting_speed })(build, edit_data)); });

async function openPage() {
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
}
async function openFile(text: string) {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [new File([text], 'build.json')] } }); });
}

it('opens a file of a build saved as its entities under its name, takes it back, and writes the same file again', async () => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:saved'; });
    const { format, ...build } = cableBuild();
    const file = { format, name: 'Cable line', ...build };
    await openPage();
    const before = saved();
    await openFile(JSON.stringify(file));
    await waitFor(() => expect(header().getByText('Cable line')).toBeTruthy(), SLOW);
    expect(saved()).toEqual({ format, ...build });

    await click(await offeredUndo());
    await waitFor(() => expect(header().queryByText('Cable line')).toBeNull(), SLOW);
    expect(saved()).toEqual(before);

    await openFile(JSON.stringify(file));
    await waitFor(() => expect(header().getByText('Cable line')).toBeTruthy(), SLOW);
    await click(header().getByLabelText('More options'));
    await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Save build file'));
    const written = await blobs[0].text();
    expect(JSON.parse(written)).toEqual(file);
    expect(Object.keys(JSON.parse(written) as object).slice(0, 2)).toEqual(['format', 'name']);

    // an edit ends the offer to put the build before the file back: the build has its own Undo from here on
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    await openPage();
    await openFile(JSON.stringify(cableBuild(2)));
    await offeredUndo();
    await setSpeed(99);
    expect(message()).not.toContain('Undo');
});

it('refuses a file whose build the engine does not read, and leaves the open build', async () => {
    await openPage();
    const before = saved();
    await openFile(JSON.stringify({ ...cableBuild(), section: { entities: [999] } }));
    await waitFor(() => expect(message()).toContain('Could not open that file: The field section.entities.0 names entity 999, and the build has no entity with this number.'), SLOW);
    expect(saved()).toEqual(before);
});

it('puts the clocks out of date at an edit, before its rows are read, and makes them valid again at Undo', async () => {
    await openPage();
    await openFile(JSON.stringify(cableBuild()));
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await click(generateButton());
    await waitFor(() => expect(document.querySelector('[data-clock-name]')).not.toBeNull(), SLOW);
    expect(stale()).toBeNull();

    let answer!: () => void;
    beforeRead = () => new Promise(resolve => { answer = resolve; });
    await setSpeed(99);
    expect(stale()).not.toBeNull();
    // and Generate waits for the rows, so no clock is made of the ones before the edit
    expect(generateButton().disabled).toBe(true);
    beforeRead = async () => {};
    await act(async () => { answer(); });
    await waitFor(() => expect(page.layout!.read?.kind).toBe('read'), SLOW);
    expect(stale()).not.toBeNull();
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    await act(async () => { page.layout!.undo(); });
    await waitFor(() => expect(stale()).toBeNull(), SLOW);
});

it('shows the clocks on the build that they were made for, also after an edit of it', async () => {
    pageWidth(1920);
    vi.stubGlobal('ResizeObserver', class {
        run: (entries: unknown[]) => void;
        constructor(run: (entries: unknown[]) => void) { this.run = run; }
        observe() { this.run([{ contentRect: { width: 600, height: 600 } }]); }
        disconnect() {}
    });
    await openPage();
    await openFile(JSON.stringify(cableBuild()));
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await click(generateButton());
    await waitFor(() => expect(document.querySelector('[data-build-dock] [data-route-diagram]')).not.toBeNull(), SLOW);
    /** What the keys step to on the picture of the clock */
    const pictured = async () => {
        const diagram = document.querySelector('[data-build-dock] [data-route-diagram]')!, stops = new Set<string>();
        for (const key of ['PageDown', 'PageUp']) for (let step = 0; step < 40; step++) {
            await act(async () => { fireEvent.keyDown(diagram, { key }); });
            stops.add(document.getElementById(diagram.getAttribute('aria-describedby')!.split(' ')[0])!.textContent!);
        }
        return [...stops].sort();
    };
    const before = await pictured();
    expect(before.join()).toContain('Machine 1');

    await act(async () => { page.layout!.edit(build => removeEntities([1])(build, edit_data)); });
    await waitFor(() => expect(page.layout!.read?.kind).toBe('read'), SLOW);
    expect(stale()).not.toBeNull();
    expect(await pictured()).toEqual(before);
});

it('lets Generate ask again for a read that failed, once its message is gone', async () => {
    await openPage();
    await openFile(JSON.stringify(cableBuild()));
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    beforeRead = async () => { throw new Error('The worker stopped.'); };
    await setSpeed(99);
    await waitFor(() => expect(message()).toContain('could not be read after it: The worker stopped.'), SLOW);
    await click(screen.getByText('Read again', { selector: 'button' }));
    await waitFor(() => expect(page.layout!.read?.kind).toBe('failed'), SLOW);
    beforeRead = async () => {};
    await click(generateButton());
    await waitFor(() => expect(page.layout!.read?.kind).toBe('read'), SLOW);
    expect(message()).not.toContain('could not be read');
});

it('takes the name back on Undo, and opens a second layout file beside the first', async () => {
    await openPage();
    await openFile(JSON.stringify({ ...cableBuild(), name: 'Cable one' }));
    await waitFor(() => expect(header().getByText('Cable one')).toBeTruthy(), SLOW);
    const first_id = tabBuild();
    await openFile(JSON.stringify({ ...cableBuild(), name: 'Cable two' }));
    await waitFor(() => expect(header().getByText('Cable two')).toBeTruthy(), SLOW);
    expect(tabBuild()).not.toBe(first_id);
    expect(message()).toContain('Opened as a new build.');
    // Fresh untouched page: opening a named layout file and undoing restores the previous build name
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    await openPage();
    const before_name = header().queryByText('Cable one');
    expect(before_name).toBeNull();
    await openFile(JSON.stringify({ ...cableBuild(), name: 'Cable one' }));
    await waitFor(() => expect(header().getByText('Cable one')).toBeTruthy(), SLOW);
    await click(await offeredUndo());
    await waitFor(() => expect(header().queryByText('Cable one')).toBeNull(), SLOW);
});

it.each([['saved as its entities', () => cableBuild(2)], ['saved as its rows', () => ({ format: 2, setpoint: cableBuild().setpoint, machines: [], inserters: [], belts: [], chests: [] })]])(
    'does not put a file of a build %s over an edit made while the file was read', async (_kind, other) => {
        await openPage();
        await openFile(JSON.stringify(cableBuild()));
        await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
        let finish!: (text: string) => void;
        const file = new File([], 'build.json');
        vi.spyOn(file, 'text').mockReturnValue(new Promise(resolve => { finish = resolve; }));
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
        await setSpeed(12.5);
        await waitFor(() => expect(page.layout!.read?.kind).toBe('read'), SLOW);
        await act(async () => { finish(JSON.stringify(other())); });
        await waitFor(() => expect(message()).toContain('The file was not opened'), SLOW);
        expect(saved()).toMatchObject({ format: '3.0', setpoint: { items_per_second: 4 } });
        expect(recordIn(saved(), 1).overrides).toMatchObject({ crafting_speed: 12.5 });
    });

it('does not put a file over a name given while the file was read', async () => {
    await openPage();
    await openFile(JSON.stringify({ ...cableBuild(), name: 'Cable one' }));
    await waitFor(() => expect(header().getByText('Cable one')).toBeTruthy(), SLOW);
    let answer!: () => void;
    beforeRead = () => new Promise(resolve => { answer = resolve; });
    await openFile(JSON.stringify({ ...cableBuild(2), name: 'Cable file' }));
    await waitFor(() => expect(answer).toBeTypeOf('function'), SLOW);
    act(() => page.renameBuild!('Cable renamed'));
    await act(async () => { answer(); });
    await waitFor(() => expect(message()).toContain('The file was not opened'), SLOW);
    expect(header().getByText('Cable renamed')).toBeTruthy();
    expect(saved()).toEqual(cableBuild());
});

const editor = () => document.querySelector('[data-layout-editor]');
const menuItem = (name: string) => within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText(name);

it('starts a build in the Layout view from the introduction card or Your builds, and Reset keeps the choice', async () => {
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(createDefaultConfig()));
    await openPage();
    expect(editor()).toBeNull();
    await click(screen.getByText('Build by hand', { selector: 'button' }));
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(saved()).toMatchObject({ format: '3.0', entities: [], setpoint: { item: null } });
    expect(message()).toContain('Empty layout opened.');
    await click(await offeredUndo());
    await waitFor(() => expect(editor()).toBeNull(), SLOW);

    await openNew('New build');
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(saved()).toMatchObject({ format: '3.0' });

    await openFile(JSON.stringify(cableBuild()));
    await waitFor(() => expect(page.layout?.build.entities.length).toBeGreaterThan(0), SLOW);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await click(header().getByLabelText('More options'));
    await click(menuItem('Reset build'));
    expect(saved()).toMatchObject({ format: '3.0', entities: [], research: cableBuild().research });
    await click(await offeredUndo());
    await waitFor(() => expect(saved()).toEqual(cableBuild()), SLOW);
});

/** Fills the slots of the Layout view for one test, as the file of a later part does */
const own_parts = EDITOR_PARTS.length;
const withPart = (part: EditorPart) => (EDITOR_PARTS as EditorPart[]).push(part);
afterEach(() => { (EDITOR_PARTS as EditorPart[]).length = own_parts; });
const inEditor = () => within(editor() as HTMLElement);
const button = (name: string | RegExp) => inEditor().getAllByRole('button', { name })[0];
/** Opens the cable build with a part that tells the test what the editor is */
async function openCable(part: EditorPart = {}) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ ...part, bar_controls: [...part.bar_controls ?? [], { key: 'spy', content: Spy }] });
    await openPage();
    await openFile(JSON.stringify(cableBuild()));
    await waitFor(() => expect(page.layout?.build.entities.length).toBeGreaterThan(0), SLOW);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    return () => now;
}

/** Presses the main button at the first tile, and lets it go at the last */
async function clickPicture(now: Editor, ...tiles: [x: number, y: number][]) {
    const surface = document.querySelector('[data-route-surface]')!;
    const { x: left, y: top, zoom } = now.picture()!.camera();
    const at = ([x, y]: [number, number]) => ({ clientX: left + x * zoom * LAYOUT_TILE_PX, clientY: top + y * zoom * LAYOUT_TILE_PX, button: 0, pointerId: 1 });
    await act(async () => {
        fireEvent.pointerDown(surface, at(tiles[0]));
        for (const tile of tiles.slice(1)) fireEvent.pointerMove(surface, at(tile));
        fireEvent.pointerUp(surface, at(tiles.at(-1)!));
    });
}

it('goes from an empty grid to a clock: the machine and its chests by the pointer, a recipe, a rate', async () => {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ bar_controls: [{ key: 'spy', content: Spy }] });
    await openPage();
    await click(screen.getByText('Build by hand', { selector: 'button' }));
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    const place = async (group: string, name: string, x: number, y: number) => {
        await waitFor(async () => {
            if (inEditor().queryAllByRole('button', { name: group }).length === 0) await click(button('Add entity'));
            if (inEditor().queryAllByRole('button', { name }).length === 0) await click(button(group));
            await click(button(name));
            expect(now.tool).not.toBeNull();
        }, SLOW);
        await clickPicture(now, [x, y]);
    };
    await place('Machines', 'Assembling machine 3', 0.5, 0.5);
    // what was placed is selected, so its settings are open
    expect(inEditor().getByText('Machine 1', { selector: 'h2, h2 *' })).toBeTruthy();
    await place('Inserters', 'Stack inserter', 0.5, -1.5);
    await place('Chests', 'Requester chest', 0.5, -2.5);
    await place('Inserters', 'Stack inserter', 0.5, 2.5);
    await place('Chests', 'Steel chest', 0.5, 3.5);
    expect(now.entities.map(({ placed }) => [placed.name, placed.position.x, placed.position.y])).toEqual([
        ['assembling-machine-3', 0.5, 0.5], ['stack-inserter', 0.5, -1.5], ['requester-chest', 0.5, -2.5], ['stack-inserter', 0.5, 2.5], ['steel-chest', 0.5, 3.5]]);
    expect(generateButton().disabled && document.querySelector('[data-clock-name]') === null).toBe(true);
    await act(async () => {
        now.edit(setValues([1], { recipe: 'iron-gear-wheel' }));
        now.edit(setValues([3], { request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 100 }] }] } }));
        now.select([]);
    });
    await waitFor(() => expect(page.layout!.read?.kind).toBe('read'), SLOW);
    page.updateSetpoint!('item', itemRef('iron-gear-wheel'));
    const rate = await waitFor(() => inEditor().getByLabelText(/Items per Second/), SLOW);
    await act(async () => { fireEvent.change(rate, { target: { value: '3/2' } }); });
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await click(generateButton());
    await waitFor(() => expect(document.querySelector('[data-clock-name]')).not.toBeNull(), SLOW);
    expect(saved()).toMatchObject({ setpoint: { item: { name: 'iron-gear-wheel' }, items_per_second: { numerator: 3, denominator: 2 } } });
});

it.each([['one entity', 1], ['all of them in a box', 0]])('turns, moves, copies and removes %s, each as one step of Undo', async (_what, count) => {
    const now = await openCable();
    const all = now().entities;
    const [{ entity_number: first, placed: { position } }] = all;
    const numbers = count === 1 ? [first] : all.map(({ entity_number }) => entity_number);
    const bounds = now().scene.bounds!;
    const placesOf = (keys: Iterable<number>) => [...keys].map(number => now().entityOf(number)!.placed).map(({ position: { x, y } }) => [x, y]);
    const before = saved();
    const start = placesOf(numbers);
    /** The step changed the build, and one Undo takes all of it back */
    const undone = async () => {
        await waitFor(() => expect(page.layout!.read).not.toBeNull(), SLOW);
        expect(saved()).not.toEqual(before);
        await click(button('Undo'));
        await waitFor(() => expect(saved()).toEqual(before), SLOW);
    };
    const far = [bounds.max_x + 20.5, bounds.max_y + 20.5] as [number, number];

    // with nothing selected, Move first takes what is clicked or boxed
    await click(button('Move'));
    if (count === 1) await clickPicture(now(), [position.x, position.y]);
    else await clickPicture(now(), [bounds.min_x - 1, bounds.min_y - 1], [bounds.max_x + 1, bounds.max_y + 1]);
    expect([...now().selection]).toEqual(numbers);
    expect(saved()).toEqual(before);
    await clickPicture(now(), far);
    const [dx, dy] = placesOf(numbers)[0].map((value, axis) => value - start[0][axis]);
    expect(dx > 10 && dy > 10).toBe(true);
    expect(placesOf(numbers)).toEqual(start.map(([x, y]) => [x + dx, y + dy]));
    expect(now().tool).toBeNull();
    await undone();

    // the selection stays, so Copy takes it at once
    await click(button('Copy'));
    await clickPicture(now(), far);
    expect(now().entities).toHaveLength(all.length + numbers.length);
    expect([...now().selection]).toEqual(now().entities.slice(all.length).map(({ entity_number }) => entity_number));
    await undone();

    await act(async () => { now().select(numbers); });
    await click(button('Turn'));
    await undone();
    await click(button('Remove'));
    expect(now().entities).toHaveLength(all.length - numbers.length);
    await undone();
});

it('refuses a place where something stands, says why, and keeps the entity in hand', async () => {
    const now = await openCable();
    const before = saved();
    const { x, y } = now().entities[0].placed.position;
    await click(button('Add entity'));
    await click(button('Chests'));
    await click(button('Steel chest'));
    await clickPicture(now(), [x, y]);
    expect(message()).toContain('Something else stands there.');
    expect(saved()).toEqual(before);
    expect(now().tool).toBe('place:steel-chest');
});

it('takes its keys only on the page itself, and leaves a field, a menu, a dialog and the keys of the browser alone', async () => {
    const now = await openCable();
    const before = saved();
    const press = (target: Element, key: string, more: object = {}) => act(async () => { fireEvent.keyDown(target, { key, ...more }); });
    await act(async () => { now().select([now().entities[0].entity_number]); });
    const elsewhere = ['input', 'textarea', 'div'].map(tag => {
        const element = document.body.appendChild(document.createElement(tag));
        return element;
    });
    const menu = elsewhere[2];
    for (const role of ['menu', 'dialog']) {
        menu.setAttribute('role', role);
        for (const element of elsewhere) for (const key of ['r', 'm', 'c', 'q', 'Delete', 'Backspace']) await press(element, key);
    }
    for (const key of ['c', 'q']) for (const more of [{ ctrlKey: true }, { metaKey: true }]) await press(document.body, key, more);
    for (const element of elsewhere) element.remove();
    expect(now().tool).toBeNull();
    expect(saved()).toEqual(before);

    // m and c act only while focus is in the picture
    await press(document.body, 'm');
    expect(now().tool).toBeNull();
    await press(document.body, 'c');
    expect(now().tool).toBeNull();
    const picture = document.querySelector<HTMLElement>('[data-route-diagram]')!;
    picture.focus();
    await press(picture, 'm');
    expect(now().tool).toBe('move');
    await press(picture, 'c');
    expect(now().tool).toBe('copy');
    await press(document.body, 'Escape');
    expect(now().tool).toBeNull();
    // the Diagram only looks and selects
    await click(header().getByText('Diagram', { selector: 'button' }));
    await press(document.body, 'Delete');
    await press(document.body, 'q');
    expect(saved()).toEqual(before);
    expect(now().tool).toBeNull();
    await click(header().getByText('Layout', { selector: 'button' }));
    const count = now().entities.length;
    await press(document.body, 'Delete');
    expect(now().entities).toHaveLength(count);
    const layout_picture = document.querySelector<HTMLElement>('[data-route-diagram]')!;
    layout_picture.focus();
    await press(layout_picture, 'Delete');
    expect(now().entities).toHaveLength(count - 1);
});

it('opens the settings in the place of the register, and counts, marks and takes back an override', async () => {
    await openCable();
    expect(inEditor().getByLabelText('What the register lists')).toBeTruthy();
    await click(button(/^Machine 1/));
    expect(inEditor().queryByLabelText('What the register lists')).toBeNull();
    const speed = () => inEditor().getByLabelText('Crafting speed') as HTMLInputElement;
    const calculated = speed().value;
    await act(async () => { fireEvent.change(speed(), { target: { value: '12.5' } }); });
    expect(inEditor().getByText('1 override')).toBeTruthy();
    expect(recordIn(saved(), 1).overrides).toMatchObject({ crafting_speed: 12.5 });
    // half-typed text stays when the read of the edit comes back
    let answer!: () => void;
    beforeRead = () => new Promise(resolve => { answer = resolve; });
    await act(async () => { fireEvent.change(speed(), { target: { value: '13' } }); });
    await act(async () => { fireEvent.change(speed(), { target: { value: '' } }); });
    beforeRead = async () => {};
    await act(async () => { answer(); });
    expect(speed().value).toBe('');
    await act(async () => { fireEvent.change(speed(), { target: { value: '13' } }); });
    await click(inEditor().getByText(/^Reset to/));
    expect(speed().value).toBe(calculated);
    expect(inEditor().queryByText('1 override')).toBeNull();
    await click(button('Back'));
    expect(inEditor().getByLabelText('What the register lists')).toBeTruthy();
});

it('takes the research profile and the Advanced settings for the clock of a layout build, each as a step of its Undo', async () => {
    await openCable();
    const before = saved();
    await act(async () => { fireEvent.mouseDown(inEditor().getByRole('combobox', { name: /Research/ })); });
    await click(screen.getAllByRole('option').find(option => option.getAttribute('aria-selected') !== 'true')!);
    expect(saved()).not.toEqual(before);
    await click(inEditor().getByText('Advanced'));
    await act(async () => { fireEvent.click(inEditor().getByRole('switch', { name: /fewer wakeups/i })); });
    expect(saved()).toMatchObject({ advanced: { search_for_fewer_wake_ups: true } });
    await click(button('Undo'));
    await click(button('Undo'));
    expect(saved()).toEqual(before);
});

it('shows the same selection in Layout, List and Diagram, where nothing can be added', async () => {
    await openCable();
    await click(button(/^Machine 1/));
    for (const view of ['List', 'Diagram', 'Layout']) {
        await click(header().getByText(view, { selector: 'button' }));
        expect(inEditor().getByLabelText('Crafting speed')).toBeTruthy();
        expect(inEditor().queryByText('Add Entity')).toBeNull();
    }
    await click(header().getByText('Diagram', { selector: 'button' }));
    await click(button('Fullscreen'));
    const dialog = document.querySelector<HTMLElement>('[data-fullscreen-diagram]')!;
    await click(within(dialog).getAllByText(/^Inserter 1/)[0]);
    await click(within(dialog).getByLabelText('Exit fullscreen'));
    expect(inEditor().getByLabelText('Settings of Inserter 1')).toBeTruthy();
});

it('takes what a part puts in each slot, without a change to the frame', async () => {
    const RateMark = ({ entity }: { entity: EditorEntity }) => { const { rate_view } = useEditor(); return entity.kind === 'machine' ? <>mark {rate_view}</> : null; };
    const WholeBuild = () => { const { showWhole } = useEditor(); return <button onClick={showWhole}>Show it all</button>; };
    const Rates = () => { const { rate_view, setRateView } = useEditor(); return <button onClick={() => setRateView('target')}>Rates {rate_view}</button>; };
    const seen: string[] = [];
    const now = await openCable({
        tabs: [{ kind: 'machine', key: 'effects', label: 'Effects', order: 5, content: ({ entity }) => <>Effects of {entity.prototype}</> }],
        tables: [{ key: 'speeds', label: 'Speeds', content: () => <table><tbody><tr><td>Table of speeds</td></tr></tbody></table> }],
        register_filters: [{ key: 'fast', label: 'Fast', order: 5, count: ({ entities }) => entities.length, content: () => <>Rows of a part</> }],
        marks: [{ key: 'rate', content: RateMark }],
        tools: [{ key: 'wand', label: 'Wand', start: () => ({ tool: { key: 'wand', start: () => ({}) } }) }],
        layers: [{ key: 'glow', label: 'Glow', hidden_at_first: true, layerOf: ({ pointed }) => { seen.push([...pointed].join()); return null; } }],
        bar_controls: [{ key: 'rates', content: Rates }],
        overlays: [{ key: 'map', content: () => <>Overview map</> }],
        picture_buttons: [{ key: 'whole', content: WholeBuild }],
        keys: [{ key: 'q', run: open => open.takeTool('wand') }],
        editStep: (edit, { build }) => build.setpoint.copies === 1 ? edit : removeEntities([1]),
    });
    await click(inEditor().getByText('Rates max'));
    expect(inEditor().getAllByText(/mark target/).length).toBeGreaterThan(0);
    await click(inEditor().getByText(/^Fast \(/));
    expect(inEditor().getByText('Rows of a part')).toBeTruthy();
    await click(inEditor().getByText('All'));
    expect(inEditor().getByText('Overview map')).toBeTruthy();
    // what a part shows of the entities reaches the picture
    const { look, setLook } = now();
    await act(async () => { setLook({ ...look, machines: { ...look.machines, speed: true } }); });
    expect(now().look.machines).toEqual({ ...look.machines, speed: true });
    await click(inEditor().getByText('Show it all'));

    // a layer is asked once it is on, also with what the pointer is on in the register
    expect(seen).toEqual([]);
    await click(button('Layers'));
    await click(screen.getByLabelText('Glow'));
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Glow'), { key: 'Escape' }); });
    await waitFor(() => expect(inEditor().queryAllByRole('button', { name: /^Machine 1/ })).not.toEqual([]), SLOW);
    await act(async () => { fireEvent.pointerEnter(button(/^Machine 1/)); });
    expect(seen.at(-1)).toBe('1');

    await act(async () => { fireEvent.keyDown(document.body, { key: 'q' }); });
    expect(now().tool).toBe('wand');
    await act(async () => { now().takeTool(null); });
    await click(button(/^Machine 1/));
    await click(inEditor().getByText('Effects', { selector: '[role="tab"]' }));
    expect(inEditor().getByText(/^Effects of assembling-machine/)).toBeTruthy();
    await click(header().getByText('List', { selector: 'button' }));
    await click(inEditor().getByText('Speeds'));
    expect(inEditor().getByText('Table of speeds')).toBeTruthy();
    // the step of the part takes the place of the edit
    await click(header().getByText('Layout', { selector: 'button' }));
    page.updateSetpoint!('copies', 2);
    await waitFor(() => expect(now().build.setpoint.copies).toBe(2), SLOW);
    await act(async () => { now().edit(setValues([1], { quality: 'rare' })); });
    expect(now().entityOf(1)).toBeNull();
});

it('starts the Layout view beside a build with something in it, and closes the card that offered it', async () => {
    await openCable();
    const kept = sessionStorage.getItem(TAB_BUILD_KEY)!;
    const text = localStorage.getItem(buildKey(kept));
    await click(header().getByLabelText('More options'));
    await click(menuItem('Getting started'));
    await click(screen.getByText('Build by hand', { selector: 'button' }));
    await waitFor(() => expect(page.layout!.build.entities).toEqual([]), SLOW);
    expect(sessionStorage.getItem(TAB_BUILD_KEY)).not.toBe(kept);
    expect(localStorage.getItem(buildKey(kept))).toBe(text);
    expect(document.querySelector('#intro-card')).toBeNull();
});

it.each(['Crafting speed', 'Productivity (%)'])('takes the Reset of %s back on its own, also right after typing', async label => {
    await openCable();
    await click(button(/^Machine 1/));
    const field = () => inEditor().getByLabelText(label) as HTMLInputElement;
    const calculated = field().value;
    await act(async () => { field().focus(); fireEvent.change(field(), { target: { value: '12.5' } }); });
    const reset = inEditor().getByText(/^Reset to/);
    await act(async () => { reset.focus(); });
    await click(reset);
    expect(field().value).toBe(calculated);
    await click(button('Undo'));
    expect(field().value).toBe('12.5');
    await click(button('Undo'));
    expect(field().value).toBe(calculated);
    await click(button('Redo'));
    expect(field().value).toBe('12.5');
    await click(button('Redo'));
    expect(field().value).toBe(calculated);
});

it('keeps Copies that are no whole number, with the problem, through every other edit and its Undo', async () => {
    const now = await openCable();
    const copies = () => inEditor().getByLabelText(/^Copies/) as HTMLInputElement;
    await act(async () => { fireEvent.change(copies(), { target: { value: '2' } }); fireEvent.change(copies(), { target: { value: '2.5' } }); });
    const stays = async () => {
        await waitFor(() => expect(page.layout!.read?.kind).toBe('read'), SLOW);
        expect(copies().value).toBe('2.5');
        expect(generateButton().disabled).toBe(true);
    };
    await act(async () => { fireEvent.mouseDown(inEditor().getByRole('combobox', { name: /Research/ })); });
    await click(screen.getAllByRole('option').find(option => option.getAttribute('aria-selected') !== 'true')!);
    await stays();
    await click(inEditor().getByText('Advanced'));
    await act(async () => { fireEvent.click(inEditor().getByRole('switch', { name: /fewer wakeups/i })); });
    await stays();
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 12.5 })); });
    await stays();
    await click(button('Undo'));
    await stays();
    await act(async () => { fireEvent.change(copies(), { target: { value: '1' } }); });
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    expect(saved()).toMatchObject({ setpoint: { copies: 1 } });

    // the List has no field of the setpoint, so its problem leads to the Layout view
    await act(async () => { fireEvent.change(copies(), { target: { value: '1.5' } }); });
    await click(header().getByText('List', { selector: 'button' }));
    await click(header().getByText('1 problem'));
    await click(within(document.querySelector<HTMLElement>('[role="dialog"]')!).getByText(/^Copies must be a whole number/));
    expect(copies().value).toBe('1.5');
    expect(document.activeElement).toBe(copies());
});

it('keeps the place and zoom of the picture in the Layout view apart from those in the List', async () => {
    const now = await openCable();
    const show = (view: string) => click(header().getByText(view, { selector: 'button' }));
    const in_layout = { x: 10, y: 20, zoom: 0.5 }, in_list = { x: -30, y: 5, zoom: 2 };
    await act(async () => { now().setCamera(in_layout); });
    let seen: Editor | undefined;
    const Overlay = () => { seen = useEditor(); return null; };
    withPart({ overlays: [{ key: 'camera', content: Overlay }] });
    await show('List');
    expect(seen!.camera).not.toEqual(in_layout);
    await act(async () => { seen!.setCamera(in_list); });
    await show('Layout');
    expect(seen!.camera).toEqual(in_layout);
    await show('List');
    expect(seen!.camera).toEqual(in_list);
});

it('sends the setpoint, the research and the Advanced settings through the step of a part, and says what it refuses', async () => {
    const stepped: unknown[] = [];
    let refuses = false;
    await openCable({ editStep: edit => (build, data) => {
        const outcome = edit(build, data);
        if (outcome.kind === 'edited') stepped.push(Object.keys(outcome.build).filter(key => JSON.stringify(outcome.build[key as 'setpoint']) !== JSON.stringify(build[key as 'setpoint'])).join());
        return refuses ? { kind: 'refused', code: 'occupied', reason: 'A part refuses this.', entities: [] } : outcome;
    } });
    const copies = () => inEditor().getByLabelText(/^Copies/) as HTMLInputElement;
    await act(async () => { fireEvent.change(copies(), { target: { value: '7' } }); });
    await act(async () => { fireEvent.mouseDown(inEditor().getByRole('combobox', { name: /Research/ })); });
    await click(screen.getAllByRole('option').find(option => option.getAttribute('aria-selected') !== 'true')!);
    await click(inEditor().getByText('Advanced'));
    await act(async () => { fireEvent.click(inEditor().getByRole('switch', { name: /fewer wakeups/i })); });
    expect(stepped).toEqual(['setpoint', 'research', 'advanced']);
    refuses = true;
    const before = saved();
    await act(async () => { fireEvent.change(copies(), { target: { value: '8' } }); });
    expect(saved()).toEqual(before);
    expect(page.layout!.build.setpoint.copies).toBe(7);
    expect(document.body.textContent).toContain('A part refuses this.');
});

const tabBuild = () => sessionStorage.getItem(TAB_BUILD_KEY)!;
const layoutButton = () => screen.getByText('Build by hand', { selector: 'button' }) as HTMLButtonElement;
/** Shows the card also over a build with something in it */
async function getStarted() {
    await click(header().getByLabelText('More options'));
    await click(menuItem('Getting started'));
}
/** A form with no item and no recipe, in which the user typed a rate and Copies */
async function openTouchedForm() {
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(createDefaultConfig()));
    await openPage();
    await act(async () => { page.updateSetpoint!('copies', 4); page.updateSetpoint!('items_per_second', 12); });
    return { id: tabBuild(), text: localStorage.getItem(buildKey(tabBuild()))! };
}

it('keeps a form in which only the setpoint was typed, and starts the Layout view beside it', async () => {
    const before = await openTouchedForm();
    expect(JSON.parse(before.text)).toMatchObject({ setpoint: { copies: 4, items_per_second: 12 } });
    await getStarted();
    await click(layoutButton());
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(tabBuild()).not.toBe(before.id);
    await waitFor(() => expect(localStorage.getItem(buildKey(tabBuild()))).not.toBeNull(), SLOW);
    expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
    expect((JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string }[] }).builds.map(({ id }) => id).sort()).toEqual([before.id, tabBuild()].sort());
});

it('puts the empty layout in the place of a form as it was made, also after the page read it again', async () => {
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(createDefaultConfig()));
    await openPage();
    const id = tabBuild();
    cleanup();
    await openPage();
    await click(layoutButton());
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(tabBuild()).toBe(id);
    expect((JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: unknown[] }).builds).toHaveLength(1);
});

it('opens an empty layout in place with Undo where a newer version of the site wrote the list, leaving storage untouched', async () => {
    const newer_list = JSON.stringify({ version: 99, builds: [] });
    localStorage.setItem(LIBRARY_KEY, newer_list);
    const before = await openTouchedForm();
    // openTouchedForm saves a version-1 index; restore the newer list and remount
    cleanup();
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 99, builds: [{ id: before.id, name: null, item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 }] }));
    const expected_list = localStorage.getItem(LIBRARY_KEY);
    await openPage();
    await getStarted();
    expect(layoutButton().disabled).toBe(false);
    await click(layoutButton());
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(tabBuild()).toBe(before.id);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(expected_list);
    expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
    await click(within(document.querySelector<HTMLElement>('[data-message]')!).getByText('Undo', { selector: 'button' }));
    await waitFor(() => expect(editor()).toBeNull(), SLOW);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(expected_list);
    expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
});

it.each([['the build', (key: string) => key !== LIBRARY_KEY], ['the list of builds', (key: string) => key === LIBRARY_KEY]])(
    'leaves the open build and says so when the storage has no room for %s', async (_what, isFull) => {
        const before = await openTouchedForm();
        await getStarted();
        const keys = Object.keys(localStorage).sort();
        const setItem = localStorage.setItem.bind(localStorage);
        const storage = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
            if (isFull(key)) throw new Error('full');
            setItem(key, value);
        });
        await click(layoutButton());
        await waitFor(() => expect(message()).toContain('This browser could not save a new build, so the open one stays.'), SLOW);
        expect(editor()).toBeNull();
        expect(tabBuild()).toBe(before.id);
        expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
        expect(Object.keys(localStorage).sort()).toEqual(keys);
        storage.mockImplementation(setItem);
    });

it('opens a file of a layout beside a form with something in it', async () => {
    const again = await openTouchedForm();
    await openFile(JSON.stringify({ ...cableBuild(), name: 'Cable line' }));
    await waitFor(() => expect(header().getByText('Cable line')).toBeTruthy(), SLOW);
    expect(tabBuild()).not.toBe(again.id);
    expect(localStorage.getItem(buildKey(again.id))).toBe(again.text);
});

it('opens a share link beside a form in which only the setpoint was typed', async () => {
    await openCable();
    const { read } = page.layout!;
    const config = read?.kind === 'read' && read.status === 'ready' ? read.config : null;
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    const before = await openTouchedForm();
    window.history.replaceState(null, '', await encodeShareLink({ name: 'Shared', config: config! }, ''));
    await act(async () => { window.dispatchEvent(new Event('hashchange')); });
    await click(await waitFor(() => screen.getByText('Open build', { selector: 'button' }), SLOW));
    await waitFor(() => expect(tabBuild()).not.toBe(before.id), SLOW);
    expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
});

it('keeps typed Copies through the first recipe, which sets the item, and through a read that is asked again', async () => {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ bar_controls: [{ key: 'spy', content: Spy }] });
    await openPage();
    await click(layoutButton());
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    const copies = () => inEditor().getByLabelText(/^Copies/) as HTMLInputElement;
    await act(async () => { fireEvent.change(copies(), { target: { value: '2' } }); fireEvent.change(copies(), { target: { value: '2.5' } }); });
    await waitFor(async () => { await act(async () => { now.edit(placeEntities([{ name: 'assembling-machine-3', position: { x: 0.5, y: 0.5 } }])); }); expect(now.entities).toHaveLength(1); }, SLOW);
    await act(async () => { now.select([1]); });
    // as the first recipe does: the item of the setpoint is set in the same step
    await act(async () => {
        now.edit((build, data) => {
            const outcome = setValues([1], { recipe: 'iron-gear-wheel' })(build, data);
            return outcome.kind === 'edited' ? { ...outcome, build: { ...outcome.build, setpoint: { ...outcome.build.setpoint, item: itemRef('iron-gear-wheel') } } } : outcome;
        });
    });
    await waitFor(() => expect(page.layout!.build.setpoint.item?.name).toBe('iron-gear-wheel'), SLOW);
    beforeRead = async () => { throw new Error('The worker stopped.'); };
    await act(async () => { now.edit(setValues([1], { quality: 'rare' })); });
    await waitFor(() => expect(page.layout!.read?.kind).toBe('failed'), SLOW);
    beforeRead = async () => {};
    await act(async () => { page.layout!.readAgain(); });
    await waitFor(() => expect(page.layout!.read?.kind).toBe('read'), SLOW);
    await click(button('Back'));
    expect(copies().value).toBe('2.5');
    expect(page.layout!.build.setpoint).toMatchObject({ copies: 2, item: { name: 'iron-gear-wheel' } });
    expect(generateButton().disabled).toBe(true);
});

it('keeps a half-typed rate while the settings or the List take its place, and an item chosen beside it', async () => {
    const now = await openCable();
    const rate = () => inEditor().getByLabelText(/Items per Second/) as HTMLInputElement;
    await act(async () => { fireEvent.change(rate(), { target: { value: '7/' } }); });
    await act(async () => { page.updateSetpoint!('counts', 'destroyed'); });
    await act(async () => { now().select([1]); });
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 12.5 })); });
    await click(button('Back'));
    expect(rate().value).toBe('7/');
    await click(header().getByText('List', { selector: 'button' }));
    await click(header().getByText('Layout', { selector: 'button' }));
    expect(rate().value).toBe('7/');
    expect(generateButton().disabled).toBe(true);
    expect(page.layout!.build.setpoint).toMatchObject({ items_per_second: 4, counts: 'destroyed' });
    await act(async () => { fireEvent.change(rate(), { target: { value: '7/2' } }); });
    expect(page.layout!.build.setpoint).toMatchObject({ items_per_second: { numerator: 7, denominator: 2 }, counts: 'destroyed' });
});

/** Another tab deletes the open build: its text and its line in the list */
function deleteElsewhere() {
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!, key = buildKey(id), text = localStorage.getItem(key);
    const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string }[] };
    localStorage.removeItem(key);
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({ ...index, builds: index.builds.filter(build => build.id !== id) }));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, oldValue: text, newValue: null })); });
    expect(message()).toContain(DELETED_ELSEWHERE_MESSAGE);
    return { id, key };
}
const listedBuild = (id: string) => (JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string; name: string | null }[] }).builds.find(build => build.id === id);

/** The browser has no room for what is saved under the key `full`, or under each key that it accepts */
function fullStorageFor(full: string | ((key: string) => boolean)) {
    const setItem = localStorage.setItem.bind(localStorage);
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((name, value) => {
        if (typeof full === 'string' ? name === full : full(name)) throw new Error('quota exceeded');
        setItem(name, value);
    });
    onTestFinished(() => { spy.mockRestore(); });
    return spy;
}

/** Another tab brings back the build that it deleted, and then saves each of `texts` */
function restoreElsewhere(key: string, index: string, texts: readonly string[]) {
    for (const [name, value] of [[key, texts[0]], [LIBRARY_KEY, index], ...texts.slice(1).map(text => [key, text])]) {
        localStorage.setItem(name, value);
        act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: name, newValue: value })); });
    }
}

it('takes the message of a build deleted in another tab away when an edit saves the build again', async () => {
    const now = await openCable();
    const { id } = deleteElsewhere();
    act(() => { now().edit(removeEntities([cableBuild().entities[0].entity_number])); });
    await waitFor(() => expect(message()).toContain(SAVED_AGAIN_MESSAGE), SLOW);
    expect(saved().entities).toHaveLength(cableBuild().entities.length - 1);
    expect(listedBuild(id)).toBeDefined();
});

it.each([
    ['an edit', 'its text'], ['an edit', 'the list'], ['a new name', 'its text'], ['a new name', 'the list'],
])('after a deletion in another tab, leaves storage empty when %s cannot save %s, and the next one saves again', async (by, part) => {
    const now = await openCable();
    const { id, key } = deleteElsewhere();
    let speed = 2;
    const change = () => act(async () => {
        if (by === 'an edit') now().edit(setEntityAdditions([1], { crafting_speed: speed++ }));
        else page.renameBuild!('Cable kept');
    });
    const full = fullStorageFor(part === 'the list' ? LIBRARY_KEY : key);
    await change();
    await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
    expect(localStorage.getItem(key)).toBeNull();
    expect(listedBuild(id)).toBeUndefined();
    full.mockRestore();
    await change();
    await waitFor(() => expect(message()).toContain(SAVED_AGAIN_MESSAGE), SLOW);
    expect(localStorage.getItem(key)).not.toBeNull();
    expect(listedBuild(id)).toMatchObject({ name: by === 'an edit' ? null : 'Cable kept' });
});

it('warns and keeps the old name when renaming a listed build cannot write the list', async () => {
    await openCable();
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!;
    const before = listedBuild(id)?.name ?? null;
    const full = fullStorageFor(LIBRARY_KEY);
    await act(async () => { page.renameBuild!('Blocked name'); });
    await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
    expect(listedBuild(id)?.name ?? null).toBe(before);
    expect(header().queryByText('Blocked name')).toBeNull();
    full.mockRestore();
    await act(async () => { page.renameBuild!('Saved name'); });
    expect(listedBuild(id)).toMatchObject({ name: 'Saved name' });
    expect(header().getByText('Saved name')).toBeTruthy();
    expect(message()).not.toContain(STORAGE_FULL_MESSAGE);
});

it.each([
    ['nothing', 'changes'], ['its text', 'changes'], ['the list', 'changes'], ['its text', 'leaves'], ['the list', 'leaves'],
])('where %s could not be saved after a deletion in another tab, which then brings the build back and %s it, a new name keeps its content and a new build opens', async (part, then) => {
    await openCable();
    const own = localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!))!, index = localStorage.getItem(LIBRARY_KEY)!;
    const { id, key } = deleteElsewhere();
    if (part !== 'nothing') {
        const full = fullStorageFor(part === 'the list' ? LIBRARY_KEY : key);
        await act(async () => { page.renameBuild!('Cable kept'); });
        expect(message()).toContain(STORAGE_FULL_MESSAGE);
        full.mockRestore();
    }
    const newer = JSON.stringify({ ...JSON.parse(own), setpoint: { ...JSON.parse(own).setpoint, items_per_second: 7 } });
    const texts = then === 'changes' ? [own, newer] : [own];
    restoreElsewhere(key, index, texts);
    await act(async () => { page.renameBuild!('Cable kept'); });
    expect(localStorage.getItem(key)).toBe(texts.at(-1));
    expect(listedBuild(id)).toMatchObject({ name: 'Cable kept' });
    expect(message()).not.toContain(SAVED_AGAIN_MESSAGE);
    await openNew('New build');
    await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).not.toBe(id), SLOW);
    expect(localStorage.getItem(key)).toBe(texts.at(-1));
});

it.each(['its text', 'the list'])('keeps the build open while an edit whose %s could not be saved is on the page alone, also after another tab brought the build back', async (part) => {
    const now = await openCable();
    const own = localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!))!, index = localStorage.getItem(LIBRARY_KEY)!;
    const { id, key } = deleteElsewhere();
    const full = fullStorageFor(part === 'the list' ? LIBRARY_KEY : key);
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 2 })); });
    await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
    full.mockRestore();
    restoreElsewhere(key, index, [own]);
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE), SLOW);
    expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(id);
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 3 })); });
    await waitFor(() => expect(localStorage.getItem(key)).not.toBe(own), SLOW);
    await openNew('New build');
    await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).not.toBe(id), SLOW);
});

it('holds an edit when another tab saved newer content without warning yet, and overwrites only after warning for that exact text', async () => {
    const now = await openCable();
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!, key = buildKey(id);
    const own = JSON.parse(localStorage.getItem(key)!) as LayoutBuild;
    const v2 = JSON.stringify({ ...own, setpoint: { ...own.setpoint, items_per_second: 7 } });
    const v3 = JSON.stringify({ ...own, setpoint: { ...own.setpoint, items_per_second: 9 } });
    // Tab A writes v2 with no storage event delivered yet
    localStorage.setItem(key, v2);
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 2 })); });
    await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE), SLOW);
    expect(localStorage.getItem(key)).toBe(v2);
    // A no-op re-emit with the same serialized build (such as a field blur) must not overwrite v2
    await act(async () => { page.updateSetpoint!('items_per_second', own.setpoint.items_per_second); });
    expect(localStorage.getItem(key)).toBe(v2);
    // Unsaved edit held back also blocks opening a new build
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(UNSAVED_BUILD_STAYS_MESSAGE), SLOW);
    expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(id);
    // Tab A writes v3 before Tab B's next edit (warning only covered v2)
    localStorage.setItem(key, v3);
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 3 })); });
    expect(localStorage.getItem(key)).toBe(v3);
    await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE), SLOW);
    // Next edit with warning covering v3 saves over it and unblocks New build
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 4 })); });
    await waitFor(() => expect(recordIn(saved(), 1).overrides).toMatchObject({ crafting_speed: 4 }), SLOW);
    await openNew('New build');
    await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).not.toBe(id), SLOW);
});

it('shows storage full instead of conflict when renaming hits quota during a conflict, and holds the next edit until conflict is shown', async () => {
    const now = await openCable();
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!, key = buildKey(id);
    const original = JSON.parse(localStorage.getItem(key)!) as LayoutBuild;
    const v15 = JSON.stringify({ ...original, setpoint: { ...original.setpoint, items_per_second: 15 } });
    // Remote saves 15 -> conflict active; rename hits full list write -> storage full hides conflict
    localStorage.setItem(key, v15);
    const full = fullStorageFor(LIBRARY_KEY);
    await act(async () => { page.renameBuild!('Blocked rename'); });
    await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
    full.mockRestore();
    // An edit while storage full hid the conflict must NOT overwrite 15; it shows the unsaved conflict banner instead
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 2 })); });
    expect(localStorage.getItem(key)).toBe(v15);
    await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE), SLOW);
    expect(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL })).toBeTruthy();
    // Next rename keeps 15 and saves the name
    await act(async () => { page.renameBuild!('Saved rename'); });
    expect(localStorage.getItem(key)).toBe(v15);
    expect(listedBuild(id)).toMatchObject({ name: 'Saved rename' });
});

it('rolls back both the build text and the index when updating a listed build\'s item fails on the list', async () => {
    await openPage();
    await click(layoutButton());
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!, key = buildKey(id);
    const text_before = localStorage.getItem(key)!;
    const index_before = localStorage.getItem(LIBRARY_KEY)!;
    const full = fullStorageFor(LIBRARY_KEY);
    await act(async () => { page.updateSetpoint!('item', itemRef('iron-gear-wheel')); });
    await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
    expect(localStorage.getItem(key)).toBe(text_before);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(index_before);
    full.mockRestore();
    // Next edit sees storage unchanged and saves cleanly without a self-conflict
    await act(async () => { page.updateSetpoint!('copies', 2); });
    await waitFor(() => expect(saved()).toMatchObject({ setpoint: { item: itemRef('iron-gear-wheel'), copies: 2 } }), SLOW);
    expect(listedBuild(id)).toMatchObject({ item: itemRef('iron-gear-wheel') });
    expect(message()).not.toContain(CHANGED_ELSEWHERE_MESSAGE);
    expect(message()).not.toContain(STORAGE_FULL_MESSAGE);
});

it('clears the conflict warning when another tab reverts the build, and ignores stale events behind storage', async () => {
    await openCable();
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!, key = buildKey(id);
    const original = localStorage.getItem(key)!;
    const v2 = JSON.stringify({ ...JSON.parse(original), setpoint: { ...JSON.parse(original).setpoint, items_per_second: 15 } });
    // Change 4 -> 15 -> 4
    localStorage.setItem(key, v2);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: v2 })); });
    await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_MESSAGE), SLOW);
    localStorage.setItem(key, original);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: original })); });
    await waitFor(() => expect(message()).not.toContain(CHANGED_ELSEWHERE_MESSAGE), SLOW);
    // Late stale v2 event arriving while storage already holds original must not raise a conflict
    act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: v2 })); });
    expect(message()).not.toContain(CHANGED_ELSEWHERE_MESSAGE);
});

it('updates an open conflict banner to unsaved when a newer edit is held back, and keeps Load after a refused New build', async () => {
    const now = await openCable();
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!, key = buildKey(id);
    const original = JSON.parse(localStorage.getItem(key)!) as LayoutBuild;
    const v15 = JSON.stringify({ ...original, setpoint: { ...original.setpoint, items_per_second: 15 } });
    const v16 = JSON.stringify({ ...original, setpoint: { ...original.setpoint, items_per_second: 16 } });
    // A saves 15 and event is delivered -> ordinary warning
    localStorage.setItem(key, v15);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: v15 })); });
    await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_MESSAGE), SLOW);
    // A saves 16 with no event yet; B edits without opening New build in between
    localStorage.setItem(key, v16);
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 2 })); });
    expect(localStorage.getItem(key)).toBe(v16);
    await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE), SLOW);
    expect(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL })).toBeTruthy();
    // Refused New build still keeps the Load action
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(UNSAVED_BUILD_STAYS_MESSAGE), SLOW);
    expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(id);
    expect(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL })).toBeTruthy();
    await click(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL }));
    await waitFor(() => expect(page.layout!.build.setpoint.items_per_second).toBe(16), SLOW);
});

it.each([
    ['the list could not be written after a deletion in another tab, which then brings the build back', 'failed'],
    ['another tab had saved newer content, which it then takes back', 'held'],
])('saves an edit together with a new name where %s', async (_when, why) => {
    await openCable();
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!, key = buildKey(id);
    const own = localStorage.getItem(key)!, index = localStorage.getItem(LIBRARY_KEY)!;
    const edit = () => act(async () => { page.updateSetpoint!('item', itemRef('iron-gear-wheel')); });
    if (why === 'failed') {
        deleteElsewhere();
        const full = fullStorageFor(LIBRARY_KEY);
        await edit();
        await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
        full.mockRestore();
    } else {
        localStorage.setItem(key, JSON.stringify({ ...JSON.parse(own), setpoint: { ...JSON.parse(own).setpoint, items_per_second: 15 } }));
        await edit();
        await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE), SLOW);
    }
    restoreElsewhere(key, index, [own]);
    expect(localStorage.getItem(key)).toBe(own);
    // without room for the list the new name leaves storage as it is, and says so
    const full = fullStorageFor(LIBRARY_KEY);
    await act(async () => { page.renameBuild!('Kept name'); });
    await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
    expect(localStorage.getItem(key)).toBe(own);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(index);
    full.mockRestore();
    await act(async () => { page.renameBuild!('Kept name'); });
    expect(saved().setpoint.item).toEqual(itemRef('iron-gear-wheel'));
    expect(listedBuild(id)).toMatchObject({ name: 'Kept name', item: itemRef('iron-gear-wheel') });
    await waitFor(() => expect(message()).not.toContain(STORAGE_FULL_MESSAGE), SLOW);
    await reload();
    expect(header().getByText('Kept name')).toBeTruthy();
    expect(page.layout!.build.setpoint.item).toEqual(itemRef('iron-gear-wheel'));
});

/** Opens the cable build with a blank build beside it in the list, and gives both ids */
async function openCableBesideBlank() {
    const now = await openCable();
    const cable = sessionStorage.getItem(TAB_BUILD_KEY)!;
    await openNew('New build');
    await waitFor(() => expect(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!))).not.toBeNull(), SLOW);
    const blank = sessionStorage.getItem(TAB_BUILD_KEY)!;
    expect(blank).not.toBe(cable);
    await openListed(cable);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    return { now, cable, blank };
}
/** Picks one of the two listed builds in the menu of the open build */
async function openListed(id: string) {
    await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
    const { builds } = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: unknown[] };
    const open = sessionStorage.getItem(TAB_BUILD_KEY)!;
    expect(builds).toHaveLength(2);
    const items = screen.getAllByRole('menuitemradio');
    await click(items.find(item => (item.getAttribute('aria-checked') === 'true') === (id === open))!);
}

it('lets the user open and delete another build to make room while storage is full', async () => {
    const { now, cable, blank } = await openCableBesideBlank();
    const before = localStorage.getItem(buildKey(cable));
    // there is room for an edit only once the other build is gone
    fullStorageFor(name => name === buildKey(cable) && localStorage.getItem(buildKey(blank)) !== null);
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 2 })); });
    await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
    await openListed(blank);
    await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(blank), SLOW);
    await openNew('Delete build');
    await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(cable), SLOW);
    expect(localStorage.getItem(buildKey(blank))).toBeNull();
    expect(listedBuild(blank)).toBeUndefined();
    expect(localStorage.getItem(buildKey(cable))).toBe(before);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 3 })); });
    await waitFor(() => expect(recordIn(saved(), 1).overrides).toMatchObject({ crafting_speed: 3 }), SLOW);
    expect(message()).not.toContain(STORAGE_FULL_MESSAGE);
});

it('opens and lists the build of Duplicate build while storage is full, and keeps the open build on New build', async () => {
    const now = await openCable();
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!, before = localStorage.getItem(buildKey(id));
    fullStorageFor(key => key !== LIBRARY_KEY);
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 2 })); });
    await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE), SLOW);
    expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(id);
    expect(recordIn(page.layout!.build, 1).overrides).toMatchObject({ crafting_speed: 2 });

    await openNew('Duplicate build');
    const added = () => sessionStorage.getItem(TAB_BUILD_KEY)!;
    await waitFor(() => expect(added()).not.toBe(id), SLOW);
    expect(listedBuild(added())).toBeDefined();
    expect(localStorage.getItem(buildKey(added()))).toBeNull();
    expect(localStorage.getItem(buildKey(id))).toBe(before);
    await waitFor(() => expect(message()).toContain(STORAGE_FULL_MESSAGE), SLOW);
    // a copy carries the edit that could not be saved
    expect(recordIn(page.layout!.build, 1).overrides).toMatchObject({ crafting_speed: 2 });
});

it('keeps the build open while a conflict holds back an edit, says why and offers the other version, whatever build is asked for', async () => {
    const { now, cable, blank } = await openCableBesideBlank();
    const own = JSON.parse(localStorage.getItem(buildKey(cable))!) as LayoutBuild;
    localStorage.setItem(buildKey(cable), JSON.stringify({ ...own, setpoint: { ...own.setpoint, items_per_second: 15 } }));
    await act(async () => { now().edit(setEntityAdditions([1], { crafting_speed: 2 })); });
    await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE), SLOW);
    const index = localStorage.getItem(LIBRARY_KEY);
    const steps = [() => openListed(blank), ...['New build', 'Duplicate build'].map(name => () => openNew(name))];
    for (const step of steps) {
        await step();
        await waitFor(() => expect(message()).toContain(UNSAVED_BUILD_STAYS_MESSAGE), SLOW);
        expect(message()).not.toContain(NEW_BUILD_NOT_SAVED_MESSAGE);
        expect(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL })).toBeTruthy();
        expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(cable);
        expect(localStorage.getItem(LIBRARY_KEY)).toBe(index);
    }
    expect(recordIn(page.layout!.build, 1).overrides).toMatchObject({ crafting_speed: 2 });
});

/** Opens the page again, as a reload does, and gives the editor of the build that the tab kept */
async function reload() {
    cleanup();
    await openPage();
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
}
const inLayers = () => within(document.querySelector<HTMLElement>('[role="dialog"][aria-label="Layers"]')!);
const layer = (name: string) => inLayers().getByLabelText(name) as HTMLInputElement;

it('switches each layer of the picture, keeps it after a reload, and puts all of them back but the rates', async () => {
    // A saved look from before lane rates existed (missing `belts.rates`) opens with lane rates off.
    localStorage.setItem('clock-generator-layout-picture', JSON.stringify({
        look: {
            belts: { items: true, direction: true, links: true, numbers: true, colours: false, stacks: false },
            inserters: { drops: true, pickups: false, label: 'none' },
            machines: { rate: true, modules: false, speed: false, productivity: false },
            beacons: 'selected',
        },
        rate_view: 'max',
        layers: {},
    }));
    const now = await openCable();
    expect(now().look.belts.rates).toBe(false);
    await click(button('At target'));
    await click(button('Layers'));
    const switches = ['Belt contents', 'Direction', 'Underground links', 'Belt numbers', 'Route colors', 'Stack sizes', 'Lane rates at target', 'Modules', 'Crafting speed', 'Productivity', 'Items per second', 'Drop arrows', 'Pickup points'];
    const on = () => switches.filter(name => layer(name).checked);
    const at_first = ['Belt contents', 'Direction', 'Underground links', 'Belt numbers', 'Items per second', 'Drop arrows'];
    expect(on()).toEqual(at_first);
    for (const name of [...switches, 'All beacons', 'Hand size']) await click(layer(name));
    const turned = { belts: { items: false, direction: false, links: false, numbers: false, colours: true, stacks: true, rates: true }, inserters: { drops: false, pickups: true, label: 'hand' },
        machines: { rate: false, modules: true, speed: true, productivity: true }, beacons: 'all' };
    expect(now().look).toEqual(turned);

    await reload();
    expect(now().look).toEqual(turned);
    await click(button('Layers'));
    expect(on()).toEqual(switches.filter(name => !at_first.includes(name)));
    expect(layer('All beacons').checked && layer('Hand size').checked).toBe(true);
    await click(inLayers().getByText('Reset layers'));
    expect(on()).toEqual(at_first);
    expect(now().look).toEqual(DEFAULT_LOOK);
    expect(now().rate_view).toBe('target');
});

/** What the picture writes from now on */
function recordTexts() {
    const texts: string[] = [];
    const context = new Proxy({}, { get: (_, name) => (...args: unknown[]) => { if (name === 'fillText') texts.push(String(args[0])); return name === 'measureText' ? { width: 10 } : undefined; }, set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context as never);
    return texts;
}

it('draws the picture anew for a layer and for the rates', async () => {
    const texts = recordTexts();
    await openCable();
    await waitFor(() => expect(texts.some(text => /^≤.*\/s$/.test(text))).toBe(true), SLOW);
    expect(texts.some(text => text.endsWith('×'))).toBe(false);
    await click(button('Layers'));
    await click(layer('Crafting speed'));
    expect(texts.some(text => text.endsWith('×'))).toBe(true);
    expect(texts).not.toContain('4/s');
    await act(async () => { fireEvent.keyDown(layer('Crafting speed'), { key: 'Escape' }); });
    await waitFor(() => expect(inEditor().queryAllByRole('button', { name: 'At target' })).not.toEqual([]), SLOW);
    await click(button('At target'));
    await waitFor(() => expect(texts).toContain('4/s'), SLOW);
});

it('prints the same rate in the picture and the register, at most or at the setpoint, also above what the machine can make', async () => {
    const now = await openCable();
    const inRegister = () => inEditor().getByRole('group', { name: 'Machines' }).querySelector('[data-machine-rate]')!.textContent;
    const inPicture = () => now().scene.boxes.find(({ kind }) => kind === 'machine')!.rate;
    await waitFor(() => expect(inPicture()?.most).toBe(true), SLOW);
    const most = inPicture()!.value;
    expect(inRegister()).toBe(`≤${Number(most.toFixed(2))}/s`);

    await click(button('At target'));
    await waitFor(() => expect(inPicture()).toEqual({ value: 4 }), SLOW);
    expect(inRegister()).toBe('4/s');
    page.updateSetpoint!('items_per_second', 6000);
    await waitFor(() => expect(inRegister()).toBe('6000/s'), SLOW);
    page.updateSetpoint!('items_per_second', Math.ceil(most) * 2);
    await waitFor(() => expect(inPicture()?.value).toBeCloseTo(Math.ceil(most) * 2, 6), SLOW);
    expect(inRegister()).toBe(`${Math.ceil(most) * 2}/s`);
    await click(button('Max'));
    expect(inPicture()).toEqual({ value: most, most: true });
});

const surface = () => document.querySelector('[data-route-surface]')!;
/** Where the middle of an entity is on the page */
const middleOf = (now: Editor, entity_number: number) => {
    const { rect } = now.scene.by_key.get(now.entityOf(entity_number)!.key)!, { x, y, zoom } = now.picture()!.camera(), scale = zoom * LAYOUT_TILE_PX;
    return { clientX: (rect.min_x + rect.max_x) / 2 * scale + x, clientY: (rect.min_y + rect.max_y) / 2 * scale + y, button: 0, pointerId: 1 };
};
const clickAt = (at: object) => act(async () => { fireEvent.pointerDown(surface(), at); fireEvent.pointerUp(surface(), at); });
/** Whether an entity is in the middle of the picture */
const expectCentred = (now: Editor, entity_number: number) => {
    const { clientX, clientY } = middleOf(now, entity_number);
    expect([clientX, clientY]).toEqual([expect.closeTo(now.picture_size.width / 2, 3), expect.closeTo(now.picture_size.height / 2, 3)]);
};

it('leaves the picture where it is for a selection, and moves it for a double click, Focus, Follow, Whole build and the arrow', async () => {
    const now = await openCable();
    const whole = now().picture()!.camera();
    const [machine, inserter] = (['machine', 'inserter'] as const).map(kind => now().entities.find(entity => entity.kind === kind)!.entity_number);
    await clickAt(middleOf(now(), inserter));
    expect(now().selection).toEqual(new Set([inserter]));
    await click(button('Back'));
    await click(button(/^Machine 1/));
    expect(now().selection).toEqual(new Set([machine]));
    expect(now().picture()!.camera()).toEqual(whole);

    await act(async () => { fireEvent.doubleClick(surface()); });
    expectCentred(now(), machine);
    await click(button('Whole build'));
    expect(now().picture()!.camera()).toEqual(whole);
    // the row of the first click has made way for the settings when the second one comes
    await click(button('Back'));
    const row = button(/^Machine 1/), twice = { clientX: 40, clientY: 300 };
    await act(async () => { fireEvent.click(row, { ...twice, detail: 1 }); });
    const back = button('Back');
    await act(async () => { fireEvent.click(back, { ...twice, detail: 2 }); });
    expect(back.isConnected).toBe(true);
    expectCentred(now(), machine);

    // out of sight: the arrow has its name and leads back to it, and the keyboard goes on in the picture
    expect(document.querySelector('[data-edge-arrow]')).toBeNull();
    await act(async () => { now().setCamera({ zoom: 2, x: -9000, y: 0 }); });
    await click(button('Focus Machine 1'));
    expectCentred(now(), machine);
    expect(document.activeElement).toBe(document.querySelector('[data-route-diagram]'));
    expect(document.querySelector('[data-edge-arrow]')).toBeNull();

    await click(button('Follow selection'));
    await act(async () => { now().select([inserter]); });
    expectCentred(now(), inserter);
    await click(button('Whole build'));
    expect(button('Follow selection').getAttribute('aria-pressed')).toBe('false');
    await act(async () => { now().select([machine]); });
    expect(now().picture()!.camera()).toEqual(whole);
    await click(button('Focus selection'));
    expectCentred(now(), machine);
});

it('moves the picture by the overview map with click, drag and arrow keys, and has no map while the whole build is in view', async () => {
    const now = await openCable();
    const map = () => inEditor().queryByRole('group', { name: 'Build overview' });
    expect(map()).toBeNull();
    const machine = now().entities.find(entity => entity.kind === 'machine')!.entity_number;
    await act(async () => { now().select([machine]); });
    await click(button('Focus selection'));
    await act(async () => { now().setCamera({ ...now().camera!, zoom: 4 }); });
    const { bounds } = now().scene, { width, height } = now().picture_size;
    const scale = Math.min(150 / (bounds!.max_x - bounds!.min_x), 100 / (bounds!.max_y - bounds!.min_y));
    /** A point of the build on the map, which has a border of a pixel */
    const onMap = (x: number, y: number) => ({ clientX: 1 + (x - bounds!.min_x) * scale, clientY: 1 + (y - bounds!.min_y) * scale, button: 0, pointerId: 1 });
    const middle = () => { const { x, y, zoom } = now().camera!; return [(width / 2 - x) / zoom / LAYOUT_TILE_PX, (height / 2 - y) / zoom / LAYOUT_TILE_PX]; };
    const near = ([x, y]: readonly number[]) => [expect.closeTo(x, 3), expect.closeTo(y, 3)];
    const corner = [bounds!.min_x, bounds!.min_y] as const;
    await act(async () => { fireEvent.pointerDown(map()!, onMap(bounds!.max_x, bounds!.max_y)); });
    await act(async () => { fireEvent.pointerMove(map()!, onMap(...corner)); });
    expect(middle()).toEqual(near(corner));
    await act(async () => { fireEvent.pointerUp(map()!, onMap(...corner)); });
    await act(async () => { fireEvent.pointerMove(map()!, onMap(bounds!.max_x, bounds!.max_y)); });
    expect(middle()).toEqual(near(corner));
    await act(async () => { fireEvent.keyDown(map()!, { key: 'ArrowRight' }); });
    expect(middle()).toEqual(near([Math.min(bounds!.max_x, corner[0] + 0.3 * width / 4 / LAYOUT_TILE_PX), corner[1]]));
    expect(now().camera!.zoom).toBe(4);
    expect(now().selection).toEqual(new Set([machine]));

    // the place of the keyboard in the picture does not hold the view once the keyboard is on the map or on a button
    const picture = document.querySelector<HTMLElement>('[data-route-diagram]')!;
    await act(async () => { picture.focus(); fireEvent.keyDown(picture, { key: 'PageDown' }); });
    const from = middle();
    await act(async () => { map()!.focus(); });
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown']) await act(async () => { fireEvent.keyDown(map()!, { key }); });
    expect(middle()).toEqual(near([Math.min(bounds!.max_x, from[0] + 0.6 * width / 4 / LAYOUT_TILE_PX), Math.min(bounds!.max_y, from[1] + 0.6 * height / 4 / LAYOUT_TILE_PX)]));
    // nor does it for the first press on the map, which comes before the focus
    await act(async () => { picture.focus(); fireEvent.keyDown(picture, { key: 'PageDown' }); });
    await act(async () => { fireEvent.pointerDown(map()!, onMap(bounds!.max_x, bounds!.max_y)); fireEvent.pointerUp(map()!, onMap(bounds!.max_x, bounds!.max_y)); });
    expect(middle()).toEqual(near([bounds!.max_x, bounds!.max_y]));
    const last = now().entities.at(-1)!.entity_number;
    await act(async () => { picture.focus(); fireEvent.keyDown(picture, { key: 'PageDown' }); });
    await act(async () => { now().select([last]); button('Focus selection').focus(); });
    await click(button('Focus selection'));
    expectCentred(now(), last);
    await click(button('Whole build'));
    expect(map()).toBeNull();
});

it('shows the route of the belt that is pointed at, and keeps that of the selected one', async () => {
    const now = await openCable();
    const route = () => document.querySelector('[data-belt-route]')?.getAttribute('data-belt-route') ?? null;
    const belt = now().entities.find(entity => entity.kind === 'belt' && entity.id !== null)!;
    const at = middleOf(now(), belt.entity_number), away = { clientX: 1, clientY: 1 };
    await act(async () => { fireEvent.pointerMove(surface(), at); });
    expect(route()).toBe(`belt:${belt.id}`);
    await act(async () => { fireEvent.pointerMove(surface(), away); });
    expect(route()).toBeNull();
    await clickAt(at);
    await act(async () => { fireEvent.pointerMove(surface(), away); });
    expect(route()).toBe(`belt:${belt.id}`);
    // it makes way for what is in hand, and comes back
    await act(async () => { now().takeTool('move'); });
    expect(route()).toBeNull();
    await act(async () => { now().takeTool(null); });
    expect(route()).toBe(`belt:${belt.id}`);
    await act(async () => { now().select([]); });
    expect(route()).toBeNull();

    // the row that was pointed at goes away with the click, and must not come before what is selected next
    const row = button(new RegExp(`^${belt.label}`));
    await act(async () => { fireEvent.pointerEnter(row); });
    expect(route()).toBe(`belt:${belt.id}`);
    await click(row);
    expect(row.isConnected).toBe(false);
    await act(async () => { now().select([]); });
    expect(route()).toBeNull();
});

const pressKey = (key: string) => act(async () => { fireEvent.keyDown(document.body, { key }); });
const pointAt = (at: object) => act(async () => { fireEvent.pointerMove(surface(), at); });
const leavePicture = () => act(async () => { document.documentElement.dispatchEvent(new Event('pointerleave')); });
/** A free place, far from the build, on the page */
const freeAt = (now: Editor) => {
    const { x, y, zoom } = now.picture()!.camera(), { max_x, max_y } = now.scene.bounds!, scale = zoom * LAYOUT_TILE_PX;
    return { clientX: (max_x + 20.5) * scale + x, clientY: (max_y + 20.5) * scale + y, button: 0, pointerId: 1 };
};
/** An entity but for its numbers and its place */
const kindred = ({ prototype, quality, stated, placed }: EditorEntity) => ({ prototype, quality, stated, placed: { ...placed, entity_number: 0, number: 0, position: null } });

it('takes a copy of what the pointer is on with Q, with its settings, quality and direction, and places it as one step of Undo', async () => {
    const now = await openCable();
    const machine = now().entities.find(({ kind }) => kind === 'machine')!.entity_number, inserter = now().entities.find(({ kind }) => kind === 'inserter')!.entity_number;
    await act(async () => {
        now().edit(setValues([machine], { quality: 'epic' }));
        now().edit(setEntityAdditions([machine], { crafting_speed: 3 }));
        now().edit(turnEntities([inserter], 1));
        now().edit(setValues([inserter], { quality: 'rare', override_stack_size: 5 }));
    });
    await waitFor(() => expect(page.layout!.read?.kind).toBe('read'), SLOW);
    const before = saved(), count = now().entities.length;
    for (const number of [machine, inserter]) {
        const taken = kindred(now().entityOf(number)!);
        // nothing was clicked, and another entity is selected
        await act(async () => { now().select([number === machine ? inserter : machine]); });
        await pointAt(middleOf(now(), number));
        await pressKey('q');
        expect(now().tool).toBe('copy');
        await pointAt(freeAt(now()));
        await clickAt(freeAt(now()));
        expect(now().entities).toHaveLength(count + 1);
        expect(kindred(now().entities.at(-1)!)).toEqual(taken);
        expect(now().tool).toBeNull();
        await click(button('Undo'));
        await waitFor(() => expect(saved()).toEqual(before), SLOW);
    }
    expect(kindred(now().entityOf(machine)!)).toMatchObject({ quality: 'epic' });
    expect(kindred(now().entityOf(inserter)!)).toMatchObject({ quality: 'rare', placed: { override_stack_size: 5 } });
});

it('takes the selection with Q where the pointer is on nothing, swaps what is in hand over an entity, and else puts it away', async () => {
    const now = await openCable();
    const [first, second] = now().entities.map(({ entity_number }) => entity_number);
    await pressKey('q');
    await pointAt(freeAt(now()));
    await pressKey('q');
    expect(now().tool).toBeNull();
    for (const away of [() => pointAt(freeAt(now())), leavePicture]) {
        await act(async () => { now().select([first]); });
        await pointAt(middleOf(now(), second));
        await away();
        await pressKey('q');
        expect(now().tool).toBe('copy');
        expect([...now().selection]).toEqual([first]);
        await pressKey('q');
        expect(now().tool).toBeNull();
    }
    await act(async () => { now().takeTool('place:steel-chest'); });
    await pointAt(middleOf(now(), second));
    await pressKey('q');
    expect(now().tool).toBe('copy');
    await clickAt(freeAt(now()));
    expect(now().entities.at(-1)!.prototype).toBe(now().entityOf(second)!.prototype);
});

it('keeps what is in hand under a pointer that stands still, also when Follow or the wheel moves the picture', async () => {
    let path: number[][] = [], ghost: number[] = [];
    const set: Record<string, unknown> = {};
    const context = new Proxy(set, { set: (_, name, value) => { set[String(name)] = value; return true; }, get: (_, name) => (...args: number[]) => {
        if (name === 'beginPath') path = [];
        if (name === 'rect') path.push(args);
        // the outline of what is in hand, where it can stand and where it cannot
        if (name === 'stroke' && set.lineWidth === 3 && ['#37b26c', '#e5534b'].includes(String(set.strokeStyle))) ghost = path[0];
        return name === 'measureText' ? { width: 10 } : undefined;
    } });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context as never);
    const now = await openCable();
    await act(async () => { now().setFollowing(true); });
    const taken = now().entities.find(({ kind }) => kind === 'chest')!.entity_number;
    const at = middleOf(now(), taken);
    const under = () => {
        const [x, y, width, height] = ghost;
        expect([x - 1 <= at.clientX, at.clientX <= x + width + 1, y - 1 <= at.clientY, at.clientY <= y + height + 1]).toEqual([true, true, true, true]);
    };
    await pointAt(at);
    await pressKey('q');
    // Follow moved the picture away under the pointer
    expectCentred(now(), taken);
    expect(middleOf(now(), taken)).not.toMatchObject({ clientX: at.clientX, clientY: at.clientY });
    under();
    const { x, y, zoom } = now().picture()!.camera();
    await act(async () => { now().setCamera({ x: x + 90, y: y - 70, zoom: zoom / 2 }); });
    under();

    // and it is gone once the pointer went to the bar above the picture
    document.elementFromPoint = (_x, y) => y < 0 ? document.body : surface();
    ghost = [];
    await act(async () => { fireEvent.pointerOut(surface(), { clientX: at.clientX, clientY: -5, relatedTarget: document.body }); });
    expect(ghost).toEqual([]);
});

it('takes with Q what is under a pointer that stands still, also once the picture shifted on the page or something lies over it', async () => {
    const now = await openCable();
    const [above, below] = now().entities.filter(({ kind }) => kind === 'inserter');
    const at = middleOf(now(), above.entity_number), to = middleOf(now(), below.entity_number);
    await pointAt(at);
    // as when a message over the picture goes away
    vi.spyOn(surface(), 'getBoundingClientRect').mockImplementation(() => ({ left: at.clientX - to.clientX, top: at.clientY - to.clientY }) as DOMRect);
    await pressKey('q');
    expect([...now().selection]).toEqual([below.entity_number]);
    // a click places it where the pointer is on the shifted picture
    const count = now().entities.length, free = freeAt(now());
    const { x, y, zoom } = now().picture()!.camera(), scale = zoom * LAYOUT_TILE_PX;
    await clickAt(free);
    expect(now().entities).toHaveLength(count + 1);
    const { position } = now().entities.at(-1)!.placed;
    expect(Math.abs(position.x - (free.clientX - (at.clientX - to.clientX) - x) / scale)).toBeLessThanOrEqual(0.501);
    expect(Math.abs(position.y - (free.clientY - (at.clientY - to.clientY) - y) / scale)).toBeLessThanOrEqual(0.501);

    pointerHits(document.body);
    await act(async () => { now().select([]); });
    await pressKey('q');
    expect(now().tool).toBeNull();
});

it.each(['move', 'copy'])('puts %s away once Undo takes all that it holds, and keeps what is left', async key => {
    recordTexts();
    const now = await openCable();
    const { x, y } = now().scene.bounds === null ? { x: 0, y: 0 } : { x: Math.ceil(now().scene.bounds!.max_x) + 20.5, y: 0.5 };
    const before = now().entities.length;
    await act(async () => { now().edit(placeEntities([{ name: 'steel-chest', position: { x, y } }])); });
    const placed = now().entities.at(-1)!.entity_number;
    for (const kept of [[now().entities[0].entity_number], []]) {
        await act(async () => { now().select([...kept, placed]); });
        await act(async () => { now().takeTool(key); });
        await click(button('Undo'));
        await waitFor(() => expect(now().entities).toHaveLength(before), SLOW);
        expect(now().tool).toBe(kept.length > 0 ? key : null);
        await act(async () => { now().takeTool(null); });
        await click(button('Redo'));
        await waitFor(() => expect(now().entities).toHaveLength(before + 1), SLOW);
    }
});

/** Four tiles of a belt, a machine beside them with its inserters and chests, and two chests in the way of a belt that is still to be drawn */
const BESIDE = [
    { name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' }, { name: 'stack-inserter', position: { x: 1.5, y: -0.5 } }, { name: 'stack-inserter', position: { x: 1.5, y: 3.5 } },
    { name: 'steel-chest', position: { x: 1.5, y: 4.5 } }, { name: 'steel-chest', position: { x: -2.5, y: -1.5 } }, { name: 'steel-chest', position: { x: -1.5, y: -1.5 } },
];
/** The same build as the game would copy it, with the belts by hand in the order in which they are drawn below */
const [BELT, UNDERGROUND, SPLITTER] = ['turbo-transport-belt', 'turbo-underground-belt', 'turbo-splitter'];
const DRAWN = [
    { name: BELT, position: { x: -5.5, y: -3.5 }, direction: 8 }, { name: BELT, position: { x: -5.5, y: -2.5 }, direction: 8 }, { name: BELT, position: { x: -5.5, y: -1.5 }, direction: 4 }, { name: BELT, position: { x: -4.5, y: -1.5 }, direction: 4 },
    { name: BELT, position: { x: 0.5, y: -1.5 }, direction: 4 }, { name: BELT, position: { x: 1.5, y: -1.5 }, direction: 4 }, { name: BELT, position: { x: 2.5, y: -1.5 }, direction: 4 }, { name: BELT, position: { x: 3.5, y: -1.5 } }, { name: BELT, position: { x: 3.5, y: -2.5 } },
    { name: UNDERGROUND, position: { x: -3.5, y: -1.5 }, direction: 4, type: 'input' }, { name: UNDERGROUND, position: { x: -0.5, y: -1.5 }, direction: 4, type: 'output' },
];
const pasteOf = (entities: readonly object[]) => {
    const text = engine.encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: entities.map((entity, index) => ({ entity_number: index + 1, ...entity })) } } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const paste_inputs = { ...inputs, setpoint: { item: itemRef('iron-gear-wheel'), copies: 1 } };
    const pasted = engine.importBlueprint(text, paste_inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const build = engine.layoutBuildOfPaste(text, paste_inputs, pasted, factorio_data, { items_per_second: 4 });
    if ('kind' in build) throw new Error(build.problem);
    return build;
};
async function openBuild(build: LayoutBuild) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ bar_controls: [{ key: 'spy', content: Spy }] });
    await openPage();
    await openFile(JSON.stringify(build));
    await isRead();
    await waitFor(() => expect(now.edit_data).not.toBeNull(), SLOW);
    return () => now;
}
const isRead = () => waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
const plates = { item: itemRef('iron-plate'), supply_rate: 20 };

it('draws a belt with two corners, an underground belt and a splitter that has the rows of the same build pasted, with one Undo for the drag', async () => {
    const now = await openBuild(pasteOf(BESIDE));
    const before = saved();
    await act(async () => { now().takeTool(`place:${BELT}`); });
    await clickPicture(now(), [-5.5, -3.5], [-5.5, -1.5], [-3.5, -1.5], [3.5, -1.5], [3.5, -2.5], [3.5, -3.5], [3.5, -2.5]);
    expect(now().entities.slice(BESIDE.length).map(({ placed: { name, position, direction, type } }) => ({ name, position, ...(direction !== undefined && { direction }), ...(type !== undefined && { type }) }))).toEqual(DRAWN);
    expect(now().tool).toBe(`place:${BELT}`);
    await click(button('Undo'));
    await waitFor(() => expect(saved()).toEqual(before), SLOW);
    await click(button('Redo'));
    // the splitter takes the place of a belt of the line
    await act(async () => { now().takeTool(`place:${SPLITTER}`); });
    await pressKey('r');
    await clickPicture(now(), [0.5, -2]);
    await isRead();
    await act(async () => { now().edit(setBeltAdditions(12, { lane_1: plates, lane_2: plates })); });
    await isRead();

    const made = [...BESIDE, ...DRAWN].flatMap((entity, index) => index === 10 ? [] : [{ entity_number: index + 1, ...entity }]);
    const pasted = setBeltAdditions(12, { lane_1: plates, lane_2: plates })(pasteOf([...made, { entity_number: 18, name: SPLITTER, position: { x: 0.5, y: -2 }, direction: 4 }]), edit_data);
    if (pasted.kind === 'refused') throw new Error(pasted.reason);
    // a belt that a splitter cuts keeps its number on one side, so both are numbered from nothing
    const rowsOf = (build: LayoutBuild) => {
        const read = engine.readLayoutBuild({ ...build, entities: build.entities.map(entity => ({ ...entity, number: undefined })) }, factorio_data);
        if (read.kind !== 'read') throw new Error('not read');
        const { build: { machines, inserters, belts, chests }, questions, belt_tiles } = read;
        return { machines, inserters, belts, chests, questions, belt_tiles };
    };
    const rows = rowsOf(page.layout!.build);
    expect(rows).toEqual(rowsOf(pasted.build));
    expect([rows.machines, rows.inserters, rows.belts, rows.questions].map(({ length }) => length)).toEqual([1, 2, 1, 0]);
});

it('keeps what is stated of a lane with its tile while belts are drawn beside it and onto it, and says what else an edit states', async () => {
    const now = await openBuild(pasteOf([...BESIDE, ...DRAWN]));
    await act(async () => { now().edit(setBeltAdditions(12, { lane_1: { ...plates, lane_end: 'dead_end' }, lane_2: { item: null } })); });
    await isRead();
    const statedAt = (number: number) => now().facts.beltOf(now().entityOf(number)!)?.lanes.map(({ stated }) => stated);
    const stated = statedAt(12);
    expect(stated).toMatchObject([{ supply_rate: [{ value: 20, tiles: [12] }], lane_end: [{ tiles: [12] }] }, { item: [{ value: null, tiles: [12] }] }]);
    await act(async () => { now().takeTool(`place:${BELT}`); });
    // beside it, and nothing is told
    await clickPicture(now(), [-5.5, -5.5], [4.5, -5.5]);
    await isRead();
    expect(statedAt(12)).toEqual(stated);
    expect(message()).toBe('');
    // on from its end
    await clickPicture(now(), [3.5, -2.5], [3.5, -4.5]);
    await isRead();
    expect(statedAt(now().entities.at(-1)!.entity_number)).toEqual(stated);
    await waitFor(() => expect(message()).toContain('The end of lane 1 is set to "Dead end". That now counts for the whole of Belt'), SLOW);
    // the bar removes the tile in the middle, which leaves two belts
    await act(async () => { now().takeTool(null); });
    await act(async () => { now().select([11]); });
    await click(button('Remove'));
    expect(message()).toMatch(/The supply rate of lane 1 is now set for .* too\. Check whether/);
});

it('keeps two rates that a drag joins, and tells of an end that a turned belt joins and of an underground belt that is parted', async () => {
    const now = await openBuild(pasteOf([...BESIDE, ...[-5.5, -2.5].map(x => ({ name: BELT, position: { x, y: 7.5 }, direction: 4 })), { name: 'steel-chest', position: { x: -4.5, y: 7.5 } },
        { name: BELT, position: { x: -5.5, y: 9.5 } }, { name: BELT, position: { x: -4.5, y: 9.5 }, direction: 4 },
        { name: UNDERGROUND, position: { x: -5.5, y: 11.5 }, direction: 4, type: 'input' }, { name: UNDERGROUND, position: { x: -1.5, y: 11.5 }, direction: 4, type: 'output' }]));
    const numberAt = (x: number, y: number) => now().entities.find(({ placed: { position } }) => position.x === x && position.y === y)!.entity_number;
    await act(async () => { now().edit(setBeltAdditions(numberAt(-5.5, 7.5), { lane_1: { ...plates, supply_rate: 7 } })); });
    await act(async () => { now().edit(setBeltAdditions(numberAt(-2.5, 7.5), { lane_1: { ...plates, supply_rate: 3 } })); });
    await act(async () => { now().edit(setBeltAdditions(numberAt(-4.5, 9.5), { lane_1: { lane_end: 'dead_end' } })); });
    await isRead();
    const statedAt = (x: number, y: number) => now().facts.beltOf(now().entityOf(numberAt(x, y))!)!.lanes[0].stated;
    await act(async () => { now().takeTool(`place:${BELT}`); });
    await clickPicture(now(), [-5.5, 7.5], [-3.5, 7.5]);
    await waitFor(() => expect(statedAt(-2.5, 7.5).supply_rate?.map(({ value }) => value).sort()).toEqual([3, 7]), SLOW);
    expect(now().facts.questions.filter(({ kind }) => kind === 'belt-conflict')).not.toEqual([]);
    expect(message()).toBe('');
    // a click turns the belt before the stated one, and places nothing new
    await clickPicture(now(), [-5.5, 9.5]);
    await waitFor(() => expect(message()).toContain('The end of lane 1 is set to "Dead end". That now counts for the whole of Belt'), SLOW);
    expect(statedAt(-5.5, 9.5).lane_end).toMatchObject([{ value: 'dead_end' }]);
    await act(async () => { now().takeTool(`place:${UNDERGROUND}`); });
    for (let turn = 0; turn < 5; turn++) await pressKey('r');
    await clickPicture(now(), [-3.5, 11.5]);
    expect(message()).toContain('its entrance is left without an exit');
});

it('tells once of a stated end that counts for a belt that it did not count for before, also where both belts are replaced or moved', async () => {
    const row = (y: number, ...xs: number[]) => xs.map(x => ({ name: BELT, position: { x, y }, direction: 4 }));
    const now = await openBuild(pasteOf([...BESIDE, ...row(7.5, -5.5, -3.5), { name: 'steel-chest', position: { x: -4.5, y: 7.5 } }, ...row(9.5, -5.5, -4.5, -2.5), ...row(11.5, -5.5), { name: 'steel-chest', position: { x: -6.5, y: 11.5 } }]));
    const numberAt = (x: number, y: number) => now().entities.find(({ placed: { position } }) => position.x === x && position.y === y)!.entity_number;
    for (const [x, y] of [[-5.5, 7.5], [-2.5, 9.5], [-5.5, 11.5]]) await act(async () => { now().edit(setBeltAdditions(numberAt(x, y), { lane_1: { lane_end: 'dead_end' } })); });
    await isRead();
    expect(message()).toBe('');
    const TOLD = /The end of lane 1 is set to "Dead end"\. That now counts for the whole of Belt/g;
    const told = async (times: number) => {
        await waitFor(() => expect(message().match(TOLD) ?? []).toHaveLength(times), SLOW);
        for (const close of screen.queryAllByRole('button', { name: /close|dismiss/i })) await click(close);
    };
    await act(async () => { now().takeTool(`place:${BELT}`); });
    await clickPicture(now(), [-5.5, 7.5], [-3.5, 7.5]);
    await told(1);
    expect(now().facts.beltOf(now().entityOf(numberAt(-3.5, 7.5))!)!.lanes[0].stated.lane_end).toMatchObject([{ value: 'dead_end' }]);
    // a belt that is moved up to one without an end
    await act(async () => { now().takeTool(null); });
    await act(async () => { now().edit(moveEntities([numberAt(-2.5, 9.5)], { by: { x: -1, y: 0 } })); });
    await told(1);
    // a belt that is moved or copied alone has only its own statement
    await act(async () => { now().edit(moveEntities([numberAt(-5.5, 11.5)], { by: { x: 0, y: 2 } })); });
    await act(async () => { now().edit(copyEntities([numberAt(-5.5, 13.5)], { by: { x: 0, y: 2 } })); });
    await waitFor(() => expect(now().facts.beltOf(now().entityOf(numberAt(-5.5, 15.5))!)).not.toBeNull(), SLOW);
    await told(0);
});

it('tells nothing of a stated end where a belt only gets longer before it, and tells it where the belt goes on past it', async () => {
    const row = (y: number, ...xs: number[]) => xs.map(x => ({ name: BELT, position: { x: x - 5.5, y }, direction: 4 }));
    const rows = [7.5, 9.5, 13.5, 15.5, 17.5];
    const now = await openBuild(pasteOf([...BESIDE, ...rows.flatMap(y => row(y, 2, 3)), ...row(11.5, 3, 4), { name: 'steel-chest', position: { x: -4.5, y: 11.5 } }]));
    const numberAt = (x: number, y: number) => now().entities.find(({ placed: { position } }) => position.x === x - 5.5 && position.y === y)!.entity_number;
    for (const [x, y] of [...rows.map(y => [3, y]), [4, 11.5]]) await act(async () => { now().edit(setBeltAdditions(numberAt(x, y), { lane_2: { lane_end: 'dead_end' } })); });
    await isRead();
    const endsAt = (x: number, y: number) => now().facts.beltOf(now().entityOf(numberAt(x, y))!)?.lanes[1].stated.lane_end?.map(({ value }) => value);
    await act(async () => { now().takeTool(`place:${BELT}`); });
    const drag = async (y: number, from: number, to: number) => { await clickPicture(now(), [from - 5.5, y], [to - 5.5, y]); };
    // up to the belt, onto it, below a chest up to it, and away from it
    for (const [y, from, to, first] of [[7.5, 0, 1, 0], [9.5, 0, 2, 0], [11.5, 0, 2, 0]]) {
        await drag(y, from, to);
        await waitFor(() => expect(endsAt(first, y)).toEqual(['dead_end']), SLOW);
        expect(message()).toBe('');
    }
    await drag(13.5, 1, 0);
    await waitFor(() => expect(now().facts.beltOf(now().entityOf(numberAt(0, 13.5))!)).not.toBeNull(), SLOW);
    expect(endsAt(0, 13.5)).toBeUndefined();
    expect(message()).toBe('');
    // past the end, and over the whole belt the other way, which then ends at the other side
    const told = async () => {
        await waitFor(() => expect(message()).toContain('The end of lane 2 is set to "Dead end". That now counts for the whole of Belt'), SLOW);
        await click(screen.getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(message()).toBe(''), SLOW);
    };
    await drag(15.5, 4, 5);
    await told();
    await drag(17.5, 3, 0);
    await told();
});

it('takes a belt with Q to draw another one like it, turns it both ways, and reverses and removes a whole belt', async () => {
    const now = await openBuild(pasteOf([...BESIDE, ...DRAWN]));
    await act(async () => { now().edit(setValues([12], { quality: 'rare' })); });
    await isRead();
    await pointAt(middleOf(now(), 12));
    await pressKey('q');
    expect(now().tool).toBe(`place:${BELT}`);
    const [{ clientX, clientY }, tile] = [freeAt(now()), now().picture()!.camera().zoom * LAYOUT_TILE_PX];
    const at = (x: number, y: number) => ({ clientX: clientX + x * tile, clientY: clientY + y * tile, button: 0, pointerId: 1 });
    await act(async () => { fireEvent.pointerDown(surface(), at(0, 0)); fireEvent.pointerMove(surface(), at(2, 0)); });
    await act(async () => { fireEvent.keyDown(document.body, { key: 'R', shiftKey: true }); });
    await act(async () => { fireEvent.pointerMove(surface(), at(2, -1)); fireEvent.pointerUp(surface(), at(2, -1)); });
    expect(now().entities.slice(-4).map(({ quality, placed: { direction = 0 } }) => [quality, direction])).toEqual([['rare', 4], ['rare', 4], ['rare', 0], ['rare', 0]]);
    await pressKey('Escape');
    expect(now().tool).toBeNull();
    // the four tiles are one belt
    await isRead();
    const drawn = now().entities.slice(-4).map(({ entity_number }) => entity_number);
    await act(async () => { now().select([drawn[1]]); });
    await click(button('Reverse belt'));
    expect(drawn.map(number => now().entityOf(number)!.placed.direction ?? 0)).toEqual([12, 12, 12, 8]);
    const count = now().entities.length;
    await click(button('Remove belt'));
    expect(now().entities).toHaveLength(count - 4);
    await click(button('Undo'));
    await waitFor(() => expect(now().entities).toHaveLength(count), SLOW);
});

it('opens an example in the Layout view with Undo, and beside a touched form', async () => {
    const layout_example = cableBuild();
    const manifest = [{
        id: 'copper-cable', file: 'copper-cable.json', item: itemRef('copper-cable'), items_per_second: 4,
        copies: 1, machines: 1, inserters: 2, belts: 2, chests: 0,
    }];
    const files: Record<string, string> = {
        '/examples/index.json': JSON.stringify(manifest),
        '/examples/copper-cable.json': JSON.stringify(layout_example),
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: url in files, status: url in files ? 200 : 404, text: async () => files[url] ?? '' })));

    const openExample = async () => {
        await click(header().getByLabelText('More options'));
        await click(menuItem('Try an example…'));
        const dialog = await screen.findByRole('dialog', { name: 'Try an example' });
        await within(dialog).findByRole('button', { name: /Copper cable/ });
        await click(within(dialog).getByRole('button', { name: /Copper cable/ }));
    };

    // Untouched build: Layout example replaces it with Undo
    await openPage();
    const blank = saved();
    await openExample();
    await waitFor(() => expect(saved()).toEqual(layout_example), SLOW);
    expect(editor()).not.toBeNull();
    expect(message()).toContain('Example loaded: Copper cable.');
    await click(await offeredUndo());
    await waitFor(() => expect(saved()).toEqual(blank), SLOW);

    // Touched form: Layout example opens beside it and leaves the form untouched
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    const before = await openTouchedForm();
    await openExample();
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(tabBuild()).not.toBe(before.id);
    expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
    expect(saved()).toEqual(layout_example);
});

it('warns about the example (not a file) when the build is edited while a Layout example loads', async () => {
    const layout_example = cableBuild(2);
    const manifest = [{
        id: 'copper-cable',
        file: 'copper-cable.json',
        item: itemRef('copper-cable'),
        items_per_second: 8,
        copies: 1,
        machines: 1,
        inserters: 2,
        belts: 2,
        chests: 0,
    }];
    let finish!: (text: string) => void;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(manifest) };
        if (url === '/examples/copper-cable.json') {
            return { ok: true, status: 200, text: () => new Promise<string>(resolve => { finish = resolve; }) };
        }
        return { ok: false, status: 404, text: async () => '' };
    }));

    await openPage();
    await openFile(JSON.stringify(cableBuild()));
    await waitFor(() => expect(page.layout?.build.entities.length).toBeGreaterThan(0), SLOW);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);

    await click(header().getByLabelText('More options'));
    await click(menuItem('Try an example…'));
    const dialog = await screen.findByRole('dialog', { name: 'Try an example' });
    await within(dialog).findByRole('button', { name: /Copper cable/ });
    await click(within(dialog).getByRole('button', { name: /Copper cable/ }));
    await waitFor(() => expect(finish).toBeTypeOf('function'), SLOW);

    await setSpeed(12.5);
    await waitFor(() => expect(page.layout!.read?.kind).toBe('read'), SLOW);
    await act(async () => { finish(JSON.stringify(layout_example)); });

    await waitFor(() => expect(message()).toContain('The example was not opened'), SLOW);
    expect(message()).not.toMatch(/\bfile\b/i);
    expect(message()).not.toMatch(/\breplace\b/i);
    expect(recordIn(saved(), 1).overrides).toMatchObject({ crafting_speed: 12.5 });
});

it('keeps form over form replacing in place with Undo as on master', async () => {
    const form_file = withConfigFormat({
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 1 },
        machines: [{ id: 1, recipe: itemRef('iron-gear-wheel'), productivity: 0, crafting_speed: 1 }],
        inserters: [], belts: [], chests: [],
    });
    const touched_form = await openTouchedForm();
    await openFile(JSON.stringify(form_file));
    await waitFor(() => expect(message()).toContain('Build file opened.'), SLOW);
    expect(tabBuild()).toBe(touched_form.id);
    await click(await offeredUndo());
    await waitFor(() => expect(localStorage.getItem(buildKey(touched_form.id))).toBe(touched_form.text), SLOW);
});

it('replaces an empty Layout when Research changed inside it and restores it on Undo', async () => {
    const layout_file = { ...cableBuild(2), name: 'Second layout' };
    await openPage();
    await click(layoutButton());
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Research' }), { button: 0 }); });
    await click(await screen.findByRole('option', { name: /^No research/ }));
    await waitFor(() => expect((saved().research as { profile?: string })?.profile).toBe('No research'), SLOW);
    const researched_id = tabBuild();
    await openFile(JSON.stringify(layout_file));
    await waitFor(() => expect(saved()).toMatchObject({ entities: layout_file.entities }), SLOW);
    expect(tabBuild()).toBe(researched_id);
    await click(await offeredUndo());
    await waitFor(() => expect((saved().research as { profile?: string })?.profile).toBe('No research'), SLOW);
});

it.each([
    ['empty', 'replace', async () => {}],
    ['only research changed', 'replace', async () => {
        await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Research' }), { button: 0 }); });
        await click(await screen.findByRole('option', { name: /^No research/ }));
        await waitFor(() => expect((saved().research as { profile?: string })?.profile).toBe('No research'), SLOW);
    }],
    ['only copies changed', 'beside', async () => {
        await act(async () => { page.updateSetpoint!('copies', 3); });
        await waitFor(() => expect(saved()).toMatchObject({ setpoint: { copies: 3 } }), SLOW);
    }],
    ['item set', 'beside', async () => {
        await act(async () => { page.updateSetpoint!('item', itemRef('copper-cable')); });
        await waitFor(() => expect(saved()).toMatchObject({ setpoint: { item: itemRef('copper-cable') } }), SLOW);
    }],
    ['one entity', 'beside', async () => {
        await act(async () => { page.layout!.edit(build => placeEntities([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 } }])(build, edit_data)); });
        await waitFor(() => expect((saved().entities as unknown[]).length).toBe(1), SLOW);
    }],
    ['all entities removed', 'replace', async () => {
        await act(async () => { page.layout!.edit(build => placeEntities([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 } }])(build, edit_data)); });
        await waitFor(() => expect((saved().entities as unknown[]).length).toBe(1), SLOW);
        await act(async () => { page.layout!.edit(build => removeEntities([1])(build, edit_data)); });
        await waitFor(() => expect((saved().entities as unknown[]).length).toBe(0), SLOW);
    }],
    ['named', 'beside', async () => {
        await act(async () => { page.renameBuild!('Keep me'); });
        await waitFor(() => expect(header().getByText('Keep me')).toBeTruthy(), SLOW);
    }],
] as const)('treats an open Layout build as empty or kept (%s -> %s)', async (_label, outcome, prepare) => {
    await openPage();
    await click(layoutButton());
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    await prepare();
    const before_id = tabBuild();
    await openFile(JSON.stringify(cableBuild()));
    if (outcome === 'beside') {
        await waitFor(() => expect(tabBuild()).not.toBe(before_id), SLOW);
        expect(message()).toContain('Opened as a new build.');
    } else {
        await waitFor(() => expect(saved()).toMatchObject({ entities: cableBuild().entities }), SLOW);
        expect(tabBuild()).toBe(before_id);
        await offeredUndo();
    }
});

it('shows the engine refusal when a Layout example is refused, and connection error only when fetch fails', async () => {
    const refused_example = { ...cableBuild(), section: { entities: [999] } };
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
    }];
    let fail_fetch = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(manifest) };
        if (url === '/examples/copper-cable.json') {
            if (fail_fetch) return { ok: false, status: 500, text: async () => '' };
            return { ok: true, status: 200, text: async () => JSON.stringify(refused_example) };
        }
        return { ok: false, status: 404, text: async () => '' };
    }));

    const pickLayoutExample = async () => {
        await click(header().getByLabelText('More options'));
        await click(menuItem('Try an example…'));
        const dialog = await screen.findByRole('dialog', { name: 'Try an example' });
        await within(dialog).findByRole('button', { name: /Copper cable/ });
        await click(within(dialog).getByRole('button', { name: /Copper cable/ }));
    };

    await openPage();
    await pickLayoutExample();
    await waitFor(() => expect(message()).toContain('Could not open the example: The field section.entities.0 names entity 999, and the build has no entity with this number.'), SLOW);
    expect(message()).not.toContain('Check your connection');

    fail_fetch = true;
    await pickLayoutExample();
    await waitFor(() => expect(message()).toContain('Could not load the example. Check your connection and try again.'), SLOW);
});

it('has one New build entry that always opens an empty Layout view with a new id beside the open build', async () => {
    await openPage();
    const initial_id = tabBuild();
    const blank_form_text = localStorage.getItem(buildKey(initial_id))!;
    await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
    const menu = within(document.querySelector<HTMLElement>('[role="menu"]')!);
    expect(menu.getByText('New build')).toBeTruthy();
    expect(menu.queryByText('New build in the Layout view')).toBeNull();

    // from an untouched blank form build: opens empty Layout beside it with a new id, no Undo, blank form stays saved
    await click(menu.getByText('New build'));
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    const first_layout = tabBuild();
    expect(first_layout).not.toBe(initial_id);
    expect(saved()).toMatchObject({ format: '3.0', entities: [], setpoint: { item: null, items_per_second: 1, copies: 1 } });
    expect(localStorage.getItem(buildKey(initial_id))).toBe(blank_form_text);
    expect(listedBuild(initial_id)).toBeDefined();
    expect(message()).toContain(PREVIOUS_STAYS_MESSAGE);
    expect(within(document.querySelector<HTMLElement>('[data-message]')!).queryByText('Undo', { selector: 'button' })).toBeNull();

    // from an untouched empty Layout build (two clicks make two empty builds), also from Diagram, List, Results and with Getting started open
    const first_layout_text = localStorage.getItem(buildKey(first_layout))!;
    await click(header().getByRole('button', { name: 'Diagram' }));
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('diagram'), SLOW);
    await openNew('New build');
    await waitFor(() => expect(tabBuild()).not.toBe(first_layout), SLOW);
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    const second_layout = tabBuild();
    expect(localStorage.getItem(buildKey(first_layout))).toBe(first_layout_text);
    expect(listedBuild(first_layout)).toBeDefined();
    expect(listedBuild(second_layout)).toBeDefined();

    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('list'), SLOW);
    await getStarted();
    expect(document.querySelector('#intro-card')).not.toBeNull();
    await openNew('New build');
    await waitFor(() => expect(tabBuild()).not.toBe(second_layout), SLOW);
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    expect(document.querySelector('#intro-card')).toBeNull();
    const third_layout = tabBuild();

    await click(header().getByRole('button', { name: 'Results' }));
    await waitFor(() => expect(header().getByRole('button', { name: 'Results' }).getAttribute('aria-pressed')).toBe('true'), SLOW);
    await openNew('New build');
    await waitFor(() => expect(tabBuild()).not.toBe(third_layout), SLOW);
    await waitFor(() => expect(header().getByRole('button', { name: 'Configure' }).getAttribute('aria-pressed')).toBe('true'), SLOW);
    expect(editor()?.getAttribute('data-layout-editor')).toBe('layout');

    // from an empty Layout build with other settings: opens a fresh empty Layout with a new id, keeping the previous one unchanged
    const configured_id = tabBuild();
    const copies = screen.getByLabelText<HTMLInputElement>(/^Copies/);
    await act(async () => { fireEvent.change(copies, { target: { value: '4' } }); fireEvent.blur(copies); });
    await act(async () => { page.updateSetpoint!('items_per_second', 12); });
    await act(async () => { page.layout!.edit(build => placeEntities([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 } }])(build, edit_data)); });
    await waitFor(() => expect(saved().entities).toHaveLength(1), SLOW);
    await click(inEditor().getByText('Advanced'));
    await act(async () => { fireEvent.click(inEditor().getByRole('switch', { name: /fewer wakeups/i })); });
    await act(async () => { page.layout!.edit(build => removeEntities([1])(build, edit_data)); });
    await waitFor(() => expect(saved()).toMatchObject({
        format: '3.0',
        entities: [],
        setpoint: { item: null, items_per_second: 12, copies: 4 },
        advanced: { search_for_fewer_wake_ups: true },
    }), SLOW);
    const configured_text = localStorage.getItem(buildKey(configured_id))!;
    await openNew('New build');
    await waitFor(() => expect(tabBuild()).not.toBe(configured_id), SLOW);
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    expect(saved()).toMatchObject({ format: '3.0', entities: [], setpoint: { item: null, items_per_second: 1, copies: 1 } });
    expect(saved().advanced).toBeUndefined();
    expect(localStorage.getItem(buildKey(configured_id))).toBe(configured_text);
    expect(listedBuild(configured_id)).toBeDefined();
    expect(within(document.querySelector<HTMLElement>('[data-message]')!).queryByText('Undo', { selector: 'button' })).toBeNull();

    // from a touched form build: opens empty Layout beside it and keeps the form build saved
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    const touched_form = await openTouchedForm();
    await openNew('New build');
    await waitFor(() => expect(tabBuild()).not.toBe(touched_form.id), SLOW);
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    expect(localStorage.getItem(buildKey(touched_form.id))).toBe(touched_form.text);
    expect(listedBuild(touched_form.id)).toBeDefined();
    expect(message()).toContain(PREVIOUS_STAYS_MESSAGE);

    // from a touched layout build: opens empty Layout beside it and keeps the layout build saved
    await openFile(JSON.stringify(cableBuild()));
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    const cable_id = tabBuild();
    const cable_saved = localStorage.getItem(buildKey(cable_id))!;
    await openNew('New build');
    await waitFor(() => expect(tabBuild()).not.toBe(cable_id), SLOW);
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    expect(saved()).toMatchObject({ format: '3.0', entities: [] });
    expect(localStorage.getItem(buildKey(cable_id))).toBe(cable_saved);
    expect(listedBuild(cable_id)).toBeDefined();
    expect(message()).toContain(PREVIOUS_STAYS_MESSAGE);
});

it('keeps an existing form build in the form with unchanged saved text on open, across a visit to New build, reload, Duplicate, Rename and Reset', async () => {
    const form_data = withConfigFormat({
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 2 },
        machines: [{ id: 1, recipe: itemRef('iron-gear-wheel'), productivity: 0, crafting_speed: 1 }],
        inserters: [], belts: [], chests: [],
    });
    const seeded_text = JSON.stringify(form_data);
    localStorage.setItem(buildKey('default'), seeded_text);
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({
        version: 1,
        builds: [{ id: 'default', name: 'Gear form', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 }],
    }));

    await openPage();
    expect(editor()).toBeNull();
    expect(tabBuild()).toBe('default');
    expect(localStorage.getItem(buildKey('default'))).toBe(seeded_text);

    // visit a new build (opens Layout), then return to the form build
    await openNew('New build');
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(tabBuild()).not.toBe('default');
    expect(localStorage.getItem(buildKey('default'))).toBe(seeded_text);

    await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
    await click(menuItem('Gear form'));
    await waitFor(() => expect(tabBuild()).toBe('default'), SLOW);
    expect(editor()).toBeNull();
    expect(localStorage.getItem(buildKey('default'))).toBe(seeded_text);

    // edit and save through the visible form field
    const copies_input = screen.getByLabelText<HTMLInputElement>(/^Copies/);
    expect(copies_input.disabled).toBe(false);
    expect(copies_input.value).toBe('2');
    await act(async () => { fireEvent.change(copies_input, { target: { value: '5' } }); fireEvent.blur(copies_input); });
    await waitFor(() => expect(saved()).toMatchObject({ format: 2, setpoint: { copies: 5, items_per_second: 10 } }), SLOW);
    const edited_text = localStorage.getItem(buildKey('default'))!;

    // reload keeps it in the form with unchanged saved text, and another visible edit saves
    cleanup();
    await openPage();
    expect(editor()).toBeNull();
    expect(tabBuild()).toBe('default');
    expect(localStorage.getItem(buildKey('default'))).toBe(edited_text);
    const rate_input = screen.getByLabelText<HTMLInputElement>(/^Items per Second/);
    expect(rate_input.disabled).toBe(false);
    expect(rate_input.value).toBe('10');
    await act(async () => { fireEvent.change(rate_input, { target: { value: '15' } }); fireEvent.blur(rate_input); });
    await waitFor(() => expect(saved()).toMatchObject({ format: 2, setpoint: { copies: 5, items_per_second: 15 } }), SLOW);

    // Duplicate and Rename keep it in the form; Reset opens an empty Layout build
    await openNew('Duplicate build');
    await waitFor(() => expect(tabBuild()).not.toBe('default'), SLOW);
    expect(editor()).toBeNull();
    expect(saved()).toMatchObject({ format: 2, setpoint: { copies: 5, items_per_second: 15 } });
    await act(async () => { page.renameBuild!('Gear form copy'); });
    expect(editor()).toBeNull();
    expect(header().getByText('Gear form copy')).toBeTruthy();
    await click(header().getByLabelText('More options'));
    await click(menuItem('Reset build'));
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    expect(saved()).toMatchObject({ format: '3.0', entities: [], setpoint: { item: null } });
});

it('protects a held-back edit (touched and untouched), refuses New build on full storage leaving page, storage and results unchanged, and opens New build in place with Undo on a newer list', async () => {
    const buildKeys = () => Object.keys(localStorage).filter(k => k.startsWith('clock-generator-build:')).sort();

    // (1) Held-back edit on an untouched build (Reset after another tab saved v2)
    const touched = await openTouchedForm();
    const key = buildKey(touched.id);
    const v2 = JSON.stringify({ ...JSON.parse(touched.text), setpoint: { ...JSON.parse(touched.text).setpoint, copies: 9 } });
    localStorage.setItem(key, v2);
    await click(header().getByLabelText('More options'));
    await click(menuItem('Reset build'));
    await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE), SLOW);
    const index_reset = localStorage.getItem(LIBRARY_KEY)!;
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(UNSAVED_BUILD_STAYS_MESSAGE), SLOW);
    expect(tabBuild()).toBe(touched.id);
    expect(editor()).not.toBeNull();
    expect(localStorage.getItem(key)).toBe(v2);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(index_reset);
    expect(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL })).toBeTruthy();

    // (2) Held-back edit on a touched form
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    const touched_edit = await openTouchedForm();
    const key_edit = buildKey(touched_edit.id);
    const v2_edit = JSON.stringify({ ...JSON.parse(touched_edit.text), setpoint: { ...JSON.parse(touched_edit.text).setpoint, copies: 9 } });
    localStorage.setItem(key_edit, v2_edit);
    await act(async () => { page.updateSetpoint!('copies', 6); });
    await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_UNSAVED_MESSAGE), SLOW);
    const index_edit = localStorage.getItem(LIBRARY_KEY)!;
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(UNSAVED_BUILD_STAYS_MESSAGE), SLOW);
    expect(tabBuild()).toBe(touched_edit.id);
    expect(editor()).toBeNull();
    expect(localStorage.getItem(key_edit)).toBe(v2_edit);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(index_edit);
    expect(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL })).toBeTruthy();

    // (3) Full storage on an untouched blank form (build-key write fails)
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(createDefaultConfig()));
    await openPage();
    const blank_id = tabBuild();
    const blank_text = localStorage.getItem(buildKey(blank_id))!;
    const blank_index = localStorage.getItem(LIBRARY_KEY)!;
    const blank_keys = buildKeys();
    const fullBlank = fullStorageFor(k => k !== buildKey(blank_id));
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE), SLOW);
    expect(tabBuild()).toBe(blank_id);
    expect(editor()).toBeNull();
    expect(localStorage.getItem(buildKey(blank_id))).toBe(blank_text);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(blank_index);
    expect(buildKeys()).toEqual(blank_keys);
    fullBlank.mockRestore();

    // (4) Full storage on an untouched empty Layout (index write fails -> newly saved build text rolled back)
    await openNew('New build');
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    const empty_layout_id = tabBuild();
    const empty_layout_text = localStorage.getItem(buildKey(empty_layout_id))!;
    const empty_layout_index = localStorage.getItem(LIBRARY_KEY)!;
    const empty_layout_keys = buildKeys();
    const fullIndex = fullStorageFor(LIBRARY_KEY);
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE), SLOW);
    expect(tabBuild()).toBe(empty_layout_id);
    expect(editor()?.getAttribute('data-layout-editor')).toBe('layout');
    expect(localStorage.getItem(buildKey(empty_layout_id))).toBe(empty_layout_text);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(empty_layout_index);
    expect(buildKeys()).toEqual(empty_layout_keys);
    fullIndex.mockRestore();

    // (5) Full storage on a touched form build
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    const full_form = await openTouchedForm();
    const form_index = localStorage.getItem(LIBRARY_KEY)!;
    const form_keys = buildKeys();
    const fullForm = fullStorageFor(k => k !== buildKey(full_form.id));
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE), SLOW);
    expect(tabBuild()).toBe(full_form.id);
    expect(editor()).toBeNull();
    expect(localStorage.getItem(buildKey(full_form.id))).toBe(full_form.text);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(form_index);
    expect(buildKeys()).toEqual(form_keys);
    fullForm.mockRestore();

    // (6) Full storage on a touched Layout build with generated clocks on Results: page, text, list and results all stay intact
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    await openCable();
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await click(generateButton());
    await waitFor(() => expect(header().getByRole('button', { name: 'Results' }).getAttribute('aria-pressed')).toBe('true'), SLOW);
    await waitFor(() => expect(screen.getByRole('button', { name: /Copy/i })).toBeTruthy(), SLOW);
    const results_id = tabBuild();
    const results_text = localStorage.getItem(buildKey(results_id))!;
    const results_index = localStorage.getItem(LIBRARY_KEY)!;
    const results_keys = buildKeys();
    const fullResults = fullStorageFor(LIBRARY_KEY);
    await openNew('New build');
    await waitFor(() => expect(message()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE), SLOW);
    expect(tabBuild()).toBe(results_id);
    expect(header().getByRole('button', { name: 'Results' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /Copy/i })).toBeTruthy();
    expect(localStorage.getItem(buildKey(results_id))).toBe(results_text);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(results_index);
    expect(buildKeys()).toEqual(results_keys);
    fullResults.mockRestore();

    // (7) Newer version of the build list at startup keeps New build available (in place with Undo) and leaves storage untouched
    cleanup();
    const parsed_index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { version: number; builds: unknown[] };
    const newer_index = JSON.stringify({ ...parsed_index, version: 2 });
    localStorage.setItem(LIBRARY_KEY, newer_index);
    const saved_before_newer = localStorage.getItem(buildKey(results_id));
    await openPage();
    await openNew('New build');
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    expect(tabBuild()).toBe(results_id);
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(newer_index);
    expect(localStorage.getItem(buildKey(results_id))).toBe(saved_before_newer);
});

it.each([
    ['untouched form', true],
    ['untouched form', false],
    ['touched form', true],
    ['touched form', false],
    ['untouched layout', true],
    ['untouched layout', false],
    ['touched layout', true],
    ['touched layout', false],
] as const)('opens a new Layout build beside another tab\'s save without touching it (%s, storage event %s)', async (kind, emit_event) => {
    const other_form = JSON.stringify(withConfigFormat({
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 2 },
        machines: [{ id: 1, recipe: itemRef('iron-gear-wheel'), productivity: 0, crafting_speed: 1 }],
        inserters: [], belts: [], chests: [],
    }));
    const other_layout = JSON.stringify(cableBuild(2));

    if (kind === 'untouched form') {
        localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(createDefaultConfig()));
        await openPage();
    } else if (kind === 'touched form') {
        await openTouchedForm();
    } else if (kind === 'untouched layout') {
        await openPage();
        await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    } else {
        await openCable();
    }

    const id = tabBuild(), key = buildKey(id);
    const other_text = kind.includes('form') ? other_form : other_layout;
    localStorage.setItem(key, other_text);
    if (emit_event) {
        act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: other_text })); });
        await waitFor(() => expect(message()).toContain(CHANGED_ELSEWHERE_MESSAGE), SLOW);
    }

    await openNew('New build');
    await waitFor(() => expect(tabBuild()).not.toBe(id), SLOW);
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    expect(localStorage.getItem(key)).toBe(other_text);
    expect(listedBuild(id)).toBeDefined();
    expect(message()).toContain(PREVIOUS_STAYS_MESSAGE);
    // editing the new build leaves the other tab's saved build untouched byte for byte
    await act(async () => { page.layout!.edit(build => placeEntities([{ name: 'iron-chest', position: { x: 0.5, y: 0.5 } }])(build, edit_data)); });
    await waitFor(() => expect(saved().entities).toHaveLength(1), SLOW);
    expect(localStorage.getItem(key)).toBe(other_text);
});

it('shows one Build by hand button on the introduction card for both Layout and saved form builds', async () => {
    await openPage();
    const card = () => document.querySelector<HTMLElement>('#intro-card')!;
    expect(card()).not.toBeNull();
    expect(within(card()).getByRole('button', { name: 'Paste from Factorio' })).toBeTruthy();
    expect(within(card()).getByRole('button', { name: 'Try an example' })).toBeTruthy();
    expect(within(card()).getByRole('button', { name: 'Build by hand' })).toBeTruthy();
    expect(within(card()).queryByRole('button', { name: 'Build in the Layout view' })).toBeNull();

    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(createDefaultConfig()));
    await openPage();
    expect(editor()).toBeNull();
    expect(within(card()).getByRole('button', { name: 'Build by hand' })).toBeTruthy();
    expect(within(card()).queryByRole('button', { name: 'Build in the Layout view' })).toBeNull();
});

function selectOtherStartingResearch(): string {
    const store = openProfileStore(page_local);
    const other = store.entries().find(entry => entry.id !== STARTING_TEMPLATE_ID)!;
    store.select(other.id);
    return other.name;
}

it('opens an empty Layout build with the research chosen last on first visit, delete-last, listed-unsaved, Reset and corrupt fallback', async () => {
    const chosen_research = selectOtherStartingResearch();

    // 1. First visit: empty Layout build with starting research and the intro card with one Build by hand button
    await openPage();
    expect(editor()?.getAttribute('data-layout-editor')).toBe('layout');
    expect(page.layout?.build.entities).toEqual([]);
    expect(page.layout?.build.research.profile).toBe(chosen_research);
    const card = document.querySelector<HTMLElement>('#intro-card');
    expect(card).not.toBeNull();
    expect(within(card!).getByRole('button', { name: 'Build by hand' })).toBeTruthy();
    expect(within(card!).queryByRole('button', { name: 'Build in the Layout view' })).toBeNull();

    // Build by hand on wide screen hides the card, keeps the same build, and moves focus off document.body
    const first_id = tabBuild();
    await click(within(card!).getByRole('button', { name: 'Build by hand' }));
    expect(document.querySelector('#intro-card')).toBeNull();
    expect(tabBuild()).toBe(first_id);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.closest('[data-layout-editor="layout"]')).not.toBeNull();

    // 2. Delete last build -> empty Layout build with the research chosen last
    await openNew('Delete build');
    await waitFor(() => expect(tabBuild()).not.toBe(first_id), SLOW);
    expect(editor()?.getAttribute('data-layout-editor')).toBe('layout');
    expect(page.layout?.build.entities).toEqual([]);
    expect(page.layout?.build.research.profile).toBe(chosen_research);
    cleanup();

    // 3. Listed build that was never saved -> empty Layout build with the research chosen last
    localStorage.clear();
    sessionStorage.clear();
    const other_research = selectOtherStartingResearch();
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({
        version: 1,
        builds: [
            { id: 'cable', name: 'Cable', item: itemRef('copper-cable'), createdAt: 1, openedAt: 2 },
            { id: 'unsaved', name: 'Draft', item: null, createdAt: 2, openedAt: 1 },
        ],
    }));
    localStorage.setItem(buildKey('cable'), JSON.stringify(cableBuild()));
    sessionStorage.setItem(TAB_BUILD_KEY, 'cable');
    await openPage();
    await openNew('Draft');
    await waitFor(() => expect(tabBuild()).toBe('unsaved'), SLOW);
    expect(editor()?.getAttribute('data-layout-editor')).toBe('layout');
    expect(page.layout?.build.entities).toEqual([]);
    expect(page.layout?.build.research.profile).toBe(other_research);
    cleanup();

    // 4. Reset build on a saved form build -> empty Layout build with starting research in Layout view, card back, Undo restores form
    localStorage.clear();
    sessionStorage.clear();
    const reset_research = selectOtherStartingResearch();
    const saved_form = withConfigFormat({
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 1 },
        machines: [{ id: 1, recipe: itemRef('iron-gear-wheel'), productivity: 0, crafting_speed: 1 }],
        inserters: [], belts: [], chests: [],
    });
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({
        version: 1,
        builds: [{ id: 'old-form', name: 'Old form', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 }],
    }));
    localStorage.setItem(buildKey('old-form'), JSON.stringify(saved_form));
    sessionStorage.setItem(TAB_BUILD_KEY, 'old-form');
    await openPage();
    expect(editor()).toBeNull();
    await click(header().getByLabelText('More options'));
    await click(menuItem('Reset build'));
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    expect(page.layout?.build.entities).toEqual([]);
    expect(page.layout?.build.research.profile).toBe(reset_research);
    expect(document.querySelector('#intro-card')).not.toBeNull();
    await click(await offeredUndo());
    await waitFor(() => expect(editor()).toBeNull(), SLOW);
    cleanup();

    // 5. Fallback on corrupt saved text -> empty Layout build with starting research
    localStorage.clear();
    sessionStorage.clear();
    const fallback_research = selectOtherStartingResearch();
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({
        version: 1,
        builds: [{ id: 'bad', name: null, item: null, createdAt: 1, openedAt: 1 }],
    }));
    localStorage.setItem(buildKey('bad'), '{not valid json');
    sessionStorage.setItem(TAB_BUILD_KEY, 'bad');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await openPage();
    expect(editor()?.getAttribute('data-layout-editor')).toBe('layout');
    expect(page.layout?.build.entities).toEqual([]);
    expect(page.layout?.build.research.profile).toBe(fallback_research);
});

it('opens Getting started from Results by switching to Configure and moves focus after the card on non-empty and narrow empty builds', async () => {
    await openCable();
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await click(generateButton());
    await waitFor(() => expect(header().getByRole('button', { name: 'Results' }).getAttribute('aria-pressed')).toBe('true'), SLOW);

    // More options > Getting started from Results switches to Configure and shows the card
    await click(header().getByLabelText('More options'));
    await click(menuItem('Getting started'));
    await waitFor(() => expect(header().getByRole('button', { name: 'Configure' }).getAttribute('aria-pressed')).toBe('true'), SLOW);
    const card = document.querySelector<HTMLElement>('#intro-card');
    expect(card).not.toBeNull();

    // Dismissing the card on a non-empty Layout build moves focus to the setpoint item field
    const hide = within(card!).getByRole('button', { name: 'Hide this introduction' });
    act(() => hide.focus());
    await click(hide);
    expect(document.querySelector('#intro-card')).toBeNull();
    expect(document.activeElement?.id).toBe('target-item');
    cleanup();

    // On a narrow screen (390 px) where nothing can be placed, Build by hand leaves focus on a useful element
    localStorage.clear();
    sessionStorage.clear();
    pageWidth(390);
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByRole('button', { name: 'Paste from Factorio' }), SLOW);
    const narrow_card = document.querySelector<HTMLElement>('#intro-card');
    expect(narrow_card).not.toBeNull();
    const by_hand = within(narrow_card!).getByRole('button', { name: 'Build by hand' });
    act(() => by_hand.focus());
    await click(by_hand);
    expect(document.querySelector('#intro-card')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.closest('[data-layout-editor="layout"]')).not.toBeNull();
});

it('opens an example directly in the Layout view on the first click without a Form/Layout choice', async () => {
    const manifest = [{
        id: 'copper-cable', file: 'copper-cable.json', item: itemRef('copper-cable'),
        items_per_second: 4, copies: 1, machines: 1, inserters: 4, belts: 0, chests: 3,
    }];
    vi.stubGlobal('fetch', async (url: string) => ({
        ok: true,
        text: async () => url.endsWith('index.json') ? JSON.stringify(manifest) : JSON.stringify(cableBuild()),
    }));
    await openPage();
    await click(within(document.querySelector<HTMLElement>('#intro-card')!).getByRole('button', { name: 'Try an example' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Try an example' }, SLOW));
    const row = await dialog.findByRole('button', { name: /Copper cable/i }, SLOW);
    expect(dialog.queryByRole('radiogroup', { name: 'Open in' })).toBeNull();
    await click(row);
    await waitFor(() => expect(page.layout?.build.entities.length).toBeGreaterThan(0), SLOW);
    expect(editor()?.getAttribute('data-layout-editor')).toBe('layout');
});

it('moves focus to the setpoint item after opening an example from the card with a delayed fetch, without stealing focus if moved elsewhere', async () => {
    const manifest = [{
        id: 'copper-cable', file: 'copper-cable.json', item: itemRef('copper-cable'),
        items_per_second: 4, copies: 1, machines: 1, inserters: 4, belts: 0, chests: 3,
    }];
    let deliver!: (text: string) => void;
    vi.stubGlobal('fetch', async (url: string) => {
        if (url.endsWith('index.json')) return { ok: true, text: async () => JSON.stringify(manifest) };
        const text = await new Promise<string>(resolve => { deliver = resolve; });
        return { ok: true, text: async () => text };
    });

    // 1. Focus Try an example on the card, pick Copper cable with a delayed fetch, wait for dialog close, then resolve
    await openPage();
    const opener = within(document.querySelector<HTMLElement>('#intro-card')!).getByRole('button', { name: 'Try an example' });
    act(() => opener.focus());
    await click(opener);
    const dialog = within(await screen.findByRole('dialog', { name: 'Try an example' }, SLOW));
    await click(await dialog.findByRole('button', { name: /Copper cable/i }, SLOW));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Try an example' })).toBeNull(), SLOW);
    // Simulate browser/MUI restoring focus to the opener on the card before the delayed fetch settles
    act(() => opener.focus());
    expect(document.activeElement).toBe(opener);
    await act(async () => { deliver(JSON.stringify(cableBuild())); });
    await waitFor(() => expect(page.layout?.build.entities.length).toBeGreaterThan(0), SLOW);
    await waitFor(() => expect(document.activeElement?.id).toBe('target-item'), SLOW);
    cleanup();

    // 2. If the user moves focus elsewhere during the delayed fetch, opening the example does not steal it
    localStorage.clear();
    sessionStorage.clear();
    await openPage();
    const opener2 = within(document.querySelector<HTMLElement>('#intro-card')!).getByRole('button', { name: 'Try an example' });
    act(() => opener2.focus());
    await click(opener2);
    const dialog2 = within(await screen.findByRole('dialog', { name: 'Try an example' }, SLOW));
    await click(await dialog2.findByRole('button', { name: /Copper cable/i }, SLOW));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Try an example' })).toBeNull(), SLOW);
    const more = header().getByLabelText('More options');
    act(() => more.focus());
    expect(document.activeElement).toBe(more);
    await act(async () => { deliver(JSON.stringify(cableBuild())); });
    await waitFor(() => expect(page.layout?.build.entities.length).toBeGreaterThan(0), SLOW);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(document.activeElement).toBe(more);
});

it('moves focus to a usable control when dismissing Getting started in Diagram view with a loaded example and no selection', async () => {
    await openCable();
    await click(header().getByRole('button', { name: /^Diagram$/ }));
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('diagram'), SLOW);
    await click(header().getByLabelText('More options'));
    await click(menuItem('Getting started'));
    const card = document.querySelector<HTMLElement>('#intro-card');
    expect(card).not.toBeNull();
    const hide = within(card!).getByRole('button', { name: 'Hide this introduction' });
    act(() => hide.focus());
    await click(hide);
    expect(document.querySelector('#intro-card')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.isConnected).toBe(true);
    expect(document.activeElement?.closest('[inert]')).toBeNull();
    expect(document.activeElement?.closest('[data-layout-editor="diagram"]')).not.toBeNull();
});

it('keeps an entityless Layout build with its settings and name when Build by hand is pressed', async () => {
    await openPage();
    const start_id = tabBuild();
    await act(async () => {
        page.updateSetpoint!('copies', 4);
        page.updateSetpoint!('items_per_second', 5);
        page.layout!.edit(build => ({ kind: 'edited', build: { ...build, advanced: { judged_start: 'cold' } }, placed: [], belt_notices: [] }));
        page.renameBuild!('My draft');
    });
    const no_research = researchTemplateOf('no-research')!;
    await act(async () => {
        page.layout!.setResearch({ profile: no_research.name, template: no_research.id, bonuses: no_research.bonuses });
    });
    await waitFor(() => expect(page.layout?.build.setpoint.copies).toBe(4), SLOW);

    // Ensure card is shown (Getting started) and press Build by hand
    if (!document.querySelector('#intro-card')) {
        await click(header().getByLabelText('More options'));
        await click(menuItem('Getting started'));
    }
    const card = document.querySelector<HTMLElement>('#intro-card')!;
    await click(within(card).getByRole('button', { name: 'Build by hand' }));

    expect(document.querySelector('#intro-card')).toBeNull();
    expect(tabBuild()).toBe(start_id);
    const index = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string; name: string | null }[] };
    expect(index.builds).toHaveLength(1);
    expect(index.builds[0].name).toBe('My draft');
    expect(page.layout?.build.setpoint.copies).toBe(4);
    expect(page.layout?.build.setpoint.items_per_second).toBe(5);
    expect(page.layout?.build.advanced?.judged_start).toBe('cold');
    expect(page.layout?.build.research.profile).toBe(no_research.name);
    expect(document.querySelector('[data-message]')).toBeNull();
});

it('makes an untouched empty Layout follow Research profiles without Undo, keeping storage in step, while a touched build never changes by itself', async () => {
    const manifest = [{
        id: 'copper-cable', file: 'copper-cable.json', item: itemRef('copper-cable'),
        items_per_second: 4, copies: 1, machines: 1, inserters: 4, belts: 0, chests: 3,
    }];
    vi.stubGlobal('fetch', async (url: string) => ({
        ok: true,
        text: async () => url.endsWith('index.json') ? JSON.stringify(manifest) : JSON.stringify(cableBuild()),
    }));

    // 1. Fresh untouched empty Layout follows choosing another profile and editing a custom profile in use
    await openPage();
    const start_id = tabBuild();
    expect(page.layout?.build.research.profile).toBe('All research');

    await click(header().getByLabelText('More options'));
    await click(menuItem('Research profiles…'));
    const dialog = await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW);
    await act(async () => { fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'Profile' })); });
    await click(await screen.findByRole('option', { name: /No research/ }, SLOW));
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('No research'), SLOW);
    expect(page.layout?.can_undo).toBe(false);
    expect(document.querySelector('[data-message]')).toBeNull();
    expect(JSON.parse(localStorage.getItem(buildKey(start_id))!).research.profile).toBe('No research');

    // Create a custom profile and edit one of its numbers while the build is still untouched
    await click(within(dialog).getByRole('button', { name: 'New' }));
    const create = await screen.findByRole('dialog', { name: 'New research profile' }, SLOW);
    await act(async () => { fireEvent.change(within(create).getByRole('textbox', { name: 'Name' }), { target: { value: 'My game' } }); });
    await click(within(create).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('My game'), SLOW);
    const mining = within(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'Mining productivity' });
    await act(async () => {
        fireEvent.focus(mining);
        fireEvent.change(mining, { target: { value: '50' } });
        fireEvent.blur(mining);
    });
    await waitFor(() => expect(page.layout?.build.research.bonuses.mining_drill_productivity_bonus).toBe(50), SLOW);
    expect(page.layout?.can_undo).toBe(false);
    expect(JSON.parse(localStorage.getItem(buildKey(start_id))!).research.bonuses.mining_drill_productivity_bonus).toBe(50);
    await click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Research profiles' })).toBeNull(), SLOW);

    // A later example replaces the untouched empty Layout in place instead of leaving it as a second build
    await click(within(document.querySelector<HTMLElement>('#intro-card')!).getByRole('button', { name: 'Try an example' }));
    const examples = within(await screen.findByRole('dialog', { name: 'Try an example' }, SLOW));
    await click(await examples.findByRole('button', { name: /Copper cable/i }, SLOW));
    await waitFor(() => expect(page.layout?.build.entities.length).toBeGreaterThan(0), SLOW);
    expect(tabBuild()).toBe(start_id);
    expect((JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: unknown[] }).builds).toHaveLength(1);
    cleanup();

    // 2. A touched empty Layout build never changes its research when Research profiles changes
    localStorage.clear();
    sessionStorage.clear();
    await openPage();
    expect(page.layout?.build.research.profile).toBe('All research');
    await act(async () => { page.updateSetpoint!('copies', 4); });
    await waitFor(() => expect(page.layout?.build.setpoint.copies).toBe(4), SLOW);
    await click(header().getByLabelText('More options'));
    await click(menuItem('Research profiles…'));
    const dialog2 = await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW);
    await act(async () => { fireEvent.mouseDown(within(dialog2).getByRole('combobox', { name: 'Profile' })); });
    await click(await screen.findByRole('option', { name: /No research/ }, SLOW));
    await click(within(dialog2).getByRole('button', { name: 'Close' }));
    expect(page.layout?.build.research.profile).toBe('All research');
    cleanup();

    // 3. Naming a followed empty draft persists its visible research (and custom bonuses) across reload
    localStorage.clear();
    sessionStorage.clear();
    await openPage();
    const draft_id = tabBuild();
    await click(header().getByLabelText('More options'));
    await click(menuItem('Research profiles…'));
    const dialog3 = await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW);
    await click(within(dialog3).getByRole('button', { name: 'New' }));
    const create3 = await screen.findByRole('dialog', { name: 'New research profile' }, SLOW);
    await act(async () => { fireEvent.change(within(create3).getByRole('textbox', { name: 'Name' }), { target: { value: 'Custom draft' } }); });
    await click(within(create3).getByRole('button', { name: 'Create' }));
    const mining3 = within(dialog3).getByRole<HTMLInputElement>('spinbutton', { name: 'Mining productivity' });
    await act(async () => {
        fireEvent.focus(mining3);
        fireEvent.change(mining3, { target: { value: '25' } });
        fireEvent.blur(mining3);
    });
    await waitFor(() => expect(page.layout?.build.research.bonuses.mining_drill_productivity_bonus).toBe(25), SLOW);
    await click(within(dialog3).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Research profiles' })).toBeNull(), SLOW);

    await openNew('Rename build…');
    const rename = await screen.findByRole('dialog', { name: 'Rename build' }, SLOW);
    await act(async () => { fireEvent.change(within(rename).getByRole('textbox'), { target: { value: 'Named draft' } }); });
    await click(within(rename).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rename build' })).toBeNull(), SLOW);

    // Reload: the named draft keeps the research it showed when named, and no longer follows later profile changes
    cleanup();
    await openPage();
    expect(tabBuild()).toBe(draft_id);
    expect(page.layout?.build.research.profile).toBe('Custom draft');
    expect(page.layout?.build.research.bonuses.mining_drill_productivity_bonus).toBe(25);
    await click(header().getByLabelText('More options'));
    await click(menuItem('Research profiles…'));
    const dialog4 = await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW);
    await act(async () => { fireEvent.mouseDown(within(dialog4).getByRole('combobox', { name: 'Profile' })); });
    await click(await screen.findByRole('option', { name: /All research/ }, SLOW));
    await click(within(dialog4).getByRole('button', { name: 'Close' }));
    expect(page.layout?.build.research.profile).toBe('Custom draft');
});

it('keeps followed research on an unnamed empty draft across reload and continues following', async () => {
    await openPage();
    expect(page.layout?.build.research.profile).toBe('All research');
    await click(header().getByLabelText('More options'));
    await click(menuItem('Research profiles…'));
    const dialog = await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW);
    await act(async () => { fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'Profile' })); });
    await click(await screen.findByRole('option', { name: /No research/ }, SLOW));
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('No research'), SLOW);
    await click(within(dialog).getByRole('button', { name: 'Close' }));

    // Reload without naming or editing
    cleanup();
    await openPage();
    expect(page.layout?.build.research.profile).toBe('No research');

    // Still untouched, so it continues following
    await click(header().getByLabelText('More options'));
    await click(menuItem('Research profiles…'));
    const dialog2 = await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW);
    await act(async () => { fireEvent.mouseDown(within(dialog2).getByRole('combobox', { name: 'Profile' })); });
    await click(await screen.findByRole('option', { name: /All research/ }, SLOW));
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('All research'), SLOW);
});

it('keeps followed research on an unnamed empty draft across switching away and back and continues following', async () => {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({
        version: 1,
        builds: [
            { id: 'draft', name: null, item: null, createdAt: 1, openedAt: 2 },
            { id: 'other', name: 'Cable', item: itemRef('copper-cable'), createdAt: 2, openedAt: 1 },
        ],
    }));
    localStorage.setItem(buildKey('other'), JSON.stringify(cableBuild()));
    sessionStorage.setItem(TAB_BUILD_KEY, 'draft');
    await openPage();
    expect(tabBuild()).toBe('draft');
    expect(page.layout?.build.research.profile).toBe('All research');

    await click(header().getByLabelText('More options'));
    await click(menuItem('Research profiles…'));
    const dialog = await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW);
    await act(async () => { fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'Profile' })); });
    await click(await screen.findByRole('option', { name: /No research/ }, SLOW));
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('No research'), SLOW);
    await click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Research profiles' })).toBeNull(), SLOW);

    // Switch away to Cable and back to the unnamed draft
    await openNew('Cable');
    await waitFor(() => expect(tabBuild()).toBe('other'), SLOW);
    await openNew('Untitled build');
    await waitFor(() => expect(tabBuild()).toBe('draft'), SLOW);
    expect(page.layout?.build.research.profile).toBe('No research');

    // Still untouched, so it continues following
    await click(header().getByLabelText('More options'));
    await click(menuItem('Research profiles…'));
    const dialog2 = await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW);
    await act(async () => { fireEvent.mouseDown(within(dialog2).getByRole('combobox', { name: 'Profile' })); });
    await click(await screen.findByRole('option', { name: /All research/ }, SLOW));
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('All research'), SLOW);
});

it('keeps two tabs on the same untouched draft free of conflicts when following research and never overwrites another tab edit or writes in no-save mode', async () => {
    // 1. Another tab selects No research and saves the followed draft: this tab follows without raising a conflict (both event orders)
    await openPage();
    const id = tabBuild();
    const no_research = researchTemplateOf('no-research')!;
    const all_research = researchTemplateOf('all-finite-research')!;
    const followed_no_text = JSON.stringify({
        format: '3.0',
        setpoint: { item: null, items_per_second: 1, copies: 1 },
        research: { profile: no_research.name, template: no_research.id, bonuses: no_research.bonuses },
        entities: [],
    });
    const store = openProfileStore(page_local);
    store.select('no-research');
    localStorage.setItem(buildKey(id), followed_no_text);
    act(() => {
        window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: PROFILES_KEY }));
        window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: buildKey(id), newValue: followed_no_text }));
    });
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('No research'), SLOW);
    expect(document.querySelector('[data-message]')).toBeNull();

    // Reverse order: buildKey event arrives before PROFILES_KEY event
    const followed_all_text = JSON.stringify({
        format: '3.0',
        setpoint: { item: null, items_per_second: 1, copies: 1 },
        research: { profile: all_research.name, template: all_research.id, bonuses: all_research.bonuses },
        entities: [],
    });
    store.select('all-finite-research');
    localStorage.setItem(buildKey(id), followed_all_text);
    act(() => {
        window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: buildKey(id), newValue: followed_all_text }));
        window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: PROFILES_KEY }));
    });
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('All research'), SLOW);
    expect(document.querySelector('[data-message]')).toBeNull();

    // 2. Another tab saved a real edit to this build before profiles changed: following must NEVER overwrite the other tab's edit
    const other_tab_edit = JSON.stringify(cableBuild());
    localStorage.setItem(buildKey(id), other_tab_edit);
    store.select('no-research');
    act(() => {
        window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: PROFILES_KEY }));
    });
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('No research'), SLOW);
    expect(localStorage.getItem(buildKey(id))).toBe(other_tab_edit);
    cleanup();

    // 3. In no-save mode (newer-site list), following writes nothing to storage
    localStorage.clear();
    sessionStorage.clear();
    const newer_index = JSON.stringify({
        version: 2,
        builds: [{ id: 'open', name: null, item: null, createdAt: 1, openedAt: 1 }],
    });
    localStorage.setItem(LIBRARY_KEY, newer_index);
    sessionStorage.setItem(TAB_BUILD_KEY, 'open');
    await openPage();
    expect(localStorage.getItem(buildKey('open'))).toBeNull();
    await click(header().getByLabelText('More options'));
    await click(menuItem('Research profiles…'));
    const dialog = await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW);
    await act(async () => { fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'Profile' })); });
    await click(await screen.findByRole('option', { name: /No research/ }, SLOW));
    await waitFor(() => expect(page.layout?.build.research.profile).toBe('No research'), SLOW);
    expect(localStorage.getItem(buildKey('open'))).toBeNull();
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(newer_index);
});

it('shows the introduction card again after deleting the last build even if New build hid it earlier in the visit, unless dismissed', async () => {
    await openCable();
    const first_id = tabBuild();
    await openNew('New build');
    await waitFor(() => expect(tabBuild()).not.toBe(first_id), SLOW);
    expect(document.querySelector('#intro-card')).toBeNull();

    // Delete the new build (switches back to Cable), then delete Cable (last build deleted!)
    await openNew('Delete build');
    await waitFor(() => expect(tabBuild()).toBe(first_id), SLOW);
    await openNew('Delete build');
    await waitFor(() => expect(tabBuild()).not.toBe(first_id), SLOW);
    expect(document.querySelector('#intro-card')).not.toBeNull();

    // Once the user chooses "Hide this introduction", deleting the last build keeps the card hidden
    await click(within(document.querySelector<HTMLElement>('#intro-card')!).getByRole('button', { name: 'Hide this introduction' }));
    expect(document.querySelector('#intro-card')).toBeNull();
    const hidden_id = tabBuild();
    await openNew('Delete build');
    await waitFor(() => expect(tabBuild()).not.toBe(hidden_id), SLOW);
    expect(document.querySelector('#intro-card')).toBeNull();
});

it('switches to a fitting view when Load other tab version changes between a form build and a Layout build', async () => {
    const saved_form = withConfigFormat({
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 1 },
        machines: [{ id: 1, recipe: itemRef('iron-gear-wheel'), productivity: 0, crafting_speed: 1 }],
        inserters: [], belts: [], chests: [],
    });

    // 1. Form build in List view -> other tab saves Layout build -> loads in Layout view, Undo returns to Form in List view
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({
        version: 1,
        builds: [{ id: 'swap-1', name: 'Swap', item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 }],
    }));
    localStorage.setItem(buildKey('swap-1'), JSON.stringify(saved_form));
    sessionStorage.setItem(TAB_BUILD_KEY, 'swap-1');
    await openPage();
    expect(editor()).toBeNull();

    const layout_text = JSON.stringify(cableBuild());
    localStorage.setItem(buildKey('swap-1'), layout_text);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: buildKey('swap-1'), newValue: layout_text })); });
    await click(await screen.findByRole('button', { name: LOAD_OTHER_TAB_LABEL }, SLOW));
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    await click(await offeredUndo());
    await waitFor(() => expect(editor()).toBeNull(), SLOW);
    cleanup();

    // 2. Layout build in Layout view -> other tab saves Form build -> loads in List view, Undo returns to Layout in Layout view
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({
        version: 1,
        builds: [{ id: 'swap-2', name: 'Swap', item: itemRef('copper-cable'), createdAt: 1, openedAt: 1 }],
    }));
    localStorage.setItem(buildKey('swap-2'), layout_text);
    sessionStorage.setItem(TAB_BUILD_KEY, 'swap-2');
    await openPage();
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);

    const form_text = JSON.stringify(saved_form);
    localStorage.setItem(buildKey('swap-2'), form_text);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: buildKey('swap-2'), newValue: form_text })); });
    await click(await screen.findByRole('button', { name: LOAD_OTHER_TAB_LABEL }, SLOW));
    await waitFor(() => expect(editor()).toBeNull(), SLOW);
    await waitFor(() => expect(screen.getByRole('button', { name: 'List view' }).getAttribute('aria-pressed')).toBe('true'), SLOW);
    await click(await offeredUndo());
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
});
