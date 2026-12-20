// @vitest-environment happy-dom
import { planAdmission } from './test/planAdmission';
import { act, cleanup, fireEvent, isInaccessible, render, screen, within } from '@testing-library/react';
import { ConfigSchema, type Config, type ConfigValidation, type OutputTransferSummary, type SerializableMachineFacts } from 'clock-generator/browser';
import { itemRef as fixtureItem, reasonString, recipeRef, sameItem, type ItemRef } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from '../../clock-generator/resources/data-filtered.json?raw';
import cultivation from '../../clock-generator/resources/config-samples/gleba/iron-bacteria/iron-bacteria-380-cultivation.json?raw';
import App from './App';
import { proof } from './test/proofFixture';
import { EntityEditDialog } from './components/EntityEditDialog';
import { MessageProvider } from './components/Messages';
import * as simulationWorkerState from './hooks/simulationWorkerState';
import { serializeConfig } from './hooks/usePersistedConfigForm';
import { AUTOMATION_240, viewsOf } from './test/checkedLanesFixtures';
import { core_assets } from './test/coreWasm';
import { belt, build, infinityChest, inserter, machine, names, show } from './test/fixtures';
import { straightTurboPickup } from './test/straightTurboPickup';
import { TARGET_ITEM_NAME } from './utils/a11yLabels';
import { buildKey, LEGACY_BUILD_KEY, TAB_BUILD_KEY } from './utils/buildLibrary';
import { contextKeyOf, readBuildViewContext, writeBuildViewContext } from './utils/buildViewContext';
import { encodeShareLink } from './utils/shareLink';
import { parseFormConfig } from './worker/formConfig';
import type { ClockAlternativeView, EngineAnswers, EngineQuery, ValidationFailedResponse, WorkerRequest, WorkerResponse } from './worker/types';

/** The plan of the check the worker passes */
const VALIDATION: ConfigValidation = { counts: 'made', output_swings_per_cycle: 2, cycle_ticks: 60, used_lcm: 1, window_cycle_ticks: 60, transfer_plan: { entities: [], computed_lcm: 1 } };

type Validate = Extract<WorkerRequest, { type: 'validate' }>;

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let answerQuery: ((query: EngineQuery) => Promise<unknown>) | undefined;
let validate: (request: Validate) => WorkerResponse | Promise<WorkerResponse>;
let planned_view: ClockAlternativeView | undefined;
let planned_short_view: ClockAlternativeView | undefined;
let publishOrdinary: (() => void) | undefined;
const saveClock = vi.hoisted(() => vi.fn());
let failPlan: (() => void) | undefined;
let finishProof: (() => void) | undefined;
const planBuild = vi.fn<(request: Extract<WorkerRequest, { type: 'plan' }>) => void>();
const validateBuild = vi.fn((request: Validate) => worker(request));

vi.mock('./worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('./worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (answerQuery && ['config-file', 'lookups', 'machine-facts'].includes(query.kind)) return answerQuery(query);
        if (query.kind === 'config-file') {
            const read = parseFormConfig(ConfigSchema, query.config);
            if (!read.success) throw read.error;
            return read.data;
        }
        if (query.kind === 'saved-config') {
            const { format: _format, ...form } = query.config as Record<string, unknown>;
            void _format;
            return { problem: null, form };
        }
        if (query.kind === 'lookups') return queryWorker(query);
        if (query.kind === 'inserter-coverage' && validate === validateBuild) return queryWorker(query);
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
                if (message.type === 'validate') void Promise.resolve(validate(message)).then(send);
                if (message.type === 'priced-proof') {
                    finishProof = () => send({ type: 'priced-proof-completed', runId: message.runId, identity: message.identity, proof });
                }
                if (message.type === 'short-period') {
                    send({ type: 'short-period-completed', runId: message.runId,
                        run: planned_short_view ? { signature: 'short', alternatives: [planned_short_view] } : null });
                }
                if (message.type === 'plan') {
                    planBuild(message);
                    failPlan = () => send({ type: 'error', runId: message.runId, message: 'Held plan failed' });
                    if (planned_short_view) {
                        publishOrdinary = () => {
                            const ordinary = { ...clock(false), id: 'ordinary', blueprintString: 'ordinary-blueprint' };
                            send({ type: 'planned', runId: message.runId, comparisonConfig: message.config, primarySignature: 'primary',
                                context: { swings: 2, primary_stable: true, window_cycle_ticks: 60 },
                                assumptions: { startDependenceRequested: false },
                                tasks: [{ id: 'pending', label: 'Pending clock', only_when_needed: false }] });
                            send({ type: 'primary-completed', runId: message.runId, primary: { signature: 'primary', alternatives: [ordinary] } });
                        };
                    }
                    if (planned_view) {
                        send({ type: 'planned', runId: message.runId, comparisonConfig: message.config, primarySignature: 'primary',
                            context: { swings: 2, primary_stable: true, window_cycle_ticks: 60 },
                            assumptions: { startDependenceRequested: false }, tasks: [] });
                        send({ type: 'primary-completed', runId: message.runId, primary: { signature: 'primary', alternatives: [planned_view] } });
                    }
                }
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./utils/resultsStore', () => ({
    openResultsStore: async () => ({ entries: () => [], put: saveClock, setPick: async () => {} }),
    readShownMarker: () => null, writeShownMarker: () => {},
}));

