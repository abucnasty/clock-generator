// @vitest-environment happy-dom
import { planAdmission } from '@/test/planAdmission';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigSchema, type Config, type ConfigValidation } from 'clock-generator/browser';
import { itemRef as fixtureItem, reasonString, recipeRef } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import grenadeSample from 'clock-generator/resources/config-samples/intermediates/grenade/grenade-240-fills-belt-exactly.json?raw';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { core_assets } from '@/test/coreWasm';
import { mixedEndsPickup, straightTurboPickup } from '@/test/straightTurboPickup';
import { TARGET_ITEM_NAME } from '@/utils/a11yLabels';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { buildKey, LEGACY_BUILD_KEY, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { parseFormConfig } from '@/utils/configForm/formConfig';
import type { EngineAnswers, EngineQuery, ValidationFailedResponse, WorkerRequest, WorkerResponse } from '@/worker/types';

// Form-only page tests (List view, Diagram edit dialog, Build check, SetpointForm, format-2 files).
vi.setConfig({ testTimeout: 20_000 });

const VALIDATION: ConfigValidation = { counts: 'made', output_swings_per_cycle: 2, cycle_ticks: 60, used_lcm: 1, window_cycle_ticks: 60, transfer_plan: { entities: [], computed_lcm: 1 } };

type Validate = Extract<WorkerRequest, { type: 'validate' }>;

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let answerQuery: ((query: EngineQuery) => Promise<unknown>) | undefined;
let validate: (request: Validate) => WorkerResponse | Promise<WorkerResponse>;
const planBuild = vi.fn<(request: Extract<WorkerRequest, { type: 'plan' }>) => void>();
const validateBuild = vi.fn((request: Validate) => worker(request));

vi.mock('@/utils/previewBuild', () => ({ IS_PREVIEW_BUILD: false }));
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
        if (query.kind === 'lookups' || query.kind === 'layout-read') return queryWorker(query);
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
                if (message.type === 'plan') planBuild(message);
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({
    page_results: {
        open: async () => ({ entries: () => [], put: async () => {}, updateMatching: async () => false, setPick: async () => {} }),
        readShownMarker: () => null, writeShownMarker: () => {},
    },
}));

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
    validate = request => ({ type: 'validated', requestId: request.requestId, validation: VALIDATION });
    validateBuild.mockClear();
    planBuild.mockClear();
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function mountApp() {
    const page = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    return page;
}

const header = () => within(document.querySelector('header')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const openMenu = () => document.querySelector<HTMLElement>('[role="menu"]')!;
const generate = () => click(header().getByText('Generate', { selector: 'button' }));
const undo = async () => click(await screen.findByRole('button', { name: 'Undo' }, { timeout: 5000 }));
const activeBuild = () => sessionStorage.getItem(TAB_BUILD_KEY);
const savedBuild = () => JSON.parse(localStorage.getItem(buildKey(activeBuild()!))!);

async function moreOptions(name: string) {
    await click(header().getByLabelText('More options'));
    await click(within(openMenu()).getByText(name));
}

async function importFile(config: object, name = 'build.json') {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    await act(async () => { fireEvent.change(input!, { target: { files: [new File([JSON.stringify(config)], name)] } }); });
}

describe('the blank build introduction', () => {
    it('reveals Build check on a saved blank form when choosing Hide this introduction', async () => {
        localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(createDefaultConfig()));
        const { container } = await mountApp();
        const intro = screen.getByRole('region', { name: 'Make a clock for your build' });
        expect({
            buildCheck: container.querySelector('#build-validation') !== null,
            startNote: container.querySelector('#workflow-block-reason') !== null,
        }).toEqual({ buildCheck: false, startNote: false });
        fireEvent.click(within(intro).getByRole('button', { name: 'Hide this introduction' }));
        expect(container.querySelector('#intro-card')).toBeNull();
        expect(container.querySelector('#build-validation')).toBe(screen.getByRole('region', { name: 'Build check' }));
        expect(container.querySelector('#workflow-block-reason')).not.toBeNull();
    });
});

