// @vitest-environment happy-dom
import { planAdmission } from '@/test/planAdmission';
import { act, cleanup, fireEvent, isInaccessible, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigSchema, type Config, type ConfigValidation } from 'clock-generator/browser';
import { itemRef as fixtureItem, reasonString, recipeRef, sameItem } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import cultivation from 'clock-generator/resources/config-samples/gleba/iron-bacteria/iron-bacteria-380-cultivation.json?raw';
import grenadeSample from 'clock-generator/resources/config-samples/intermediates/grenade/grenade-240-fills-belt-exactly.json?raw';
import App from './App';
import { proof } from '@/test/proofFixture';
import { MessageProvider } from '@/components/Messages';
import { page_results } from './pageResults';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { core_assets } from '@/test/coreWasm';
import { belt, build, containerChest, drill, infinityChest, inserter, machine } from '@/test/fixtures';
import { mixedEndsPickup, straightTurboPickup } from '@/test/straightTurboPickup';
import { TARGET_ITEM_NAME } from '@/utils/a11yLabels';
import { buildKey, DELETED_ELSEWHERE_MESSAGE, LEGACY_BUILD_KEY, LIBRARY_KEY, LOAD_OTHER_TAB_LABEL, LOADED_OTHER_TAB_MESSAGE, STORAGE_FULL_MESSAGE, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { contextKeyOf, readBuildViewContext, writeBuildViewContext } from './buildViewContext';
import { matchingTargetIndex, type KeptResults, type MatchingResultUpdate, type ResultsStore } from '@/features/results/storage/keptResults';
import type { KeptPick } from '@/features/results/selection';
import { ELEMENT_IDS, PROBLEM_TEXT } from '@/utils/firstProblem';
import { encodeShareLink } from '@/test/shareLink';
import { parseFormConfig } from '@/utils/configForm/formConfig';
import type { EngineAnswers, EngineQuery, PlannedResponse, ValidationFailedResponse, WorkerRequest, WorkerResponse } from '@/worker/types';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { partOf } from '@/test/testPart';

const part = partOf('App', 'edits', 'comparison');

// These tests mount the full page and can switch builds and generate several times on a shared CI runner.
vi.setConfig({ testTimeout: 20_000 });

/** The plan of the check the worker passes */
const VALIDATION: ConfigValidation = { counts: 'made', output_swings_per_cycle: 2, cycle_ticks: 60, used_lcm: 1, window_cycle_ticks: 60, transfer_plan: { entities: [], computed_lcm: 1 } };

type Validate = Extract<WorkerRequest, { type: 'validate' }>;

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let answerQuery: ((query: EngineQuery) => Promise<unknown>) | undefined;
let validate: (request: Validate) => WorkerResponse | Promise<WorkerResponse>;
let planned_view: ClockAlternativeView | undefined;
let planned_tasks: PlannedResponse['tasks'] = [];
const saveClock = vi.hoisted(() => vi.fn());
const saved_state = vi.hoisted(() => ({ current: null as { results: KeptResults; pick: KeptPick } | null }));
let failPlan: ((message?: string) => void) | undefined;
let finishProof: (() => void) | undefined;
const planBuild = vi.fn<(request: Extract<WorkerRequest, { type: 'plan' }>) => void>();
/** Called for each worker the page makes */
const workerMade = vi.fn();
const preview_build = vi.hoisted(() => ({ IS_PREVIEW_BUILD: false }));
const validateBuild = vi.fn((request: Validate) => worker(request));

vi.mock('@/utils/previewBuild', () => preview_build);
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (answerQuery && ['config-file', 'lookups', 'machine-facts', 'target-rate-max'].includes(query.kind)) return answerQuery(query);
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
        workerMade();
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
                if (message.type === 'plan') {
                    planBuild(message);
                    failPlan = (text = 'Held plan failed') => send({ type: 'error', runId: message.runId, message: text });
                    if (planned_view) {
                        send({ type: 'planned', runId: message.runId, primarySignature: 'primary',
                            context: { swings: 2, primary_stable: true, window_cycle_ticks: 60 },
                            assumptions: { startDependenceRequested: false }, tasks: planned_tasks });
                        send({ type: 'primary-completed', runId: message.runId, primary: { signature: 'primary', alternatives: [planned_view] } });
                    }
                }
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({
        entries: () => [],
        put: async (results: KeptResults, pick: KeptPick, shown_at: number) => {
            saved_state.current = { results, pick };
            saveClock(results, pick, shown_at);
        },
        updateMatching: async (update: MatchingResultUpdate) => {
            const existing = saved_state.current;
            if (!existing || existing.results.generatedFor.key !== update.key
                || existing.results.generatedFor.generatedAt !== update.generatedAt
                || existing.results.stopped !== update.stopped) return false;
            if (matchingTargetIndex(existing.results.alternatives, update.target) === -1) return false;
            const applied = update.apply(existing.results, existing.pick);
            if (!applied) return false;
            saved_state.current = applied;
            saveClock(applied.results, applied.pick, update.shownAt);
            return true;
        },
        setPick: async (key: string, pick: KeptPick) => {
            if (saved_state.current?.results.generatedFor.key === key) {
                saved_state.current = { ...saved_state.current, pick };
            }
        },
    }),
    readShownMarker: () => null, writeShownMarker: () => {},
} }));

// Share the real worker for engine answers. The app's worker double controls when a Check or plan replies.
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

beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    answerQuery = undefined;
    planned_view = undefined;
    planned_tasks = [];
    validate = request => ({ type: 'validated', requestId: request.requestId, validation: VALIDATION });
    validateBuild.mockClear();
    planBuild.mockClear();
    workerMade.mockClear();
    preview_build.IS_PREVIEW_BUILD = false;
    saveClock.mockClear();
    saved_state.current = null;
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

async function mountApp() {
    const page = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    return page;
}

