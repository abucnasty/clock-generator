// @vitest-environment happy-dom
import { planAdmission } from '@/test/planAdmission';
import { act, cleanup, fireEvent, isInaccessible, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { ConfigSchema, type Config, type ConfigValidation, type LayoutBuild } from 'clock-generator/browser';
import { itemRef as fixtureItem, sameItem, setEntityAdditions, withoutPastedBuild } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import cultivation from 'clock-generator/resources/config-samples/gleba/iron-bacteria/iron-bacteria-380-cultivation.json?raw';
import App from './App';
import { proof } from '@/test/proofFixture';
import { MessageProvider } from '@/components/Messages';
import { page_results } from './pageResults';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { core_assets } from '@/test/coreWasm';
import { cableLayout, layoutBuildOfEntities, seedLayoutBuild, seedLayoutBuilds } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { buildKey, LOAD_OTHER_TAB_LABEL, LOADED_OTHER_TAB_MESSAGE, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { contextKeyOf, readBuildViewContext, writeBuildViewContext } from './buildViewContext';
import { startingResearch } from './startingResearch';
import { matchingTargetIndex, type KeptResults, type MatchingResultUpdate, type ResultsStore } from '@/features/results/storage/keptResults';
import type { KeptPick } from '@/features/results/selection';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { generatedForOf } from '@/utils/resultsStaleness';
import { encodeShareLink } from '@/test/shareLink';
import type { EngineAnswers, EngineQuery, PlannedResponse, WorkerRequest, WorkerResponse } from '@/worker/types';
import type { ClockAlternativeView } from '@/worker/resultTypes';

// These tests mount the full page on Layout builds and can switch builds and generate several times on a shared CI runner.
vi.setConfig({ testTimeout: 20_000 });
const SLOW = { timeout: 10_000 };

const { build: cableBuild, edit_data, factorio_data, inputs: cable_inputs } = cableLayout(engine);

const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({
    entity_number, name, position: { x, y }, ...fields,
});
const supply = (item: string, quality = 'normal') => ({
    infinity_settings: { filters: [{ index: 1, name: item, quality, count: 100, mode: 'at-least' }] },
});
const sink = { infinity_settings: { filters: [], remove_unfiltered_items: true } };

const SHARED_CONFIG = {
    format: 2, setpoint: { item: { name: 'iron-gear-wheel', quality: 'normal' }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }],
    belts: [],
    inserters: [
        { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 } },
    ],
    chests: [
        { id: 1, type: 'infinity-chest', item_filter: [{ item_name: { name: 'iron-plate', quality: 'normal' }, request_count: 100 }] },
        { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
    ],
};

function makeTwoDrillCarBuild(): LayoutBuild {
    const base = layoutBuildOfEntities(
        engine,
        factorio_data,
        cable_inputs.research,
        [
            at(1, 'cargo-wagon', 4.5, 4.5, { orientation: 0 }),
            at(2, 'electric-mining-drill', 1.5, 3.5, { direction: 4 }),
            at(3, 'electric-mining-drill', 1.5, 6.5, { direction: 4 }),
            at(4, 'infinity-chest', 0.5, 12.5, supply('iron-plate')),
            at(5, 'bulk-inserter', 1.5, 12.5, { direction: 12 }),
            at(6, 'assembling-machine-3', 3.5, 12.5, { recipe: 'iron-gear-wheel' }),
            at(7, 'bulk-inserter', 5.5, 12.5, { direction: 12 }),
            at(8, 'infinity-chest', 6.5, 12.5, sink),
        ],
        { item: fixtureItem('iron-gear-wheel'), items_per_second: 1, copies: 1 },
    );
    const first = setEntityAdditions([2], { ore: fixtureItem('iron-ore') })(base, edit_data);
    if (first.kind !== 'edited') throw new Error(first.reason);
    const second = setEntityAdditions([3], { ore: fixtureItem('coal') })(first.build, edit_data);
    if (second.kind !== 'edited') throw new Error(second.reason);
    return second.build;
}

function makeTwoItemCarBuild(): LayoutBuild {
    return layoutBuildOfEntities(
        engine,
        factorio_data,
        cable_inputs.research,
        [
            at(1, 'infinity-chest', 0.5, 0.5, supply('iron-plate')),
            at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
            at(3, 'infinity-chest', 0.5, 2.5, supply('copper-cable')),
            at(4, 'bulk-inserter', 1.5, 2.5, { direction: 12 }),
            at(5, 'cargo-wagon', 3.5, 1.5, { orientation: 0 }),
            at(6, 'bulk-inserter', 5.5, 1.5, { direction: 12 }),
            at(7, 'assembling-machine-3', 7.5, 1.5, { recipe: 'electronic-circuit' }),
            at(8, 'bulk-inserter', 9.5, 1.5, { direction: 12 }),
            at(9, 'infinity-chest', 10.5, 1.5, sink),
        ],
        { item: fixtureItem('electronic-circuit'), items_per_second: 1, copies: 1 },
    );
}

function makeUncommonGearBuild(): LayoutBuild {
    return layoutBuildOfEntities(
        engine,
        factorio_data,
        cable_inputs.research,
        [
            at(1, 'infinity-chest', 0.5, 0.5, supply('iron-plate', 'uncommon')),
            at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
            at(3, 'assembling-machine-3', 3.5, 0.5, { recipe: 'iron-gear-wheel', recipe_quality: 'uncommon' }),
            at(4, 'bulk-inserter', 5.5, 0.5, { direction: 12 }),
            at(5, 'infinity-chest', 6.5, 0.5, sink),
        ],
        { item: fixtureItem('iron-gear-wheel', 'uncommon'), items_per_second: 1, copies: 1 },
    );
}

const two_drill_car_build = makeTwoDrillCarBuild();
const two_item_car_build = makeTwoItemCarBuild();
const uncommon_gear_build = makeUncommonGearBuild();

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
const validateBuild = vi.fn((request: Validate) => worker(request));

vi.mock('@/utils/previewBuild', () => ({ IS_PREVIEW_BUILD: false }));
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (answerQuery) return answerQuery(query);
        return queryWorker(query);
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
    let last: Promise<unknown> = Promise.resolve();
    worker = data => {
        const answer = last.then(async () => {
            const key = 'requestId' in data ? data.requestId : undefined;
            await port.onmessage!({ data });
            const response = responses.get(key);
            if (!response) throw new Error(`No worker response for ${data.type}`);
            responses.delete(key);
            return response;
        });
        last = answer.catch(() => {});
        return answer;
    };
    expect(await worker({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });
});

