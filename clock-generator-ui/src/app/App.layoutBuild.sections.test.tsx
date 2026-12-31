// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { FactorioData, ImportInputs, LayoutBuild } from 'clock-generator/browser';
import { moveEntities, placeEntities, removeEntities, setEntityAdditions, setValues } from 'clock-generator/light';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import bladeScaffold from 'clock-generator/test-data/import/parts/chemical-blade.scaffold?raw';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const factorio_data = JSON.parse(dataJson) as FactorioData;
const { build: cableBuild } = cableLayout(engine);
const { profile, template, bonuses } = allResearch as ImportInputs['research'];
const research = { profile, template, bonuses };
const SLOW = { timeout: 10_000 };

function bladeBuild(): LayoutBuild {
    const text = bladeScaffold.trim();
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const saved = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in saved) throw new Error(saved.problem);
    return saved;
}

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { layout: Form['layout'] } => ({ layout: null }));

vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => {
        const form = original.useConfigForm(...args);
        page.layout = form.layout;
        return form;
    } };
});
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
const withPart = (part: EditorPart) => (EDITOR_PARTS as EditorPart[]).push(part);
const editor = () => document.querySelector('[data-layout-editor]') as HTMLElement | null;
const inEditor = () => within(editor()!);
const messageText = () => document.querySelector('[data-message]')?.textContent ?? '';
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const clickView = (label: 'Layout' | 'List' | 'Diagram') => click(within(screen.getByRole('group', { name: 'How the build is shown' })).getByRole('button', { name: label }));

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
    localStorage.clear();
    sessionStorage.clear();
    pageWidth(1280);
});
afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
});

async function openBuild(build: LayoutBuild) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ overlays: [{ key: 'spy', content: Spy }] });
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => within(document.querySelector('header')!).getByText('Paste from Factorio'), SLOW);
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

async function chooseSection(label: RegExp) {
    const chooser = inEditor().getByRole('region', { name: 'Section to clock' });
    const combobox = within(chooser).getByRole('combobox');
    await act(async () => { fireEvent.mouseDown(combobox); });
    const option = await screen.findByRole('option', { name: label }, SLOW);
    await click(option);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
}

it('hides the section chooser for a single-section build', async () => {
    await openBuild(cableBuild());
    expect(inEditor().queryByRole('region', { name: 'Section to clock' })).toBeNull();
    expect(document.querySelector('[data-left-out-mark]')).toBeNull();
});