const clockName = () => document.querySelector('[data-clock-header] [data-clock-name]');
const header = () => within(document.querySelector('header')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const openMenu = () => document.querySelector<HTMLElement>('[role="menu"]')!;
const generate = () => click(header().getByText('Generate', { selector: 'button' }));
const showResults = () => click(screen.getByRole('button', { name: 'Results' }));
// a dialog that closes hides the page from the query until its transition ends, which can take over a second on a busy runner
const undo = async () => click(await screen.findByRole('button', { name: 'Undo' }, { timeout: 5000 }));
/** The build this tab has open, and that build as saved */
const activeBuild = () => sessionStorage.getItem(TAB_BUILD_KEY);
const savedBuild = () => JSON.parse(localStorage.getItem(buildKey(activeBuild()!))!);

/** Chooses an entry of the header's More options menu */
async function moreOptions(name: string) {
    await click(header().getByLabelText('More options'));
    await click(within(openMenu()).getByText(name));
}

/** Opens a build file through the page's file input */
async function importFile(config: object, name = 'build.json') {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    await act(async () => { fireEvent.change(input!, { target: { files: [new File([JSON.stringify(config)], name)] } }); });
}

/** Opens the page on its saved build and generates; gives once the clock is on screen */
async function generated(view: ClockAlternativeView) {
    saveGearBuild(view.proofIdentity !== undefined);
    planned_view = view;
    await mountApp();
    await generate();
    expect(clockName()).not.toBeNull();
}

if (part === 'main') describe('a build whose two drills drop different ores into the free slots of one car', () => {
    const TITLE = 'Two ores share the free slots of one container';
    /** The advisory's line in a view, once for each time it is there */
    const linesIn = (view: string) => within(document.querySelector<HTMLElement>(`[data-build-view="${view}"]`)!).queryAllByText(TITLE);
    const open = async () => {
        localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({
            machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1), containerChest(2, 'car')],
            inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
            drills: { configs: ['iron-ore', 'coal'].map((ore, index) =>
                drill(index + 1, { mined_item_name: fixtureItem(ore), target: { type: 'chest', id: 2 } })) },
        })));
        await mountApp();
    };

    it('warns when it is loaded, and lets it generate', async () => {
        await open();
        expect(linesIn('configure')).toHaveLength(1);
        await generate();
        expect(planBuild).toHaveBeenCalledOnce();
    });

    it.each([
        { error: 'Simulation exceeded 1,000,000 ticks without reaching ready state', beside: 1 },
        { error: 'Iron ore fills rocket silo 1, so machine 2 gets no copper plate. Use one rocket silo for each item.', beside: 0 },
        { error: 'Held plan failed', beside: 0 },
    ])('in Results, shows the warning $beside times beside "$error"', async ({ error, beside }) => {
        await open();
        await generate();
        await act(async () => failPlan!(error));
        await showResults();
        expect(document.querySelector('[data-build-view="results"]')!.textContent).toContain(error);
        expect(linesIn('results')).toHaveLength(beside);
        expect(linesIn('configure')).toHaveLength(1);
    });
});

if (part === 'main') it('warns of inserters that bring two items into the free slots of one car, lets it generate, and shows the warning in Results beside the error', async () => {
    const linesIn = (view: string) => within(document.querySelector<HTMLElement>(`[data-build-view="${view}"]`)!)
        .queryAllByText('Two items share the free slots of one container');
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({
        setpoint: { item: fixtureItem('electronic-circuit'), items_per_second: 1, copies: 1 },
        machines: [machine(1, { recipe: recipeRef('electronic-circuit') })], belts: [],
        chests: [infinityChest(1), containerChest(2, 'car'), ...['iron-plate', 'copper-cable'].map((item, index) =>
            infinityChest(index + 3, { item_filter: [{ item_name: fixtureItem(item), request_count: 200 }] }))],
        inserters: [
            ...[1, 2].map(id => inserter(id, { source: { type: 'chest', id: id + 2 }, sink: { type: 'chest', id: 2 } })),
            inserter(3, { source: { type: 'chest', id: 2 }, sink: { type: 'machine', id: 1 } }), inserter(4),
        ],
    })));
    await mountApp();
    expect(linesIn('configure')).toHaveLength(1);
    await generate();
    expect(planBuild).toHaveBeenCalledOnce();
    const error = 'Simulation exceeded 1,000,000 ticks without reaching ready state';
    await act(async () => failPlan!(error));
    await showResults();
    expect(document.querySelector('[data-build-view="results"]')!.textContent).toContain(error);
    expect(linesIn('results')).toHaveLength(1);
});

const installGuide = () => screen.queryByRole('button', { name: 'Install guide' });
const copyAction = () => Array.from(document.querySelectorAll('button, [role="button"]'))
    .filter(button => /^Copy/.test(button.textContent ?? '') && !isInaccessible(button));

if (part === 'main') describe('the page\'s blueprint of a selected clock with no enable windows', () => {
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

if (part === 'main') it.each(['Clear item', 'a right-click'])('keeps the page and its clock when %s empties the setpoint item', async way => {
    await generated(clock(false));
    const itemField = () => document.querySelector<HTMLElement>(`#${ELEMENT_IDS.targetItem}`)!;
    if (way === 'Clear item') {
        await click(itemField());
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear item' }));
    } else {
        await act(async () => { fireEvent.contextMenu(itemField()); });
    }
    expect(savedBuild().setpoint.item).toBeNull();
    expect(clockName()).not.toBeNull();
    expect(document.querySelector('[data-build-view="results"]')!.textContent).toContain('Since then you changed Item (iron gear wheel → none).');
});

async function switchBuild(label: string) {
    await click(header().getByLabelText(/^Build: /));
    await click(within(openMenu()).getByText(label));
}

if (part === 'main') it.each(['Delete', 'Open shared'])('brings back the clock set aside for %s when the store has no record', async action => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await generated({ ...clock(false), blueprintString: 'uncached-clock' });
    if (action === 'Delete') {
        await switchBuild('Delete build');
    } else {
        const link = await encodeShareLink({ name: 'Shared', config: ConfigSchema.parse(FILE) }, '');
        window.history.replaceState(null, '', link);
        await act(async () => { window.dispatchEvent(new Event('hashchange')); });
        const dialog = await screen.findByRole('dialog', { name: 'Open a shared build?' }, { timeout: 5000 });
        await click(within(dialog).getByRole('button', { name: 'Open build' }));
    }
    expect(activeBuild()).not.toBe('default');
    await undo();
    expect(activeBuild()).toBe('default');
    await showResults();
    await click(header().getByRole('button', { name: /^Copy/ }));
    expect(write).toHaveBeenCalledExactlyOnceWith('uncached-clock');
});

async function generateAndStoreClock() {
    const { createMemoryResultsStore } = await vi.importActual<typeof import('@/utils/resultsStore')>('@/utils/resultsStore');
    const kept = createMemoryResultsStore();
    vi.spyOn(page_results, 'open').mockResolvedValue(kept);
    await generated(clock(false));
    expect(kept.entries()).toHaveLength(1);
    return kept;
}

async function holdClockRead(kept: ResultsStore, at: 'first read' | 'retry') {
    const saved = await kept.get(kept.entries()[0].key);
    expect(saved).toBeTruthy();
    const reads = vi.spyOn(kept, 'get');
    if (at === 'retry') reads.mockResolvedValueOnce(null);
    let release!: () => void;
    reads.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(saved); }));
    return { reads, release: () => release() };
}

if (part === 'main') it('cannot mark a clock shown after a new mount moved to a blank build', async () => {
    const { page_results: markers } = await vi.importActual<typeof import('./pageResults')>('./pageResults');
    vi.spyOn(page_results, 'writeShownMarker').mockImplementation(markers.writeShownMarker);
    const kept = await generateAndStoreClock();
    cleanup();
    const { reads, release } = await holdClockRead(kept, 'first read');
    const prior = await mountApp();
    expect(reads).toHaveBeenCalledOnce();
    prior.unmount();
    await mountApp();
    expect(markers.readShownMarker()).toBe(kept.entries()[0].key);
    await switchBuild('New build');
    expect(markers.readShownMarker()).toBeNull();
    const touch = vi.spyOn(kept, 'touch');
    await act(async () => release());
    expect.soft(markers.readShownMarker()).toBeNull();
    expect(touch).not.toHaveBeenCalled();
});