/** A gear assembler fed from a chest by inserter 1 and emptied into a chest by inserter 2; neither inserter states its kind or quality */
const FILE = {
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
type SavedInserter = { id: number; prototype?: string; quality?: string; stack_size?: number };

let blobs: Blob[];
function captureDownloads() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    blobs = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => { blobs.push(blob as Blob); return 'blob:saved'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
}

const row = (id: number) => document.getElementById(`entity-inserter-${id}`)!;
const details = (id: number) => within(row(id)).getByLabelText(`Entity details for Inserter ${id}`);
const buildPanel = () => within(document.querySelector<HTMLElement>('[data-build-anchor="build"]')!);
const showView = (name: string) => fireEvent.click(buildPanel().getByLabelText(name));
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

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
const iconOf = (icon: Element) => [icon.getAttribute('aria-label'), ...[...icon.querySelectorAll('img')].map(img => img.getAttribute('src')).filter(src => src?.includes('/badge-'))];
const rowIcon = (id: number) => iconOf(row(id).querySelector('[role="img"]')!);
const assetOf = (kind: string, grade: string) => [`${kind}, ${grade[0].toUpperCase()}${grade.slice(1)} quality`, `/images/inserter-preview/badge-${grade}.png`];
const keysOf = (row: SavedInserter) => ({ prototype: 'prototype' in row, quality: 'quality' in row });

describe('a build file whose inserters omit kind and quality', () => {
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

describe('a build made in the form whose export belt states a secondary setpoint', () => {
    it('keeps it after another entity is edited, saved and opened again, and generates with it', async () => {
        // machine 2 makes iron sticks, which inserter 4 drops onto lane 1 of belt 1: 2 a second leave there
        const stick = { name: 'iron-stick', quality: 'normal' as const };
        const file = { ...FILE,
            machines: [...FILE.machines, { ...FILE.machines[0], id: 2, recipe: stick }],
            belts: [{ id: 1, type: 'turbo-transport-belt', strategy: 'export', lanes: [{ ingredient: stick, stack_size: 4, consumption_per_second: 2 }, { ingredient: null, stack_size: 4 }] }],
            inserters: [...FILE.inserters, { id: 3, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 2 } }, { id: 4, source: { type: 'machine', id: 2 }, sink: { type: 'belt', id: 1 } }] };
        const rates = (config: { belts: readonly { strategy?: string; lanes: readonly object[] }[] }) => config.belts.map(({ strategy, lanes }) =>
            ({ strategy, rates: lanes.map(lane => (lane as { consumption_per_second?: number }).consumption_per_second) }));
        const kept = [{ strategy: 'export', rates: [2, undefined] }];
        await opened(file);
        fireEvent.click(details(2));
        fireEvent.click(within(row(2)).getByRole('checkbox', { name: 'Override hand size, Inserter 2' }));
        await waitFor(() => expect((savedBuild() as typeof FILE & { inserters: SavedInserter[] }).inserters[1].stack_size).toBe(16));
        expect(rates(savedBuild())).toEqual(kept);

        cleanup();
        await mountApp();
        await waitFor(() => expect((header().getByText('Generate', { selector: 'button' }) as HTMLButtonElement).disabled).toBe(false));
        await generate();
        await waitFor(() => expect(planBuild).toHaveBeenCalledOnce());
        expect(rates(planBuild.mock.calls[0][0].config)).toEqual(kept);
    });
});

describe('the Build check after an inserter edit', () => {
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
        const marked = { ...FILE, belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: 'iron-gear-wheel', quality: 'normal' }, stack_size: 4 }, { ingredient: { name: 'iron-gear-wheel', quality: 'normal' }, stack_size: 4 }] }],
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