let next_query_id = 0;
async function queryWorker<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = await worker({ type: 'query', requestId: --next_query_id, query });
    if (response.type !== 'answer') throw new Error(JSON.stringify(response));
    return structuredClone(response.answer) as EngineAnswers[K];
}

beforeEach(() => {
    pointerHits();
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    answerQuery = undefined;
    planned_view = undefined;
    planned_tasks = [];
    validate = request => ({ type: 'validated', requestId: request.requestId, validation: VALIDATION });
    validateBuild.mockClear();
    planBuild.mockClear();
    saveClock.mockClear();
    saved_state.current = null;
    failPlan = undefined;
    finishProof = undefined;
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** A clock as the worker posts it: with its blueprint, and with no enable windows when `none` */
function clock(none: boolean): ClockAlternativeView {
    const view = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];
    const history = { total_duration_ticks: 60, entities: [] };
    return { ...view, blueprintString: '0eNoBAAAA', install: { book: false, wiring: [], drills: [], lines: {} }, transferHistory: history, stateTransitionHistory: history,
        clockWindows: none ? {} : { 'inserter:1': [{ start: 0, end: 5 }] },
        ranking: { ...view.ranking, ...(none && { no_enable_windows: true }) } } as unknown as ClockAlternativeView;
}

function saveLayoutSample(deeper = false) {
    const base = cableBuild(1);
    const build: LayoutBuild = deeper ? { ...base, advanced: { search_for_fewer_wake_ups: true } } : base;
    seedLayoutBuild(build);
}

const header = () => within(document.querySelector('header')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const openMenu = () => document.querySelector<HTMLElement>('[role="menu"]')!;
const generateButton = () => header().getByText('Generate', { selector: 'button' }) as HTMLButtonElement;
const generate = () => click(generateButton());
const showResults = () => click(screen.getByRole('button', { name: 'Results' }));
const undo = async () => click(await waitFor(() => within(document.querySelector<HTMLElement>('[data-message]')!).getByRole('button', { name: 'Undo' }), SLOW));
const clockName = () => document.querySelector('[data-clock-header] [data-clock-name]');
const activeBuild = () => sessionStorage.getItem(TAB_BUILD_KEY);
const savedBuild = () => JSON.parse(localStorage.getItem(buildKey(activeBuild()!))!);

async function mountRaw() {
    const page = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    return page;
}

async function mountApp(wait_ready = true) {
    const page = render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(header().queryByText('Generate', { selector: 'button' })).not.toBeNull(), SLOW);
    if (wait_ready) await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await act(async () => {});
    return page;
}

async function moreOptions(name: string) {
    await click(header().getByLabelText('More options'));
    await click(within(openMenu()).getByText(name));
}

async function importFile(config: object, name = 'build.json') {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    await act(async () => { fireEvent.change(input!, { target: { files: [new File([JSON.stringify(config)], name)] } }); });
}

async function generated(view: ClockAlternativeView) {
    saveLayoutSample(view.proofIdentity !== undefined);
    planned_view = view;
    await mountApp();
    await generate();
    await waitFor(() => expect(clockName()).not.toBeNull(), SLOW);
}

async function switchBuild(label: string) {
    await click(header().getByLabelText(/^Build: /));
    await click(within(openMenu()).getByText(label));
}

describe('a build whose two drills drop different ores into the free slots of one container', () => {
    const TITLE = 'Two ores share the free slots of one container';
    const linesIn = (view: string) => within(document.querySelector<HTMLElement>(`[data-build-view="${view}"]`)!).queryAllByText(TITLE);
    const open = async () => {
        seedLayoutBuild(two_drill_car_build);
        await mountApp();
    };

    it('warns when it is loaded, and lets it generate', async () => {
        await open();
        const state_btn = document.getElementById('build-validation') as HTMLButtonElement;
        expect(state_btn.disabled).toBe(false);
        await click(state_btn);
        expect(within(screen.getByRole('dialog')).getByText(TITLE)).toBeTruthy();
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
        const state_btn = document.getElementById('build-validation') as HTMLButtonElement;
        expect(state_btn.disabled).toBe(false);
        await click(state_btn);
        expect(within(screen.getByRole('dialog')).getAllByText(TITLE)).toHaveLength(1);
    });
});

it('warns of inserters that bring two items into the free slots of one container, lets it generate, and shows the warning in Results beside the error', async () => {
    const TITLE = 'Two items share the free slots of one container';
    const linesIn = (view: string) => within(document.querySelector<HTMLElement>(`[data-build-view="${view}"]`)!)
        .queryAllByText(TITLE);
    seedLayoutBuild(two_item_car_build);
    await mountApp();
    const state_btn = document.getElementById('build-validation') as HTMLButtonElement;
    expect(state_btn.disabled).toBe(false);
    await click(state_btn);
    expect(within(screen.getByRole('dialog')).getByText(TITLE)).toBeTruthy();
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); });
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