// Share the real worker for engine answers. The app's worker double controls when a Check or plan replies.
beforeAll(async () => {
    const responses = new Map<number | undefined, WorkerResponse>();
    const port = {
        postMessage: (response: WorkerResponse) => responses.set('requestId' in response ? response.requestId : undefined, response),
        onmessage: null as null | ((event: { data: WorkerRequest }) => Promise<void>),
    };
    vi.stubGlobal('self', port);
    try {
        await import('./worker/simulation.worker');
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

beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    answerQuery = undefined;
    planned_view = undefined;
    planned_short_view = undefined;
    publishOrdinary = undefined;
    validate = request => ({ type: 'validated', requestId: request.requestId, validation: VALIDATION });
    validateBuild.mockClear();
    planBuild.mockClear();
    saveClock.mockClear();
    failPlan = undefined;
    finishProof = undefined;
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** A clock as the worker posts it: with its blueprint, and with no enable windows when `none` */
function clock(none: boolean): ClockAlternativeView {
    const view = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];
    // the parts of a posted clock a kept result does not carry, empty
    const history = { total_duration_ticks: 60, entities: [] };
    return { ...view, blueprintString: '0eNoBAAAA', install: { book: false, wiring: [], drills: [], lines: {} }, transferHistory: history, stateTransitionHistory: history,
        clockWindows: none ? {} : { 'inserter:1': [{ start: 0, end: 5 }] },
        ranking: { ...view.ranking, ...(none && { no_enable_windows: true }) } } as unknown as ClockAlternativeView;
}
function saveGearBuild(deeper = false) {
    // a gear wheel from a belt of iron plates into a chest
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({
        overrides: deeper ? { search_for_fewer_wake_ups: true } : undefined,
        machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
        inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
    })));
}

/** Opens the page on its saved build and generates; gives once the clock is on screen */
async function generated(view: ClockAlternativeView) {
    saveGearBuild(view.proofIdentity !== undefined);
    planned_view = view;
    const page = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    const header = within(page.container.querySelector('header')!);
    await act(async () => { fireEvent.click(header.getByText('Generate', { selector: 'button' })); });
    expect(page.container.querySelector('[data-clock-header] [data-clock-name]')).not.toBeNull();
}

const installGuide = () => screen.queryByRole('button', { name: 'Install guide' });
const copyAction = () => Array.from(document.querySelectorAll('button, [role="button"]'))
    .filter(button => /^Copy/.test(button.textContent ?? '') && !isInaccessible(button));

describe('the page\'s blueprint of a selected clock with no enable windows', () => {
    it('is not offered: no Install guide, no Copy', async () => {
        await generated(clock(true));
        expect({ installGuide: installGuide() !== null, copy: copyAction().length > 0 }).toEqual({ installGuide: false, copy: false });
    });

    // control
    it('is offered for a clock with enable windows', async () => {
        await generated(clock(false));
        expect({ installGuide: installGuide() !== null, copy: copyAction().length > 0 }).toEqual({ installGuide: true, copy: true });
    });
});

it('copies the best ordinary clock from the bar while the short clock is open', async () => {
    saveGearBuild();
    planned_short_view = { ...clock(false), id: 'short_period', label: 'Short-period clock (simulator only)', blueprintString: 'short-blueprint' };
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const page = render(<MessageProvider><App /></MessageProvider>);
    const header = within(page.container.querySelector('header')!);
    await act(async () => {});
    await act(async () => { fireEvent.click(header.getByRole('button', { name: 'Generate' })); });
    const best = () => header.getByRole<HTMLButtonElement>('button', { name: 'Copy current best' });
    expect(screen.queryByRole('option', { name: /Short-period clock/ })).toBeNull();

    await act(async () => { publishOrdinary?.(); });
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: /Short-period clock/ })); });
    expect(best().disabled).toBe(false);
    await act(async () => { fireEvent.click(best()); });
    expect(write).toHaveBeenCalledExactlyOnceWith('ordinary-blueprint');
});

async function switchBuild(label: string) {
    await click(header().getByLabelText(/^Build: /));
    await click(within(openMenu()).getByText(label));
}

it.each(['Delete', 'Open shared'])('brings back the clock set aside for %s when the store has no record', async action => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await generated({ ...clock(false), blueprintString: 'uncached-clock' });
    if (action === 'Delete') {
        await switchBuild('Delete build');
    } else {
        const link = await encodeShareLink({ name: 'Shared', config: ConfigSchema.parse(FILE) }, '');
        window.history.replaceState(null, '', link);
        await act(async () => { window.dispatchEvent(new Event('hashchange')); });
        await click(await screen.findByRole('button', { name: 'Open build' }));
    }
    expect(sessionStorage.getItem(TAB_BUILD_KEY)).not.toBe('default');
    await click(await screen.findByRole('button', { name: 'Undo' }));
    expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe('default');
    await click(screen.getByRole('button', { name: 'Results' }));
    await click(header().getByRole('button', { name: /^Copy/ }));
    expect(write).toHaveBeenCalledExactlyOnceWith('uncached-clock');
});

async function memoryStore() {
    const { createMemoryResultsStore } = await vi.importActual<typeof import('./utils/resultsStore')>('./utils/resultsStore');
    const kept = createMemoryResultsStore();
    vi.spyOn(simulationWorkerState, 'resultsStore').mockResolvedValue(kept);
    return kept;
}

it('keeps the saved Results view until the startup retry resolves', async () => {
    const kept = await memoryStore();
    await generated(clock(false));
    cleanup();
    const savedView = () => readBuildViewContext(localStorage, 'default').view;
    expect(savedView()).toBe('results');
    const saved = await kept.get(kept.entries()[0].key);
    let release!: () => void;
    const reads = vi.spyOn(kept, 'get').mockResolvedValueOnce(null)
        .mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(saved); }));
    render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    expect(reads).toHaveBeenCalledTimes(2);
    expect(savedView()).toBe('results');
    await act(async () => release());
    expect(screen.getByRole('button', { name: 'Results' }).getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-clock-header] [data-clock-name]')).not.toBeNull();
});

