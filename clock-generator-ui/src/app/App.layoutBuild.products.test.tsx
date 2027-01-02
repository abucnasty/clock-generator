// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { FactorioData, ImportInputs, LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import { itemRef, setValues } from 'clock-generator/light';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const factorio_data = JSON.parse(dataJson) as FactorioData;
const { profile, template, bonuses } = allResearch as ImportInputs['research'];
const research = { profile, template, bonuses };
const SLOW = { timeout: 10_000 };

const at = (entity_number: number, name: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({
    entity_number, name, position: { x, y }, ...extra,
});
const sourceChest = (n: number, x: number, y: number, item: string) => at(n, 'infinity-chest', x, y, {
    infinity_settings: { filters: [{ index: 1, name: item, count: 50, mode: 'at-least' }] },
});
const arm = (n: number, x: number, y: number, direction = 0, item?: string) => at(n, 'fast-inserter', x, y, {
    direction, ...(item !== undefined && { use_filters: true, filters: [{ index: 1, name: item }] }),
});

function buildOfEntities(entities: readonly Record<string, unknown>[]): LayoutBuild {
    const text = engine.encodeBlueprintFileBrowser({
        blueprint: { item: 'blueprint', version: 562949954076673, entities },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const saved = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in saved) throw new Error(saved.problem);
    return saved;
}

/** Two independent sections: iron-gear-wheel (1.5/s) and copper-cable (3/s), no setpoint item. */
function twoSectionProductsBuild(): LayoutBuild {
    return buildOfEntities([
        at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        sourceChest(11, 1.5, -1.5, 'iron-plate'), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5), at(14, 'steel-chest', 1.5, 4.5),
        at(2, 'assembling-machine-2', 9.5, 1.5, { recipe: 'copper-cable' }),
        sourceChest(21, 9.5, -1.5, 'copper-plate'), arm(22, 9.5, -0.5), arm(23, 9.5, 3.5), at(24, 'steel-chest', 9.5, 4.5),
    ]);
}

/** One single section (shared output belt) making two products: iron-gear-wheel and pipe, no setpoint item. */
function singleSectionTwoProductsBuild(): LayoutBuild {
    return buildOfEntities([
        at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        sourceChest(11, 1.5, -1.5, 'iron-plate'), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5),
        at(2, 'assembling-machine-1', 4.5, 7.5, { recipe: 'pipe' }),
        sourceChest(21, 4.5, 10.5, 'iron-plate'), arm(22, 4.5, 9.5, 8), arm(23, 4.5, 5.5, 8),
        ...Array.from({ length: 8 }, (_, i) => at(30 + i, 'fast-transport-belt', i + 0.5, 4.5, { direction: 4 })),
    ]);
}

/** Two sections: Section 1 has two products (iron-gear-wheel + pipe), Section 2 makes steam-engine. */
function sectionWithTwoProductsBuild(): LayoutBuild {
    return buildOfEntities([
        at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        sourceChest(11, 1.5, -1.5, 'iron-plate'), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5),
        at(2, 'assembling-machine-1', 4.5, 7.5, { recipe: 'pipe' }),
        sourceChest(21, 4.5, 10.5, 'iron-plate'), arm(22, 4.5, 9.5, 8), arm(23, 4.5, 5.5, 8),
        ...Array.from({ length: 10 }, (_, i) => at(30 + i, 'fast-transport-belt', i + 0.5, 4.5, { direction: 4 })),
        at(3, 'assembling-machine-1', 8.5, 1.5, { recipe: 'steam-engine' }),
        sourceChest(41, 5.5, 1.5, 'iron-plate'), arm(42, 6.5, 1.5, 12),
        arm(43, 7.5, 3.5, 8, 'pipe'), arm(44, 9.5, 3.5, 8, 'iron-gear-wheel'),
        arm(45, 8.5, -0.5, 8), at(46, 'steel-chest', 8.5, -1.5),
    ]);
}