describe('machines whose recipe the game data does not have', () => {
    beforeEach(() => {
        captureDownloads();
        validate = validateBuild;
        answerQuery = query => queryWorker(query);
    });

    const foobar = { name: 'foobar-mod', quality: 'normal' } as const;
    const rare = { ...foobar, quality: 'rare' } as const;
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

it.each([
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

describe('qualified items in the form', () => {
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
        const found = async (search: string) => {
            const picker = screen.getByRole('dialog');
            await act(async () => { fireEvent.change(within(picker).getByRole('textbox', { name: 'Search items' }), { target: { value: search } }); });
            return within(within(picker).getByRole('group', { name: 'Choose an item' })).queryAllByRole('button').map(tile => tile.getAttribute('aria-label'));
        };
        await click(itemField());
        expect(await found('fluorine vent')).not.toContain('Fluorine vent');
        expect(await found('sulfuric acid geyser')).not.toContain('Sulfuric acid geyser');
        expect(await found('molten iron')).toContain('Molten iron');
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Molten iron' }));
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }));
        expect(savedBuild().setpoint.item).toEqual(fixtureItem('molten-iron'));
        expect(setpoint.getByRole('textbox', { name: 'Fluid per Second' })).toBeDefined();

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

describe('Undo of the highest rounded setpoint', () => {
    async function openTooHigh(items_per_second: Config['setpoint']['items_per_second']) {
        answerQuery = async query => ['lookups', 'config-file', 'machine-facts', 'target-rate-max'].includes(query.kind) ? queryWorker(query) : new Promise(() => {});
        await mountApp();
        await importFile({
            format: 2, setpoint: { item: fixtureItem('iron-gear-wheel'), items_per_second, copies: 1 },
            machines: [{ id: 1, recipe: recipeRef('iron-gear-wheel'), prototype: 'assembling-machine-3', crafting_speed: 60.665, productivity: 0 }],
            chests: [
                { id: 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem('iron-plate'), request_count: 200 }], remove_unfiltered_items: false },
                { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
            ],
            belts: [],
            inserters: [
                { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, prototype: 'bulk-inserter', quality: 'legendary', stack_size: 16 },
                { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, prototype: 'bulk-inserter', quality: 'legendary', stack_size: 16 },
                { id: 3, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, prototype: 'bulk-inserter', quality: 'legendary', stack_size: 16 },
                { id: 4, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, prototype: 'bulk-inserter', quality: 'legendary', stack_size: 16 },
                { id: 5, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, prototype: 'bulk-inserter', quality: 'legendary', stack_size: 16 },
            ],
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

describe('when a machine\'s facts could not be worked out', () => {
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

describe('when a machine has no recipe', () => {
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
        const pipe_chests = [
            { id: 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem('iron-plate'), request_count: 200 }], remove_unfiltered_items: false },
            { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
        ];
        const pipe_inserters = [
            { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 },
            { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, stack_size: 16 },
        ];
        await importFile({
            format: 2, setpoint: { item: fixtureItem('pipe'), items_per_second: 3, copies: 1 },
            machines: [{ id: 1, recipe: recipeRef('pipe'), crafting_speed: 1, productivity: 0 }],
            belts: [], inserters: pipe_inserters, chests: pipe_chests,
        }, 'single-pipe.json');

        await waitFor(() => {
            expect(document.getElementById('target-items-per-second-problem')?.textContent).toContain('At most 2/s: Machine 1 makes 2/s.');
        }, { timeout: 5000 });
        expect(screen.getByRole('button', { name: 'Use 2/s' })).toBeDefined();
        const check_only = header().getByText<HTMLButtonElement>('Check only', { selector: 'button' });
        const generate_button = header().getByText<HTMLButtonElement>('Generate', { selector: 'button' });
        expect(check_only.disabled).toBe(true);
        expect(generate_button.disabled).toBe(true);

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

        await pickRecipe2('wooden chest', 'Wooden chest');
        await waitFor(() => expect(other_requested).toBe(true), { timeout: 5000 });
        expect(document.getElementById('target-items-per-second-problem')).toBeNull();
        await act(async () => { releaseOther?.(); });
        await waitFor(() => {
            expect(document.getElementById('target-items-per-second-problem')?.textContent).toContain('At most 2/s: Machine 1 makes 2/s.');
        }, { timeout: 5000 });
        expect(check_only.disabled).toBe(true);
        expect(generate_button.disabled).toBe(true);

        await pickRecipe2('pipe', 'Pipe');
        await waitFor(() => {
            expect(machine2_rate_max_answered).toBe(true);
            expect(document.getElementById('target-items-per-second-problem')).toBeNull();
        }, { timeout: 5000 });
        expect(check_only.disabled).toBe(false);
        expect(generate_button.disabled).toBe(false);

        // With both pipe machines wired, the feasibility limit is 4/s across Machines 1 and 2.
        await importFile({
            format: 2, setpoint: { item: fixtureItem('pipe'), items_per_second: 5, copies: 1 },
            machines: [
                { id: 1, recipe: recipeRef('pipe'), crafting_speed: 1, productivity: 0 },
                { id: 2, recipe: recipeRef('pipe'), crafting_speed: 1, productivity: 0 },
            ],
            belts: [],
            chests: pipe_chests,
            inserters: [
                ...pipe_inserters,
                { id: 3, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 2 }, stack_size: 16 },
                { id: 4, source: { type: 'machine', id: 2 }, sink: { type: 'chest', id: 2 }, stack_size: 16 },
            ],
        }, 'two-pipes.json');
        await waitFor(() => {
            expect(document.getElementById('target-items-per-second-problem')?.textContent).toContain('At most 4/s: Machines 1 and 2 make 4/s together.');
        }, { timeout: 5000 });
    });
});