if (part === 'main') it('shows no clock of the opened file after Undo, before or after a reload', async () => {
    const { page_results: markers } = await vi.importActual<typeof import('./pageResults')>('./pageResults');
    vi.spyOn(page_results, 'writeShownMarker').mockImplementation(markers.writeShownMarker);
    await generateAndStoreClock();
    const stored_gear = JSON.parse(localStorage.getItem(buildKey(activeBuild()!))!);
    // Import the file once and generate so its normalized key is in the store
    await importFile(stored_gear, 'gear.json');
    await screen.findByText('Build file opened.');
    await generate();
    await waitFor(() => expect(markers.readShownMarker()).not.toBeNull(), { timeout: 5000 });
    const file_key = markers.readShownMarker()!;
    // Switch to a blank build with no clocks, open the file that HAS stored clocks, then Undo
    await switchBuild('New build');
    expect(markers.readShownMarker()).toBeNull();
    await importFile(stored_gear, 'gear.json');
    await screen.findByText('Build file opened.');
    await waitFor(() => expect(markers.readShownMarker()).toBe(file_key), { timeout: 5000 });
    await showResults();
    expect(clockName()).not.toBeNull();
    await undo();
    await waitFor(() => expect(clockName()).toBeNull());
    expect(markers.readShownMarker()).toBeNull();
    expect(screen.queryByRole('button', { name: /copy old clock/i })).toBeNull();
    // After a reload the restored build still has no clocks from the undone file
    cleanup();
    await mountApp();
    expect(clockName()).toBeNull();
    expect(markers.readShownMarker()).toBeNull();
});

if (part === 'main') it('keeps the saved Results view until the startup retry resolves', async () => {
    const kept = await generateAndStoreClock();
    cleanup();
    const savedView = () => readBuildViewContext(localStorage, 'default').view;
    expect(savedView()).toBe('results');
    const { reads, release } = await holdClockRead(kept, 'retry');
    await mountApp();
    expect(reads).toHaveBeenCalledTimes(2);
    expect(savedView()).toBe('results');
    await act(async () => release());
    expect(screen.getByRole('button', { name: 'Results' }).getAttribute('aria-pressed')).toBe('true');
    expect(clockName()).not.toBeNull();
});

async function generateDuringRestore() {
    const kept = await generateAndStoreClock();
    const { reads, release } = await holdClockRead(kept, 'first read');
    await switchBuild('Duplicate build');
    const id = activeBuild()!;
    writeBuildViewContext(localStorage, id, { ...readBuildViewContext(localStorage, id), view: 'results', detailsTab: 'fuel' });
    const before = localStorage.getItem(contextKeyOf(id));
    planned_view = undefined;
    failPlan = undefined;
    await generate();
    expect(failPlan).toBeDefined();
    return { reads, release, id, before };
}

if (part === 'main') it('retries a superseded read exactly once on empty cancellation', async () => {
    const { reads, release } = await generateDuringRestore();
    expect(reads).toHaveBeenCalledOnce();
    await click(header().getByRole('button', { name: 'Cancel' }));
    await act(async () => release());
    expect(reads).toHaveBeenCalledTimes(2);
    expect(clockName()).not.toBeNull();
});

if (part === 'main') it.each(['before', 'after'])('keeps a generation failure when a held read returns %s the failure', async order => {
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
    await generate();
    expect(reads).toHaveBeenCalledOnce();
    expect(clockName()).not.toBeNull();
    expect(document.body.textContent).not.toContain('Held plan failed');
});

if (part === 'main') it('leaves a new build without clocks when Undo returns from a build with stored results', async () => {
    await generateAndStoreClock();
    await switchBuild('New build');
    const blank = activeBuild();
    expect(blank).toBeTruthy();
    await switchBuild('Delete build');
    expect(activeBuild()).toBe('default');
    await showResults();
    expect(clockName()).not.toBeNull();
    await undo();
    expect(activeBuild()).toBe(blank);
    await showResults();
    expect(clockName()).toBeNull();
});

if (part === 'main') it('says that Search deeper turned on a setting of the build, and offers no Undo of it by the button or the key', async () => {
    // a stable clock of no wake-ups leaves out the search that is only for when it is needed
    planned_tasks = [{ id: 'planned-moving-belt', label: 'Time-Study Windows', only_when_needed: true }];
    const view = clock(false);
    await generated({ ...view, qualification: { qualifies: true, labels: [] }, assessment: { ...view.assessment, wake_ups_per_minute: 0 }, ranking: { ...view.ranking, wake_ups_per_minute: 0 } });
    await click(screen.getByRole('checkbox', { name: 'Always search deeper for this build' }));
    await click(screen.getByRole('button', { name: 'Search deeper' }));
    const keptOn = () => savedBuild().overrides?.search_for_fewer_wake_ups;
    await waitFor(() => expect(keptOn()).toBe(true));
    expect(screen.queryByText(/Updated build settings/)).toBeNull();
    expect(screen.getByText('Search for fewer wakeups is on for this build.')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    await act(async () => { fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true }); });
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(keptOn()).toBe(true);
});

if (part === 'main') describe('the notice that another tab changed the build', () => {
    const copies = () => document.getElementById(ELEMENT_IDS.targetCopies) as HTMLInputElement;
    const rate = () => document.getElementById(ELEMENT_IDS.targetRate) as HTMLInputElement;
    const editCopies = (value: string) => act(async () => {
        fireEvent.change(copies(), { target: { value } });
        fireEvent.blur(copies());
    });

    /** This tab has 5 copies; another tab then saves the build with a rate of 7 and its old copies */
    async function changedInBothTabs() {
        saveGearBuild();
        await mountApp();
        const other = savedBuild();
        other.setpoint.items_per_second = 7;
        await editCopies('5');
        expect(savedBuild().setpoint.copies).toBe(5);
        const key = buildKey(activeBuild()!), text = JSON.stringify(other);
        localStorage.setItem(key, text);
        act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: text })); });
        await click(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL }));
    }

    it('loads the version of the other tab when its action is clicked, and Undo brings this tab\'s back', async () => {
        await changedInBothTabs();
        expect([rate().value, copies().value]).toEqual(['7', '1']);
        expect(document.querySelector('[data-message]')?.textContent).toContain(LOADED_OTHER_TAB_MESSAGE);
        await undo();
        expect([rate().value, copies().value]).toEqual(['1', '5']);
        expect(savedBuild().setpoint).toMatchObject({ items_per_second: 1, copies: 5 });
    });

    it('saves the next edit on top of the version it loaded', async () => {
        await changedInBothTabs();
        await editCopies('3');
        cleanup();
        await mountApp();
        expect(savedBuild().setpoint).toMatchObject({ items_per_second: 7, copies: 3 });
        expect([rate().value, copies().value]).toEqual(['7', '3']);
    });

    it('keeps the storage-full warning visible on a form edit after remote deletion instead of replacing it with Undo', async () => {
        saveGearBuild();
        await mountApp();
        const id = activeBuild()!, key = buildKey(id), old = localStorage.getItem(key);
        localStorage.removeItem(key);
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds: [] }));
        act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, oldValue: old, newValue: null })); });
        expect(document.querySelector('[data-message]')?.textContent).toContain(DELETED_ELSEWHERE_MESSAGE);
        const setItem = localStorage.setItem.bind(localStorage);
        const full = vi.spyOn(localStorage, 'setItem').mockImplementation((name, value) => {
            if (name === LIBRARY_KEY) throw new Error('quota exceeded');
            setItem(name, value);
        });
        await act(async () => {
            fireEvent.change(rate(), { target: { value: '9' } });
            fireEvent.blur(rate());
        });
        expect(document.querySelector('[data-message]')?.textContent).toContain(STORAGE_FULL_MESSAGE);
        expect(localStorage.getItem(key)).toBeNull();
        full.mockRestore();
    });
});