/** Two sections: Section 1 makes electronic-circuit via copper-cable (2 machines); Section 2 makes iron-gear-wheel (1 machine). */
function intermediateAndGearProductsBuild(): LayoutBuild {
    return buildOfEntities([
        at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'copper-cable' }),
        sourceChest(11, 1.5, -1.5, 'copper-plate'), arm(12, 1.5, -0.5),
        arm(13, 1.5, 3.5),
        at(2, 'assembling-machine-2', 1.5, 5.5, { recipe: 'electronic-circuit' }),
        sourceChest(14, -1.5, 5.5, 'iron-plate'), arm(15, -0.5, 5.5, 12),
        arm(16, 1.5, 7.5), at(17, 'steel-chest', 1.5, 8.5),
        at(3, 'assembling-machine-2', 9.5, 1.5, { recipe: 'iron-gear-wheel' }),
        sourceChest(21, 9.5, -1.5, 'iron-plate'), arm(22, 9.5, -0.5), arm(23, 9.5, 3.5), at(24, 'steel-chest', 9.5, 4.5),
    ]);
}

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
type QueryInterceptor = (query: EngineQuery, run: () => Promise<unknown>) => Promise<unknown>;
let interceptQuery: QueryInterceptor | null = null;
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { layout: Form['layout']; updateSetpoint: Form['updateSetpoint'] | null } => ({ layout: null, updateSetpoint: null }));

vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => {
        const form = original.useConfigForm(...args);
        page.layout = form.layout;
        page.updateSetpoint = form.updateSetpoint;
        return form;
    } };
});
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        const run = async () => {
            const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
            if (response.type !== 'answer') throw new Error((response as { message: string }).message);
            return structuredClone(response.answer);
        };
        return interceptQuery !== null ? interceptQuery(query, run) : run();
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
const withPart = (part: EditorPart) => (EDITOR_PARTS as EditorPart[]).push(part);
const editor = () => document.querySelector('[data-layout-editor]') as HTMLElement | null;
const inEditor = () => within(editor()!);
const messageText = () => document.querySelector('[data-message]')?.textContent ?? '';
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const clickView = (label: 'Layout' | 'List' | 'Diagram') => click(within(screen.getByRole('group', { name: 'How the build is shown' })).getByRole('button', { name: label }));
const generateButton = () => within(document.querySelector('header')!).getByRole<HTMLButtonElement>('button', { name: 'Generate' });
const checkOnlyButton = () => within(document.querySelector('header')!).getByRole<HTMLButtonElement>('button', { name: 'Check only' });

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
    page.layout = null;
    page.updateSetpoint = null;
    interceptQuery = null;
    localStorage.clear();
    sessionStorage.clear();
    pageWidth(1280);
});
afterEach(() => {
    cleanup();
    interceptQuery = null;
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
});

async function openBuild(build: LayoutBuild) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ overlays: [{ key: 'spy', content: Spy }] });
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => within(document.querySelector('header')!).getByRole('button', { name: 'Paste from Factorio' }), SLOW);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File([JSON.stringify(build)], 'build.json', { type: 'application/json' });
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    return () => now;
}

async function reloadPage() {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ overlays: [{ key: 'spy', content: Spy }] });
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
    return () => now;
}

async function openProductMenu() {
    const chooser = inEditor().getByRole('region', { name: 'Choose what to clock' });
    const combobox = within(chooser).getByRole('combobox');
    await act(async () => { fireEvent.mouseDown(combobox); });
    return { chooser, combobox };
}

async function chooseProduct(label: RegExp) {
    await openProductMenu();
    const option = await screen.findByRole('option', { name: label }, SLOW);
    await click(option);
}

async function chooseSection(label: RegExp) {
    const chooser = inEditor().getByRole('region', { name: 'Section to clock' });
    const combobox = within(chooser).getByRole('combobox');
    await act(async () => { fireEvent.mouseDown(combobox); });
    const option = await screen.findByRole('option', { name: label }, SLOW);
    await click(option);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
}

