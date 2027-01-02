// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { FactorioData, ImportInputs, LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import { itemRef, setBeltAdditions, setValues } from 'clock-generator/light';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { circuitsRemovedText } from '@/utils/blueprintPaste';
import { layoutForm } from '@/utils/configForm/layoutForm';
import { FLUID_SETPOINT_CAPTION, MODELED_FLUID_SETPOINT_CAPTION } from '@/utils/pasteTarget';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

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
const arm = (n: number, x: number, y: number, direction = 0, extra: Record<string, unknown> = {}) => at(n, 'fast-inserter', x, y, {
    direction, ...extra,
});

function buildOfEntities(entities: readonly Record<string, unknown>[], extra: Record<string, unknown> = {}): LayoutBuild {
    const text = engine.encodeBlueprintFileBrowser({
        blueprint: { item: 'blueprint', version: 562949954076673, entities, ...extra },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const saved = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in saved) throw new Error(saved.problem);
    return saved;
}

/** Raw blueprint string for a single machine with combinator + circuit wires + circuit-set filter inserter. */
function circuitAndFilterBlueprint(): string {
    return engine.encodeBlueprintFileBrowser({
        blueprint: {
            item: 'blueprint',
            version: 562949954076673,
            entities: [
                at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
                sourceChest(11, 1.5, -1.5, 'iron-plate'),
                arm(12, 1.5, -0.5, 0, {
                    use_filters: true,
                    filters: [{ index: 1, name: 'iron-plate' }],
                    control_behavior: { circuit_set_filters: true },
                }),
                arm(13, 1.5, 3.5),
                at(14, 'steel-chest', 1.5, 4.5),
                at(20, 'constant-combinator', 5.5, 1.5),
            ],
            wires: [[12, 1, 20, 1]],
        },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
}

/** Raw blueprint string with Inserter 1 (plain) and Belt 1 ending in a wired loader with circuit_set_filters. */
function wiredLoaderBlueprint(): string {
    return engine.encodeBlueprintFileBrowser({
        blueprint: {
            item: 'blueprint',
            version: 562949954076673,
            entities: [
                at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
                sourceChest(11, 1.5, -1.5, 'iron-plate'),
                arm(12, 1.5, -0.5, 0),
                arm(13, 1.5, 3.5, 0),
                at(41, 'fast-transport-belt', -0.5, 4.5, { direction: 4 }),
                at(42, 'fast-transport-belt', 0.5, 4.5, { direction: 4 }),
                at(43, 'fast-transport-belt', 1.5, 4.5, { direction: 4 }),
                at(44, 'fast-transport-belt', 2.5, 4.5, { direction: 4 }),
                at(60, 'fast-loader', 4, 4.5, {
                    direction: 4,
                    type: 'input',
                    use_filters: true,
                    filters: [{ index: 1, name: 'iron-gear-wheel' }],
                    control_behavior: { circuit_set_filters: true },
                }),
                at(61, 'steel-chest', 5.5, 4.5),
                at(20, 'constant-combinator', 4.5, 6.5),
            ],
            wires: [[60, 1, 20, 1]],
        },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
}

/** Raw blueprint string where four legendary copper-cable machines exceed a single yellow output belt (belt-limited suggestion). */
function beltLimitedBlueprint(): string {
    const machines = [0, 1, 2, 3].flatMap(index => {
        const x = 1.5 + index * 4;
        const base = 100 + index * 10;
        return [
            at(base + 1, 'assembling-machine-3', x, 1.5, { recipe: 'copper-cable', quality: 'legendary' }),
            sourceChest(base + 2, x, -1.5, 'copper-plate'),
            at(base + 3, 'stack-inserter', x, -0.5, { direction: 0, quality: 'legendary' }),
            at(base + 4, 'stack-inserter', x, 3.5, { direction: 0, quality: 'legendary' }),
        ];
    });
    const belt = Array.from({ length: 18 }, (_, i) => at(30 + i, 'transport-belt', i + 0.5, 4.5, { direction: 4 }));
    return engine.encodeBlueprintFileBrowser({
        blueprint: {
            item: 'blueprint',
            version: 562949954076673,
            entities: [...machines, ...belt],
        },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
}

/** Two sections joined by a belt: Section 1 makes iron-gear-wheel onto belt, Section 2 makes transport-belt taking gears from that belt. */
function twoSectionCutSupplyBuild(): LayoutBuild {
    return buildOfEntities([
        at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        sourceChest(11, 1.5, -1.5, 'iron-plate'), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5),
        ...Array.from({ length: 8 }, (_, i) => at(30 + i, 'fast-transport-belt', i + 0.5, 4.5, { direction: 4 })),
        at(2, 'assembling-machine-2', 6.5, 7.5, { recipe: 'transport-belt' }),
        sourceChest(21, 6.5, 10.5, 'iron-plate'), arm(22, 6.5, 9.5, 8),
        arm(23, 6.5, 5.5, 0, { use_filters: true, filters: [{ index: 1, name: 'iron-gear-wheel' }] }),
        arm(24, 9.5, 7.5, 12), at(25, 'steel-chest', 10.5, 7.5),
    ]);
}

/** Chained ground inserters beside a clockable machine pair. */
function chainedGroundBuild(): LayoutBuild {
    return buildOfEntities([
        at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        sourceChest(11, 1.5, -1.5, 'iron-plate'), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5), at(14, 'steel-chest', 1.5, 4.5),
        at(2, 'assembling-machine-2', 6.5, 1.5, { recipe: 'iron-gear-wheel' }),
        at(8, 'stack-inserter', 3.5, 1.5, { direction: 12 }),
        at(9, 'stack-inserter', 4.5, 2.5, { direction: 0 }),
    ]);
}

/** Standalone ground inserter beside a clockable machine. */
function standaloneGroundBuild(): LayoutBuild {
    return buildOfEntities([
        at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        sourceChest(11, 1.5, -1.5, 'iron-plate'), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5), at(14, 'steel-chest', 1.5, 4.5),
        at(8, 'stack-inserter', 3.5, 1.5, { direction: 12 }),
    ]);
}

/** Refinery with basic-oil-processing and no setpoint item (emits setpoint_refusal). */
function refineryBuild(): LayoutBuild {
    const built = buildOfEntities([
        at(1, 'oil-refinery', 2.5, 2.5, { recipe: 'basic-oil-processing' }),
    ]);
    return { ...built, setpoint: { ...built.setpoint, item: null } };
}

/** Foundry melting iron ore into molten iron (unmodeled fluid setpoint). */
function fluidSetpointBuild(): LayoutBuild {
    const built = buildOfEntities([
        at(1, 'foundry', 2.5, 2.5, { recipe: 'iron-ore-melting' }),
        sourceChest(11, 2.5, -1.5, 'iron-ore'), arm(12, 2.5, -0.5),
        sourceChest(13, -1.5, 2.5, 'calcite'), arm(14, -0.5, 2.5, 12),
    ]);
    return { ...built, setpoint: { item: itemRef('molten-iron'), items_per_second: 50, copies: 1 } };
}

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
type QueryInterceptor = (query: EngineQuery, run: () => Promise<unknown>) => Promise<unknown>;
let interceptQuery: QueryInterceptor | null = null;
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { layout: Form['layout']; updateSetpoint: Form['updateSetpoint'] | null; replaceConfig: Form['replaceConfig'] | null } => ({ layout: null, updateSetpoint: null, replaceConfig: null }));

vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => {
        const form = original.useConfigForm(...args);
        page.layout = form.layout;
        page.updateSetpoint = form.updateSetpoint;
        page.replaceConfig = form.replaceConfig;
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
const click = (element: Element) => act(async () => { fireEvent.click(element); });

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
    page.replaceConfig = null;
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

async function openPastedBlueprint(text: string) {
    const response = await worker({ type: 'query', requestId: 1, query: { kind: 'layout-paste', text, research } });
    if (response.type !== 'answer') {
        throw new Error(`Unexpected layout-paste response: ${JSON.stringify(response)}`);
    }
    const pasted = response.answer as EngineAnswers['layout-paste'];
    if (pasted.kind !== 'pasted') {
        throw new Error(`Unexpected layout-paste answer: ${JSON.stringify(pasted)}`);
    }
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ overlays: [{ key: 'spy', content: Spy }] });
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => within(document.querySelector('header')!).getByRole('button', { name: 'Paste from Factorio' }), SLOW);
    await act(async () => { page.replaceConfig!(layoutForm(pasted.build, pasted.read)); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    const layout_tab = await screen.findByRole('button', { name: 'Layout' }, SLOW);
    if (layout_tab.getAttribute('aria-pressed') !== 'true') await click(layout_tab);
    await waitFor(() => expect(document.querySelector('[data-layout-editor="layout"]')).not.toBeNull(), SLOW);
    return { getEditor: () => now, pasted };
}

async function chooseSection(label: RegExp) {
    const chooser = inEditor().getByRole('region', { name: 'Section to clock' });
    const combobox = within(chooser).getByRole('combobox');
    await act(async () => { fireEvent.mouseDown(combobox); });
    const option = await screen.findByRole('option', { name: label }, SLOW);
    await click(option);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
}

it('shows removed circuit wires once from a real wired paste and surfaces circuit-set filter checks with a link to the inserter', async () => {
    const { pasted } = await openPastedBlueprint(circuitAndFilterBlueprint());

    // The real layout-paste answer carries circuit:removed once and SetpointBar displays the estimated-maximum caption
    expect(circuitsRemovedText(pasted.read.build)).toBe(
        'Circuit wires and combinators were removed. The clock generator builds its own clock circuit.',
    );
    const caption = await waitFor(() => {
        const el = document.querySelector('[data-suggested-target-caption]');
        expect(el).not.toBeNull();
        return el as HTMLElement;
    }, SLOW);
    expect(caption.textContent).toBe('Estimated maximum output of the machines, rounded down. You can lower the rate in Setpoint.');
    expect(caption.textContent).not.toContain('imported');
    expect(caption.textContent).not.toContain('after importing');

    // Circuit wires and combinators removed appears once in Notes and warnings from the real paste read without "on import"
    const show_notes = inEditor().getByRole('button', { name: /^Show \d+ note/ });
    await click(show_notes);
    const removed = inEditor().getAllByText('Circuit wires and combinators were removed. The clock generator builds its own clock circuit.');
    expect(removed).toHaveLength(1);
    expect(editor()?.textContent).not.toContain('on import');

    // Circuit-set filter check is visible immediately with a "please check" chip and links to Inserter 1
    const check_row = await waitFor(() => {
        const el = document.querySelector('[data-layout-issue^="circuit-filter:"]');
        expect(el).not.toBeNull();
        return el as HTMLElement;
    }, SLOW);
    expect(check_row.textContent).toContain('Inserter 1 gets its filters from the circuit network. Check its filters and change them if needed.');
    expect(within(check_row).getByText('please check')).toBeTruthy();

    // Clicking the Inserter 1 link selects and opens Inserter 1 settings
    await click(within(check_row).getByRole('button', { name: 'Inserter 1' }));
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    expect(document.getElementById('layout-settings')?.textContent).toContain('Inserter 1');
    // Editing Inserter 1's filters through the settings panel marks them checked and clears the circuit-filter check row
    await click(within(document.getElementById('layout-settings')!).getByRole('button', { name: /Remove|Clear/i }));
    await click(inEditor().getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(document.querySelector('[data-layout-issue^="circuit-filter:"]')).toBeNull(), SLOW);
});

it('keeps a wired loader circuit-filter note linked to its belt instead of an unrelated inserter', async () => {
    await openPastedBlueprint(wiredLoaderBlueprint());

    // Must not generate an inserter circuit-filter check that would wrongly link to Inserter 1
    expect(document.querySelector('[data-layout-issue^="circuit-filter:"]')).toBeNull();

    // Shows the generic linked note for Belt 1 with please check and clicking Belt 1 selects Belt 1, not Inserter 1
    const show_notes = inEditor().getByRole('button', { name: /^Show \d+ note/ });
    await click(show_notes);
    const loader_note = await waitFor(() => {
        const el = Array.from(document.querySelectorAll('[data-layout-issue]'))
            .find(node => node.textContent?.includes('a circuit sets its filters'));
        expect(el).toBeDefined();
        return el as HTMLElement;
    }, SLOW);
    expect(loader_note.textContent).toContain('Belt 1: a circuit sets its filters. The site uses the filters the blueprint holds.');
    expect(within(loader_note).getByText('please check')).toBeTruthy();

    await click(within(loader_note).getByRole('button', { name: 'Belt 1' }));
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    expect(document.getElementById('layout-settings')?.textContent).toContain('Belt 1');
    expect(document.getElementById('layout-settings')?.textContent).not.toContain('Inserter 1');
});

it('shows the belt-limited estimated-maximum caption in Layout view with a link to the limiting belt and hides it after lowering the rate', async () => {
    const { pasted } = await openPastedBlueprint(beltLimitedBlueprint());
    expect(pasted.suggestion?.belt_limit).toBeDefined();

    const caption = await waitFor(() => {
        const el = document.querySelector('[data-suggested-target-caption]');
        expect(el).not.toBeNull();
        return el as HTMLElement;
    }, SLOW);
    expect(caption.textContent).toContain('Estimated from the machines, lowered to what');
    expect(caption.textContent).toContain('You can lower the rate in Setpoint.');
    expect(caption.textContent).not.toContain('imported');
    expect(caption.textContent).not.toContain('after importing');

    const belt_link = within(caption).getByRole('button', { name: 'Belt 1' });
    await click(belt_link);
    await waitFor(() => expect(document.getElementById('layout-settings')).not.toBeNull(), SLOW);
    expect(document.getElementById('layout-settings')?.textContent).toContain('Belt 1');

    // Return to SetpointBar before verifying that Items destroyed and lowering the rate both clear the caption
    await click(inEditor().getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(document.querySelector('[data-suggested-target-caption]')).not.toBeNull(), SLOW);

    await act(async () => { page.updateSetpoint!('counts', 'destroyed'); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await waitFor(() => expect(document.querySelector('[data-suggested-target-caption]')).toBeNull(), SLOW);

    await act(async () => { page.updateSetpoint!('counts', 'made'); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await waitFor(() => expect(document.querySelector('[data-suggested-target-caption]')).not.toBeNull(), SLOW);

    await act(async () => { page.updateSetpoint!('items_per_second', 1); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await waitFor(() => expect(document.querySelector('[data-suggested-target-caption]')).toBeNull(), SLOW);
});

it('shows why there is no suggested setpoint from setpoint_refusal and NO_TARGET_NOTE without import wording', async () => {
    await openBuild(refineryBuild());

    await waitFor(() => expect(document.querySelector('[data-setpoint-refusal]')?.textContent).toBe(
        'The simulator can’t run basic oil processing yet. Leave its section out.',
    ), SLOW);
    const problem_link = inEditor().getByRole('button', { name: 'The simulator can’t run basic oil processing yet. Leave its section out.' });
    await click(problem_link);
    expect(document.activeElement?.id).toBe('target-item');
    expect(editor()?.textContent).not.toContain('after importing');

    // When a read has no suggested target and no setpoint_refusal, shows neutral NO_TARGET_NOTE
    cleanup();
    const base = standaloneGroundBuild();
    const no_item: LayoutBuild = { ...base, setpoint: { ...base.setpoint, item: null } };
    interceptQuery = async (query, run) => {
        const answer = await run();
        if (query.kind === 'layout-read' && (answer as LayoutBuildRead).kind === 'read') {
            const read = answer as LayoutBuildRead;
            return { ...read, build: { ...read.build, suggested_target: null, setpoint_refusal: undefined } };
        }
        return answer;
    };
    await openBuild(no_item);
    await waitFor(() => expect(document.querySelector('[data-setpoint-refusal]')?.textContent).toBe('Could not tell what the build makes. Choose an item in Setpoint.'), SLOW);
});

it('shows the fluid setpoint sentence under the rate field in the Layout view (both unmodeled and modeled)', async () => {
    await openBuild(fluidSetpointBuild());
    await waitFor(() => expect(document.querySelector('[data-fluid-setpoint-caption]')?.textContent).toBe(FLUID_SETPOINT_CAPTION), SLOW);

    // When fluid_topology models the fluid, shows MODELED_FLUID_SETPOINT_CAPTION
    cleanup();
    const capacity = { kind: 'known' as const, volume: 200, source: 'prototype' as const };
    interceptQuery = async (query, run) => {
        const answer = await run();
        if (query.kind === 'layout-read' && (answer as LayoutBuildRead).kind === 'read') {
            const read = answer as LayoutBuildRead;
            const machine = read.build.machines[0];
            const topology = {
                prototype_version: '2.1.24', prototype_build: 87808, blueprint_version: '2.1.24.0',
                machines: [{
                    entity_number: 1, machine_id: machine.id, prototype: 'foundry', recipe: 'iron-ore-melting',
                    quality: 'normal', recipe_quality: 'normal',
                    crafting_speed: machine.crafting_speed, productivity: machine.productivity ?? 0,
                    position: { x: 2.5, y: 2.5 }, direction: 0, mirror: false,
                    boxes: [{
                        id: 'box-1', index: 1, role: 'output' as const, fluid: 'molten-iron', amount: 250, multiplier: 1,
                        prototype_volumes: [200], live_ports: 1, system: 'sys-1', segments: ['seg-1'], ports: [], capacity,
                    }],
                }],
                systems: [{ id: 'sys-1', fluid: 'molten-iron', segments: ['seg-1'] }],
                segments: [{ id: 'seg-1', system: 'sys-1', fluid: 'molten-iron', boxes: ['box-1'], storage: [], capacity }],
                connections: [], pumps: [],
                boundaries: [{ entity_number: 2, kind: 'infinity-pipe' as const, segment: 'seg-1' }],
                diagnostics: [],
            };
            return {
                ...read,
                build: { ...read.build, fluid_topology: topology },
                ...(read.status === 'ready' && { config: { ...read.config, fluid_topology: topology } }),
            };
        }
        return answer;
    };
    await openBuild(fluidSetpointBuild());
    await waitFor(() => expect(document.querySelector('[data-fluid-setpoint-caption]')?.textContent).toBe(MODELED_FLUID_SETPOINT_CAPTION), SLOW);
});

it('shows a line leading to Supply rate in the Lanes tab for a lane at the edge of a section', async () => {
    const getEditor = await openBuild(twoSectionCutSupplyBuild());
    await chooseSection(/Transport belt/i);

    const supply_row = await waitFor(() => {
        const el = document.querySelector('[data-layout-issue^="cut-supply:"]');
        expect(el).not.toBeNull();
        return el as HTMLElement;
    }, SLOW);
    expect(supply_row.textContent).toContain('enters this section from outside, so the clock assumes its full capacity');
    expect(supply_row.textContent).toContain('Set Supply rate in its Lanes tab if less arrives.');

    // Clicking the belt lane link opens that belt on its Lanes tab with that lane's Supply rate focused
    const lane_link = within(supply_row).getByRole('button', { name: /Belt \d+, lane (\d+)/ });
    const lane_number = Number(lane_link.textContent?.match(/lane (\d+)/)?.[1] ?? '1') as 1 | 2;
    await click(lane_link);
    const supply_box = await waitFor(() => {
        const el = document.getElementById(`layout-override-belt-lane-${lane_number}-supply_rate`);
        expect(el).not.toBeNull();
        return el!;
    }, SLOW);
    const supply_input = within(supply_box).getByRole<HTMLInputElement>('spinbutton');
    expect(document.activeElement).toBe(supply_input);

    // Setting a Supply rate on that lane clears the section-edge Supply rate check row
    await act(async () => {
        getEditor().edit(setBeltAdditions(30, lane_number === 1 ? { lane_1: { supply_rate: 15 } } : { lane_2: { supply_rate: 15 } }));
    });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await click(inEditor().getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(document.querySelector('[data-layout-issue^="cut-supply:"]')).toBeNull(), SLOW);
});

it('shows neutral ground inserter guidance for chained and standalone ground inserters without paste-again wording', async () => {
    await openBuild(chainedGroundBuild());
    await waitFor(() => expect(document.querySelector('[data-ground-guidance]')?.textContent).toBe(
        'Dropping items onto the ground between inserters is not supported. Place a chest, belt or machine between them, or clock the remaining build without them.',
    ), SLOW);
    expect(editor()?.textContent).not.toContain('paste again');
    expect(editor()?.textContent).not.toContain('You can import');

    cleanup();
    await openBuild(standaloneGroundBuild());
    await waitFor(() => expect(document.querySelector('[data-ground-guidance]')?.textContent).toBe(
        'Dropping onto the ground or picking up from the ground is not supported. Place a chest, belt or machine on that tile, or clock the remaining build without these inserters.',
    ), SLOW);
    expect(editor()?.textContent).not.toContain('paste again');
    expect(editor()?.textContent).not.toContain('You can import');
});

it('keeps Layout view problem and note wording free of import and paste-again phrases', async () => {
    const unknown_recipe_build = buildOfEntities([
        at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'modded-plate' }),
        sourceChest(11, 1.5, -1.5, 'iron-plate'), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5), at(14, 'steel-chest', 1.5, 4.5),
    ]);
    const getEditor = await openBuild(unknown_recipe_build);
    await waitFor(() => expect(getEditor().build_state.kind).toBe('problems'), SLOW);
    expect(editor()?.textContent).toContain('Choose a supported recipe for it.');
    expect(editor()?.textContent).not.toContain('paste again');
    expect(editor()?.textContent).not.toContain('before importing');
    expect(editor()?.textContent).not.toContain('the import');
    // Also verify changing recipe and setpoint resolves the unknown-recipe problem
    await act(async () => {
        getEditor().edit(setValues([1], { recipe: 'iron-gear-wheel' }));
        page.updateSetpoint!('item', itemRef('iron-gear-wheel'));
    });
    await waitFor(() => expect(getEditor().build_state.kind).toBe('ready'), SLOW);
});