if (part === 'main') it('ignores an outstanding file after Reset and Undo return to identical build data', async () => {
    await generated(clock(false));
    const initial = clockName()!.textContent;
    let release: (() => void) | undefined;
    answerQuery = async query => {
        if (query.kind === 'config-file') await new Promise<void>(resolve => { release = resolve; });
        return queryWorker(query);
    };
    await importFile(FILE, 'other.json');
    expect(release).toBeDefined();
    await moreOptions('Reset build');
    await undo();
    await showResults();
    expect(clockName()?.textContent).toBe(initial);
    await act(async () => release!());
    expect(clockName()?.textContent).toBe(initial);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

if (part === 'main') it('restores a sampled clock on Reset and Undo without accepting a late proof or saving it', async () => {
    const view = clock(false);
    const sample = { ...view, proofIdentity: { id: view.id, clock_sha256: 'original' },
        assessment: { ...view.assessment, proof_ledger: [
            { part: 'long_run', status: 'sampled', window_cycles: 4 },
            { part: 'recovery', loss: 'none', plan_index: 0, status: 'sampled', window_cycles: 40 },
        ] as const } };
    await generated(sample);
    const original = finishProof;
    expect(original).toBeDefined();
    const name = () => clockName()?.textContent;
    const initial = name();
    expect(initial).toBeTruthy();
    expect(saveClock).toHaveBeenCalledOnce();
    await moreOptions('Reset build');
    expect(name()).toBeUndefined();
    await undo();
    await showResults();
    expect(name()).toBe(initial);
    await act(async () => original!());
    expect(name()).toBe(initial);
    expect(saveClock).toHaveBeenCalledOnce();
    await generate();
    expect(finishProof).not.toBe(original);
    await act(async () => finishProof!());
    expect(saveClock).toHaveBeenCalledTimes(3);
    expect(saveClock.mock.calls.at(-1)![0].alternatives[0].assessment.proof_ledger).toEqual(proof.proof_ledger);
});

if (part === 'main') it('shows the qualified setpoint as a pip in the Results header', async () => {
    const item = { name: 'iron-gear-wheel', quality: 'uncommon' } as const;
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({
        setpoint: { item, items_per_second: 1, copies: 1 },
    })));
    const { container } = await mountApp();
    await showResults();
    const summary = container.querySelector('[data-header-setpoint]');
    expect.soft(summary?.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
    expect(summary?.textContent).toMatch(/Uncommon iron gear wheel/i);
});

if (part === 'main') describe('the page footer', () => {
    it.each(['Paste', 'Configure', 'Results'])('offers changelog, credits and support on %s', async (stage) => {
        if (stage === 'Results') {
            await generated(clock(false));
        } else {
            if (stage === 'Configure') saveGearBuild();
            await mountApp();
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

if (part === 'main') describe('the blank build introduction', () => {
    it.each(['Build by hand', 'Hide this introduction'])('reveals Build check when choosing %s', async (action) => {
        const { container } = await mountApp();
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
const buildPanel = () => within(document.querySelector<HTMLElement>('[data-build-anchor="build"]')!);
const showView = (name: string) => fireEvent.click(buildPanel().getByLabelText(name));
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** Opens a build file through the page's file input and shows the List view. */
async function opened(file: object = FILE) {
    await mountApp();
    await importFile(file);
    showView('List view');
    expect(details(2)).toBeDefined();
}

async function chooseMenuItem(name: string) {
    await moreOptions(name);
    await advance(200);
}

/** Save build file, read back */
async function saved(): Promise<SavedInserter[]> {
    const previous_count = blobs.length;
    await chooseMenuItem('Save build file');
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
    return screen.getByRole('dialog', { name: `Inserter ${id}` });
}
async function saveDialog(dialog: HTMLElement, id: number) {
    await click(within(dialog).getByText('Save', { selector: 'button' }));
    await advance(200);
    expect(screen.queryByRole('dialog', { name: `Inserter ${id}` })).toBeNull();
}
// The icon's name and its quality pip. The page's game pictures do not load in the test page and hide themselves once
// their load fails, so the asset is read from the name the icon gives it (InserterKindPicker.test reads the asset itself)
const iconOf = (icon: Element) => [icon.getAttribute('aria-label'), ...[...icon.querySelectorAll('img')].map(img => img.getAttribute('src')).filter(src => src?.includes('/badge-'))];
const rowIcon = (id: number) => iconOf(row(id).querySelector('[role="img"]')!);
const assetOf = (kind: string, grade: string) => [`${kind}, ${grade[0].toUpperCase()}${grade.slice(1)} quality`, `/images/inserter-preview/badge-${grade}.png`];
const keysOf = (row: SavedInserter) => ({ prototype: 'prototype' in row, quality: 'quality' in row });

// each case drives the whole page; under the full suite's load one takes several seconds
if (part === 'edits') describe('a build file whose inserters omit kind and quality', () => {
    beforeEach(captureDownloads);

    it('saves them omitted after an unrelated edit', async () => {
        await opened();
        fireEvent.click(details(2));
        fireEvent.click(within(row(2)).getByRole('checkbox', { name: 'Override hand size, Inserter 2' }));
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

if (part === 'edits') describe('the Build check after an inserter edit', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        validate = validateBuild;
    });

    const type = 'Type, Inserter 1';
    const quality = 'Quality, Inserter 1';
    const override = 'Override hand size, Inserter 1';
    const refusal = /picking up from a belt with a normal inserter \(hand 4, belt stack 4, turbo-transport-belt\) is not supported yet/;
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
        await importFile(fallback, 'fallback.json');
        await advance(220);
        expect(issue('Drops onto a belt that side-loads')).toBeNull();
        expect(issue("Items can't pass on an output belt lane")).not.toBeNull();
    });

    it('shows and clears the refusal of a Normal inserter\'s pickup from lanes of which one is backed up and blocks Generate while it is present', async () => {
        await opened({ format: 2, ...mixedEndsPickup() });
        const { fields, commit } = await openEditor('list');
        await pick(fields, type, 'Inserter');
        await pick(fields, quality, 'Normal');
        await commit();

        expect(issue(refusal)).not.toBeNull();
        expect(within(buildCheck()!).getByText('1 error')).toBeDefined();
        await generate();
        expect(document.activeElement).toBe(issue(refusal));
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

    it('moves the focus to Build check when the check that Generate starts refuses the build', async () => {
        validate = request => ({ type: 'validation-failed', requestId: request.requestId, message: 'This build cannot be clocked.' });
        await opened();
        await generate();
        await advance(200);
        expect(buildCheck()).not.toBeNull();
        expect(within(buildCheck()!).getByText(/This build cannot be clocked/)).toBeDefined();
        expect(document.activeElement).toBe(buildCheck());
        expect(planBuild).not.toHaveBeenCalled();
    });

    it('shows and clears the Normal bulk pickup advisory and permits Check with it present', async () => {
        await opened({ format: 2, ...straightTurboPickup(2) });
        const { fields, commit } = await openEditor('dialog');
        await pick(fields, type, 'Bulk inserter');
        await pick(fields, quality, 'Normal');
        fireEvent.click(within(fields).getByRole('checkbox', { name: override }));
        const hand = within(fields).getByRole('spinbutton', { name: 'Hand size' });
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

if (part === 'edits') describe('machines whose recipe the game data does not have', () => {
    beforeEach(() => {
        captureDownloads();
        validate = validateBuild;
        answerQuery = query => queryWorker(query);
    });

    const foobar = { name: 'foobar-mod', quality: 'normal' } as const;
    const rare = { ...foobar, quality: 'rare' } as const;
    /** The gear build with these recipes, a machine each */
    const buildOf = (recipes: readonly { name: string; quality: 'normal' | 'rare' }[]) =>
        ({ ...FILE, machines: recipes.map((recipe, index) => ({ ...FILE.machines[0], id: index + 1, recipe })) });
    const textOf = (name: string) => `${name} is not in the game data. Choose another recipe.`;
    const recipeField = (id: number) => screen.getByRole('button', { name: `Recipe, Machine ${id}` });
    const markOf = (field: HTMLElement) => document.getElementById(`${field.id}-error`)?.textContent;
    const buildCheck = () => document.getElementById('build-validation');
    const problems = () => [...buildCheck()?.querySelectorAll('[role="group"]') ?? []].map(group => group.getAttribute('aria-label'));

    async function openFrom(source: string, file: ReturnType<typeof buildOf>) {
        if (source === 'file') await opened(file);
        else {
            localStorage.setItem(LEGACY_BUILD_KEY, JSON.stringify(file));
            await mountApp();
            showView('List view');
        }
        await advance(220);
    }

    describe.each(['saved build', 'file'])('from a %s', source => {
        it.each([
            { why: 'one', recipes: [foobar] },
            { why: 'two, of one name and two qualities', recipes: [foobar, rare] },
            { why: 'one named as a fluid is', recipes: [{ ...foobar, name: 'heavy-oil' }] },
        ])('marks $why, leads to each and does not generate', async ({ recipes }) => {
            await openFrom(source, buildOf(recipes));
            const texts = recipes.map(({ name }, index) => `Machine ${index + 1} recipe: ${textOf(name)}`);
            expect(problems()).toEqual(texts);
            for (const [index, { name }] of recipes.entries()) {
                expect(markOf(recipeField(index + 1))).toBe(textOf(name));
                await click(within(within(buildCheck()!).getByRole('group', { name: texts[index] })).getByRole('button', { name: 'Review setting' }));
                await advance(200);
                expect(document.activeElement).toBe(recipeField(index + 1));
            }
            await generate();
            await chooseMenuItem('Check only');
            expect(validateBuild).not.toHaveBeenCalled();
            expect(planBuild).not.toHaveBeenCalled();
            expect(problems()).toEqual(texts);
        });
    });

    it('marks it in the edit dialog', async () => {
        await openFrom('file', buildOf([foobar]));
        fireEvent.click(buildPanel().getByLabelText('Diagram view'));
        fireEvent.click(document.querySelector('.react-flow__node[data-id="machine-1"]')!);
        const dialog = screen.getByRole('dialog', { name: 'Machine 1' });
        expect(markOf(within(dialog).getByRole('button', { name: 'Recipe' }))).toBe(textOf('foobar-mod'));
    });

    it('removes the mark at once for a known recipe, and then generates', async () => {
        await openFrom('file', buildOf([foobar]));
        expect(markOf(recipeField(1))).toBe(textOf('foobar-mod'));
        await click(recipeField(1));
        const picker = within(screen.getByRole('dialog'));
        await act(async () => { fireEvent.change(picker.getByRole('textbox', { name: 'Search recipes' }), { target: { value: 'iron gear wheel' } }); });
        await click(picker.getByRole('button', { name: 'Iron gear wheel' }));
        await click(picker.getByRole('button', { name: 'Apply' }));
        expect(markOf(recipeField(1))).toBeUndefined();
        expect(problems()).toEqual([]);
        await advance(220);
        await generate();
        await advance(0);
        expect(planBuild).toHaveBeenCalledOnce();
    });

    it('keeps the name through a save and a new visit', async () => {
        const file = buildOf([foobar, rare]);
        await openFrom('file', file);
        await saved();
        expect((JSON.parse(await blobs.at(-1)!.text()) as typeof file).machines.map(machine => machine.recipe)).toEqual([foobar, rare]);
        cleanup();
        await mountApp();
        await advance(220);
        expect(savedBuild().machines.map((machine: { recipe: object }) => machine.recipe)).toEqual([foobar, rare]);
        expect(problems()).toHaveLength(2);
    });

    it('does not hold the other machines to the whole target', async () => {
        const file = buildOf([{ name: 'iron-gear-wheel', quality: 'normal' }, foobar]);
        await openFrom('file', { ...file, setpoint: { ...file.setpoint, items_per_second: 4 } });
        expect(problems()).toEqual([`Machine 2 recipe: ${textOf('foobar-mod')}`]);
    });
});

if (part === 'edits') it.each([
    ['iron-gear-wheel', 'The simulator can’t run basic oil processing yet. Leave its section out.'],
    ['petroleum-gas', 'Basic oil processing uses fluid inputs. This recipe’s petroleum gas can’t be counted yet. Leave its section out.'],
])('explains the oil refinery refusal in Build check for %s', async (name, message) => {
    validate = validateBuild;
    await mountApp();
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
    await importFile(config, 'oil-and-gears.json');
    await moreOptions('Check only');
    const panel = within(await screen.findByRole('region', { name: 'Build check' }));
    expect(await panel.findByRole('group', { name: `Item: ${message}` })).toBeDefined();
});

if (part === 'edits') describe('qualified items', () => {
    const normal = { name: 'iron-plate', quality: 'normal' } as const;
    const uncommon = { name: 'iron-plate', quality: 'uncommon' } as const;
    const co_product = { name: 'jellynut-seed', quality: 'uncommon' } as const;
    const recipe = 'iron-plate';
    const reason = { code: 'not-counted-yet' as const, item: co_product, choice: uncommon };
    const diagnostics: NonNullable<ValidationFailedResponse['diagnostics']> = [
        { kind: 'field', path: ['setpoint', 'item'], message: reasonString(reason), reason },
        { kind: 'refusal', opening: 'Check refused Uncommon jellynut seed.', problems: ['The build makes Uncommon iron plate.'] },
    ];
    const checked = vi.fn((message: Extract<WorkerRequest, { type: 'validate' }>): ValidationFailedResponse => ({
        type: 'validation-failed', requestId: message.requestId, message: reasonString(reason), diagnostics,
    }));

    /** Opens the page with lookups and files answered, imports the build, and gives its Setpoint panel and Item field */
    async function openSetpoint(config: object, name: string) {
        answerQuery = async query => query.kind === 'lookups' || query.kind === 'config-file'
            ? queryWorker(query) : new Promise(() => {});
        await mountApp();
        await importFile(config, name);
        const setpoint = within(document.querySelector<HTMLElement>('[data-build-anchor="target"]')!);
        return { setpoint, itemField: () => setpoint.getByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME }) };
    }

    it('opens a format-2 build on its saved uncommon output in the Item field, and saves each item picked with its quality', async () => {
        const base = { recipe: fixtureItem(recipe), prototype: 'electric-furnace', crafting_speed: 1, productivity: 0 };
        const config = {
            format: 2, setpoint: { item: uncommon, items_per_second: 1, copies: 1 },
            machines: [
                { id: 1, ...base },
                { id: 2, ...base, recipe: fixtureItem(recipe, 'uncommon') },
            ],
            belts: [], inserters: [], chests: [],
        };
        const { setpoint, itemField } = await openSetpoint(config, 'qualities.json');
        expect([itemField().value, itemField().closest('[title]')?.getAttribute('title')]).toEqual(['Iron plate', 'Uncommon iron plate']);
        expect(setpoint.queryByRole('combobox', { name: 'Output' })).toBeNull();
        expect(setpoint.queryByText('Recipe', { selector: 'label' })).toBeNull();
        expect(savedBuild().setpoint.item).toEqual(uncommon);

        /** Opens the Item picker, clicks the entry of the build's tab by its name, and applies it */
        const pick = async (tab: string, name: string) => {
            await click(itemField());
            const picker = screen.getByRole('dialog');
            await click(within(picker).getByRole('tab', { name: tab }));
            expect(within(picker).getAllByRole('tab')[0].getAttribute('aria-label')).toBe(tab);
            await click(within(picker).getByRole('button', { name }));
            await click(within(picker).getByRole('button', { name: 'Apply' }));
        };
        await pick('Made by this build', 'Iron plate');
        expect(savedBuild().setpoint.item).toEqual(normal);
        await pick('Made by this build', 'Uncommon iron plate');
        expect(savedBuild().setpoint.item).toEqual(uncommon);

        fireEvent.mouseDown(setpoint.getByRole('combobox', { name: 'Counts' }), { button: 0 });
        fireEvent.click(screen.getByRole('option', { name: 'Items destroyed' }));
        await pick('Used by this build', 'Uncommon iron ore');
        expect(savedBuild().setpoint.item).toEqual({ name: 'iron-ore', quality: 'uncommon' });
    });

    it('offers items and, for an item made, fluids as the Setpoint, never a resource, and gives a fluid its unit by its kind', async () => {
        const config = {
            format: 2, setpoint: { item: normal, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: recipe, quality: 'normal' as const }, prototype: 'electric-furnace', crafting_speed: 1, productivity: 0 }],
            belts: [], inserters: [], chests: [],
        };
        const { setpoint, itemField } = await openSetpoint(config, 'plates.json');
        /** What a search of the open Item picker finds, by name */
        const found = async (search: string) => {
            const picker = screen.getByRole('dialog');
            await act(async () => { fireEvent.change(within(picker).getByRole('textbox', { name: 'Search items' }), { target: { value: search } }); });
            return within(within(picker).getByRole('group', { name: 'Choose an item' })).queryAllByRole('button').map(tile => tile.getAttribute('aria-label'));
        };
        await click(itemField());
        // the vents and geysers are resources, neither an item nor a fluid
        expect(await found('fluorine vent')).not.toContain('Fluorine vent');
        expect(await found('sulfuric acid geyser')).not.toContain('Sulfuric acid geyser');
        expect(await found('molten iron')).toContain('Molten iron');
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Molten iron' }));
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }));
        expect(savedBuild().setpoint.item).toEqual(fixtureItem('molten-iron'));
        // no machine of the build makes it: the unit is still the fluid's
        expect(setpoint.getByRole('textbox', { name: 'Fluid per Second' })).toBeDefined();

        // an item destroyed is never a fluid: the fluid goes, and the picker offers none
        fireEvent.mouseDown(setpoint.getByRole('combobox', { name: 'Counts' }), { button: 0 });
        await click(screen.getByRole('option', { name: 'Items destroyed' }));
        expect(savedBuild().setpoint).toMatchObject({ item: null, counts: 'destroyed' });
        expect(itemField().value).toBe('');
        expect(setpoint.getByRole('textbox', { name: 'Items per Second' })).toBeDefined();
        await click(itemField());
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
        await mountApp();
        const config = {
            format: 2, setpoint: { item: co_product, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: recipe, quality: 'normal' as const }, prototype: 'electric-furnace', crafting_speed: 1, productivity: 0 }],
            belts: [], inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } }],
            chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
        };
        await importFile(config);
        await chooseMenuItem('Check only');
        expect(checked).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ config: expect.objectContaining({ setpoint: config.setpoint }) }));
        const panel = within(document.getElementById('build-validation')!);
        const issue = 'Item: Uncommon jellynut seed is not counted yet; choose Uncommon iron plate';
        const group = within(panel.getByRole('group', { name: issue }));
        expect(group.getByText(issue)).toBeDefined();
        expect(panel.getByText('Check refused Uncommon jellynut seed.')).toBeDefined();
        expect(document.getElementById('build-validation')!.textContent).not.toMatch(/(?:iron-plate|jellynut-seed)\/uncommon/);
        expect(panel.getByRole('group', { name: issue }).id).toBe('validation-issue-target-item');
        await click(group.getByRole('button', { name: 'Review setting' }));
        await advance(200);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: TARGET_ITEM_NAME }));
        expect(checked.mock.results[0].value.diagnostics?.[0]).toMatchObject({
            path: ['setpoint', 'item'], reason: { item: co_product, choice: uncommon },
        });
    });
});