it('shows Choose what to clock for two products (including a single section), gates Generate and Check only, commits as one Undo step, persists across reload, and allows changing', async () => {
    const getEditor = await openBuild(twoSectionProductsBuild());

    // Both Section to clock and Choose what to clock are shown; Generate and Check only are disabled
    expect(inEditor().getByRole('region', { name: 'Section to clock' })).toBeTruthy();
    const product_region = inEditor().getByRole('region', { name: 'Choose what to clock' });
    expect(product_region).toBeTruthy();
    await waitFor(() => expect(getEditor().build_state.kind).toBe('problems'), SLOW);
    expect(generateButton().disabled).toBe(true);
    expect(checkOnlyButton().disabled).toBe(true);
    expect(inEditor().getByText('This build has more than one product. Choose what to clock.')).toBeTruthy();

    // Clicking the problem link moves focus straight to the product combobox
    const problem_link = inEditor().getByRole('button', { name: 'This build has more than one product. Choose what to clock.' });
    await click(problem_link);
    expect(document.activeElement).toBe(within(product_region).getByRole('combobox'));

    // Choosing Iron gear wheel sets section.product, setpoint item, and suggested rate (1.5/s) in one Undo step;
    // Section to clock says "Whole build" and Choose what to clock carries the clocked machine count
    await chooseProduct(/Iron gear wheel/i);
    await waitFor(() => expect(page.layout?.build.section?.product).toEqual(itemRef('iron-gear-wheel')), SLOW);
    await waitFor(() => expect(getEditor().build_state.kind).toBe('ready'), SLOW);
    expect(inEditor().getByRole('combobox', { name: 'Section to clock' }).textContent?.trim()).toBe('Whole build');
    expect(inEditor().getByRole('combobox', { name: 'Choose what to clock' }).textContent).toContain('Iron gear wheel (1 machine)');
    expect(page.layout?.build.setpoint.item).toEqual(itemRef('iron-gear-wheel'));
    expect(page.layout?.build.setpoint.items_per_second).toBe(1.5);
    expect(generateButton().disabled).toBe(false);
    expect(checkOnlyButton().disabled).toBe(false);

    // One Undo takes back section, item, and rate together and disables Generate and Check only again
    await act(async () => { getEditor().undo(); });
    await waitFor(() => expect(getEditor().build_state.kind).toBe('problems'), SLOW);
    expect(page.layout?.build.section).toBeUndefined();
    expect(page.layout?.build.setpoint.item).toBeNull();
    expect(page.layout?.build.setpoint.items_per_second).toBe(1);
    expect(generateButton().disabled).toBe(true);
    expect(checkOnlyButton().disabled).toBe(true);

    // Re-choose Iron gear wheel, wait for the page to autosave it to localStorage, and verify it survives a reload
    await chooseProduct(/Iron gear wheel/i);
    await waitFor(() => expect(getEditor().build_state.kind).toBe('ready'), SLOW);
    const tab_id = sessionStorage.getItem(TAB_BUILD_KEY);
    expect(tab_id).not.toBeNull();
    await waitFor(() => {
        const stored = localStorage.getItem(buildKey(tab_id!));
        expect(stored).not.toBeNull();
        const parsed = JSON.parse(stored!) as LayoutBuild;
        expect(parsed.section?.product).toEqual(itemRef('iron-gear-wheel'));
        expect(parsed.setpoint.item).toEqual(itemRef('iron-gear-wheel'));
        expect(parsed.setpoint.items_per_second).toBe(1.5);
    }, SLOW);
    cleanup();

    const afterReload = await reloadPage();
    await waitFor(() => expect(afterReload().edit_data).not.toBeNull(), SLOW);
    await waitFor(() => expect(afterReload().build_state.kind).toBe('ready'), SLOW);
    expect(afterReload().facts.chosen?.product).toEqual(itemRef('iron-gear-wheel'));
    expect(generateButton().disabled).toBe(false);

    // Can change to Copper cable (3/s) later, also as one Undo step
    await chooseProduct(/Copper cable/i);
    await waitFor(() => expect(page.layout?.build.section?.product).toEqual(itemRef('copper-cable')), SLOW);
    await waitFor(() => expect(afterReload().build_state.kind).toBe('ready'), SLOW);
    expect(page.layout?.build.setpoint.item).toEqual(itemRef('copper-cable'));
    expect(page.layout?.build.setpoint.items_per_second).toBe(3);

    // Switching back to Whole build (typed item left in Setpoint on a two-product build) keeps Generate off
    await chooseSection(/^Whole build/);
    await waitFor(() => expect(afterReload().build_state.kind).toBe('problems'), SLOW);
    expect(generateButton().disabled).toBe(true);
    expect(checkOnlyButton().disabled).toBe(true);
    expect(inEditor().getByText('This build has more than one product. Choose what to clock.')).toBeTruthy();

    // Single-section build with two products: Section to clock stays hidden, Choose what to clock is shown
    cleanup();
    const singleEditor = await openBuild(singleSectionTwoProductsBuild());
    expect(inEditor().queryByRole('region', { name: 'Section to clock' })).toBeNull();
    expect(inEditor().getByRole('region', { name: 'Choose what to clock' })).toBeTruthy();
    await waitFor(() => expect(singleEditor().build_state.kind).toBe('problems'), SLOW);
    expect(generateButton().disabled).toBe(true);
    await chooseProduct(/^Pipe\b/i);
    await waitFor(() => expect(singleEditor().build_state.kind).toBe('ready'), SLOW);
    expect(page.layout?.build.section?.product).toEqual(itemRef('pipe'));
    expect(page.layout?.build.setpoint.item).toEqual(itemRef('pipe'));
    expect(page.layout?.build.setpoint.items_per_second).toBe(1);
});