async function generateDuringRestore() {
    const kept = await memoryStore();
    await generated(clock(false));
    const saved = await kept.get(kept.entries()[0].key);
    expect(saved).toBeTruthy();
    let release!: () => void;
    const reads = vi.spyOn(kept, 'get').mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(saved); }));
    await switchBuild('Duplicate build');
    const id = sessionStorage.getItem(TAB_BUILD_KEY)!;
    writeBuildViewContext(localStorage, id, { ...readBuildViewContext(localStorage, id), view: 'results', detailsTab: 'fuel' });
    const before = localStorage.getItem(contextKeyOf(id));
    planned_view = undefined;
    failPlan = undefined;
    await click(header().getByText('Generate', { selector: 'button' }));
    expect(failPlan).toBeDefined();
    return { reads, release, id, before };
}

it('retries a superseded read exactly once on empty cancellation', async () => {
    const { reads, release } = await generateDuringRestore();
    expect(reads).toHaveBeenCalledOnce();
    await click(header().getByRole('button', { name: 'Cancel' }));
    await act(async () => release());
    expect(reads).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-clock-header] [data-clock-name]')).not.toBeNull();
});

it.each(['before', 'after'])('keeps a generation failure when a held read returns %s the failure', async order => {
    const { reads, release, id, before } = await generateDuringRestore();
    if (order === 'before') await act(async () => release());
    await act(async () => failPlan!());
    if (order === 'after') await act(async () => release());
    expect(reads).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain('Held plan failed');
    expect(document.querySelector('[data-clock-header]')).toBeNull();
    expect(localStorage.getItem(contextKeyOf(id))).toBe(before);
    await click(screen.getByRole('button', { name: 'Configure' }));
    window.dispatchEvent(new Event('pagehide'));
    expect(readBuildViewContext(localStorage, id)).toMatchObject({ view: 'configure', detailsTab: 'fuel' });
    planned_view = clock(false);
    await click(header().getByText('Generate', { selector: 'button' }));
    expect(reads).toHaveBeenCalledOnce();
    expect(document.querySelector('[data-clock-header] [data-clock-name]')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Held plan failed');
});

it('leaves a new build without clocks when Undo returns from a build with stored results', async () => {
    const kept = await memoryStore();
    await generated(clock(false));
    expect(kept.entries()).toHaveLength(1);
    await switchBuild('New build');
    const blank = sessionStorage.getItem(TAB_BUILD_KEY);
    expect(blank).toBeTruthy();
    await switchBuild('Delete build');
    expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe('default');
    await click(screen.getByRole('button', { name: 'Results' }));
    expect(document.querySelector('[data-clock-header] [data-clock-name]')).not.toBeNull();
    await click(await screen.findByRole('button', { name: 'Undo' }));
    expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe(blank);
    await click(screen.getByRole('button', { name: 'Results' }));
    expect(document.querySelector('[data-clock-header] [data-clock-name]')).toBeNull();
});

it('restores a sampled clock on Reset and Undo without accepting a late proof or saving it', async () => {
    const view = clock(false);
    const sample = { ...view, proofIdentity: { id: view.id, clock_sha256: 'original' },
        assessment: { ...view.assessment, proof_ledger: [
            { part: 'long_run', status: 'sampled', window_cycles: 4 },
            { part: 'recovery', loss: 'none', plan_index: 0, status: 'sampled', window_cycles: 40 },
        ] as const } };
    await generated(sample);
    const original = finishProof;
    expect(original).toBeDefined();
    const name = () => document.querySelector('[data-clock-header] [data-clock-name]')?.textContent;
    const initial = name();
    expect(initial).toBeTruthy();
    expect(saveClock).toHaveBeenCalledOnce();
    await click(header().getByLabelText('More options'));
    await click(within(openMenu()).getByText('Reset configuration'));
    expect(name()).toBeUndefined();
    await click(await screen.findByRole('button', { name: 'Undo' }));
    await click(screen.getByRole('button', { name: 'Results' }));
    expect(name()).toBe(initial);
    await act(async () => original!());
    expect(name()).toBe(initial);
    expect(saveClock).toHaveBeenCalledOnce();
    await click(header().getByText('Generate', { selector: 'button' }));
    expect(finishProof).not.toBe(original);
    await act(async () => finishProof!());
    expect(saveClock).toHaveBeenCalledTimes(3);
    expect(saveClock.mock.calls.at(-1)![0].alternatives[0].assessment.proof_ledger).toEqual(proof.proof_ledger);
});

it('shows the qualified setpoint as a pip in the Results header', async () => {
    const item = { name: 'iron-gear-wheel', quality: 'uncommon' } as const;
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({
        setpoint: { item, items_per_second: 1, copies: 1 },
    })));
    const { container } = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Results' })); });
    const summary = container.querySelector('[data-header-setpoint]');
    expect.soft(summary?.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
    expect(summary?.textContent).toMatch(/Uncommon iron gear wheel/i);
});

describe('the page footer', () => {
    it.each(['Paste', 'Configure', 'Results'])('offers changelog, credits and support on %s', async (stage) => {
        if (stage === 'Results') {
            await generated(clock(false));
        } else {
            if (stage === 'Configure') saveGearBuild();
            render(<MessageProvider><App /></MessageProvider>);
            await act(async () => {});
            expect(screen.queryByRole('region', { name: 'Make a clock for your build' }) !== null).toBe(stage === 'Paste');
        }
        const footer = within(screen.getByRole('contentinfo'));
        const changelog = footer.getByRole('button', { name: `v${APP_VERSION} · Changelog` });
        expect(footer.getByText(/Created by/).textContent).toBe('Created by abucnasty');
        expect(footer.getByRole('link', { name: 'abucnasty' }).getAttribute('href')).toBe('https://www.youtube.com/@abucnasty');
        expect(footer.getByRole('link', { name: 'Support me on Ko-fi' }).getAttribute('href')).toBe('https://ko-fi.com/J6D4284EZ5');
        fireEvent.click(changelog);
        expect(await screen.findByRole('dialog', { name: 'Changelog' })).toBeTruthy();
    });
});