it.each(['Clear item', 'a right-click'])('keeps the page and its clock when %s empties the setpoint item', async way => {
    await generated(clock(false));
    await click(screen.getByRole('button', { name: 'Configure' }));
    const itemField = () => document.querySelector<HTMLElement>(`#${ELEMENT_IDS.targetItem}`)!;
    if (way === 'Clear item') {
        await click(itemField());
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear item' }));
    } else {
        await act(async () => { fireEvent.contextMenu(itemField()); });
    }
    expect(savedBuild().setpoint.item).toBeNull();
    await showResults();
    expect(clockName()).not.toBeNull();
    expect(document.querySelector('[data-build-view="results"]')!.textContent).toContain('Item (copper cable → none)');
});

it.each(['Delete', 'Open shared'])('brings back the clock set aside for %s when the store has no record', async action => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await generated({ ...clock(false), blueprintString: 'uncached-clock' });
    if (action === 'Delete') {
        await switchBuild('Delete build');
    } else {
        const link = await encodeShareLink({ name: 'Shared', config: ConfigSchema.parse(SHARED_CONFIG) }, '');
        window.history.replaceState(null, '', link);
        await act(async () => { window.dispatchEvent(new Event('hashchange')); });
        const dialog = await screen.findByRole('dialog', { name: 'Open a shared build?' }, { timeout: 5000 });
        await click(within(dialog).getByRole('button', { name: 'Open build' }));
    }
    expect(activeBuild()).not.toBe('default');
    await undo();
    await waitFor(() => expect(activeBuild()).toBe('default'), SLOW);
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

it('cannot mark a clock shown after a new mount moved to a blank build', async () => {
    const { page_results: markers } = await vi.importActual<typeof import('./pageResults')>('./pageResults');
    vi.spyOn(page_results, 'writeShownMarker').mockImplementation(markers.writeShownMarker);
    const kept = await generateAndStoreClock();
    cleanup();
    const { reads, release } = await holdClockRead(kept, 'first read');
    const prior = await mountRaw();
    await waitFor(() => expect(reads).toHaveBeenCalledOnce(), SLOW);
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

it('ignores a late clock restore from build A after switching to build B on the same mount', async () => {
    const { page_results: markers } = await vi.importActual<typeof import('./pageResults')>('./pageResults');
    vi.spyOn(page_results, 'writeShownMarker').mockImplementation(markers.writeShownMarker);
    const { createMemoryResultsStore } = await vi.importActual<typeof import('@/utils/resultsStore')>('@/utils/resultsStore');
    const kept = createMemoryResultsStore();
    const build_a = cableBuild(4);
    const build_b = cableBuild(2);
    const read_a = engine.readLayoutBuild(build_a, factorio_data);
    if (read_a.kind !== 'read' || read_a.status !== 'ready') throw new Error('expected ready read for build A');
    const engine_a = withoutPastedBuild(formDataToConfig(layoutForm(build_a, read_a)));
    await kept.put({
        ranking_model: 'axiom-1-0',
        generatedFor: generatedForOf(engine_a),
        generationAssumptions: null,
        alternatives: [clock(false)],
        pickRule: null,
        skippedSearches: [],
        searchedDeeper: false,
        stopped: false,
        lean: false,
    }, null, 1);
    vi.spyOn(page_results, 'open').mockResolvedValue(kept);

    seedLayoutBuilds([
        { id: 'build-b', name: 'Build B', build: build_b, created_at: 2, opened_at: 2 },
        { id: 'build-a', name: 'Build A', build: build_a, created_at: 1, opened_at: 1 },
    ], 'build-b');
    await mountApp();
    expect(markers.readShownMarker()).toBeNull();

    const { reads, release } = await holdClockRead(kept, 'first read');
    await switchBuild('Build A');
    await waitFor(() => expect(reads).toHaveBeenCalledOnce(), SLOW);

    // Switch back to Build B on the same live mount while Build A's restore read is still in flight.
    await switchBuild('Build B');
    await waitFor(() => expect(activeBuild()).toBe('build-b'), SLOW);
    expect(markers.readShownMarker()).toBeNull();

    const touch = vi.spyOn(kept, 'touch');
    await act(async () => release());
    await showResults();
    expect(clockName()).toBeNull();
    expect(markers.readShownMarker()).toBeNull();
    expect(touch).not.toHaveBeenCalled();
});

it('shows no clock of the opened file after Undo, before or after a reload', async () => {
    const { page_results: markers } = await vi.importActual<typeof import('./pageResults')>('./pageResults');
    vi.spyOn(page_results, 'writeShownMarker').mockImplementation(markers.writeShownMarker);
    await generateAndStoreClock();
    const stored_cable = cableBuild(1);
    // Import the file once and generate so its normalized key is in the store
    await importFile(stored_cable, 'cable.json');
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await generate();
    await waitFor(() => expect(markers.readShownMarker()).not.toBeNull(), SLOW);
    const file_key = markers.readShownMarker()!;
    // Start from an empty Layout build with no clocks, open the Layout file that HAS stored clocks, then Undo
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    seedLayoutBuild(emptyLayoutForm(startingResearch())._layout!.build);
    await mountApp(false);
    await waitFor(() => expect(document.querySelector('[data-layout-editor]')).not.toBeNull(), SLOW);
    expect(markers.readShownMarker()).toBeNull();
    await importFile(stored_cable, 'cable.json');
    await screen.findByText('Build file opened.');
    await waitFor(() => expect(markers.readShownMarker()).toBe(file_key), SLOW);
    await showResults();
    expect(clockName()).not.toBeNull();
    await undo();
    await waitFor(() => expect(clockName()).toBeNull(), SLOW);
    expect(document.querySelector('[data-layout-editor]')).not.toBeNull();
    expect(markers.readShownMarker()).toBeNull();
    expect(screen.queryByRole('button', { name: /copy old clock/i })).toBeNull();
    // After a reload the restored empty Layout build still has no clocks from the undone file
    cleanup();
    await mountApp(false);
    await waitFor(() => expect(document.querySelector('[data-layout-editor]')).not.toBeNull(), SLOW);
    expect(clockName()).toBeNull();
    expect(markers.readShownMarker()).toBeNull();
});

it('keeps the saved Results view until the startup retry resolves', async () => {
    const kept = await generateAndStoreClock();
    cleanup();
    const savedView = () => readBuildViewContext(localStorage, 'default').view;
    expect(savedView()).toBe('results');
    const { reads, release } = await holdClockRead(kept, 'retry');
    await mountRaw();
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2), SLOW);
    expect(savedView()).toBe('results');
    await act(async () => release());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Results' }).getAttribute('aria-pressed')).toBe('true'), SLOW);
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
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await generate();
    await waitFor(() => expect(failPlan).toBeDefined(), SLOW);
    return { reads, release, id, before };
}

it('retries a superseded read exactly once on empty cancellation', async () => {
    const { reads, release } = await generateDuringRestore();
    expect(reads).toHaveBeenCalledOnce();
    await click(header().getByRole('button', { name: 'Cancel' }));
    await act(async () => release());
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2), SLOW);
    await waitFor(() => expect(clockName()).not.toBeNull(), SLOW);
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
    await generate();
    expect(reads).toHaveBeenCalledOnce();
    await waitFor(() => expect(clockName()).not.toBeNull(), SLOW);
    expect(document.body.textContent).not.toContain('Held plan failed');
});