it('never commits or enables Generate when a product cannot be cut out, and ignores a late probe after the build changes', async () => {
    const getEditor = await openBuild(twoSectionProductsBuild());
    await waitFor(() => expect(getEditor().build_state.kind).toBe('problems'), SLOW);

    // Simulate chooseProduct refusing iron-gear-wheel: engine returns whole build with unavailable: 'route' and no selection.product
    const probed_queries: LayoutBuild[] = [];
    interceptQuery = async (query, run) => {
        if (query.kind === 'layout-read') {
            const candidate = query.build as LayoutBuild;
            if (candidate.section?.product?.name === 'iron-gear-wheel') {
                probed_queries.push(candidate);
                const raw = (await run()) as LayoutBuildRead;
                return {
                    ...raw,
                    build: {
                        ...raw.build,
                        selection: null,
                        products: raw.build.products?.map(p => p.item.name === 'iron-gear-wheel' ? { ...p, unavailable: 'route' as const } : p),
                    },
                };
            }
        }
        return run();
    };

    const build_before = page.layout!.build;
    await chooseProduct(/Iron gear wheel/i);
    await waitFor(() => expect(inEditor().getByText(/its route cannot be separated from the rest of this build\. Separate its belts or machines, or choose another product\./)).toBeTruthy(), SLOW);
    expect(document.querySelector('[data-product-refusal]')?.textContent).not.toContain('the section');

    // Probe sent section.product with setpoint.item: null; refusal left the build untouched and Generate OFF
    expect(probed_queries).toHaveLength(1);
    expect(probed_queries[0].setpoint.item).toBeNull();
    expect(page.layout!.build).toBe(build_before);
    expect(page.layout!.build.section).toBeUndefined();
    expect(page.layout!.build.setpoint.item).toBeNull();
    expect(generateButton().disabled).toBe(true);
    expect(checkOnlyButton().disabled).toBe(true);

    // Hold a probe for Copper cable, edit Copies 1 -> 2, then Undo before releasing the reply (restores identical build object):
    // late reply must not apply, Checking indicator must stay gone, and Redo history must stay intact
    const holdCopperCableProbe = () => {
        let release!: () => void;
        const started = new Promise<void>(resolve => {
            interceptQuery = async (query, run) => {
                if (query.kind === 'layout-read') {
                    const candidate = query.build as LayoutBuild;
                    if (candidate.section?.product?.name === 'copper-cable' && candidate.setpoint.item === null) {
                        const answer = await run();
                        resolve();
                        await new Promise<void>(done => { release = done; });
                        return answer;
                    }
                }
                return run();
            };
        });
        return { started, release: () => release() };
    };

    const setCopies = async (value: number) => {
        await act(async () => { page.updateSetpoint!('copies', value); });
        await waitFor(() => expect(page.layout?.build.setpoint.copies).toBe(value), SLOW);
    };

    // Timing 1: change Copies 1 -> 2 (shows cancelled notice in place of Checking…), Undo (back to identical build object), THEN release delayed reply
    const first_hold = holdCopperCableProbe();
    await chooseProduct(/Copper cable/i);
    await first_hold.started;
    expect(document.querySelector('[data-product-checking]')?.textContent).toContain('Checking Copper cable');
    await setCopies(2);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(document.querySelector('[data-product-checking]')).toBeNull();
    expect(document.querySelector('[data-product-cancelled]')?.textContent).toBe(
        'The build changed while checking Copper cable. Choose a product again.',
    );
    await act(async () => { getEditor().undo(); });
    await waitFor(() => expect(page.layout?.build).toBe(build_before), SLOW);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(getEditor().can_redo).toBe(true);
    expect(document.querySelector('[data-product-checking]')).toBeNull();

    await act(async () => { first_hold.release(); });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(page.layout!.build).toBe(build_before);
    expect(page.layout!.build.section).toBeUndefined();
    expect(page.layout!.build.setpoint.item).toBeNull();
    expect(document.querySelector('[data-product-checking]')).toBeNull();
    expect(getEditor().can_redo).toBe(true);
    expect(generateButton().disabled).toBe(true);

    // Timing 2: change Copies 1 -> 2, release delayed reply while on Copies=2, THEN Undo back to identical build object
    const second_hold = holdCopperCableProbe();
    await chooseProduct(/Copper cable/i);
    await second_hold.started;
    await setCopies(2);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await act(async () => { second_hold.release(); });
    await new Promise(resolve => setTimeout(resolve, 50));
    await act(async () => { getEditor().undo(); });
    await waitFor(() => expect(page.layout?.build).toBe(build_before), SLOW);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(page.layout!.build.section).toBeUndefined();
    expect(page.layout!.build.setpoint.item).toBeNull();
    expect(document.querySelector('[data-product-checking]')).toBeNull();
    expect(getEditor().can_redo).toBe(true);
    expect(generateButton().disabled).toBe(true);

    // Also verify a recipe edit invalidates a delayed probe cleanly
    const third_hold = holdCopperCableProbe();
    await chooseProduct(/Copper cable/i);
    await third_hold.started;
    await act(async () => { getEditor().edit(setValues([2], { recipe: 'pipe' })); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    const build_after_edit = page.layout!.build;

    await act(async () => { third_hold.release(); });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(page.layout!.build).toBe(build_after_edit);
    expect(page.layout!.build.section).toBeUndefined();
    expect(page.layout!.build.setpoint.item).toBeNull();
    expect(document.querySelector('[data-product-checking]')).toBeNull();
    expect(generateButton().disabled).toBe(true);
});

it('keeps Generate off with a link to Choose what to clock when a later edit makes the chosen product impossible', async () => {
    const getEditor = await openBuild(twoSectionProductsBuild());
    await chooseProduct(/Iron gear wheel/i);
    await waitFor(() => expect(getEditor().build_state.kind).toBe('ready'), SLOW);
    expect(generateButton().disabled).toBe(false);

    // Open entity settings for Machine 1, then change its recipe from iron-gear-wheel to pipe so the chosen product is impossible
    await click(inEditor().getByRole('button', { name: /Machine 1/ }));
    await act(async () => { getEditor().edit(setValues([1], { recipe: 'pipe' })); });
    await waitFor(() => expect(getEditor().build_state.kind).toBe('problems'), SLOW);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);

    // Generate and Check only MUST be off; SectionNews must not claim it is clocking the whole build
    expect(generateButton().disabled).toBe(true);
    expect(checkOnlyButton().disabled).toBe(true);
    expect(messageText()).not.toContain('The clock is now for the whole build.');

    // Click the build-state button in the header and follow the link from entity settings straight to Choose what to clock
    const state_btn = within(document.querySelector('header')!).getByRole('button', { name: /problem/i });
    await click(state_btn);
    const link = await screen.findByRole('button', { name: /Chosen product Iron gear wheel is no longer in this build\. Choose another product or clear the choice\./ }, SLOW);
    await click(link);
    const product_region = inEditor().getByRole('region', { name: 'Choose what to clock' });
    expect(document.activeElement).toBe(within(product_region).getByRole('combobox'));

    // Switching to Pipe resolves the problem and re-enables Generate
    await chooseProduct(/^Pipe\b/i);
    await waitFor(() => expect(getEditor().build_state.kind).toBe('ready'), SLOW);
    expect(page.layout?.build.section?.product).toEqual(itemRef('pipe'));
    expect(generateButton().disabled).toBe(false);

    // Now edit Machine 1's recipe to copper-cable so only 1 product remains while Pipe is still stored:
    // Generate stays off and Clear product choice clears the stale product choice
    await act(async () => { getEditor().edit(setValues([1], { recipe: 'copper-cable' })); });
    await waitFor(() => expect(getEditor().build_state.kind).toBe('problems'), SLOW);
    expect(generateButton().disabled).toBe(true);
    const clear_btn = inEditor().getByRole('button', { name: 'Clear product choice' });
    await click(clear_btn);
    await waitFor(() => expect(page.layout?.build.section).toBeUndefined(), SLOW);

    // Opening a saved build whose stored product is already absent must NOT say "no longer" (can_undo is false)
    cleanup();
    const broken_saved: LayoutBuild = {
        ...twoSectionProductsBuild(),
        section: { product: itemRef('pipe') },
    };
    const openedBroken = await openBuild(broken_saved);
    await waitFor(() => expect(openedBroken().build_state.kind).toBe('problems'), SLOW);
    expect(generateButton().disabled).toBe(true);
    const opened_text = document.querySelector('[data-product-problem]')?.textContent ?? '';
    expect(opened_text).toBe('Chosen product Pipe is not in this build. Choose another product or clear the choice.');
    expect(opened_text).not.toContain('no longer');
});

it('chooses a product inside a chosen section without marking Section to clock as partial, and works with keyboard and at 390 px', async () => {
    pageWidth(390);
    const getEditor = await openBuild(sectionWithTwoProductsBuild());

    // Choose Section 1 (gear + pipe): Choose what to clock appears, Section to clock stays on Section 1
    await chooseSection(/^Section 1:/);
    await waitFor(() => expect(inEditor().getByRole('region', { name: 'Choose what to clock' })).toBeTruthy(), SLOW);
    await waitFor(() => expect(getEditor().build_state.kind).toBe('problems'), SLOW);
    expect(generateButton().disabled).toBe(true);
    expect(inEditor().getByText('This section has more than one product. Choose what to clock.')).toBeTruthy();

    // Open Choose what to clock with keyboard (ArrowDown), move to Pipe with ArrowDown, and select with Enter (no mouse click)
    const product_region = inEditor().getByRole('region', { name: 'Choose what to clock' });
    const combobox = within(product_region).getByRole('combobox');
    await act(async () => {
        combobox.focus();
        fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    });
    const listbox = await screen.findByRole('listbox', {}, SLOW);
    const options = within(listbox).getAllByRole('option');
    const pipe_index = options.findIndex(option => /^Pipe\b/i.test(option.textContent?.trim() ?? ''));
    expect(pipe_index).toBeGreaterThanOrEqual(0);
    await act(async () => {
        for (let step = 0; step < pipe_index; step++) {
            fireEvent.keyDown(document.activeElement ?? listbox, { key: 'ArrowDown' });
        }
        fireEvent.keyDown(document.activeElement ?? options[pipe_index], { key: 'Enter' });
    });

    await waitFor(() => expect(getEditor().build_state.kind).toBe('ready'), SLOW);
    expect(page.layout?.build.section?.product).toEqual(itemRef('pipe'));
    expect(page.layout?.build.section?.entities?.length).toBeGreaterThan(0);
    expect(page.layout?.build.setpoint.item).toEqual(itemRef('pipe'));
    expect(page.layout?.build.setpoint.items_per_second).toBe(1);
    expect(document.querySelector('[data-section-partial]')).toBeNull();
    expect(inEditor().getByRole('combobox', { name: 'Section to clock' }).textContent).toMatch(/^Section 1:/);
    expect(generateButton().disabled).toBe(false);

    // Changing Machine 1's recipe to pipe leaves only Pipe in Section 1 (read drops selection.product while stored_product stays):
    // excluded entities in Section 2 must NOT show inactive Add to section or Add connected buttons
    await act(async () => { getEditor().edit(setValues([1], { recipe: 'pipe' })); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(document.querySelector('[data-add-connected]')).toBeNull();
    await click(inEditor().getByRole('button', { name: /Machine 3.*Left out/ }));
    expect(document.querySelector('[data-section-settings-note]')?.textContent).toContain('Left out of the chosen section.');
    expect(document.querySelector('[data-add-to-section]')).toBeNull();
    await click(inEditor().getByRole('button', { name: 'Back' }));
    await act(async () => { getEditor().undo(); });
    await waitFor(() => expect(getEditor().build_state.kind).toBe('ready'), SLOW);

    // List shows Choose what to clock; Diagram wraps it in LookOnly
    await clickView('List');
    expect(inEditor().getByRole('region', { name: 'Choose what to clock' })).toBeTruthy();
    await clickView('Diagram');
    expect(inEditor().getByRole('region', { name: 'Choose what to clock' }).querySelector('[data-look-only]')).not.toBeNull();
});

it('shows what is really clocked when setpoint names an intermediate item in a chosen product cut', async () => {
    // A saved two-product build with typed intermediate Copper cable explains how to clock it,
    // and after choosing Electronic circuit and setting Item to Copper cable, Generate stays on and the chooser names Copper cable
    const intermediate_saved: LayoutBuild = {
        ...intermediateAndGearProductsBuild(),
        setpoint: { item: itemRef('copper-cable'), items_per_second: 1, copies: 1 },
    };
    const getEditor = await openBuild(intermediate_saved);
    await waitFor(() => expect(getEditor().build_state.kind).toBe('problems'), SLOW);
    expect(generateButton().disabled).toBe(true);
    expect(inEditor().getByText('This build has more than one product. Choose a product to keep its machines, then set Item back to Copper cable if you want to clock it.')).toBeTruthy();

    await chooseProduct(/Electronic circuit/i);
    await waitFor(() => expect(getEditor().build_state.kind).toBe('ready'), SLOW);
    expect(inEditor().getByRole('combobox', { name: 'Section to clock' }).textContent?.trim()).toBe('Whole build');
    expect(inEditor().getByRole('combobox', { name: 'Choose what to clock' }).textContent).toContain('Electronic circuit (2 machines)');

    await act(async () => { page.updateSetpoint!('item', itemRef('copper-cable')); });
    await waitFor(() => expect(page.layout?.build.setpoint.item).toEqual(itemRef('copper-cable')), SLOW);
    await waitFor(() => expect(getEditor().build_state.kind).toBe('ready'), SLOW);
    expect(generateButton().disabled).toBe(false);
    expect(document.querySelector('[data-product-clocked-item]')?.textContent).toBe(
        'Clocks Copper cable using the machines kept for Electronic circuit.',
    );
});

it('keeps a hand-typed rate when confirming the same product on a saved two-product build', async () => {
    // A saved two-product build with Iron gear wheel at 0.5/s keeps 0.5/s when Iron gear wheel is chosen
    const typed_rate_saved: LayoutBuild = {
        ...twoSectionProductsBuild(),
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 0.5, copies: 1 },
    };
    const rateEditor = await openBuild(typed_rate_saved);
    await waitFor(() => expect(rateEditor().build_state.kind).toBe('problems'), SLOW);
    await chooseProduct(/Iron gear wheel/i);
    await waitFor(() => expect(rateEditor().build_state.kind).toBe('ready'), SLOW);
    expect(page.layout?.build.setpoint.item).toEqual(itemRef('iron-gear-wheel'));
    expect(page.layout?.build.setpoint.items_per_second).toBe(0.5);
});