describe('the blank build introduction', () => {
    it.each(['Build by hand', 'Hide this introduction'])('reveals Build check when choosing %s', async (action) => {
        const { container } = render(<MessageProvider><App /></MessageProvider>);
        await act(async () => {});
        const intro = screen.getByRole('region', { name: 'Make a clock for your build' });
        expect({
            buildCheck: container.querySelector('#build-validation') !== null,
            startNote: container.querySelector('#workflow-block-reason') !== null,
        }).toEqual({ buildCheck: false, startNote: false });
        fireEvent.click(within(intro).getByRole('button', { name: action }));
        expect(container.querySelector('#intro-card')).toBeNull();
        expect(container.querySelector('#build-validation')).toBe(screen.getByRole('region', { name: 'Build check' }));
        expect(container.querySelector('#workflow-block-reason')).not.toBeNull();
    });
});

/** A gear assembler fed from a chest by inserter 1 and emptied into a chest by inserter 2; neither inserter states its kind or quality */
const FILE = {
    format: 2, setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }],
    belts: [],
    inserters: [
        { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 } },
    ],
    chests: [
        { id: 1, type: 'infinity-chest', item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] },
        { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
    ],
};
type SavedInserter = { id: number; prototype?: string; quality?: string; stack_size?: number };

let blobs: Blob[];
function captureDownloads() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    blobs = [];
    // the saved file's text; URL itself stays, for the pictures the page loads
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => { blobs.push(blob as Blob); return 'blob:saved'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
}

const row = (id: number) => document.getElementById(`entity-inserter-${id}`)!;
const details = (id: number) => within(row(id)).getByLabelText(`Entity details for Inserter ${id}`);
const header = () => within(document.querySelector('header')!);
const buildPanel = () => within(document.querySelector<HTMLElement>('[data-build-anchor="build"]')!);
const showView = (name: string) => fireEvent.click(buildPanel().getByLabelText(name));
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const openMenu = () => document.querySelector<HTMLElement>('[role="menu"]')!;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** Opens a build file through the page's file input and shows the List view. */
async function opened(file: object = FILE) {
    const { container } = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    await act(async () => { fireEvent.change(input!, { target: { files: [new File([JSON.stringify(file)], 'build.json')] } }); });
    showView('List view');
    expect(details(2)).toBeDefined();
}

async function chooseMenuItem(name: string) {
    fireEvent.click(header().getByLabelText('More options'));
    await click(within(openMenu()).getByText(name));
    await advance(200);
}

/** Save configuration file, read back */
async function saved(): Promise<SavedInserter[]> {
    const previous_count = blobs.length;
    await chooseMenuItem('Save configuration file');
    expect(blobs.length).toBeGreaterThan(previous_count);
    return (JSON.parse(await blobs.at(-1)!.text()) as { inserters: SavedInserter[] }).inserters;
}
function pick(editor: HTMLElement, name: string, choice: string) {
    const select = within(editor).getByLabelText(name, { selector: '[role="combobox"]' });
    fireEvent.mouseDown(select, { button: 0 });
    const list = document.getElementById(select.getAttribute('aria-controls')!)!;
    return click(within(list).getByText(choice));
}
async function openInserterDialog(id: number) {
    const diagram = buildPanel().getByLabelText('Diagram view');
    if (diagram.getAttribute('aria-pressed') !== 'true') fireEvent.click(diagram);
    const node = document.querySelector(`.react-flow__node[data-id="inserter-${id}"]`);
    expect(node).not.toBeNull();
    fireEvent.click(node!);
    return within(document.querySelector<HTMLElement>('[data-edits-build]')!).getByRole('dialog', { name: `Inserter ${id}` });
}
async function saveDialog(dialog: HTMLElement, id: number) {
    await click(within(dialog).getByText('Save', { selector: 'button' }));
    await advance(200);
    const editor = document.querySelector<HTMLElement>('[data-edits-build]');
    expect(editor && within(editor).queryByRole('dialog', { name: `Inserter ${id}` })).toBeNull();
}
// The icon's name and its quality pip. The page's game pictures do not load in the test page and hide themselves once
// their load fails, so the asset is read from the name the icon gives it (InserterKindPicker.test reads the asset itself)
const iconOf = (icon: Element) => [icon.getAttribute('aria-label'), ...[...icon.querySelectorAll('img')].map(img => img.getAttribute('src')).filter(src => src?.includes('/badge-'))];
const rowIcon = (id: number) => iconOf(row(id).querySelector('[role="img"]')!);
const assetOf = (kind: string, grade: string) => [`${kind}, ${grade[0].toUpperCase()}${grade.slice(1)} quality`, `/images/inserter-preview/badge-${grade}.png`];
const keysOf = (row: SavedInserter) => ({ prototype: 'prototype' in row, quality: 'quality' in row });

