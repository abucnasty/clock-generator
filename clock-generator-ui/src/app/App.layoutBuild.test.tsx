// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { setEntityAdditions } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { cableLayout } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

// The whole page mounts on the real worker, which reads each build; only the clocks of a run are made up.
vi.setConfig({ testTimeout: 30_000 });
const { build: cableBuild, edit_data, text: cable_text } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
/** What each read of the build waits for before the worker answers it */
let beforeRead: () => Promise<void>;
/** What the page gives its editor, which these edits go through */
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { layout: Form['layout']; renameBuild: Form['library']['renameBuild'] | null } => ({ layout: null, renameBuild: null }));
vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => {
        const form = original.useConfigForm(...args);
        page.layout = form.layout;
        page.renameBuild = form.library.renameBuild;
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
                    send({ type: 'planned', runId: message.runId, comparisonConfig: message.config, primarySignature: 'primary', admission: planAdmission(message),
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
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    beforeRead = async () => {};
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const header = () => within(document.querySelector('header')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const saved = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!)) ?? '{}') as unknown;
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

it('opens a file of a build saved as its blueprint under its name, takes it back, and writes the same file again', async () => {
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
    await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Save configuration file'));
    const written = await blobs[0].text();
    expect(JSON.parse(written)).toEqual(file);
    expect(Object.keys(JSON.parse(written) as object).slice(0, 2)).toEqual(['format', 'name']);

    // an edit ends the offer to put the build before the file back: the build has its own Undo from here on
    await openFile(JSON.stringify(cableBuild(2)));
    await offeredUndo();
    await setSpeed(99);
    expect(message()).not.toContain('Undo');
});

it('refuses a file whose build the engine does not read, and leaves the open build', async () => {
    await openPage();
    const before = saved();
    await openFile(JSON.stringify({ ...cableBuild(), additions: { entities: { 999: { crafting_speed: 2 } } } }));
    await waitFor(() => expect(message()).toContain('Could not open that file: The blueprint of the build has no entity 999.'), SLOW);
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
    expect(generateButton().disabled).toBe(false);

    await act(async () => { page.layout!.undo(); });
    await waitFor(() => expect(stale()).toBeNull(), SLOW);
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

it('takes the name back also when the opened file holds the same build', async () => {
    await openPage();
    for (const name of ['Cable one', 'Cable two']) {
        await openFile(JSON.stringify({ ...cableBuild(), name }));
        await waitFor(() => expect(header().getByText(name)).toBeTruthy(), SLOW);
    }
    await click(await offeredUndo());
    await waitFor(() => expect(header().getByText('Cable one')).toBeTruthy(), SLOW);
});

it.each([['saved as its blueprint', () => cableBuild(2)], ['saved as its rows', () => ({ format: 2, setpoint: cableBuild().setpoint, machines: [], inserters: [], belts: [], chests: [] })]])(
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
        expect(saved()).toMatchObject({ format: 3, setpoint: { items_per_second: 4 }, additions: { entities: { 1: { crafting_speed: 12.5 } } } });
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

it('starts a build in the Layout view or in the form, as the user chooses, and Reset keeps the choice', async () => {
    await openPage();
    expect(editor()).toBeNull();
    await click(screen.getByText('Build in the Layout view', { selector: 'button' }));
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(saved()).toMatchObject({ format: 3, blueprint: { entities: [] }, setpoint: { item: null } });
    expect(message()).toContain('Empty layout opened.');

    const openNew = async (name: string) => {
        await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
        await click(menuItem(name));
    };
    await openNew('New build');
    await waitFor(() => expect(editor()).toBeNull(), SLOW);
    await openNew('New build in the Layout view');
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    expect(saved()).toMatchObject({ format: 3 });

    await openFile(JSON.stringify(cableBuild()));
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await click(header().getByLabelText('More options'));
    await click(menuItem('Reset configuration'));
    expect(saved()).toMatchObject({ format: 3, blueprint: { entities: [] }, research: cableBuild().research });
    await click(await offeredUndo());
    await waitFor(() => expect(saved()).toEqual(cableBuild()), SLOW);
});

it('opens a paste in the Layout view, where an edit changes its rows, and Undo of the message goes back to the form', async () => {
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(cable_text);
    await openPage();
    const before = saved();
    await click(header().getByText('Paste from Factorio'));
    const edit = () => screen.getByText('Edit in the Layout view', { selector: 'button' }) as HTMLButtonElement;
    await waitFor(() => expect(edit().disabled).toBe(false), SLOW);
    // a part of the paste is no whole blueprint
    const machines = within(document.querySelector<HTMLElement>('[role="dialog"]')!).getAllByRole('checkbox').find(box => /machines/i.test(box.closest('label')?.textContent ?? ''))!;
    await click(machines);
    expect(edit().disabled).toBe(true);
    await click(machines);
    await waitFor(() => expect(edit().disabled).toBe(false), SLOW);
    await click(edit());
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(editor()).not.toBeNull();
    expect(saved()).toMatchObject({ format: 3, blueprint: cableBuild().blueprint, setpoint: { item: cableBuild().setpoint.item } });

    await click(await offeredUndo());
    await waitFor(() => expect(saved()).toEqual(before), SLOW);
    expect(editor()).toBeNull();
    expect(screen.getByText('Build by hand', { selector: 'button' })).toBeTruthy();
});