it('leaves a new build without clocks when Undo returns from a build with stored results', async () => {
    await generateAndStoreClock();
    await switchBuild('New build');
    const blank = activeBuild();
    expect(blank).toBeTruthy();
    await switchBuild('Delete build');
    await waitFor(() => expect(activeBuild()).toBe('default'), SLOW);
    await showResults();
    await waitFor(() => expect(clockName()).not.toBeNull(), SLOW);
    await undo();
    await waitFor(() => expect(activeBuild()).toBe(blank), SLOW);
    await showResults();
    expect(clockName()).toBeNull();
});

it('says that Search deeper turned on a setting of the build, and offers no Undo of it by the button or the key', async () => {
    planned_tasks = [{ id: 'planned-moving-belt', label: 'Time-Study Windows', only_when_needed: true }];
    const view = clock(false);
    await generated({ ...view, qualification: { qualifies: true, labels: [] }, assessment: { ...view.assessment, wake_ups_per_minute: 0 }, ranking: { ...view.ranking, wake_ups_per_minute: 0 } });
    await click(screen.getByRole('checkbox', { name: 'Always search deeper for this build' }));
    await click(screen.getByRole('button', { name: 'Search deeper' }));
    const keptOn = () => savedBuild().advanced?.search_for_fewer_wake_ups;
    await waitFor(() => expect(keptOn()).toBe(true), SLOW);
    expect(screen.queryByText(/Updated build settings/)).toBeNull();
    expect(screen.getByText('Search for fewer wakeups is on for this build.')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    await act(async () => { fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true }); });
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(keptOn()).toBe(true);
});