// each case drives the whole page; under the full suite's load one takes several seconds
describe('a build file whose inserters omit kind and quality', { timeout: 20_000 }, () => {
    beforeEach(captureDownloads);

    it('saves them omitted after an unrelated edit', async () => {
        await opened();
        fireEvent.click(details(2));
        fireEvent.click(within(row(2)).getByRole('checkbox', { name: 'Override stack size, Inserter 2' }));
        const rows = await saved();
        expect(rows.map(keysOf)).toEqual([{ prototype: false, quality: false }, { prototype: false, quality: false }]);
        expect(rows[1].stack_size).toBe(16);
    });

    it('saves a List kind edit and a dialog quality edit while leaving the other field Automatic', async () => {
        await opened();
        fireEvent.click(details(2));
        await pick(row(2), 'Type, Inserter 2', 'Fast inserter');
        expect(rowIcon(2)).toEqual(assetOf('Fast inserter', 'legendary'));
        const list_rows = await saved();
        expect(list_rows[1].prototype).toBe('fast-inserter');
        expect(keysOf(list_rows[1])).toEqual({ prototype: true, quality: false });
        expect(keysOf(list_rows[0])).toEqual({ prototype: false, quality: false });

        const dialog = await openInserterDialog(2);
        await pick(dialog, 'Type, Inserter 2', 'Automatic');
        await pick(dialog, 'Quality, Inserter 2', 'Rare');
        const icon = assetOf('Stack inserter', 'rare');
        expect(iconOf(document.getElementById('entity-edit-bar')!.querySelector('[role="img"]')!)).toEqual(icon);
        await saveDialog(dialog, 2);
        showView('List view');
        expect(rowIcon(2)).toEqual(icon);
        const dialog_rows = await saved();
        expect(dialog_rows[1].quality).toBe('rare');
        expect(keysOf(dialog_rows[1])).toEqual({ prototype: false, quality: true });
    });

    it('saves an explicit pair, and omits both again after a return to Automatic', async () => {
        await opened();
        fireEvent.click(details(2));
        await pick(row(2), 'Type, Inserter 2', 'Bulk inserter');
        await pick(row(2), 'Quality, Inserter 2', 'Epic');
        expect((await saved())[1]).toMatchObject({ prototype: 'bulk-inserter', quality: 'epic' });
        await pick(row(2), 'Type, Inserter 2', 'Automatic');
        await pick(row(2), 'Quality, Inserter 2', 'Automatic');
        expect(keysOf((await saved())[1])).toEqual({ prototype: false, quality: false });
    });
});

describe('the Build check after an inserter edit', { timeout: 20_000 }, () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        validate = validateBuild;
    });

    const type = 'Type, Inserter 1';
    const quality = 'Quality, Inserter 1';
    const override = 'Override stack size, Inserter 1';
    const refusal = /picking up from a belt with an epic Long-handed inserter \(hand 4, belt stack 4, turbo-transport-belt\) is not supported yet/;
    const advisory = 'Belt pickup not tested';
    const buildCheck = () => document.getElementById('build-validation');
    const issue = (name: string | RegExp) => {
        const panel = buildCheck();
        return panel && within(panel).queryByRole('group', { name });
    };

    async function openEditor(editor: 'list' | 'dialog') {
        if (editor === 'dialog') {
            const dialog = await openInserterDialog(1);
            return { fields: dialog, commit: () => saveDialog(dialog, 1) };
        }
        const fields = row(1);
        if (!within(fields).queryByLabelText(type, { selector: '[role="combobox"]' })) fireEvent.click(details(1));
        return { fields, commit: () => advance(200) };
    }

    async function checkPasses() {
        await chooseMenuItem('Check only');
        expect(header().getByText('Check passed')).toBeDefined();
    }

    it('updates the fallback advisory when only the output lines change', async () => {
        const marked = { ...FILE, belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }] }],
            inserters: [FILE.inserters[0], { ...FILE.inserters[1], sink: { type: 'belt', id: 1, drop_capture: { status: 'side-loaded', tiles: 2 } } }] };
        await opened(marked);
        await advance(220);
        expect(issue('Drops onto a belt that side-loads')).not.toBeNull();
        const fallback = { ...marked, output_lines: { fallbacks: [{ inserter: 2, copy: 1, entity: null, rule: 'drop-no-rule', cause: 'shut-lane', reason: 'The underground hood shuts lane 1.' }] } };
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await act(async () => { fireEvent.change(input, { target: { files: [new File([JSON.stringify(fallback)], 'fallback.json')] } }); });
        await advance(220);
        expect(issue('Drops onto a belt that side-loads')).toBeNull();
        expect(issue("Items can't pass on an output belt lane")).not.toBeNull();
    });

    it('shows and clears the Epic long-handed pickup refusal and blocks Generate while it is present', async () => {
        await opened({ format: 2, ...straightTurboPickup(1) });
        const { fields, commit } = await openEditor('list');
        await pick(fields, type, 'Long-handed inserter');
        await pick(fields, quality, 'Epic');
        await commit();

        expect(issue(refusal)).not.toBeNull();
        expect(within(buildCheck()!).getByText('1 error')).toBeDefined();
        await click(header().getByText('Generate', { selector: 'button' }));
        expect(validateBuild).not.toHaveBeenCalled();
        expect(planBuild).not.toHaveBeenCalled();

        const reset = await openEditor('list');
        await pick(reset.fields, type, 'Automatic');
        await pick(reset.fields, quality, 'Automatic');
        await reset.commit();
        expect(issue(refusal)).toBeNull();
        await checkPasses();
        const feeder = validateBuild.mock.lastCall![0].config.inserters[0];
        expect([feeder.prototype, feeder.quality, feeder.stack_size]).toEqual([undefined, undefined, undefined]);
    });

    it('shows and clears the Normal bulk pickup advisory and permits Check with it present', async () => {
        await opened({ format: 2, ...straightTurboPickup(2) });
        const { fields, commit } = await openEditor('dialog');
        await pick(fields, type, 'Bulk inserter');
        await pick(fields, quality, 'Normal');
        fireEvent.click(within(fields).getByRole('checkbox', { name: override }));
        const hand = within(fields).getByRole('spinbutton', { name: 'Stack size' });
        fireEvent.change(hand, { target: { value: '11' } });
        fireEvent.blur(hand);
        await commit();

        expect(within(issue(advisory)!).getByRole('button', { name: 'Details' })).toBeDefined();
        expect(within(buildCheck()!).getByText('1 advisory')).toBeDefined();
        await checkPasses();
        expect(validateBuild.mock.lastCall![0].config.inserters[0]).toMatchObject({ prototype: 'bulk-inserter', quality: 'normal', stack_size: 11 });
        expect(issue(advisory)).not.toBeNull();

        const reset = await openEditor('dialog');
        await click(within(reset.fields).getByRole('checkbox', { name: override }));
        await reset.commit();
        expect(issue(advisory)).toBeNull();
        await checkPasses();
        const feeder = validateBuild.mock.lastCall![0].config.inserters[0];
        expect([feeder.prototype, feeder.quality, feeder.stack_size]).toEqual(['bulk-inserter', 'normal', undefined]);
    });
});