if (part === 'edits') describe('Undo of the highest rounded setpoint', () => {
    /** Opens a build whose machine makes 121.33 gear wheels a second, with this rate as its setpoint */
    async function openTooHigh(items_per_second: Config['setpoint']['items_per_second']) {
        answerQuery = async query => ['lookups', 'config-file', 'machine-facts'].includes(query.kind) ? queryWorker(query) : new Promise(() => {});
        await mountApp();
        await importFile({
            format: 2, setpoint: { item: fixtureItem('iron-gear-wheel'), items_per_second, copies: 1 },
            machines: [{ id: 1, recipe: recipeRef('iron-gear-wheel'), prototype: 'assembling-machine-3', crafting_speed: 60.665, productivity: 0 }],
            belts: [], inserters: [], chests: [],
        });
        return screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
    }
    const offer = () => screen.findByRole('button', { name: 'Use 121/s' }, { timeout: 5000 });

    it('brings back the fraction that stood there', async () => {
        const field = await openTooHigh({ numerator: 2000, denominator: 7 });
        await click(await offer());
        expect(field.value).toBe('121');
        expect(savedBuild().setpoint.items_per_second).toBe(121);
        await undo();
        expect(field.value).toBe('2000/7');
        expect(savedBuild().setpoint.items_per_second).toEqual({ numerator: 2000, denominator: 7 });
        expect(await offer()).toBeDefined();
    });

    it.each([['500', '500'], ['2000/14', '1000/7']])('brings back %s, typed just before without leaving the field, as %s', async (typed, restored) => {
        const field = await openTooHigh(300);
        await offer();
        act(() => field.focus());
        await act(async () => { fireEvent.change(field, { target: { value: typed } }); });
        await click(await offer());
        expect(field.value).toBe('121');
        expect(document.activeElement).toBe(field);
        await undo();
        expect(field.value).toBe(restored);
    });

    it('keeps what is typed right after the press as another step', async () => {
        const field = await openTooHigh(300);
        await click(await offer());
        await act(async () => { fireEvent.change(field, { target: { value: '12' } }); });
        await undo();
        expect(field.value).toBe('121');
    });
});