describe('the notice that another tab changed the build', () => {
    const copies = () => document.getElementById(ELEMENT_IDS.targetCopies) as HTMLInputElement;
    const rate = () => document.getElementById(ELEMENT_IDS.targetRate) as HTMLInputElement;
    const editCopies = (value: string) => act(async () => {
        fireEvent.change(copies(), { target: { value } });
        fireEvent.blur(copies());
    });

    /** This tab has 5 copies; another tab then saves the build with a rate of 3 and its old copies */
    async function changedInBothTabs() {
        saveLayoutSample();
        await mountApp();
        const other = cableBuild(3);
        await editCopies('5');
        await waitFor(() => expect(savedBuild().setpoint.copies).toBe(5), SLOW);
        const key = buildKey(activeBuild()!), text = JSON.stringify(other);
        localStorage.setItem(key, text);
        act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: text })); });
        await click(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL }));
        await waitFor(() => expect([rate().value, copies().value]).toEqual(['3', '1']), SLOW);
    }

    it('loads the version of the other tab when its action is clicked, and Undo brings this tab\'s back', async () => {
        await changedInBothTabs();
        expect([rate().value, copies().value]).toEqual(['3', '1']);
        expect(document.querySelector('[data-message]')?.textContent).toContain(LOADED_OTHER_TAB_MESSAGE);
        await undo();
        await waitFor(() => expect([rate().value, copies().value]).toEqual(['1', '5']), SLOW);
        expect(savedBuild().setpoint).toMatchObject({ items_per_second: 1, copies: 5 });
    });

    it('saves the next edit on top of the version it loaded', async () => {
        await changedInBothTabs();
        await editCopies('3');
        await waitFor(() => expect(savedBuild().setpoint).toMatchObject({ items_per_second: 3, copies: 3 }), SLOW);
        cleanup();
        await mountApp(false);
        await waitFor(() => expect([rate().value, copies().value]).toEqual(['3', '3']), SLOW);
        expect(savedBuild().setpoint).toMatchObject({ items_per_second: 3, copies: 3 });
    });
});

