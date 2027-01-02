// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Config } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type * as Configuration from '@/features/configuration';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { SAMPLE_BLUEPRINT } from '@/test/pastedBuild';
import { showForm } from '@/test/openForm';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

// These tests mount the full page on the real worker and can check a build on a shared CI runner.
vi.setConfig({ testTimeout: 20_000 });

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
/** What a kind of question waits for before the worker answers it */
const held = new Map<EngineQuery['kind'], Promise<void>>();
vi.mock('@/features/configuration', async (importOriginal) => {
    const original = await importOriginal<typeof Configuration>();
    const { withSavedForm } = await import('@/test/openForm');
    return { ...original, useConfigForm: withSavedForm(original.useConfigForm) };
});
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        await held.get(query.kind);
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return response.answer;
    },
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                const answer = message.type === 'initialize' ? Promise.resolve<WorkerResponse>({ type: 'initialized' }) : worker(message);
                void answer.then(data => port.onmessage?.({ data }));
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));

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

let blobs: Blob[];
beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    blobs = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:saved'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    localStorage.clear();
    sessionStorage.clear();
    held.clear();
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const header = () => within(document.querySelector('header')!);
const choose = async (menu: string | RegExp, entry: string) => {
    await click(header().getByLabelText(menu));
    await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText(entry));
};
const activeKey = () => buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!);
const stored = () => JSON.parse(localStorage.getItem(activeKey()) ?? '{}') as Config;
/** The build as the browser holds it, once `ready` */
const storedOnce = (ready: (build: Config) => void) => waitFor(() => { ready(stored()); return stored(); }, { timeout: 5000 });

const pasted_build = { blueprint: SAMPLE_BLUEPRINT };
const changed_build = { ...pasted_build, changed: true };

/** One circuit assembler pasted with iron plates on one lane of its belt: the copper cable has no way in */
const circuits = (): Config => ({
    setpoint: { item: itemRef('electronic-circuit'), items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: itemRef('electronic-circuit'), crafting_speed: 1, productivity: 0, entity_number: 11 }],
    inserters: [
        { id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 1, entity_number: 21 },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 1, entity_number: 22 },
    ],
    belts: [{ id: 1, type: 'transport-belt', entity_number: 31, lanes: [{ ingredient: itemRef('iron-plate'), stack_size: 1 }, { ingredient: null, stack_size: 1 }] }],
    chests: [{ id: 1, type: 'car', entity_number: 41 }],
    research: {
        profile: 'No research', template: 'no-research',
        bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
        base: { machines: [], drills: [], silos: [], inserters: [{ id: 1 }, { id: 2 }], belts: [{ id: 1 }] },
    },
    pasted_build,
} as unknown as Config);

async function openPage() {
    render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
}
async function openForm(build: Config) {
    await showForm(build);
    await click(screen.getByLabelText('List view'));
    return storedOnce(build => expect(build.pasted_build).toEqual(pasted_build));
}
async function openCircuits(build = circuits()) {
    await openPage();
    return openForm(build);
}
const undo = async () => click(await waitFor(() => within(document.querySelector<HTMLElement>('[data-message]')!).getByRole('button', { name: 'Undo' }), { timeout: 5000 }));
/** Picks one of the repairs that Build check offers for the missing copper cable */
async function repair(name: string) {
    await click(await screen.findByRole('button', { name: /^(?:Other options|Add source)…$/ }, { timeout: 10_000 }));
    await click(await screen.findByRole('menuitem', { name }));
}

it('leaves the build as pasted when a repair puts the item on an empty lane, and marks it when a repair adds an inserter', async () => {
    await openCircuits();
    await repair('Put it on the empty lane of Belt 1');
    const filled = await storedOnce(build => expect(build.belts[0].lanes[1].ingredient).toEqual(itemRef('copper-cable')));
    expect(filled.pasted_build).toEqual(pasted_build);
    await undo();
    await storedOnce(build => expect(build.belts[0].lanes[1].ingredient).toBeNull());

    await repair('Add a new belt + inserter');
    const added = await storedOnce(build => expect(build.belts).toHaveLength(2));
    expect(added.pasted_build).toEqual(changed_build);
    expect([...added.inserters, ...added.belts].map(row => row.entity_number)).toEqual([21, 22, undefined, 31, undefined]);
    await undo();
    expect((await storedOnce(build => expect(build.belts).toHaveLength(1))).pasted_build).toEqual(pasted_build);
});