if (part === 'edits') describe('when a machine\'s facts could not be worked out', () => {
    it('shows no maximum line, keeps Generate and Check only enabled, and lets Check name the machine', async () => {
        const raw = JSON.parse(grenadeSample) as Config;
        const broken = {
            ...raw,
            machines: raw.machines.map(m => m.id === 4 ? { ...m, crafting_speed: 0 } : m),
        };
        const facts_answers: unknown[] = [];
        let rate_max_answer: unknown = 'pending';
        validate = validateBuild;
        answerQuery = async query => {
            if (!['lookups', 'config-file', 'machine-facts', 'target-rate-max'].includes(query.kind)) {
                return new Promise(() => {});
            }
            const result = await queryWorker(query);
            if (query.kind === 'machine-facts') facts_answers.push(result);
            if (query.kind === 'target-rate-max') rate_max_answer = result;
            return result;
        };
        await mountApp();
        await importFile(broken, 'grenade.json');

        // Machines 1/2/5 share one facts key, machine 3 has another, and machine 4 (crafting_speed 0) has a third.
        await waitFor(() => {
            expect(facts_answers).toHaveLength(3);
            expect(rate_max_answer).toBeNull();
        }, { timeout: 5000 });
        expect(facts_answers.filter(answer => answer === null)).toHaveLength(1);
        expect(facts_answers.filter(answer => answer !== null)).toHaveLength(2);
        await act(async () => {});

        expect(document.getElementById('target-items-per-second-problem')).toBeNull();
        expect(screen.queryByText(/At most/)).toBeNull();
        const check_only = header().getByText<HTMLButtonElement>('Check only', { selector: 'button' });
        const generate_button = header().getByText<HTMLButtonElement>('Generate', { selector: 'button' });
        expect(check_only.disabled).toBe(false);
        expect(generate_button.disabled).toBe(false);

        await click(check_only);
        await waitFor(() => {
            const panel_text = document.getElementById('build-validation')?.textContent ?? '';
            expect(panel_text).toContain('Machine 4 crafting speed');
        }, { timeout: 5000 });
    });
});