it.each([
    ['iron-gear-wheel', 'The simulator can’t run basic oil processing yet. Leave its section out.'],
    ['petroleum-gas', 'Basic oil processing uses fluid inputs. This recipe’s petroleum gas can’t be counted yet. Leave its section out.'],
])('explains the oil refinery refusal in Build check for %s', async (name, message) => {
    validate = validateBuild;
    const { container } = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    const config = {
        format: 2, setpoint: { item: fixtureItem(name), items_per_second: 1, copies: 1 },
        machines: [
            { id: 1, recipe: recipeRef('basic-oil-processing'), prototype: 'oil-refinery', crafting_speed: 1, productivity: 0 },
            { id: 2, recipe: recipeRef('iron-gear-wheel'), prototype: 'assembling-machine-3', crafting_speed: 1, productivity: 0 },
        ],
        belts: [],
        inserters: [
            { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 2 } },
            { id: 2, source: { type: 'machine', id: 2 }, sink: { type: 'chest', id: 2 } },
        ],
        chests: [
            { id: 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem('iron-plate'), request_count: 100 }] },
            { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
        ],
    };
    await act(async () => {
        const file = new File([JSON.stringify(config)], 'oil-and-gears.json');
        fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    });
    const header = within(document.querySelector('header')!);
    fireEvent.click(header.getByLabelText('More options'));
    await act(async () => { fireEvent.click(within(screen.getByRole('menu')).getByText('Check only')); });
    const panel = within(await screen.findByRole('region', { name: 'Build check' }));
    expect(await panel.findByRole('group', { name: `Item: ${message}` })).toBeDefined();
});