it('keeps the mark of an edit through a reload and a configuration file, and Undo takes it back', async () => {
    await openCircuits();
    await click(await screen.findByRole('button', { name: 'Delete Inserter 2' }));
    await storedOnce(build => expect(build.pasted_build).toEqual(changed_build));
    await undo();
    await storedOnce(build => expect(build.pasted_build).toEqual(pasted_build));

    await click(await screen.findByRole('button', { name: 'Delete Inserter 2' }));
    await storedOnce(build => expect(build.pasted_build).toEqual(changed_build));
    cleanup();
    await openPage();
    await waitFor(() => expect(document.body.textContent).toContain('Inserters (1)'), { timeout: 5000 });
    expect(stored().pasted_build).toEqual(changed_build);
    await choose('More options', 'Save build file');
    await waitFor(() => expect(blobs).toHaveLength(1));
    expect((JSON.parse(await blobs[0].text()) as Config).pasted_build).toEqual(changed_build);
});

async function chooseAllResearch() {
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Research profile' }));
    await click(await screen.findByRole('option', { name: /^All research/ }));
}

it('leaves the build as pasted when another research profile gives its values, and Undo takes them back', async () => {
    const before = await openCircuits();
    await chooseAllResearch();
    await click(await screen.findByRole('button', { name: "Use the profile's" }, { timeout: 5000 }));
    const researched = await storedOnce(build => expect(build.research?.profile).toBe('All research'));
    expect(researched.belts[0].lanes[0].stack_size).toBe(4);
    expect(researched.inserters[0].stack_size).toBeGreaterThan(1);
    expect(researched.pasted_build).toEqual(pasted_build);
    await undo();
    expect(stored()).toEqual(before);
});

/** The circuits with the numbers of their profile: none is changed by hand */
const unedited = (): Config => {
    const build = circuits();
    return { ...build, inserters: build.inserters.map(row => ({ ...row, stack_size: 5 })) };
};
/** Holds the worker's answers to a kind of question until the function that it gives is called */
function hold(kind: EngineQuery['kind']) {
    let letGo!: () => void;
    held.set(kind, new Promise(resolve => { letGo = resolve; }));
    return letGo;
}
/** Lets held answers go in this order; the page has all of them before it shows what they change */
const release = (...answers: (() => void)[]) => act(async () => {
    held.clear();
    for (const letGo of answers) letGo();
    // the worker answers in order: once it has answered this, the held answers have reached the page
    await Promise.resolve();
    await worker({ type: 'query', requestId: 1, query: { kind: 'lookups' } });
});

it('puts another research profile on in one step, which Undo takes back', async () => {
    const before = await openCircuits(unedited());
    await chooseAllResearch();
    await storedOnce(build => expect(build.research?.profile).toBe('All research'));
    expect(screen.getByText('Research profile set to "All research".')).toBeDefined();
    await undo();
    expect(stored()).toEqual(before);
});

it('keeps a rate typed before the answer to a research profile comes, and Undo takes back the rate alone', async () => {
    const before = await openCircuits(unedited());
    const research = hold('apply-research');
    await chooseAllResearch();
    const rate = screen.getByLabelText(/^Items per Second/);
    await act(async () => { fireEvent.change(rate, { target: { value: '0.5' } }); fireEvent.blur(rate); });
    await release(research);
    expect(stored()).toEqual({ ...before, setpoint: { ...before.setpoint, items_per_second: 0.5 } });
    expect(screen.getByRole('combobox', { name: 'Research profile' }).textContent).toBe('No research');
    await undo();
    expect(stored()).toEqual(before);
});

it.each(['shown', 'opened but not shown yet'])('writes no late research profile into another build that is %s, also after a reload', async state => {
    await openPage();
    const other = await storedOnce(build => expect(build).toHaveProperty('format', '3.0'));
    const other_key = activeKey();
    await choose(/^Build: /, 'New build');
    const left = await openForm({ ...unedited(), setpoint: { ...circuits().setpoint, copies: 3 } });
    const left_key = activeKey();
    const opening = hold('layout-read'), research = hold('apply-research');
    await chooseAllResearch();
    await click(header().getByLabelText(/^Build: /));
    await click(screen.getByRole('menuitemradio', { checked: false }));
    if (state === 'shown') await release(opening);
    await release(opening, research);
    expect(activeKey()).toBe(other_key);
    expect(stored()).toEqual(other);
    expect(JSON.parse(localStorage.getItem(left_key)!)).toEqual(left);
    cleanup();
    await openPage();
    await waitFor(() => expect(activeKey()).toBe(other_key), { timeout: 5000 });
    expect(stored()).toEqual(other);
    expect(JSON.parse(localStorage.getItem(left_key)!)).toEqual(left);
});

it('keeps the stored blueprint with its rows over a reload, and takes both back in one Undo of a Reset', async () => {
    const before = await openCircuits();
    cleanup();
    await openPage();
    await waitFor(() => expect(document.body.textContent).toContain('Inserters (2)'), { timeout: 5000 });
    expect(stored()).toEqual(before);
    await choose('More options', 'Reset build');
    await storedOnce(build => expect(build).not.toHaveProperty('pasted_build'));
    await undo();
    await storedOnce(build => expect(build).toEqual(before));
});