if (part === 'edits') describe('when a machine has no recipe', () => {
    it('shows no maximum line, leads Generate and Check only to the empty recipe, and restores the right limit once a recipe is chosen', async () => {
        let releaseOther: (() => void) | undefined;
        let other_requested = false;
        let null_rate_max_answered = false;
        let machine2_rate_max_answered = false;
        validate = validateBuild;
        answerQuery = async query => {
            if (!['lookups', 'config-file', 'machine-facts', 'target-rate-max'].includes(query.kind)) {
                return new Promise(() => {});
            }
            const result = await queryWorker(query);
            if (query.kind === 'target-rate-max' && query.config.machines.some(m => m.id === 2 && m.recipe === null)) {
                null_rate_max_answered = true;
            }
            if (query.kind === 'target-rate-max' && query.config.machines.some(m => m.id === 2 && m.recipe?.name === 'pipe')) {
                machine2_rate_max_answered = true;
            }
            if (query.kind === 'machine-facts' && query.params.recipe.name === 'wooden-chest') {
                other_requested = true;
                await new Promise<void>(resolve => { releaseOther = resolve; });
            }
            return result;
        };
        await mountApp();
        await importFile({
            format: 2, setpoint: { item: fixtureItem('pipe'), items_per_second: 3, copies: 1 },
            machines: [{ id: 1, recipe: recipeRef('pipe'), crafting_speed: 1, productivity: 0 }],
            belts: [], inserters: [], chests: [],
        }, 'single-pipe.json');

        // One machine makes 2/s, so 3/s is blocked until a second machine is added.
        await waitFor(() => {
            expect(document.getElementById('target-items-per-second-problem')?.textContent).toContain('At most 2/s: Machine 1 makes 2/s.');
        }, { timeout: 5000 });
        expect(screen.getByRole('button', { name: 'Use 2/s' })).toBeDefined();
        const check_only = header().getByText<HTMLButtonElement>('Check only', { selector: 'button' });
        const generate_button = header().getByText<HTMLButtonElement>('Generate', { selector: 'button' });
        expect(check_only.disabled).toBe(true);
        expect(generate_button.disabled).toBe(true);

        // Add Machine 2 with no recipe and wait for the debounced target-rate-max query to settle too.
        await click(screen.getByRole('button', { name: 'Add Machine' }));
        await waitFor(() => expect(null_rate_max_answered).toBe(true), { timeout: 5000 });
        await act(async () => {});

        expect(document.getElementById('target-items-per-second-problem')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Use / })).toBeNull();
        expect(check_only.disabled).toBe(false);
        expect(generate_button.disabled).toBe(false);
        const panel_text = document.getElementById('build-validation')?.textContent ?? '';
        expect(panel_text).toContain('Set the recipe of Machine 2');
        expect(panel_text).not.toContain('Items per Second is more than the machines can make');

        const recipe2 = screen.getByRole('button', { name: 'Recipe, Machine 2' });
        const issue2 = () => document.getElementById('validation-issue-machine-recipe-2');
        await click(generate_button);
        await waitFor(() => expect(document.activeElement).toBe(issue2()), { timeout: 5000 });
        expect(validateBuild).not.toHaveBeenCalled();
        expect(planBuild).not.toHaveBeenCalled();

        const rate_field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
        rate_field.focus();
        await click(check_only);
        await waitFor(() => expect(document.activeElement).toBe(issue2()), { timeout: 5000 });
        expect(validateBuild).not.toHaveBeenCalled();

        // Following "Review setting" inside the issue focuses the empty recipe field itself.
        await click(within(issue2()!).getByRole('button', { name: 'Review setting' }));
        await waitFor(() => expect(document.activeElement).toBe(recipe2), { timeout: 5000 });

        async function pickRecipe2(search: string, label: string) {
            await click(recipe2);
            const dialog = await screen.findByRole('dialog');
            const picker = within(dialog);
            await act(async () => { fireEvent.change(picker.getByRole('textbox', { name: 'Search recipes' }), { target: { value: search } }); });
            await click(picker.getByRole('button', { name: label }));
            await click(picker.getByRole('button', { name: 'Apply' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 5000 });
        }

        // Choose a recipe that does not make the item: no old limit flashes while facts load, then 2/s returns.
        await pickRecipe2('wooden chest', 'Wooden chest');
        await waitFor(() => expect(other_requested).toBe(true), { timeout: 5000 });
        expect(document.getElementById('target-items-per-second-problem')).toBeNull();
        await act(async () => { releaseOther?.(); });
        await waitFor(() => {
            expect(document.getElementById('target-items-per-second-problem')?.textContent).toContain('At most 2/s: Machine 1 makes 2/s.');
        }, { timeout: 5000 });
        expect(check_only.disabled).toBe(true);
        expect(generate_button.disabled).toBe(true);

        // Choose a recipe that makes the item: 3/s becomes reachable, and 5/s shows both machines in the sum.
        await pickRecipe2('pipe', 'Pipe');
        await waitFor(() => {
            expect(machine2_rate_max_answered).toBe(true);
            expect(document.getElementById('target-items-per-second-problem')).toBeNull();
        }, { timeout: 5000 });
        expect(check_only.disabled).toBe(false);
        expect(generate_button.disabled).toBe(false);

        await act(async () => {
            fireEvent.change(rate_field, { target: { value: '5' } });
            fireEvent.blur(rate_field);
        });
        await waitFor(() => {
            expect(document.getElementById('target-items-per-second-problem')?.textContent).toContain('At most 4/s: Machines 1 and 2 make 4/s together.');
        }, { timeout: 5000 });
    });
});