describe('qualified items', { timeout: 20_000 }, () => {
    const normal = { name: 'iron-plate', quality: 'normal' } as const;
    const uncommon = { name: 'iron-plate', quality: 'uncommon' } as const;
    const co_product = { name: 'jellynut-seed', quality: 'uncommon' } as const;
    const game_names = names({ 'iron-plate': 'Iron plate', 'jellynut-seed': 'Jellynut seed' });
    const recipe = 'iron-plate';
    const reason = { code: 'not-counted-yet' as const, item: co_product, choice: uncommon };
    const diagnostics: NonNullable<ValidationFailedResponse['diagnostics']> = [
        { kind: 'field', path: ['setpoint', 'item'], message: reasonString(reason), reason },
        { kind: 'refusal', opening: 'Check refused Uncommon jellynut seed.', problems: ['The build makes Uncommon iron plate.'] },
    ];
    const checked = vi.fn((message: Extract<WorkerRequest, { type: 'validate' }>): ValidationFailedResponse => ({
        type: 'validation-failed', requestId: message.requestId, message: reasonString(reason), diagnostics,
    }));

    it('opens a format-2 build on its saved uncommon output in the Item field, and saves each item picked with its quality', async () => {
        answerQuery = async query => query.kind === 'lookups' || query.kind === 'config-file'
            ? queryWorker(query) : new Promise(() => {});
        const { container } = render(<MessageProvider><App /></MessageProvider>);
        await act(async () => {});
        const base = { recipe: fixtureItem(recipe), prototype: 'electric-furnace', crafting_speed: 1, productivity: 0 };
        const config = {
            format: 2, setpoint: { item: uncommon, items_per_second: 1, copies: 1 },
            machines: [
                { id: 1, ...base },
                { id: 2, ...base, recipe: fixtureItem(recipe, 'uncommon') },
            ],
            belts: [], inserters: [], chests: [],
        };
        const file = new File([JSON.stringify(config)], 'qualities.json');
        await act(async () => {
            fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
        });
        const setpoint = within(container.querySelector<HTMLElement>('[data-build-anchor="target"]')!);
        const itemField = () => setpoint.getByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME });
        expect([itemField().value, itemField().closest('[title]')?.getAttribute('title')]).toEqual(['Iron plate', 'Uncommon iron plate']);
        expect(setpoint.queryByRole('combobox', { name: 'Output' })).toBeNull();
        expect(setpoint.queryByText('Recipe', { selector: 'label' })).toBeNull();
        const saved = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!))!);
        expect(saved().setpoint.item).toEqual(uncommon);

        /** Opens the Item picker, clicks the entry of the build's tab by its name, and applies it */
        const pick = async (tab: string, name: string) => {
            await act(async () => { fireEvent.click(itemField()); });
            const picker = screen.getByRole('dialog');
            await act(async () => { fireEvent.click(within(picker).getByRole('tab', { name: tab })); });
            expect(within(picker).getAllByRole('tab')[0].getAttribute('aria-label')).toBe(tab);
            await act(async () => { fireEvent.click(within(picker).getByRole('button', { name })); });
            await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: 'Apply' })); });
        };
        await pick('Made by this build', 'Iron plate');
        expect(saved().setpoint.item).toEqual(normal);
        await pick('Made by this build', 'Uncommon iron plate');
        expect(saved().setpoint.item).toEqual(uncommon);

        fireEvent.mouseDown(setpoint.getByRole('combobox', { name: 'Counts' }), { button: 0 });
        fireEvent.click(screen.getByRole('option', { name: 'Items destroyed' }));
        await pick('Used by this build', 'Uncommon iron ore');
        expect(saved().setpoint.item).toEqual({ name: 'iron-ore', quality: 'uncommon' });
    });

    it('offers items and, for an item made, fluids as the Setpoint, never a resource, and gives a fluid its unit by its kind', async () => {
        answerQuery = async query => query.kind === 'lookups' || query.kind === 'config-file'
            ? queryWorker(query) : new Promise(() => {});
        const { container } = render(<MessageProvider><App /></MessageProvider>);
        await act(async () => {});
        const config = {
            format: 2, setpoint: { item: normal, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: recipe, quality: 'normal' as const }, prototype: 'electric-furnace', crafting_speed: 1, productivity: 0 }],
            belts: [], inserters: [], chests: [],
        };
        await act(async () => {
            fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File([JSON.stringify(config)], 'plates.json')] } });
        });
        const setpoint = within(container.querySelector<HTMLElement>('[data-build-anchor="target"]')!);
        const itemField = () => setpoint.getByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME });
        const saved = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!))!);
        /** What a search of the open Item picker finds, by name */
        const found = async (search: string) => {
            const picker = screen.getByRole('dialog');
            await act(async () => { fireEvent.change(within(picker).getByRole('textbox', { name: 'Search items' }), { target: { value: search } }); });
            return within(within(picker).getByRole('group', { name: 'Choose an item' })).queryAllByRole('button').map(tile => tile.getAttribute('aria-label'));
        };
        await act(async () => { fireEvent.click(itemField()); });
        // the vents and geysers are resources, neither an item nor a fluid
        expect(await found('fluorine vent')).not.toContain('Fluorine vent');
        expect(await found('sulfuric acid geyser')).not.toContain('Sulfuric acid geyser');
        expect(await found('molten iron')).toContain('Molten iron');
        await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Molten iron' })); });
        await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' })); });
        expect(saved().setpoint.item).toEqual(fixtureItem('molten-iron'));
        // no machine of the build makes it: the unit is still the fluid's
        expect(setpoint.getByRole('textbox', { name: 'Fluid per Second' })).toBeDefined();

        // an item destroyed is never a fluid: the fluid goes, and the picker offers none
        fireEvent.mouseDown(setpoint.getByRole('combobox', { name: 'Counts' }), { button: 0 });
        await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Items destroyed' })); });
        expect(saved().setpoint).toMatchObject({ item: null, counts: 'destroyed' });
        expect(itemField().value).toBe('');
        expect(setpoint.getByRole('textbox', { name: 'Items per Second' })).toBeDefined();
        await act(async () => { fireEvent.click(itemField()); });
        expect(within(screen.getByRole('dialog')).queryByRole('tab', { name: 'Fluids' })).toBeNull();
        expect(await found('molten iron')).not.toContain('Molten iron');
        expect(await found('fluorine vent')).not.toContain('Fluorine vent');
    });

    it('returns on-demand worker facts for normal and uncommon recipes', async () => {
        const params = { recipe: { name: recipe, quality: 'uncommon' as const }, crafting_speed: 1, productivity: 0 };
        const qualified = await queryWorker({ kind: 'machine-facts', params });
        const normal_facts = await queryWorker({ kind: 'machine-facts', params: { ...params, recipe: fixtureItem(recipe) } });
        expect(qualified).toMatchObject({ recipe, output_item: uncommon, inputs: [{ item_name: { name: "iron-ore", quality: "uncommon" } }] });
        expect(normal_facts).toMatchObject({ recipe, output_item: normal, inputs: [{ item_name: { name: "iron-ore", quality: "normal" } }] });
        const { recipeVariants } = await queryWorker({ kind: 'lookups' });
        expect(recipeVariants.get('molten-iron-from-lava')?.get('uncommon')?.output).toMatchObject({
            item: { name: "stone", quality: "uncommon" }, choices: [{ name: "molten-iron", quality: "normal" }, { name: "stone", quality: "uncommon" }], fluid_choice: { name: "molten-iron", quality: "normal" },
        });
    });

    const transfer = (item_name: ItemRef, inserter_id: number): OutputTransferSummary => ({
        source: { type: 'machine', id: 1 }, physical_target: null, mechanism: 'inserters', status: 'known',
        results: [{ item_name, direct: 'none', coverage: 'covered', inserters: [{ inserter_id, target: { type: 'chest', id: 1 } }] }],
    });

    it('keeps the edited draft current with or without a configured lookup', async () => {
        for (const variant_available of [true, false]) {
            const row = machine(1, { recipe: fixtureItem(recipe, 'uncommon'), prototype: 'electric-furnace', crafting_speed: variant_available ? 4 : 6 });
            const edited_prototype = 'steel-furnace';
            const facts: SerializableMachineFacts = {
                recipe, crafting_speed: row.crafting_speed, productivity: 0, type: 'furnace', output_item: normal,
                output_per_craft: 1, output_rate_per_second: 1, output_block_size: 1, overload_multiplier: 1,
                ticks_per_craft: 60, ticks_per_bonus_craft: 0, insertion_duration_ticks: 1, inputs: [],
            };
            let resolveFacts!: (facts: SerializableMachineFacts) => void;
            const pending = new Promise<SerializableMachineFacts>(resolve => { resolveFacts = resolve; });
            answerQuery = async query => query.kind === 'machine-facts' && query.params.prototype === edited_prototype ? pending : facts;
            const props = {
                open: true, entity_type: 'machine' as const, entity_id: 1, onClose: vi.fn(),
                machines: [row], belts: [], chests: [], inserters: [], recipe_names: [recipe], item_names: [], mined_item_names: [],
                getRecipeInfo: ({ quality }: import('clock-generator/light').RecipeRef) => quality === 'uncommon'
                    ? variant_available ? { ingredients: [], results: [uncommon] } : null : { ingredients: [], results: [normal] },
                onPatchMachine: vi.fn(), onUpdateInserter: vi.fn(), onUpdateBelt: vi.fn(), onUpdateChest: vi.fn(), onSwitchChestType: vi.fn(),
                output_transfers: [transfer(normal, 7)], onEditInserter: vi.fn(),
            };
            const { rerender, unmount } = show(<EntityEditDialog {...props} />, {
                names: names({ ...game_names.item, 'electric-furnace': 'Electric furnace', 'steel-furnace': 'Steel furnace' }),
                crafting_machines: {
                    machines: ['electric-furnace', 'steel-furnace'].map(name => ({
                        name, type: 'furnace', crafting_speed: 2, crafting_categories: ['smelting'], burner_fuel_categories: [],
                    })),
                    recipeCategories: { [recipe]: ['smelting'] },
                },
            });
            await act(async () => {});
            const dialog = within(screen.getByRole('dialog', { name: 'Machine 1' }));
            expect(dialog.getByRole('button', { name: 'Edit Inserter 7' })).toBeDefined();
            fireEvent.click(dialog.getByRole('button', { name: 'Machine' }));
            fireEvent.click(screen.getByRole('button', { name: 'Steel furnace' }));
            fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
            expect(dialog.queryByRole('button', { name: 'Edit Inserter 7' })).toBeNull();
            expect(dialog.queryByRole('group', { name: 'Iron plate' })).toBeNull();
            expect(dialog.queryAllByText('Output routes unavailable').length).toBeGreaterThan(0);
            expect(Boolean(dialog.queryByRole('group', { name: 'Uncommon iron plate' }))).toBe(variant_available);

            await act(async () => resolveFacts({ ...facts, output_item: uncommon }));
            expect(dialog.getByRole('group', { name: 'Uncommon iron plate' })).toBeDefined();
            fireEvent.click(dialog.getByRole('button', { name: /Machine Facts/i }));
            expect(dialog.getAllByText('Uncommon iron plate')).toHaveLength(3);
            rerender(<EntityEditDialog {...props} machines={[{ ...row, prototype: edited_prototype }]}
                output_transfers={[transfer(uncommon, 8)]} />);
            expect(dialog.getByRole('button', { name: 'Edit Inserter 8' })).toBeDefined();
            expect(dialog.queryByRole('button', { name: 'Edit Inserter 7' })).toBeNull();
            unmount();
        }
    });

    it('projects the full kick-start key for normal and uncommon replay recipes', async () => {
        for (const qualified of [false, true]) {
            const base: Config = JSON.parse(cultivation);
            const item = fixtureItem('iron-bacteria', qualified ? 'uncommon' : 'normal');
            const config = ConfigSchema.parse({
                ...base, setpoint: { ...base.setpoint, item },
                machines: base.machines.map(machine => ({ ...machine, recipe: { ...machine.recipe, quality: qualified ? 'uncommon' : 'normal' } })),
                belts: base.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => ({
                    ...lane, ingredient: qualified && sameItem(lane.ingredient, fixtureItem('bioflux')) ? fixtureItem('bioflux', 'uncommon') : lane.ingredient,
                })) })),
                chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: item, request_count: 1 }] }],
                overrides: { ...base.overrides, kick_start_items: 3 },
            });
            const completed = await worker({ type: 'plan', runId: qualified ? 12 : 11, config, streamLogs: false });
            if (completed.type !== 'primary-completed') throw new Error(JSON.stringify(completed));
            expect(completed.primary?.alternatives[0].assumptions.kickStarts).toEqual([
                { machineId: 'machine:1', item, items: 3 }, { machineId: 'machine:2', item, items: 3 },
            ]);
        }
    });

    it('names the setpoint and refusal lead in Build check while preserving the reason and focus target', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        validate = checked;
        const { container } = render(<MessageProvider><App /></MessageProvider>);
        await act(async () => {});
        const config = {
            format: 2, setpoint: { item: co_product, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: recipe, quality: 'normal' as const }, prototype: 'electric-furnace', crafting_speed: 1, productivity: 0 }],
            belts: [], inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } }],
            chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
        };
        const file = new File([JSON.stringify(config)], 'build.json');
        await act(async () => {
            fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
        });
        const header = within(document.querySelector('header')!);
        fireEvent.click(header.getByLabelText('More options'));
        await act(async () => { fireEvent.click(within(screen.getByRole('menu')).getByText('Check only')); });
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        expect(checked).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ config: expect.objectContaining({ setpoint: config.setpoint }) }));
        const panel = within(document.getElementById('build-validation')!);
        const issue = 'Item: Uncommon jellynut seed is not counted yet; choose Uncommon iron plate';
        const group = within(panel.getByRole('group', { name: issue }));
        expect(group.getByText(issue)).toBeDefined();
        expect(panel.getByText('Check refused Uncommon jellynut seed.')).toBeDefined();
        expect(document.getElementById('build-validation')!.textContent).not.toMatch(/(?:iron-plate|jellynut-seed)\/uncommon/);
        expect(panel.getByRole('group', { name: issue }).id).toBe('validation-issue-target-item');
        await act(async () => { fireEvent.click(group.getByRole('button', { name: 'Review setting' })); });
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        expect(document.activeElement).toBe(screen.getByRole('button', { name: TARGET_ITEM_NAME }));
        expect(checked.mock.results[0].value.diagnostics?.[0]).toMatchObject({
            path: ['setpoint', 'item'], reason: { item: co_product, choice: uncommon },
        });
    });
});

it('withdraws a comparison when switching to a duplicate of the same build', async () => {
    vi.stubEnv('VITE_KEPLER_COMPARE', '1');
    try {
        await generated({ ...clock(false), qualification: { qualifies: true, labels: [] } });
        const previous = sessionStorage.getItem(TAB_BUILD_KEY);
        fireEvent.click(screen.getByText('Compare Kepler'));
        expect(screen.getByText('Cancel comparison')).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: /^Build: / }));
        await act(async () => { fireEvent.click(screen.getByText('Duplicate build')); });
        expect(sessionStorage.getItem(TAB_BUILD_KEY)).not.toBe(previous);
        expect(screen.queryByLabelText('Kepler comparison')).toBeNull();
    } finally {
        vi.unstubAllEnvs();
    }
});