it('ignores an outstanding file after Reset and Undo return to identical build data', async () => {
    await generated(clock(false));
    const initial = clockName()!.textContent;
    let release: (() => void) | undefined;
    answerQuery = async query => {
        if (query.kind === 'layout-read' && (query.build as LayoutBuild).setpoint.items_per_second === 2) {
            await new Promise<void>(resolve => { release = resolve; });
        }
        return queryWorker(query);
    };
    await importFile(cableBuild(2), 'other.json');
    await waitFor(() => expect(release).toBeDefined(), SLOW);
    await moreOptions('Reset build');
    await undo();
    await showResults();
    await waitFor(() => expect(clockName()?.textContent).toBe(initial), SLOW);
    await act(async () => release!());
    expect(clockName()?.textContent).toBe(initial);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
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
    const name = () => clockName()?.textContent;
    const initial = name();
    expect(initial).toBeTruthy();
    expect(saveClock).toHaveBeenCalledOnce();
    await moreOptions('Reset build');
    expect(name()).toBeUndefined();
    await undo();
    await showResults();
    await waitFor(() => expect(name()).toBe(initial), SLOW);
    await act(async () => original!());
    expect(name()).toBe(initial);
    expect(saveClock).toHaveBeenCalledOnce();
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await generate();
    await waitFor(() => expect(finishProof).not.toBe(original), SLOW);
    await act(async () => finishProof!());
    expect(saveClock).toHaveBeenCalledTimes(3);
    expect(saveClock.mock.calls.at(-1)![0].alternatives[0].assessment.proof_ledger).toEqual(proof.proof_ledger);
});

it('shows the qualified setpoint as a pip in the Results header', async () => {
    seedLayoutBuild(uncommon_gear_build);
    const { container } = await mountApp();
    await showResults();
    const summary = container.querySelector('[data-header-setpoint]');
    expect.soft(summary?.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
    expect(summary?.textContent).toMatch(/Uncommon iron gear wheel/i);
});

describe('the page footer', () => {
    it.each(['Paste', 'Configure', 'Results'])('offers changelog, credits and support on %s', async (stage) => {
        if (stage === 'Results') {
            await generated(clock(false));
        } else {
            if (stage === 'Configure') saveLayoutSample();
            await mountApp(stage === 'Configure');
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

describe('qualified recipe worker queries', () => {
    const normal = { name: 'iron-plate', quality: 'normal' } as const;
    const uncommon = { name: 'iron-plate', quality: 'uncommon' } as const;
    const recipe = 'iron-plate';

    it('returns on-demand worker facts for normal and uncommon recipes', async () => {
        const params = { recipe: { name: recipe, quality: 'uncommon' as const }, crafting_speed: 1, productivity: 0 };
        const qualified = await queryWorker({ kind: 'machine-facts', params });
        const normal_facts = await queryWorker({ kind: 'machine-facts', params: { ...params, recipe: fixtureItem(recipe) } });
        expect(qualified).toMatchObject({ recipe, output_item: uncommon, inputs: [{ item_name: { name: 'iron-ore', quality: 'uncommon' } }] });
        expect(normal_facts).toMatchObject({ recipe, output_item: normal, inputs: [{ item_name: { name: 'iron-ore', quality: 'normal' } }] });
        const { recipeVariants } = await queryWorker({ kind: 'lookups' });
        expect(recipeVariants.get('molten-iron-from-lava')?.get('uncommon')?.output).toMatchObject({
            item: { name: 'stone', quality: 'uncommon' }, choices: [{ name: 'molten-iron', quality: 'normal' }, { name: 'stone', quality: 'uncommon' }], fluid_choice: { name: 'molten-iron', quality: 'normal' },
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
});