if (part === 'comparison') describe('the comparison with Backward Scheduling', () => {
    const NAME = 'Compare with Backward Scheduling';
    const card = () => screen.queryByRole('region', { name: 'Comparison with Backward Scheduling' });
    const cardButton = (name: string) => within(card()!).getByRole<HTMLButtonElement>('button', { name });
    const barButtons = () => ['Check only', 'Generate'].map(name => header().getByText<HTMLButtonElement>(name, { selector: 'button' }).disabled);
    const describedBy = (element: Element) => document.getElementById(element.getAttribute('aria-describedby')!)?.textContent;
    const openPreview = async () => {
        preview_build.IS_PREVIEW_BUILD = true;
        saveGearBuild();
        await mountApp();
    };
    const compare = async () => {
        await click(cardButton('Compare'));
        await waitFor(() => expect(planBuild).toHaveBeenCalledOnce());
    };

    it('is not in the menu of a build that is no preview', async () => {
        saveGearBuild();
        await mountApp();
        await click(header().getByLabelText('More options'));
        within(openMenu()).getByText('Developer tools');
        expect(within(openMenu()).queryByText(NAME)).toBeNull();
    });

    it('is off on a preview, and makes no worker until Compare is pressed', async () => {
        // the workers that a page without the comparison makes as it starts
        saveGearBuild();
        await mountApp();
        const page_workers = workerMade.mock.calls.length;
        expect(page_workers).toBeGreaterThan(0);
        cleanup();
        workerMade.mockClear();
        await openPreview();
        expect(workerMade).toHaveBeenCalledTimes(page_workers);
        expect(card()).toBeNull();
        await generate();
        const with_generate = workerMade.mock.calls.length;
        await act(async () => failPlan!());
        await click(screen.getByRole('button', { name: 'Configure' }));
        await moreOptions(NAME);
        expect(screen.getByRole('button', { name: 'Results' }).getAttribute('aria-pressed')).toBe('true');
        expect(cardButton('Compare').disabled).toBe(false);
        expect(with_generate).toBe(page_workers);
        expect(workerMade).toHaveBeenCalledTimes(page_workers);
        planBuild.mockClear();
        await compare();
        expect(workerMade.mock.calls.length).toBeGreaterThan(page_workers);
    });

    it('says why Compare is off on the first visit, where the bar has no note', async () => {
        preview_build.IS_PREVIEW_BUILD = true;
        await mountApp();
        await moreOptions(NAME);
        expect(cardButton('Compare').disabled).toBe(true);
        expect(document.getElementById(ELEMENT_IDS.blockReason)).toBeNull();
        expect(describedBy(cardButton('Compare'))).toBe(PROBLEM_TEXT.routes);
    });

    it('turns Generate and Check off while it runs, and is off while they run', async () => {
        await openPreview();
        await moreOptions(NAME);
        await compare();
        expect(barButtons()).toEqual([true, true]);
        await click(cardButton('Cancel'));
        within(card()!).getByText('Comparison cancelled.');
        expect(barButtons()).toEqual([false, false]);
        await generate();
        expect(cardButton('Compare again').disabled).toBe(true);
    });

    it('ends with its result when the build changes, and when it is turned off', async () => {
        await openPreview();
        await moreOptions(NAME);
        await compare();
        await act(async () => { fireEvent.contextMenu(document.querySelector(`#${ELEMENT_IDS.targetItem}`)!); });
        within(card()!).getByText(/^Makes clocks for this build in two runs/);
        // the build without a setpoint has a problem, to which Generate would lead
        expect(cardButton('Compare').disabled).toBe(true);
        expect(describedBy(cardButton('Compare'))).not.toBe('');
        await undo();
        planBuild.mockClear();
        await compare();
        await moreOptions(NAME);
        expect(card()).toBeNull();
        expect(barButtons()).toEqual([false, false]);
    });
});