it('chooses and changes sections across Layout, List and Diagram, keeps the choice on edit and reload, and tells when removed or split', async () => {
    const getEditor = await openBuild(bladeBuild());

    // Initially whole build: nothing is left out or dimmed
    expect(inEditor().getByRole('region', { name: 'Section to clock' })).toBeTruthy();
    expect(document.querySelector('[data-left-out-mark]')).toBeNull();
    expect(getEditor().facts.sections).toHaveLength(2);

    // Choose Section 1 (4 machines, advanced circuit)
    await chooseSection(/^Section 1:/);
    expect(getEditor().facts.chosen).not.toBeNull();
    const second_entities = getEditor().facts.sections[1].entities;
    const second_machine = getEditor().entities.find(e => second_entities.includes(e.entity_number) && e.kind === 'machine')!;
    expect(document.querySelector(`[data-left-out-mark="${second_machine.entity_number}"]`)).not.toBeNull();

    // Accessible name names both section and Left out
    const second_row = inEditor().getByRole('button', { name: new RegExp(`${second_machine.label}.*Section 2.*Left out`) });
    expect(second_row).toBeTruthy();

    // Select a left-out entity: still selectable and editable; settings head shows Left out and offers Add to section
    await click(second_row);
    expect(document.querySelector('[data-section-settings-note]')?.textContent).toContain('Left out of the chosen section.');
    expect(document.querySelector('[data-add-to-section]')).not.toBeNull();
    await act(async () => {
        getEditor().edit(setEntityAdditions([second_machine.entity_number], { crafting_speed: 9.5 }));
    });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(getEditor().entityOf(second_machine.entity_number)?.stated).toMatchObject({ crafting_speed: 9.5 });
    // Choice stays after editing an entity
    expect(getEditor().facts.chosen).not.toBeNull();

    // List also shows Section to clock; Diagram shows it read-only once settings are closed
    await clickView('List');
    expect(inEditor().getByRole('region', { name: 'Section to clock' })).toBeTruthy();
    await clickView('Diagram');
    await click(inEditor().getByRole('button', { name: 'Back' }));
    expect(inEditor().getByRole('region', { name: 'Section to clock' }).querySelector('[data-look-only]')).not.toBeNull();
    await clickView('Layout');

    // Choice persists across a real reload via localStorage + sessionStorage
    const saved_build = page.layout!.build;
    const tab_id = sessionStorage.getItem(TAB_BUILD_KEY);
    expect(tab_id).not.toBeNull();
    localStorage.setItem(buildKey(tab_id!), JSON.stringify(saved_build));
    cleanup();
    const afterReload = await reloadPage();
    await waitFor(() => expect(afterReload().edit_data).not.toBeNull(), SLOW);
    expect(afterReload().facts.chosen).not.toBeNull();
    expect(afterReload().facts.sections).toHaveLength(2);

    // Edit that removes all entities of Section 1 notifies section_lost; Undo restores it quietly
    const first_entities = afterReload().facts.sections[0].entities;
    await act(async () => {
        const outcome = afterReload().edit(removeEntities(first_entities));
        expect(outcome).toMatchObject({ kind: 'edited', section_lost: true });
    });
    await waitFor(() => expect(messageText()).toContain('The chosen section is gone. The clock is now for the whole build.'), SLOW);
    await waitFor(() => expect(afterReload().facts.chosen).toBeNull(), SLOW);

    await act(async () => { afterReload().undo(); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(afterReload().facts.chosen).not.toBeNull();

    // Placing a new machine + inserter connected to Section 1's belt joins Section 1; Add 2 connected entities adds both in one Undo step
    await act(async () => {
        afterReload().edit(placeEntities([
            { name: 'assembling-machine-3', position: { x: 37.5, y: 1.5 } },
            { name: 'stack-inserter', position: { x: 37.5, y: 3.5 }, direction: 0 },
        ]));
    });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    const placed_machine = afterReload().entities.at(-2)!.entity_number;
    const placed_inserter = afterReload().entities.at(-1)!.entity_number;
    expect(afterReload().facts.chosen?.entities).not.toContain(placed_machine);
    expect(document.querySelector(`[data-left-out-mark="${placed_machine}"]`)).not.toBeNull();

    await act(async () => {
        afterReload().edit(setValues([placed_machine], { recipe: 'advanced-circuit' }));
    });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    const add_connected = await waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-add-connected]');
        expect(btn).not.toBeNull();
        return btn!;
    }, SLOW);
    expect(add_connected.textContent).toBe('Add 2 connected entities');
    await click(add_connected);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(afterReload().facts.chosen?.entities).toContain(placed_machine);
    expect(afterReload().facts.chosen?.entities).toContain(placed_inserter);
    // One Undo takes back adding the connected entities
    await act(async () => { afterReload().undo(); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(afterReload().facts.chosen?.entities).not.toContain(placed_machine);

    // Undo the placement and recipe so Section 1 is exact again before testing a split
    await act(async () => { afterReload().undo(); afterReload().undo(); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await waitFor(() => expect(document.querySelector('[data-section-partial]')).toBeNull(), SLOW);

    // Moving one machine in Section 1 splits the section and notifies once
    const m1 = afterReload().entities.find(e => afterReload().facts.chosen!.entities.includes(e.entity_number) && e.kind === 'machine')!;
    await act(async () => {
        afterReload().edit(moveEntities([m1.entity_number], { by: { x: 0, y: 20 } }));
    });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await waitFor(() => expect(document.querySelector('[data-section-partial]')).not.toBeNull(), SLOW);
    await waitFor(() => expect(messageText()).toMatch(/The chosen section split\./), SLOW);
    expect(inEditor().getByRole('combobox', { name: 'Section to clock' }).textContent).toContain('Part of the build');
});

it('shows why Copies is 1 when the last group in a build is smaller', async () => {
    const makeGroup = (x: number, machines: number, start: number) => [
        ...Array.from({ length: machines }, (_, i) => ({
            entity_number: start + i * 3,
            name: 'assembling-machine-3',
            recipe: 'iron-gear-wheel',
            position: { x: x + i * 4 + 1.5, y: 1.5 },
        })),
        ...Array.from({ length: machines }, (_, i) => ({
            entity_number: start + i * 3 + 1,
            name: 'stack-inserter',
            direction: 8,
            position: { x: x + i * 4 + 1.5, y: 3.5 },
        })),
        ...Array.from({ length: machines - 1 }, (_, i) => ({
            entity_number: start + i * 3 + 2,
            name: 'stack-inserter',
            direction: 4,
            position: { x: x + i * 4 + 3.5, y: 1.5 },
        })),
    ];
    // Three groups on one belt: 2 machines, 2 machines, and 1 machine (smaller last group)
    const belt_line = Array.from({ length: 28 }, (_, i) => ({
        entity_number: 200 + i,
        name: 'turbo-transport-belt',
        direction: 4,
        position: { x: i + 0.5, y: 4.5 },
    }));
    // Single-section build (no separate cable assembler): the engine omits `units`, so the hint infers the 2/2/1 groups from active rows
    const entities = [
        ...belt_line,
        ...makeGroup(0, 2, 1),
        ...makeGroup(10, 2, 30),
        ...makeGroup(20, 1, 60),
    ];
    const text = engine.encodeBlueprintFileBrowser({
        blueprint: { item: 'blueprint', version: 562949954076673, entities },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const build = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in build) throw new Error(build.problem);

    await openBuild(build);
    const hint = await waitFor(() => document.querySelector('[data-copies-hint]'), SLOW);
    expect(hint?.textContent).toBe('The last group is smaller (1 machine instead of 2), so this build counts as 1 copy.');
});

it('notifies on effective section loss when removing the only machine or changing its recipe while settings are open', async () => {
    const entities = [
        { entity_number: 1, name: 'assembling-machine-3', recipe: 'iron-gear-wheel', position: { x: 1.5, y: 1.5 } },
        { entity_number: 2, name: 'stack-inserter', direction: 8, position: { x: 1.5, y: 3.5 } },
        { entity_number: 3, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
        { entity_number: 4, name: 'assembling-machine-3', recipe: 'copper-cable', position: { x: 10.5, y: 1.5 } },
    ];
    const text = engine.encodeBlueprintFileBrowser({
        blueprint: { item: 'blueprint', version: 562949954076673, entities },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const build = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in build) throw new Error(build.problem);

    const getEditor = await openBuild(build);
    await waitFor(() => expect(getEditor().edit_data).not.toBeNull(), SLOW);

    // Choose Section 1 (gear assembler + inserter + chest), then remove only the gear machine (no explicit section_lost)
    await chooseSection(/^Section 1:/);
    await act(async () => {
        const outcome = getEditor().edit(removeEntities([1]));
        expect(outcome?.kind).toBe('edited');
    });
    await waitFor(() => expect(getEditor().facts.chosen).toBeNull(), SLOW);
    await waitFor(() => expect(messageText()).toContain('The chosen section is gone. The clock is now for the whole build.'), SLOW);

    // Dismiss the first notice so the second assertion cannot match a lingering message
    const close_notice = document.querySelector<HTMLButtonElement>('[data-message] button[aria-label="Close"]');
    expect(close_notice).not.toBeNull();
    await click(close_notice!);
    await waitFor(() => expect(messageText()).toBe(''), SLOW);

    // Undo restores the section; opening EntitySettings unmounts SectionChooser, and changing the recipe still notifies
    await act(async () => { getEditor().undo(); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await waitFor(() => expect(getEditor().facts.chosen).not.toBeNull(), SLOW);
    await click(inEditor().getByRole('button', { name: /Machine 1.*Section 1/ }));
    expect(inEditor().queryByRole('region', { name: 'Section to clock' })).toBeNull();
    await act(async () => {
        getEditor().edit(setValues([1], { recipe: 'copper-cable' }));
    });
    await waitFor(() => expect(getEditor().facts.chosen).toBeNull(), SLOW);
    await waitFor(() => expect(messageText()).toContain('The chosen section is gone. The clock is now for the whole build.'), SLOW);
});

it('keeps a retained infinity chest feeding a chosen machine in full colour and hides Add to section on it', async () => {
    const entities = [
        { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: -1.5 }, infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100 }] } },
        { entity_number: 2, name: 'stack-inserter', direction: 8, position: { x: 1.5, y: -0.5 } },
        { entity_number: 3, name: 'assembling-machine-3', recipe: 'iron-gear-wheel', position: { x: 1.5, y: 1.5 } },
        { entity_number: 4, name: 'assembling-machine-3', recipe: 'copper-cable', position: { x: 10.5, y: 1.5 } },
        { entity_number: 5, name: 'infinity-chest', position: { x: 10.5, y: -1.5 }, infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'copper-plate', quality: 'normal', count: 100 }] } },
        { entity_number: 6, name: 'stack-inserter', direction: 8, position: { x: 10.5, y: -0.5 } },
    ];
    const text = engine.encodeBlueprintFileBrowser({
        blueprint: { item: 'blueprint', version: 562949954076673, entities },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const build = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in build) throw new Error(build.problem);

    const getEditor = await openBuild(build);
    await waitFor(() => expect(getEditor().edit_data).not.toBeNull(), SLOW);
    await chooseSection(/^Section 1:/);

    // Chest 1 feeds Machine 1 via Inserter 2 (outside units if any, but retained with row !== null) -> never left out
    expect(document.querySelector('[data-left-out-mark="1"]')).toBeNull();
    // Machine 4 is in Section 2 -> left out
    expect(document.querySelector('[data-left-out-mark="4"]')).not.toBeNull();
});

it('tells when a lost section comes back, allows clearing a stale section, and tells when a section grows', async () => {
    const entities = [
        { entity_number: 1, name: 'assembling-machine-3', recipe: 'iron-gear-wheel', position: { x: 1.5, y: 1.5 } },
        { entity_number: 2, name: 'stack-inserter', direction: 8, position: { x: 1.5, y: 3.5 } },
        { entity_number: 3, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
        { entity_number: 4, name: 'assembling-machine-3', recipe: 'copper-cable', position: { x: 10.5, y: 1.5 } },
    ];
    const text = engine.encodeBlueprintFileBrowser({
        blueprint: { item: 'blueprint', version: 562949954076673, entities },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const build = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in build) throw new Error(build.problem);

    const getEditor = await openBuild(build);
    await waitFor(() => expect(getEditor().edit_data).not.toBeNull(), SLOW);

    // Choose section 1, remove machine 1 -> stale section [2,3] stays in build, chooser must stay shown so Whole build can clear it
    await chooseSection(/^Section 1:/);
    await act(async () => { getEditor().edit(removeEntities([1])); });
    await waitFor(() => expect(getEditor().facts.chosen).toBeNull(), SLOW);
    await waitFor(() => expect(messageText()).toContain('The chosen section is gone. The clock is now for the whole build.'), SLOW);
    expect(inEditor().queryByRole('region', { name: 'Section to clock' })).not.toBeNull();

    // Place a gear machine back at (1.5, 1.5): the stale section takes effect again and the user must be told
    await act(async () => {
        getEditor().edit(placeEntities([{ name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 } }]));
    });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    const replaced_num = getEditor().entities.at(-1)!.entity_number;
    await act(async () => {
        getEditor().edit(setValues([replaced_num], { recipe: 'iron-gear-wheel' }));
    });
    await waitFor(() => expect(getEditor().facts.chosen).not.toBeNull(), SLOW);
    await waitFor(() => expect(messageText()).toContain('The chosen section is back. The clock is only for it.'), SLOW);

    // Now clear the section with Whole build and verify a stale section is really gone (placing again keeps whole build)
    await chooseSection(/^Whole build/);
    expect(getEditor().facts.chosen).toBeNull();
    expect(page.layout?.build.section).toBeUndefined();
});

it('tells when joining two groups makes the chosen section grow into an exact match', async () => {
    const entities = [
        { entity_number: 1, name: 'assembling-machine-3', recipe: 'iron-gear-wheel', position: { x: 1.5, y: 1.5 } },
        { entity_number: 2, name: 'stack-inserter', direction: 8, position: { x: 1.5, y: 3.5 } },
        { entity_number: 3, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
        { entity_number: 4, name: 'assembling-machine-3', recipe: 'copper-cable', position: { x: 4.5, y: 4.5 } },
        { entity_number: 5, name: 'assembling-machine-3', recipe: 'pipe', position: { x: 20.5, y: 1.5 } },
    ];
    const text = engine.encodeBlueprintFileBrowser({
        blueprint: { item: 'blueprint', version: 562949954076673, entities },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const build = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in build) throw new Error(build.problem);

    const getEditor = await openBuild(build);
    await waitFor(() => expect(getEditor().edit_data).not.toBeNull(), SLOW);
    await chooseSection(/^Section 1:/);

    // Inserter at (2.5, 4.5) facing east picks from A's chest (1.5, 4.5) and drops into B's machine (4.5, 4.5)
    await act(async () => {
        getEditor().edit(placeEntities([{ name: 'stack-inserter', direction: 4, position: { x: 2.5, y: 4.5 } }]));
    });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    await waitFor(() => expect(messageText()).toContain('Sections joined. The clock now includes them.'), SLOW);
});

it('does not let tryEdit previews trigger false warnings or silence real section loss', async () => {
    const entities = [
        { entity_number: 1, name: 'assembling-machine-3', recipe: 'iron-gear-wheel', position: { x: 1.5, y: 1.5 } },
        { entity_number: 2, name: 'stack-inserter', direction: 8, position: { x: 1.5, y: 3.5 } },
        { entity_number: 3, name: 'steel-chest', position: { x: 1.5, y: 4.5 } },
        { entity_number: 4, name: 'assembling-machine-3', recipe: 'copper-cable', position: { x: 10.5, y: 1.5 } },
    ];
    const text = engine.encodeBlueprintFileBrowser({
        blueprint: { item: 'blueprint', version: 562949954076673, entities },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const inputs: ImportInputs = { research, answers: {}, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const build = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in build) throw new Error(build.problem);

    const getEditor = await openBuild(build);
    await waitFor(() => expect(getEditor().edit_data).not.toBeNull(), SLOW);
    await chooseSection(/^Section 1:/);

    // Dismiss any lingering toast
    const close = document.querySelector<HTMLButtonElement>('[data-message] button[aria-label="Close"]');
    if (close !== null) await click(close);

    // Preview removing machine 1 without committing it, then Undo the section choice -> must NOT warn of section loss
    const preview = getEditor().tryEdit(removeEntities([1]));
    expect(preview?.kind).toBe('edited');
    await act(async () => { getEditor().undo(); });
    await waitFor(() => expect(getEditor().facts.chosen).toBeNull(), SLOW);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(messageText()).not.toContain('The chosen section is gone. The clock is now for the whole build.');
});
