// @vitest-environment happy-dom
import { itemRef as fixtureItem } from "clock-generator/light";
import { useState } from 'react';
import { page_local } from '@/hooks/browserStorage';
import { core_assets } from '@/test/coreWasm';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { configFormatProblem, Option, itemRef, sameItem, type ItemRef } from 'clock-generator/light';
import { ConfigImportExport, type BuildEntryHandle } from './ConfigImportExport';
import { createDefaultConfig, type ConfigFormData } from '@/utils/configForm/formData';
import { REFUSED_CONFIG_ERRORS, type EngineAnswers, type EngineQuery, type PastedEntities, type WorkerRequest, type WorkerResponse } from '@/worker/types';
import factorioData from '../../../../clock-generator/resources/data-filtered.json?raw';
import ironScaffold from '../../../../clock-generator/resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.scaffold?raw';
import { applyResearch, encodeBlueprintFileBrowser, FactorioDataService, importBlueprint, parseConfigFromJson, pasteRefusals, planRepeatedUnitConversion, withConfigFormat, recipeWithItemQuality, setpointOutputOfRecipe, type FactorioData, type ImportInputs } from 'clock-generator/browser';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
// two units of one machine each: the split flows paste this. Its dialog is a sixth of the accumulator's, whose 54 machine rows
// make every render and query of a case slow
import twoUnitScaffold from '../../../../clock-generator/resources/config-samples/science/utility/utility-120-processing-unit-and-lds-on-one-belt.scaffold?raw';
import madeScaffold from '../../../../clock-generator/src/import/fixtures/parts/chemical-blade.scaffold?raw';
import allResearchJson from '../../../../clock-generator/src/import/fixtures/parts/all-research.json?raw';
import logisticScaffold from '../../../../clock-generator/resources/config-samples/science/logistic/logistic-240.scaffold?raw';
import { BLUEPRINT_FAILED_PROMPT, leftOutRows, notReadText } from '@/utils/blueprintPaste';
import { NO_TARGET_NOTE, targetToFill } from '@/utils/pasteTarget';
import { openProfileStore, PROFILES_KEY, templateOf } from '@/utils/researchProfiles';
import { researchChoiceOf } from '@/utils/researchLine';
import { PASTE_PROMPTS } from '@/utils/wayIn';
import molten from '../../../../clock-generator/src/import/fixtures/fluid-setpoint-mock.json';
import ironFluidChain from '../../../../clock-generator/src/import/fixtures/fluid-rate/iron.json';
import copperFluidChain from '../../../../clock-generator/src/import/fixtures/fluid-rate/copper.json';
import { fluidRateHandConfig } from '../../../../clock-generator/tests/fixtures/fluid-rate-hand-config';
import lava from '../../../../clock-generator/src/import/fixtures/fluid-setpoint-mixed-recipe.json';
import { SetpointForm } from '@/components/SetpointForm';
import { TARGET_ITEM_NAME } from '@/utils/a11yLabels';
import { GameNamesContext } from '@/hooks/useGameNames';
import { workerAnswerOf } from '@/test/madeBuild';
import { MessageActionsContext } from '@/hooks/useMessages';

async function selectedProduct(dialog: HTMLElement, item: string) {
    await waitFor(() => {
        const status = inScope(dialog).getByText('Selected product:');
        const title = status.querySelector('[title]')?.getAttribute('title');
        expect(title).toMatch(new RegExp(`^${item}(?: \\(.*\\))?$`, 'i'));
    });
}

const validate = vi.hoisted(() => vi.fn());
// what the import's drawing is built from: each scene's input is recorded, and the scene is the real one
const scenes = vi.hoisted(() => ({ inputs: [] as { layout?: { ground_inserters?: readonly { entity_number: number }[] } }[] }));
vi.mock('@/utils/layoutRouteScene', async importOriginal => {
    const actual = await importOriginal<typeof import('@/utils/layoutRouteScene')>();
    return { ...actual, routeSceneOf: (input: Parameters<typeof actual.routeSceneOf>[0]) => { scenes.inputs.push(input); return actual.routeSceneOf(input); } };
});
vi.mock('@/hooks/useDisplayPreferences', () => ({ useDisplayPreferences: () => ({ scheme: 'dark', setScheme: vi.fn() }) }));
// the clock generator's refusals of the build an import would make: each query's config is recorded, and the case answers it
const refusals = vi.hoisted(() => ({ configs: [] as unknown[], answer: (() => []) as (config: unknown) => unknown }));
vi.mock('@/worker/engineClient', () => ({ askEngine: async (request: EngineQuery) => {
    const raw = request as unknown as { kind: string; config?: unknown };
    if (raw.kind === 'paste-refusals') {
        refusals.configs.push(raw.config);
        return refusals.answer(raw.config);
    }
    const answer = await validate(request);
    // Older paste tests stub only the import query. Their unspecified conversion check finds no repeated units.
    return request.kind === 'repeated-unit-conversion' && answer.kind === undefined
        ? { kind: 'unavailable', stage: 'proof', repeatedGroups: 1, reason: { code: 'not-repeated', message: 'No complete repeated modeled copy was found.' } }
        : answer;
} }));

type Props = Parameters<typeof ConfigImportExport>[0];
let props: Props, incoming: PastedEntities, entry: { current: BuildEntryHandle | null };
/** Picks the entry named `name` in the item+quality picker that `field` opens: searches `search`, clicks the entry and applies it */
async function pickItem(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, search: string, name: RegExp | string) {
    await user.click(field);
    const picker = screen.getByRole('dialog', { name: /^Choose an item/ });
    await user.type(within(picker).getByRole('textbox', { name: 'Search items' }), search);
    await user.click(within(picker).getByRole('button', { name }));
    await user.click(within(picker).getByRole('button', { name: 'Apply' }));
}

function Render(game_names?: Parameters<typeof GameNamesContext.Provider>[0]['value']) {
    const component = () => game_names ? <GameNamesContext.Provider value={game_names}><ConfigImportExport {...props} /></GameNamesContext.Provider>
        : <ConfigImportExport {...props} />;
    const view = render(component());
    const rerender = (next: Partial<Props>) => { props = { ...props, ...next }; view.rerender(component()); };
    return { user: userEvent.setup(), rerender, container: view.container };
}
/** Leaves Import settings by its header button, back to where the user was */
function leaveSettings() {
    const toggle = screen.queryByRole('button', { name: /^Import settings/ });
    if (toggle?.getAttribute('aria-pressed') === 'true') fireEvent.click(toggle);
}
/** The dialog with the section or product to clock shown: the user returns to it by Change the section to clock */
function inScope(container: HTMLElement) {
    const shown = () => screen.queryAllByRole('radiogroup', { name: /^(Section|Product) to clock$/ }).length > 0;
    if (!shown()) {
        leaveSettings();
        const change = screen.queryByRole('button', { name: 'Change the section to clock' });
        if (!shown() && change !== null) fireEvent.click(change);
    }
    return within(container);
}
/** The dialog with the question editor shown: back from Import settings, else on from the section to the first open question */
function inEditor(container: HTMLElement) {
    if (screen.queryByRole('region', { name: 'Question' }) === null) {
        leaveSettings();
        const go = screen.queryByRole('button', { name: /^Go to / });
        if (screen.queryByRole('region', { name: 'Question' }) === null && go !== null) fireEvent.click(go);
    }
    return within(container);
}
/** The dialog with Review all shown, on its All filter: every key of the session, by its data-review-key */
function inReview(container: HTMLElement) {
    leaveSettings();
    const review = screen.getByRole('button', { name: 'Review all' });
    if (review.getAttribute('aria-pressed') !== 'true') fireEvent.click(review);
    const all = within(screen.getByRole('region', { name: 'Review all' })).getByRole<HTMLInputElement>('radio', { name: /^All/ });
    if (!all.checked) fireEvent.click(all);
    return within(container);
}
/** Opens the subject of `key` (or of the first key that starts with it, where it ends in a colon) from Review all, and gives its row in the editor */
function editKey(container: HTMLElement, key: string) {
    inReview(container);
    const match = key.endsWith(':') ? `^="${key}"` : `="${key}"`;
    const entry = container.querySelector(`[data-review-key${match}]`);
    if (entry === null) throw new Error('not asked');
    const found = entry.getAttribute('data-review-key')!;
    fireEvent.click(within(entry.closest('li')!).getByRole('button', { name: /^Edit / }));
    const row = container.querySelector<HTMLElement>(`[data-question="${found}"]`);
    if (row === null) throw new Error('not in the editor');
    return row;
}
/** Import settings with its notes shown: the notes start folded */
function withNotes(container: HTMLElement) {
    inSettings(container);
    const show = screen.queryByRole('button', { name: /^Show (the note|\d+ notes)$/ });
    if (show !== null) fireEvent.click(show);
    return within(container);
}
/** The dialog with Import settings shown, where the setpoint, the lists, Plan as and the circuit filters are: the user opens it from the header */
function inSettings(container: HTMLElement) {
    const open = screen.queryByRole('button', { name: /^Import settings/ });
    if (open !== null && open.getAttribute('aria-pressed') !== 'true') fireEvent.click(open);
    return within(container);
}
/** Picks the subject named `name` on the drawing by its keyboard: the arrow keys move the ring onto it, Enter opens it */
function pickOnDrawing(container: HTMLElement, name: string) {
    const diagram = within(container).getByRole('application', { name: 'The layout of the build' });
    const focused = () => container.querySelector('[data-route-focus]')?.textContent ?? '';
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].flatMap(key => Array<string>(6).fill(key))) {
        if (focused().startsWith(name)) break;
        fireEvent.keyDown(diagram, { key });
    }
    expect(focused()).toMatch(new RegExp(`^${name}\\b`));
    fireEvent.keyDown(diagram, { key: 'Enter' });
}
const test_page = window.location.href;
const apply = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Import Selected' });
/** The first reason Import is off, as the dialog says it */
const importLine = () => document.getElementById('paste-import-line')?.textContent;
// a disabled Apply takes no pointer events; a click dispatched on it still must not import
const tryApply = () => fireEvent.click(apply());
function resetBuildEntry() {
    // Happy DOM follows the mocked download links to blob URLs.
    if (window.location.href !== test_page) {
        (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(test_page);
    }
    vi.clearAllMocks(); entry = { current: null };
    refusals.configs.length = 0;
    refusals.answer = () => [];
    const current_form = createDefaultConfig();
    current_form.inserters = [{ id: 1, _uuid: 'existing-inserter', source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 0 } }];
    incoming = { machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0, prototype: 'assembling-machine-1' }],
        drills: [], inserters: [], belts: [], chests: [], guidance: Option.none, suggested_target: Option.none };
    validate.mockResolvedValue(incoming);
    props = { ref: entry, profile_storage: page_local, config: null, current_form, target: current_form.setpoint, onImport: vi.fn(), onApplyPaste: vi.fn(), onReset: vi.fn(), onBuildReplaced: vi.fn(), onUndoable: vi.fn(), onShowIntro: vi.fn(),
        paste_is_next_step: false, build_name: null, build_title: 'Test build' };
}
beforeEach(resetBuildEntry);

it('shows the Research profiles item after Copy share link when given its prop, and calls it', async () => {
    const onOpenResearchProfiles = vi.fn();
    props = { ...props, onOpenResearchProfiles };
    const { user } = Render();
    await user.click(screen.getByRole('button', { name: 'More options' }));
    const names = screen.getAllByRole('menuitem').map(item => item.textContent);
    expect(names.indexOf('Research profiles…')).toBe(names.indexOf('Copy share link') + 1);
    await user.click(screen.getByRole('menuitem', { name: 'Research profiles…' }));
    expect(onOpenResearchProfiles).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
});

it('copies the exact configuration file text and confirms the copy', async () => {
    const blobs: Blob[] = [];
    class MockURL extends URL {}
    Object.assign(MockURL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return 'blob:saved'; }, revokeObjectURL: vi.fn() });
    vi.stubGlobal('URL', MockURL);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const notify = vi.fn(() => 1);
    props = { ...props, config: { setpoint: { item: fixtureItem('iron-plate'), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] } };
    render(<MessageActionsContext.Provider value={{ notify, dismiss: vi.fn(), announceMessage: vi.fn(), announce: vi.fn() }}>
        <ConfigImportExport {...props} />
    </MessageActionsContext.Provider>);
    try {
        await user.click(screen.getByRole('button', { name: 'More options' }));
        const names = screen.getAllByRole('menuitem').map(item => item.textContent);
        expect(names.indexOf('Copy configuration')).toBe(names.indexOf('Save configuration file') + 1);
        await user.click(screen.getByRole('menuitem', { name: 'Copy configuration' }));

        expect(writeText).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith({ severity: 'success', text: 'Configuration copied.' });

        await user.click(screen.getByRole('button', { name: 'More options' }));
        await user.click(screen.getByRole('menuitem', { name: 'Save configuration file' }));
        const saved_text = await blobs[0].text();
        expect(writeText).toHaveBeenCalledWith(saved_text);
    } finally {
        vi.unstubAllGlobals();
        anchorClick.mockRestore();
        writeText.mockRestore();
    }
});

it('shows a plain error when copying the configuration fails', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    const notify = vi.fn(() => 1);
    props = { ...props, config: { setpoint: { item: fixtureItem('iron-plate'), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] } };
    const user = userEvent.setup();
    render(<MessageActionsContext.Provider value={{ notify, dismiss: vi.fn(), announceMessage: vi.fn(), announce: vi.fn() }}>
        <ConfigImportExport {...props} />
    </MessageActionsContext.Provider>);
    try {
        await user.click(screen.getByRole('button', { name: 'More options' }));
        await user.click(screen.getByRole('menuitem', { name: 'Copy configuration' }));
        await act(async () => { await Promise.resolve(); });
        expect(notify).toHaveBeenCalledWith({ severity: 'error', text: 'Could not copy the configuration. Check your clipboard permissions and try again.' });
    } finally {
        writeText.mockRestore();
    }
});

// ---------------------------------------------------------------- a pasted blueprint

describe('a pasted blueprint', () => {
    type BlueprintQuery = Extract<EngineQuery, { kind: 'pasted-blueprint' }>;
    const data = JSON.parse(factorioData) as FactorioData;
    const iron = ironScaffold.trim();
    const quality_module = { items: [{ id: { name: 'quality-module' }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }] };
    /** The worker's answer to a blueprint query, from the import itself */
    const blueprintAnswer = (query: BlueprintQuery) => {
        const outcome = importBlueprint(query.text, query.inputs, data);
        return outcome.kind === 'problem' ? outcome : { ...outcome, guidance: Option.none, suggested_target: Option.fromNullable(outcome.suggested_target) };
    };
    /** Shares identical real imports across cases and gives each worker reply its own copy. */
    function reuseBlueprintAnswers<Answer>(read: (query: BlueprintQuery) => Answer) {
        const answers = new Map<string, Answer>();
        return (query: BlueprintQuery) => {
            const key = JSON.stringify(query);
            const answer = answers.get(key) ?? read(query);
            answers.set(key, answer);
            return structuredClone(answer);
        };
    }
    const asked = (kind: string) => validate.mock.calls.map(([query]) => query as EngineQuery).filter(query => query.kind === kind);
    const lastBlueprintQuery = () => asked('pasted-blueprint').at(-1) as Extract<EngineQuery, { kind: 'pasted-blueprint' }>;
    /** Saves the store of research profiles as the page keeps it, with the profile or template the user chose last */
    const seedProfiles = (last_used: string | null, profiles: unknown[] = []) =>
        window.localStorage.setItem(PROFILES_KEY, JSON.stringify({ version: 1, profiles, lastUsed: last_used }));
    function resetPastePreview() {
        // as the worker loads it: the suggested setpoint reads the data service
        FactorioDataService.initialize(data);
        window.localStorage.clear();
        // Most paste tests begin with No research as the previously chosen profile.
        seedProfiles('no-research');
        validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? blueprintAnswer(query) : incoming);
        props.current_form = createDefaultConfig();
        props.target = props.current_form.setpoint;
        props.item_names = ['iron-ore', 'iron-plate', 'copper-ore', 'stone'];
    }
    beforeEach(resetPastePreview);
    /** Copies the text in the game and pastes it from the intro card */
    async function pasteText(text: string) {
        await navigator.clipboard.writeText(text);
        act(() => entry.current!.pasteFromFactorio());
    }
    const dialogOpen = () => screen.findByRole('dialog', { name: 'Confirm Import from Factorio' });
    const pastePrompt = () => screen.findByRole('dialog', { name: 'Paste from Factorio' });

    it.each([true, false])('explains the ground chain when clockable rows remain: %s', async clockable => {
        const ground = [
            { entity_number: 8, name: 'stack-inserter', quality: 'legendary', position: { x: 2.5, y: -0.5 }, direction: 12 },
            { entity_number: 9, name: 'stack-inserter', position: { x: 3.5, y: 0.5 }, direction: 0 },
        ];
        const machines_and_route = [
            { entity_number: 1, name: 'assembling-machine-2', position: { x: 0.5, y: 0.5 }, recipe: 'copper-cable' },
            { entity_number: 2, name: 'assembling-machine-2', position: { x: 4.5, y: 2.5 }, recipe: 'electronic-circuit' },
            { entity_number: 3, name: 'fast-inserter', position: { x: 2.5, y: 1.5 }, direction: 12 },
        ];
        const entities = clockable ? [...machines_and_route, ...ground] : ground;
        const pasted = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never);
        Render();
        await pasteText(pasted);
        const dialog = within(await dialogOpen());
        const warning = within(dialog.getByRole('region', { name: 'Inserters dropping onto and picking up from the ground were left out:' }));
        // the drawing paints the ground inserters on its canvas, from the scene they are given to
        expect(dialog.getByRole('application', { name: 'The layout of the build' })).toBeDefined();
        expect(scenes.inputs.at(-1)?.layout?.ground_inserters?.map(inserter => inserter.entity_number)).toEqual([8, 9]);
        expect(warning.getAllByRole('listitem')).toHaveLength(2);
        expect(warning.getByText(/^Dropping items onto the ground between inserters is not supported/)).toBeDefined();
        expect(apply().disabled).toBe(!clockable);
        if (!clockable) return;
        expect(warning.getByText(/8 \(from Machine 1\): drops onto the ground/)).toBeDefined();
        expect(warning.getByText(/9 \(into Machine 2\): picks up from the ground/)).toBeDefined();
        expect(dialog.queryByText(/Dropping onto the ground is not supported/)).toBeNull();
        expect(dialog.getByText(/^2 of the 3 read are not imported:/).textContent).toContain('1 left out: it drops onto the ground');
        tryApply();
        expect(vi.mocked(props.onApplyPaste).mock.calls[0]?.[0]._ground_inserters).toMatchObject([
            { entity_number: 8, position: { x: 2.5, y: -0.5 }, chained: true, connected: { list: 'machines', id: 1 } },
            { entity_number: 9, position: { x: 3.5, y: 0.5 }, chained: true, connected: { list: 'machines', id: 2 } },
        ]);
    });

    it('shows the unknown setpoint note for a blueprint without a suggested setpoint or product choice', async () => {
        validate.mockImplementation(async (query: EngineQuery) => {
            if (query.kind !== 'pasted-blueprint') return incoming;
            const answer = blueprintAnswer(query);
            return answer.kind === 'build' ? { ...answer, suggested_target: Option.none } : answer;
        });
        Render();
        await pasteText(iron);
        const panel = within(await dialogOpen());
        expect(panel.queryByText(/Choose one as the setpoint/)).toBeNull();
        expect(inSettings(document.body).getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toBe('');
        expect(panel.queryByText(NO_TARGET_NOTE)).not.toBeNull();
    });

    it('explains why a refinery starts without a setpoint and clears the note when one is picked', async () => {
        const { user } = Render(data.names);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [
            { entity_number: 1, name: 'oil-refinery', position: { x: 0.5, y: 0.5 }, recipe: 'basic-oil-processing' },
        ] } } as never));
        const panel = within(await dialogOpen());
        expect(inSettings(document.body).getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toBe('');
        const note = 'The simulator can’t run basic oil processing yet. Leave its section out.';
        expect(panel.getByText(note)).toBeDefined();
        await pickItem(user, inSettings(document.body).getByRole('button', { name: 'Setpoint item' }), 'iron plate', 'Iron plate');
        expect(panel.queryByText(note)).toBeNull();
    });

    it('clears the fluid note when the user picks an item from another machine', async () => {
        const { user } = Render(data.names);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [
            { entity_number: 1, name: 'oil-refinery', position: { x: 0.5, y: 0.5 }, recipe: 'basic-oil-processing' },
            { entity_number: 2, name: 'assembling-machine-3', position: { x: 6.5, y: 0.5 }, recipe: 'iron-gear-wheel' },
        ] } } as never));
        const panel = within(await dialogOpen());
        const recipe_note = 'The simulator can’t run basic oil processing yet. Leave its section out.';
        const fluid_note = 'Basic oil processing uses fluid inputs. This recipe’s petroleum gas can’t be counted yet. Leave its section out.';
        expect(await panel.findByText(recipe_note)).toBeDefined();
        const field = () => inSettings(document.body).getByRole('button', { name: 'Setpoint item' });
        await pickItem(user, field(), 'petroleum gas', 'Petroleum gas');
        expect(await panel.findByText(fluid_note)).toBeDefined();
        await pickItem(user, field(), 'iron gear wheel', 'Iron gear wheel');
        expect(await panel.findByText(recipe_note)).toBeDefined();
        expect(panel.queryByText(fluid_note)).toBeNull();
    });

    describe('circuit settings in a paste', () => {
        const checkText = (row: number) => `Inserter ${row} gets its filters from the circuit network. Check the filters shown here and change them if needed.`;
        const filtersOf = (dialog: HTMLElement, row = 2) => inSettings(dialog).getByRole('group', { name: `Inserter ${row} filters` });
        const slotsOf = (dialog: HTMLElement, row = 2) => within(filtersOf(dialog, row));
        const slot = (dialog: HTMLElement, name: RegExp, row = 2) => slotsOf(dialog, row).getByRole('button', { name });
        const clearSlot = (dialog: HTMLElement, name: RegExp) => fireEvent.contextMenu(slot(dialog, name));
        const cause = () => screen.queryByRole('alert', { name: 'This paste cannot be imported yet:' });
        const reading = 'Reading the blueprint again…';
        const settled = () => vi.waitFor(() => expect(screen.queryAllByText(reading)).toHaveLength(0));
        const circuitAnswer = reuseBlueprintAnswers(blueprintAnswer);
        const missing_recipe = 'Machine 40 gets its recipe from the circuit network. Turn off Set recipe, choose a recipe in Factorio, and paste again.';

        function beltBlacklist(filter: { name: string; quality?: string; comparator?: string }, mode = 'blacklist', slot = 1) {
            const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) =>
                ({ entity_number, name, position: { x, y }, ...fields });
            const stock = (name: string) => ({ infinity_settings: { filters: [{ index: 1, name, count: 100, mode: 'at-least' }] } });
            const entities = [
                at(1, 'infinity-chest', 0.5, -1.5, stock('iron-plate')),
                at(2, 'stack-inserter', 0.5, -0.5, { quality: 'legendary', direction: 0 }),
                ...[0, 1, 2].map(x => at(3 + x, 'turbo-transport-belt', x + 0.5, 0.5, { direction: 4 })),
                at(6, 'stack-inserter', 1.5, 1.5, {
                    direction: 0, quality: 'legendary', use_filters: true, filter_mode: mode,
                    filters: [{ index: slot, ...filter }],
                    control_behavior: { circuit_enabled: true, circuit_condition: { first_signal: { type: 'item', name: 'iron-plate' }, comparator: '>', constant: 0 } },
                }),
                at(7, 'assembling-machine-3', 1.5, 3.5, { recipe: 'iron-gear-wheel' }),
                at(8, 'stack-inserter', 1.5, 5.5, { quality: 'legendary', direction: 0 }),
                at(9, 'steel-chest', 1.5, 6.5),
                at(10, 'decider-combinator', 5.5, 1.5),
            ];
            return encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', entities, version: 562949954076673,
                wires: [[6, 1, 10, 1]] } } as never);
        }

        it('blocks a normal-quality ordered blacklist before Apply', async () => {
            await answerWithRealWorker();
            Render(data.names);
            await pasteText(beltBlacklist({ name: 'iron-plate', quality: 'normal', comparator: '>' }));
            const dialog = await dialogOpen();
            expect(within(within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' })).queryByText('The filter on Inserter 6 uses > for Iron plate. Choose an exact quality filter.')).not.toBeNull();
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
        });

        it.each(['whitelist', 'blacklist'])('keeps the original unsupported %s rows through worker re-asks', async mode => {
            const send = await answerWithRealWorker();
            const research = researchChoiceOf(openProfileStore(null).find('no-research')!);
            for (const [quality, comparator, code] of [
                ['uncommon', '≥', 'filter-comparator'],
                ['uncommon', '??', 'filter-comparator'],
                ['unknown-quality-in-fixture', '=', 'filter-quality'],
                ['quality-unknown', '=', 'filter-quality'],
            ]) {
                const text = beltBlacklist({ name: 'iron-plate', quality, comparator }, mode, 4);
                const cause = { code, entity_number: 6, index: 4, item: 'iron-plate', quality, comparator, mode };
                for (const setpoint of [undefined, { item: fixtureItem('iron-gear-wheel', 'uncommon'), copies: 2 }]) {
                    const result = await send({ type: 'query', requestId: 57, query: {
                        kind: 'pasted-blueprint', text, inputs: { research, answers: {}, setpoint },
                    } });
                    expect(result).toMatchObject({ type: 'answer', answer: { paste_causes: [cause] } });
                }
            }
        });

        it('applies a static blacklist with an enable-only circuit and checks the applied build', async () => {
            const send = await answerWithRealWorker();
            refusals.answer = config => pasteRefusals(config as Parameters<typeof pasteRefusals>[0]);
            Render();
            await pasteText(beltBlacklist({ name: 'copper-plate' }));
            const dialog = await dialogOpen();
            expect(within(dialog).queryByRole('group', { name: /Inserter \d+ filters/ })).toBeNull();
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            tryApply();
            const applied = formDataToConfig(vi.mocked(props.onApplyPaste).mock.calls[0][0]);
            const arm = applied.inserters.find(inserter => inserter.source.type === 'belt');
            expect(arm).toMatchObject({ filters: [fixtureItem("copper-plate")], filter_mode: 'blacklist' });
            const checked = await send({ type: 'validate', requestId: 62, config: applied });
            expect(checked).toMatchObject({ type: 'validated', requestId: 62 });
            expect(checked.type === 'validated' && checked.validation.transfer_plan.entities.find(entity => entity.entity_number === arm?.id)?.item_transfers)
                .toEqual([expect.objectContaining({ item_name: { name: "iron-plate", quality: "normal" } })]);
        });

        function blueprint(settings: { filters?: 'empty' | 'stored'; recipe?: 'missing' | 'fixed' | 'saved'; single_product?: boolean; blacklist?: boolean; modules?: boolean } = {}) {
            const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({ entity_number, name, position: { x, y }, ...fields });
            const stock = (name: string) => ({ infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name, count: 50, mode: 'at-least' }] } });
            const arm = (is_circuit: boolean) => ({
                direction: 0,
                use_filters: true,
                filters: is_circuit && settings.filters === 'empty' ? [{ index: 1 }] : [{ index: 1, name: 'iron-plate' }, { index: 2, name: 'stone' }],
                ...(is_circuit && { control_behavior: { circuit_set_filters: true } }),
                ...(is_circuit && settings.blacklist && { filter_mode: 'blacklist' }),
            });
            const first_input = settings.single_product ? 'iron-plate' : 'copper-plate';
            const first_recipe = settings.single_product ? 'iron-gear-wheel' : 'copper-cable';
            const entities = [
                at(1, 'infinity-chest', 0.5, -0.5, stock(first_input)),
                at(2, 'fast-inserter', 0.5, 0.5, {
                    ...arm(false), filters: [{ index: 1, name: first_input }],
                    control_behavior: { circuit_enabled: true, circuit_condition: { first_signal: { type: 'item', name: first_input }, comparator: '>', constant: 0 } },
                }),
                at(3, 'assembling-machine-2', 0.5, 2.5, { recipe: first_recipe }),
                at(11, 'infinity-chest', 20.5, -0.5, stock('iron-plate')),
                at(12, 'fast-inserter', 20.5, 0.5, arm(true)),
                at(13, 'assembling-machine-2', 20.5, 2.5, { recipe: 'iron-gear-wheel', ...(settings.modules && quality_module) }),
            ];
            if (settings.recipe) entities.push(
                at(40, 'assembling-machine-2', 40.5, 2.5, {
                    ...(settings.recipe !== 'missing' && { recipe: 'iron-stick' }),
                    control_behavior: { set_recipe: settings.recipe !== 'fixed' },
                }),
                at(41, 'constant-combinator', 44.5, 2.5),
            );
            if (settings.recipe === 'missing') entities.push(
                at(42, 'fast-inserter', 40.5, 0.5, arm(true)),
                at(43, 'infinity-chest', 40.5, -0.5, stock('iron-plate')),
            );
            return encodeBlueprintFileBrowser({ blueprint: {
                item: 'blueprint', version: 562949954076673, entities, ...(settings.recipe && { wires: [[40, 1, 41, 1]] }),
            } } as never);
        }

        async function pickItem(dialog: HTMLElement, from: RegExp, to: RegExp) {
            fireEvent.click(slot(dialog, from));
            const picker = within(await screen.findByRole('dialog', { name: 'Choose an inserter filter' }));
            fireEvent.change(picker.getByLabelText('Search items'), { target: { value: to.source } });
            fireEvent.click(picker.getByLabelText(to, { selector: 'button' }));
            fireEvent.click(picker.getByText('Apply', { selector: 'button' }));
        }

        it('shows saved circuit filters as editable with a please-check and applies the edited list', async () => {
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? circuitAnswer(query) : incoming);
            Render();
            await pasteText(blueprint({ single_product: true }));
            const dialog = await dialogOpen();
            expect(inSettings(dialog).queryByRole('group', { name: 'Inserter 2 filters' })).not.toBeNull();
            expect(within(dialog).queryByRole('group', { name: 'Inserter 1 filters' })).toBeNull();
            expect(slotsOf(dialog).getByText(checkText(2))).toBeDefined();
            expect(slotsOf(dialog).getByText('please check')).toBeDefined();
            expect(slot(dialog, /Filter 1: iron-plate/)).toBeDefined();
            expect(slot(dialog, /Filter 2: Stone/i)).toBeDefined();
            expect(withNotes(dialog).getByText('Dropped the circuit condition from 1 inserter upon import. The generated clock controls it.')).toBeDefined();
            expect(cause()).toBeNull();
            await pickItem(dialog, /Filter 1: iron-plate/, /copper-ore/);
            clearSlot(dialog, /Filter 2: Stone/i);
            await settled();
            fireEvent.click(apply());
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].inserters.map(i => i.filters)).toEqual([[{ name: "iron-plate", quality: "normal" }], [{ name: "copper-ore", quality: "normal" }]]);
        });

        it('saves edited circuit blacklists and restores automatic when all filters are cleared', { timeout: 20_000 }, async () => {
            const cases = [false, true];
            for (const clear of cases) {
                resetBuildEntry();
                resetPastePreview();
                refusals.answer = config => pasteRefusals(config as Parameters<typeof pasteRefusals>[0]);
                Render();
                await pasteText(blueprint({ blacklist: true, single_product: true }));
                const dialog = await dialogOpen();
                expect(await within(dialog).findByText(/this inserter does not pick up from a belt/)).toBeDefined();
                expect(apply().disabled).toBe(false);
                expect(slotsOf(dialog).getByText(checkText(2))).toBeDefined();
                expect(slotsOf(dialog).getByText('please check')).toBeDefined();
                await pickItem(dialog, /Filter 1: iron-plate/, /copper-ore/);
                clearSlot(dialog, /Filter 2: Stone/i);
                if (clear) {
                    await settled();
                    clearSlot(dialog, /Filter 1: copper-ore/);
                }
                await settled();
                expect(cause()).toBeNull();
                expect(apply().disabled).toBe(false);
                tryApply();
                const applied = vi.mocked(props.onApplyPaste).mock.calls[0][0].inserters[1];
                if (clear) {
                    expect(applied.filters).toBeUndefined();
                    expect(applied.filter_mode).toBeUndefined();
                } else {
                    expect(applied).toMatchObject({ filters: [fixtureItem("copper-ore")], filter_mode: 'blacklist' });
                }
                cleanup();
            }
        });

        it('blocks the whole paste for a missing wired recipe even when a healthy section is selected', async () => {
            await answerWithRealWorker();
            const { user } = Render();
            await pasteText(blueprint({ recipe: 'missing' }));
            const dialog = await dialogOpen();
            expect(cause()?.textContent ?? '').toContain(missing_recipe);
            expect(dialog.querySelector('[data-not-clocked="40"]')?.textContent).toMatch(/^Machine 40, not clocked/);
            expect(withNotes(dialog) && dialog.querySelector('[data-note="circuit:wired-recipe"]')).not.toBeNull();
            expect(cause()!.compareDocumentPosition(filtersOf(dialog)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            expect(props.onUndoable).not.toHaveBeenCalled();
            expect(inScope(dialog).getByRole('radio', { name: /copper.cable/i })).toBeDefined();
            await user.click(inScope(dialog).getByRole('radio', { name: /iron.gear.wheel/i }));
            await selectedProduct(dialog, 'iron.gear.wheel');
            expect(lastBlueprintQuery().inputs.product).toEqual(fixtureItem("iron-gear-wheel"));
            const reply = worker_response.type === 'answer' && worker_response.answer;
            expect(reply).toMatchObject({ selection: { product: { name: "iron-gear-wheel", quality: "normal" }, units: [13] }, layout: { not_clocked: [expect.objectContaining({ entity_number: 40, code: 'circuit:wired-recipe' })] } });
            expect(cause()?.textContent).toContain(missing_recipe);
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            expect(props.onUndoable).not.toHaveBeenCalled();
            await pasteText(blueprint({ recipe: 'fixed' }));
            const fixed = await dialogOpen();
            await user.click(await inScope(fixed).findByRole('radio', { name: /iron.gear.wheel/i }));
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            expect(cause()).toBeNull();
        });

        it('keeps the latest filter edit through deferred replies, research and a renumbered selection, then resets on repaste', async () => {
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? circuitAnswer(query) : incoming);
            Render();
            await pasteText(blueprint());
            const dialog = await dialogOpen();
            expect(inSettings(dialog).queryByRole('group', { name: 'Inserter 2 filters' })).not.toBeNull();
            const releases: (() => void)[] = [];
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind === 'pasted-blueprint') await new Promise<void>(resolve => { releases.push(resolve); });
                return worker(query);
            });
            clearSlot(dialog, /Filter 2: Stone/i);
            await pickItem(dialog, /Filter 1: iron-plate/, /copper-ore/);
            await pickItem(dialog, /Filter 1: copper-ore/, /iron-ore/);
            expect(releases).toHaveLength(3);
            await act(async () => { releases[0](); });
            expect(slot(dialog, /Filter 1: iron-ore/)).toBeDefined();
            expect(within(dialog).getByText(reading).getAttribute('role')).toBe('status');
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            await act(async () => { releases[2](); });
            await settled();
            await act(async () => { releases[1](); });
            expect(slot(dialog, /Filter 1: iron-ore/)).toBeDefined();

            validate.mockImplementation(worker);
            await act(async () => { fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'Research profile' }), { button: 0 }); });
            await act(async () => { fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: new RegExp(`^${templateOf('all-finite-research')!.name}`) })); });
            await settled();
            expect(lastBlueprintQuery().inputs).toMatchObject({ inserterFilters: { 12: [fixtureItem('iron-ore')] } });
            fireEvent.click(inScope(dialog).getByLabelText(/iron.gear.wheel/i, { selector: 'input[type="radio"]' }));
            await selectedProduct(dialog, 'iron.gear.wheel');
            await settled();
            expect(slot(dialog, /Filter 1: iron-ore/, 1)).toBeDefined();
            fireEvent.click(apply());
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].inserters.map(i => i.filters)).toEqual([[{ name: "iron-ore", quality: "normal" }]]);

            await pasteText(blueprint());
            const refreshed = within(await vi.waitFor(() => inSettings(document.body).getByRole('group', { name: 'Inserter 2 filters' })));
            expect(refreshed.getByRole('button', { name: /Filter 1: iron-plate/ })).toBeDefined();
            expect(refreshed.getByRole('button', { name: /Filter 2: Stone/i })).toBeDefined();
            expect(lastBlueprintQuery().inputs).not.toMatchObject({ inserterFilters: { 12: [fixtureItem('iron-ore')] } });
        });

        it('keeps Import blocked during a filter re-read with and without a quality module', { timeout: 20_000 }, async () => {
            const cases = [false, true];
            for (const modules of cases) {
                resetBuildEntry();
                resetPastePreview();
                props.current_form.setpoint = { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 };
                props.target = props.current_form.setpoint;
                const worker = validate.getMockImplementation()!;
                validate.mockImplementation(async (query: EngineQuery) => {
                    if (query.kind !== 'pasted-blueprint') return worker(query);
                    const answer = blueprintAnswer(query);
                    return answer.kind === 'build' ? { ...answer, suggested_target: Option.none } : answer;
                });
                const { user } = Render();
                await pasteText(blueprint({ single_product: true, modules }));
                const dialog = await dialogOpen();
                expect(inSettings(dialog).queryByRole('group', { name: 'Inserter 2 filters' })).not.toBeNull();
                const releases: (() => void)[] = [];
                validate.mockImplementation(async (query: EngineQuery) => {
                    if (query.kind === 'pasted-blueprint') await new Promise<void>(resolve => { releases.push(resolve); });
                    return worker(query);
                });
                if (modules) {
                    // Start another edit before the held-item change. Its older reply will arrive after the re-ask.
                    await pickItem(dialog, /Filter 1: iron-plate/, /copper-ore/);
                }
                clearSlot(dialog, /Filter 2: Stone/i);
                expect(lastBlueprintQuery().inputs.setpoint?.item).toEqual(fixtureItem("iron-plate"));
                const first = modules ? 1 : 0;
                expect(releases).toHaveLength(first + 1);
                const setpoint = within(inSettings(dialog).getByRole('group', { name: 'Setpoint' }));
                expect(setpoint.getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toBe('');
                await typeInto(user, setpoint.getByRole('textbox', { name: 'Items per Second' }), '2');
                expect(releases).toHaveLength(first + 1);
                await act(async () => { releases[first](); });
                expect(releases).toHaveLength(first + 2);
                expect(lastBlueprintQuery().inputs.setpoint?.item).not.toEqual({ name: "iron-plate", quality: "normal" });
                expect(lastBlueprintQuery().inputs).toMatchObject({ inserterFilters: { 12: [fixtureItem(modules ? 'copper-ore' : 'iron-plate')] } });
                expect(apply().disabled).toBe(true);
                tryApply();
                expect(props.onApplyPaste).not.toHaveBeenCalled();
                await act(async () => { releases[first + 1](); });
                await settled();
                if (modules) {
                    await act(async () => { releases[0](); });
                    expect(slot(dialog, /Filter 1: copper-ore/)).toBeDefined();
                    expect(apply().disabled).toBe(true);
                    tryApply();
                    expect(props.onApplyPaste).not.toHaveBeenCalled();
                    cleanup();
                    continue;
                }
                await user.click(apply());
                expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].inserters[1].filters).toEqual([{ name: "iron-plate", quality: "normal" }]);
                cleanup();
            }
        });
    });

    describe('terminal product choice', () => {
        const instruction = 'This blueprint has more than one product. Choose one as the setpoint.';
        const entity = (entity_number: number, name: string, x: number, y: number, fields: object = {}) =>
            ({ entity_number, name, position: { x, y }, ...fields });
        const source = (n: number, x: number, y: number, item: string) => entity(n, 'infinity-chest', x, y, {
            infinity_settings: { filters: [{ index: 1, name: item, count: 50, mode: 'at-least' }] },
        });
        const arm = (n: number, x: number, y: number, direction = 0, item?: string) => entity(n, 'fast-inserter', x, y, {
            direction, ...(item !== undefined && { use_filters: true, filters: [{ index: 1, name: item }] }),
        });
        const encode = (entities: object[]) => encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', entities, version: 562949954076673 } } as never);
        const independent = (open: boolean) => encode([
            entity(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
            ...(open ? Array.from({ length: 9 }, (_, index) => entity(31 + index, 'fast-transport-belt', 1.5 + index, -1.5, { direction: 4 }))
                : [source(11, 1.5, -1.5, 'iron-plate'), source(21, 9.5, -1.5, 'copper-plate')]),
            arm(12, 1.5, -0.5), arm(13, 1.5, 3.5), entity(14, 'steel-chest', 1.5, 4.5),
            entity(2, 'assembling-machine-2', 9.5, 1.5, { recipe: 'copper-cable' }),
            arm(22, 9.5, -0.5), arm(23, 9.5, 3.5), entity(24, 'steel-chest', 9.5, 4.5),
        ]);
        // Gear and pipe feed the steam-engine section from opposite lanes of the same belt.
        const engine_section = encode([
            entity(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
            source(11, 1.5, -1.5, 'iron-plate'), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5),
            entity(2, 'assembling-machine-1', 4.5, 7.5, { recipe: 'pipe' }),
            source(21, 4.5, 10.5, 'iron-plate'), arm(22, 4.5, 9.5, 8), arm(23, 4.5, 5.5, 8),
            ...Array.from({ length: 10 }, (_, i) => entity(30 + i, 'fast-transport-belt', i + 0.5, 4.5, { direction: 4 })),
            entity(3, 'assembling-machine-1', 8.5, 1.5, { recipe: 'steam-engine' }),
            source(41, 5.5, 1.5, 'iron-plate'), arm(42, 6.5, 1.5, 12),
            arm(43, 7.5, 3.5, 8, 'pipe'), arm(44, 9.5, 3.5, 8, 'iron-gear-wheel'),
            arm(45, 8.5, -0.5, 8), entity(46, 'steel-chest', 8.5, -1.5),
        ]);
        const nutrientReturn = () => {
            const belt = (n: number, x: number, y: number, direction = 4) =>
                entity(n, 'turbo-transport-belt', x + 0.5, y + 0.5, { direction });
            const stack = (n: number, x: number, y: number, direction: number, item?: string, circuit = false) => ({
                ...arm(n, x + 0.5, y + 0.5, direction, item), name: 'stack-inserter',
                ...(circuit && { control_behavior: { circuit_set_filters: true } }),
            });
            return encode([
                entity(100, 'biochamber', 4.5, 3.5, { recipe: 'nutrients-from-bioflux' }),
                stack(101, 4, 1, 8, 'bioflux', true), source(102, 1.5, 3.5, 'bioflux'), stack(103, 2, 3, 12),
                ...[3, 4, 5, 6, 7, 8].map(x => belt(x, x, 0)),
                entity(200, 'biochamber', 7.5, -2.5, { recipe: 'rocket-fuel-from-jelly' }),
                stack(201, 7, -1, 8, 'bioflux', true), source(202, 10.5, -2.5, 'bioflux'), stack(203, 9, -3, 4),
                source(204, 10.5, -3.5, 'jelly'), stack(205, 9, -4, 4), stack(206, 7, -5, 8, 'rocket-fuel'),
                belt(20, 6, -6), belt(21, 7, -6), belt(22, 8, -6),
                belt(23, 9, -7, 8), belt(24, 9, -6, 8), belt(25, 9, -5, 8),
                stack(104, 4, 5, 0, 'nutrients'), belt(30, 3, 6), belt(31, 4, 6), belt(32, 5, 6),
                belt(33, 6, 5, 8), belt(34, 6, 6, 8), belt(35, 6, 7, 8),
            ]);
        };
        const gear = data.recipe['iron-gear-wheel'];
        const coproduct_data: FactorioData = { ...data, recipe: { ...data.recipe, 'iron-gear-wheel': {
            ...gear, results: [...gear.results, { type: 'item', name: 'iron-stick', amount: 1, independent_probability: 0.25 }],
        } } };
        const coproduct = () => {
            const output = (first: number, turn: boolean, item: string) => {
                const at = (n: number, name: string, x: number, y: number, fields: object = {}) =>
                    entity(n, name, turn ? 3 - x : x, turn ? 9 - y : y, fields);
                const facing = (angle: number) => ({ direction: (angle + (turn ? 8 : 0)) % 16 });
                return [
                    ...Array.from({ length: 5 }, (_, i) => at(first + i, 'turbo-transport-belt', i + 0.5, 0.5, facing(4))),
                    at(first + 5, 'turbo-loader', 6, 0.5, { ...facing(4), type: 'input' }),
                    at(first + 6, 'infinity-chest', 7.5, 0.5, { infinity_settings: { remove_unfiltered_items: true } }),
                    at(first + 7, 'turbo-transport-belt', 2.5, 1.5, facing(0)),
                    at(first + 8, 'fast-inserter', 1.5, 2.5, { ...facing(8), use_filters: true, filters: [{ index: 1, name: item }] }),
                    at(first + 9, 'turbo-transport-belt', 1.5, 1.5, facing(4)),
                ];
            };
            return encode([
                entity(1, 'assembling-machine-2', 1.5, 4.5, { recipe: 'iron-gear-wheel' }),
                entity(2, 'assembling-machine-2', -4.5, 4.5, { recipe: 'iron-stick' }),
                source(11, -1.5, 2.5, 'iron-plate'), arm(12, -1.5, 3.5), entity(13, 'steel-chest', -1.5, 4.5),
                arm(14, -0.5, 4.5, 12), arm(15, -2.5, 4.5, 4),
                arm(16, -4.5, 6.5, 0, 'iron-stick'), entity(17, 'steel-chest', -4.5, 7.5),
                ...output(20, false, 'iron-gear-wheel'), ...output(30, true, 'iron-stick'),
            ]);
        };
        const realAnswer = (query: Extract<EngineQuery, { kind: 'pasted-blueprint' }>, game_data = data) =>
            workerAnswerOf(query.text, query.inputs, query.inputs.research, game_data);
        const nutrient_blueprint = nutrientReturn();
        const nutrientAnswer = reuseBlueprintAnswers(realAnswer);
        const first_filter_edit = { 101: [fixtureItem('nutrients')] };
        const second_filter_edit = { ...first_filter_edit, 201: [fixtureItem('nutrients')] };
        beforeAll(() => {
            FactorioDataService.initialize(data);
            const research = researchChoiceOf(openProfileStore(null).find('no-research')!);
            const inputs = { research, answers: {}, setpoint: { copies: 1 } };
            // Both product-count cases ask for these same imports before their replies diverge.
            nutrientAnswer({ kind: 'pasted-blueprint', text: nutrient_blueprint, inputs });
            for (const inserter_filters of [first_filter_edit, second_filter_edit]) {
                nutrientAnswer({ kind: 'pasted-blueprint', text: nutrient_blueprint, inputs: { ...inputs, inserterFilters: inserter_filters } });
            }
        });
        const choice = (dialog: HTMLElement, name: RegExp) => inScope(dialog).getByRole<HTMLInputElement>('radio', { name });
        const assertBlocked = () => {
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
        };
        beforeEach(() => {
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? realAnswer(query) : incoming);
            props.current_form.setpoint = { item: fixtureItem("stone"), items_per_second: 2, copies: 1 };
            props.target = props.current_form.setpoint;
        });

        const section_instruction = 'This section has more than one product. Choose one as the setpoint.';
        const sectionPicker = (dialog: HTMLElement) => within(inScope(dialog).getByRole('radiogroup', { name: 'Section to clock' }));
        const selectSection = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: RegExp) =>
            user.click(sectionPicker(dialog).getByRole('radio', { name }));
        async function openTwoProductSection() {
            seedProfiles('all-finite-research');
            const { user } = Render();
            await pasteText(engine_section);
            const dialog = await dialogOpen();
            const whole = realAnswer(lastBlueprintQuery());
            expect(whole.products?.map(product => product.item)).toEqual([{ name: "steam-engine", quality: "normal" }]);
            expect(whole.parts.map(part => part.units)).toEqual([[1, 2], [3]]);
            await selectSection(user, dialog, /Section 1.*2 machines/);
            await within(dialog).findByText('Section 1 picked: 2 machines');
            return { user, dialog };
        }

        describe.each([
            {
                name: 'hand-cut section',
                pickerName: 'Product to clock',
                open: openTwoProductSection,
                instruction: section_instruction,
                products: ['iron-gear-wheel', 'pipe'],
                selected: { item: 'pipe', label: 'pipe' },
            },
            {
                name: 'whole paste',
                pickerName: 'Section to clock',
                open: async () => {
                    const { user } = Render();
                    await pasteText(independent(false));
                    return { user, dialog: await dialogOpen() };
                },
                instruction,
                products: ['iron-gear-wheel', 'copper-cable'],
                selected: { item: 'copper-cable', label: 'copper.cable' },
            },
        ])('unknown setpoint note for a $name', ({ open, pickerName, instruction: picker_instruction, products, selected }) => {
            it('omits the unknown setpoint note both before and after a product is chosen', async () => {
                props.current_form.setpoint = createDefaultConfig().setpoint;
                props.target = props.current_form.setpoint;
                const { user, dialog } = await open();
                const panel = within(dialog);
                const picker = within(await panel.findByRole('radiogroup', { name: pickerName }));
                expect(panel.getAllByText(picker_instruction).length).toBeGreaterThan(0);
                const alert = panel.getByRole('alert', { name: 'This paste cannot be imported yet:' });
                expect(alert.textContent).toContain(picker_instruction);
                const radios = picker.getAllByRole<HTMLInputElement>('radio');
                expect(radios).toHaveLength(products.length);
                for (const product of products) expect(picker.getByRole('radio', { name: new RegExp(`^${product.replaceAll('-', '[ -]')}$`, 'i') })).toBeDefined();
                expect(radios.every(radio => !radio.checked)).toBe(true);
                assertBlocked();
                expect(panel.queryByText(NO_TARGET_NOTE)).toBeNull();

                await user.click(picker.getByRole('radio', { name: new RegExp(`^${selected.label}$`, 'i') }));
                await selectedProduct(dialog, selected.label);
                const setpoint = inSettings(document.body).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
                expect(setpoint.checked).toBe(true);
                expect(setpoint.disabled).toBe(true);
                expect(panel.queryByText(NO_TARGET_NOTE)).toBeNull();
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                await user.click(apply());
                expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint.item).toEqual(fixtureItem(selected.item));
            });
        });

        it('chooses the slower product inside the hand-cut section and applies it over the destination item', async () => {
            const { user, dialog } = await openTwoProductSection();
            const alert = within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' });
            expect(alert.textContent).toContain(section_instruction);
            assertBlocked();
            expect(within(dialog).queryByText(NO_TARGET_NOTE)).toBeNull();
            expect(within(dialog).queryByRole('button', { name: 'Setpoint item' })).toBeNull();
            expect(asked('repeated-unit-conversion').some(query =>
                query.kind === 'repeated-unit-conversion' && query.config.machines.length === 2)).toBe(false);
            await user.click(choice(dialog, /^Pipe$/i));
            await selectedProduct(dialog, 'pipe');
            const reply = realAnswer(lastBlueprintQuery());
            expect(reply.entities.filter(entity => entity.row?.list === 'machines').map(entity => entity.entity_number)).toEqual([2]);
            const setpoint = inSettings(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
            expect(setpoint.disabled).toBe(true);
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            const form = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(form.setpoint).toEqual({ item: fixtureItem("pipe"), items_per_second: 1, copies: 1 });
            expect(form.machines.map(machine => machine.recipe?.name)).toEqual(['pipe']);
            expect(form.inserters).toHaveLength(2);
        });

        it('keeps whole-paste and other-section navigation while a hand-cut product is pending or settled', { timeout: 15_000 }, async () => {
            const { user, dialog } = await openTwoProductSection();
            expect(within(dialog).queryByRole('radiogroup', { name: 'Product to clock' })).not.toBeNull();
            await selectSection(user, dialog, /The whole paste/);
            await within(dialog).findByText('The whole paste: 3 machines');
            await selectSection(user, dialog, /Section 1.*2 machines/);
            await within(dialog).findAllByText(section_instruction);
            await selectSection(user, dialog, /Section 2.*1 machine/);
            await inScope(dialog).findByText('Section 2 picked: 1 machine');
            await selectSection(user, dialog, /Section 1.*2 machines/);
            await user.click(await within(dialog).findByRole('radio', { name: /^Pipe$/i }));
            await selectedProduct(dialog, 'pipe');
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind === 'pasted-blueprint' && sameItem(query.inputs.sectionProduct, fixtureItem('iron-gear-wheel'))) await held;
                return worker(query);
            });
            await user.click(choice(dialog, /^iron.gear.wheel$/i));
            assertBlocked();
            await user.click(within(dialog).getByRole('button', { name: 'Clear product selection' }));
            await act(async () => { release(); await held; });
            await within(dialog).findAllByText(section_instruction);
            expect(choice(dialog, /^Pipe$/i).checked).toBe(false);
            expect(choice(dialog, /^iron.gear.wheel$/i).checked).toBe(false);
            await within(dialog).findByText('Section 1 picked: 2 machines');
            assertBlocked();
            await user.click(choice(dialog, /^Pipe$/i));
            await selectedProduct(dialog, 'pipe');
            await selectSection(user, dialog, /Section 2.*1 machine/);
            await inScope(dialog).findByText('Section 2 picked: 1 machine');
            await selectSection(user, dialog, /Section 1.*2 machines/);
            await user.click(await inScope(dialog).findByRole('radio', { name: /^iron.gear.wheel$/i }));
            await selectedProduct(dialog, 'iron.gear.wheel');
            await selectSection(user, dialog, /The whole paste/);
            await within(dialog).findByText('The whole paste: 3 machines');
            await selectSection(user, dialog, /Section 1.*2 machines/);
            await user.click(await inScope(dialog).findByRole('radio', { name: /^iron.gear.wheel$/i }));
            await selectedProduct(dialog, 'iron.gear.wheel');
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            const form = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(form.setpoint).toEqual({ item: fixtureItem("iron-gear-wheel"), items_per_second: 1.5, copies: 1 });
            expect(form.machines.map(machine => machine.recipe?.name)).toEqual(['iron-gear-wheel']);
        });

        it('asks for a hand-cut product before export rates and still blocks on unanswered lanes after selection', { timeout: 15_000 }, async () => {
            const { user, dialog } = await openTwoProductSection();
            expect.soft(dialog.querySelector('[data-question^="lane-export:"]')).toBeNull();
            const picker = inScope(dialog).getByRole('radiogroup', { name: 'Product to clock' });
            expect(within(picker).getAllByRole('radio')).toHaveLength(2);
            expect(inScope(picker).getByRole<HTMLInputElement>('radio', { name: /^iron.gear.wheel$/i }).checked).toBe(false);
            expect(within(picker).getByRole<HTMLInputElement>('radio', { name: /^pipe$/i }).checked).toBe(false);
            assertBlocked();
            await user.click(choice(dialog, /^Pipe$/i));
            await selectedProduct(dialog, 'pipe');
            const copies = inSettings(dialog).getByRole('spinbutton', { name: 'Copies' });
            await user.clear(copies);
            await user.type(copies, '2');
            await user.tab();
            const sharing = await vi.waitFor(() => editKey(dialog, 'lane-sharing:30'));
            assertBlocked();
            await user.click(within(sharing).getAllByRole<HTMLInputElement>('radio').find(radio => radio.value === 'per_copy')!);
            const rate = inSettings(dialog).getByRole('textbox', { name: 'Items per Second' });
            await user.clear(rate);
            await user.type(rate, '0.75');
            await user.tab();
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint).toEqual({ item: fixtureItem("pipe"), items_per_second: 0.75, copies: 2 });
        });

        it('drops a sharing answer from the next ask once Copies goes back to 1', { timeout: 15_000 }, async () => {
            const { user, dialog } = await openTwoProductSection();
            await user.click(choice(dialog, /^Pipe$/i));
            await selectedProduct(dialog, 'pipe');
            const copies = inSettings(dialog).getByRole('spinbutton', { name: 'Copies' });
            await user.clear(copies);
            await user.type(copies, '2');
            await user.tab();
            const sharing = await vi.waitFor(() => editKey(dialog, 'lane-sharing:30'));
            await user.click(within(sharing).getAllByRole<HTMLInputElement>('radio').find(radio => radio.value === 'per_copy')!);
            await vi.waitFor(() => expect(lastBlueprintQuery().inputs.answers['lane-sharing:30']).toBe('per_copy'));
            await user.clear(copies);
            await user.type(copies, '1');
            await user.tab();
            await vi.waitFor(() => {
                const inputs = lastBlueprintQuery().inputs;
                expect(inputs.setpoint?.copies).toBe(1);
                expect(inputs.answers).not.toHaveProperty('lane-sharing:30');
            });
        });

        // Each case waits for a fresh blueprint read after each of three filter edits, slow on CI runners.
        it.each([1, 0])('restores the optional setpoint when filter edits leave %i product choices', { timeout: 10_000 }, async count => {
            props.current_form = createDefaultConfig();
            props.target = props.current_form.setpoint;
            props.item_names = ['bioflux', 'nutrients', 'rocket-fuel'];
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return incoming;
                const answer = nutrientAnswer(query);
                return count === 0 && query.inputs.inserterFilters?.[201]?.some(item => sameItem(item, fixtureItem('nutrients')))
                    ? { ...answer, products: [], suggested_target: Option.none } : answer;
            });
            Render();
            await act(async () => { await pasteText(nutrient_blueprint); });
            const dialog = await dialogOpen();
            const panel = within(dialog);
            const editFilter = async (index: number, from: string, to: string) => {
                const group = inSettings(document.body).getAllByRole('group', { name: /^Inserter \d+ filters$/ })[index];
                fireEvent.click(within(group).getByRole('button', { name: new RegExp(`Filter 1: ${from}`, 'i') }));
                const picker = within(await screen.findByRole('dialog', { name: 'Choose an inserter filter' }));
                fireEvent.change(picker.getByRole('textbox', { name: 'Search items' }), { target: { value: to } });
                fireEvent.click(picker.getByRole('button', { name: new RegExp(`^${to}$`, 'i') }));
                await act(async () => { fireEvent.click(picker.getByRole('button', { name: 'Apply' })); });
                expect(panel.queryAllByText('Reading the blueprint again…')).toHaveLength(0);
            };

            await editFilter(0, 'bioflux', 'nutrients');
            expect(lastBlueprintQuery().inputs.inserterFilters).toEqual(first_filter_edit);
            expect(choice(dialog, /nutrients/i).checked).toBe(false);
            expect(choice(dialog, /rocket.fuel/i).checked).toBe(false);
            assertBlocked();

            await editFilter(1, 'bioflux', 'nutrients');
            expect(lastBlueprintQuery().inputs.inserterFilters).toEqual(second_filter_edit);
            expect(panel.queryByRole('radio', { name: /^rocket.fuel$/i })).toBeNull();
            const causes = panel.queryByRole('alert', { name: 'This paste cannot be imported yet:' });
            expect(causes?.textContent ?? '').not.toContain(instruction);
            expect(apply().disabled).toBe(true);
            const other_lane = editKey(dialog, 'lane-item:3:2');
            await act(async () => { fireEvent.click(within(other_lane).getByRole('button', { name: /^nutrients$/i })); });
            expect(apply().disabled).toBe(false);
            expect(inSettings(document.body).getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value)
                .toMatch(count === 1 ? /rocket.fuel/i : /^$/);

            await editFilter(1, 'nutrients', 'bioflux');
            expect(choice(dialog, /nutrients/i).checked).toBe(false);
            assertBlocked();
        });

        it('rejects stale product previews while switching and after clearing, then applies the current section', async () => {
            const { user } = Render();
            await pasteText(independent(false));
            const dialog = await dialogOpen();
            expect(within(dialog).queryByRole('radio', { name: /iron.gear.wheel/i })).not.toBeNull();
            await user.click(choice(dialog, /iron.gear.wheel/i));
            await selectedProduct(dialog, 'iron.gear.wheel');
            const setpoint = inSettings(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
            if (setpoint.checked && !setpoint.disabled) await user.click(setpoint);
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind === 'pasted-blueprint' && 'product' in query.inputs && sameItem(query.inputs.product, fixtureItem('copper-cable'))) await held;
                return worker(query);
            });
            // the drawing's sections are the product choices, in the picker's order
            const products = within(inScope(dialog).getByRole('radio', { name: /copper.cable/i }).closest<HTMLElement>('[role="radiogroup"]')!).getAllByRole('radio');
            const cable = products.findIndex(product => /copper.cable/i.test(product.closest('label')?.textContent ?? ''));
            expect(cable).toBeGreaterThanOrEqual(0);
            pickOnDrawing(dialog, `Section ${cable + 1}`);
            expect(lastBlueprintQuery().inputs).toMatchObject({ product: { name: "copper-cable", quality: "normal" } });
            assertBlocked();
            await user.click(within(dialog).getByRole('button', { name: 'Clear selection' }));
            await act(async () => { release(); await held; });
            assertBlocked();
            expect(choice(dialog, /copper.cable/i).checked).toBe(false);
            await user.click(choice(dialog, /copper.cable/i));
            await selectedProduct(dialog, 'copper.cable');
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            expect(props.onApplyPaste).toHaveBeenCalledTimes(1);
            const form = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(form.setpoint).toEqual({ item: fixtureItem("copper-cable"), items_per_second: 3, copies: 1 });
            expect(form.machines.map(machine => machine.recipe?.name)).toEqual(['copper-cable']);
            expect(form.inserters).toHaveLength(2);
        });

        it('keeps Import gated when a lane answer invalidates the selected product', async () => {
            FactorioDataService.initialize(coproduct_data);
            validate.mockImplementation(async (query: EngineQuery) => query.kind !== 'pasted-blueprint' ? incoming : realAnswer(
                Object.values(query.inputs.answers).includes('0.1') ? { ...query, text: independent(false) } : query, coproduct_data,
            ));
            const { user } = Render();
            await pasteText(coproduct());
            const dialog = await dialogOpen();
            await user.click(choice(dialog, /iron.stick/i));
            await selectedProduct(dialog, 'iron.stick');
            const row = editKey(dialog, 'lane-export:');
            expect(row).not.toBeNull();
            const input = within(row!).getByRole('spinbutton');
            await user.clear(input);
            await user.type(input, '0.1');
            await user.tab();
            await vi.waitFor(() => expect(within(dialog).queryByRole('radio', { name: /iron.stick/i })).toBeNull());
            assertBlocked();
            expect(choice(dialog, /iron.gear.wheel/i).checked).toBe(false);
        });
    });

    /**
     * A blueprint of copies of one unit of two machines, written as the game's JSON. A copy, top to bottom: an infinity chest
     * of copper plates, an assembler of copper cable, an assembler of electronic circuits that takes the cable and iron plates
     * from an infinity chest beside it, and a chest for the circuits.
     */
    function circuitCopies(copies: number, parallel = false, quality_owner?: number): string {
        const entities: object[] = [];
        const add = (name: string, x: number, y: number, more: object = {}) => entities.push({ entity_number: entities.length + 1, name, position: { x, y }, ...more });
        const plates = (item: string) => ({ infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: item, count: 50, mode: 'at-least' }] } });
        for (let copy = 0; copy < copies; copy++) {
            const x = 0.5 + (parallel ? 8 : 7) * copy;
            // an inserter's direction is the side it picks up from: 0 north, 4 east
            add('infinity-chest', x, -1.5, plates('copper-plate'));
            add('fast-inserter', x, -0.5, { direction: 0 });
            add('assembling-machine-2', x, 1.5, { recipe: 'copper-cable', ...(copy === quality_owner && quality_module) });
            add('fast-inserter', x, 3.5, { direction: 0 });
            add('assembling-machine-2', x, 5.5, { recipe: 'electronic-circuit' });
            add('fast-inserter', x + 2, 5.5, { direction: 4 });
            add('infinity-chest', x + 3, 5.5, plates('iron-plate'));
            add('fast-inserter', x, 7.5, { direction: 0 });
            add('steel-chest', x, 8.5);
            if (parallel) {
                // Ten inserters on each repeated unit, with some routes served by more than one arm.
                for (const offset of [-1, 1]) {
                    add('infinity-chest', x + offset, -1.5, plates('copper-plate'));
                    add('fast-inserter', x + offset, -0.5, { direction: 0 });
                    add('fast-inserter', x + offset, 3.5, { direction: 0 });
                }
                add('fast-inserter', x - 2, 5.5, { direction: 12 });
                add('infinity-chest', x - 3, 5.5, plates('iron-plate'));
                add('fast-inserter', x + 1, 7.5, { direction: 0 });
                add('steel-chest', x + 1, 8.5);
            }
        }
        return encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', entities, version: 562949954076673 } } as never);
    }
    function answerWithSplits(splits = [3, 9], readBlueprint = blueprintAnswer) {
        validate.mockImplementation(async (query: EngineQuery) => {
            if (query.kind === 'pasted-blueprint') return readBlueprint(query);
            if (query.kind !== 'repeated-unit-conversion') return incoming;
            const plan = planRepeatedUnitConversion(query.config);
            if (plan.kind !== 'available') return { ...plan, stage: 'proof', repeatedGroups: 9 };
            // as the worker keeps it: each split has the planner's own answer, so a split the planner refuses (3 units cannot be split in 2)
            // is unavailable with its reason, never an available choice with no units
            return { kind: 'available', plan, validation: {}, splits: splits.map(split => {
                const checked = planRepeatedUnitConversion(query.config, { split });
                return checked.kind === 'available' ? { split, kind: 'available', plan: checked, validation: {} }
                    : { split, kind: 'unavailable', stage: 'proof', reason: checked.reason };
            }) };
        });
    }
    let worker_port: { postMessage: (response: WorkerResponse) => void; onmessage: ((event: { data: WorkerRequest }) => Promise<void>) | null } | undefined;
    let worker_response: WorkerResponse;
    /** Drives the real worker handler at the transport boundary, restoring the browser's self before React sees its answer. */
    async function answerWithRealWorker() {
        const browser_self = globalThis.self;
        if (!worker_port) {
            worker_port = { postMessage: response => { worker_response = response; }, onmessage: null };
            vi.stubGlobal('self', worker_port);
            try { await import('@/worker/simulation.worker'); } finally { vi.stubGlobal('self', browser_self); }
        }
        const send = async (request: WorkerRequest) => {
            vi.stubGlobal('self', worker_port);
            try { await worker_port!.onmessage!({ data: request }); return worker_response; }
            finally { vi.stubGlobal('self', browser_self); }
        };
        expect(await send({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });
        validate.mockImplementation(async (query: EngineQuery) => {
            const result = await send({ type: 'query', requestId: 99, query });
            if (result.type !== 'answer') throw new Error(JSON.stringify(result));
            return result.answer;
        });
        return send;
    }

    describe('installed quality modules in a paste', () => {
        const textOf = (options: { modules?: boolean; no_recipe?: boolean; unknown_arm?: boolean; section_only?: boolean; unit_picker?: boolean; qualified?: boolean } = {}) => {
            const section = (first: number, x: number, material: string, recipe: string, settings: object = {}, quality = 'normal') => [
                { entity_number: first, name: 'infinity-chest', position: { x, y: -2.5 },
                    infinity_settings: { filters: [{ index: 1, name: material, quality, count: 50, mode: 'at-least' }] } },
                { entity_number: first + 1, name: 'fast-inserter', position: { x, y: -1.5 }, direction: 0 },
                { entity_number: first + 2, name: 'assembling-machine-2', position: { x, y: 0.5 }, recipe, ...settings },
                { entity_number: first + 3, name: 'fast-inserter', position: { x, y: 2.5 }, direction: 0 },
                { entity_number: first + 4, name: 'steel-chest', position: { x, y: 3.5 } },
            ];
            return encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [
                ...section(71, 0.5, 'copper-plate', 'copper-cable', {
                    ...(options.modules && quality_module), ...(options.no_recipe && { recipe: undefined }),
                    ...(options.qualified && { recipe_quality: 'uncommon' }),
                }, options.qualified ? 'uncommon' : 'normal').slice(0, options.unit_picker ? 3 : 5),
                ...(!options.section_only ? section(91, 20.5, 'iron-plate', 'iron-gear-wheel') : []),
                ...(options.unknown_arm ? [{ entity_number: 101, name: 'fast-inserter', position: { x: 3.5, y: 0.5 }, direction: 2 }] : []),
            ] } } as never);
        };
        const message = (number = 73) => `Remove the quality modules from Machine ${number} in Factorio, then paste again.`;
        const causesOf = (dialog: HTMLElement) => within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' });

        it('blocks whole Apply by original owner even when the owner is omitted from the section or has no recipe', { timeout: 20_000 }, async () => {
            const cases = [{ modules: true, sectionOnly: true }, { modules: true, noRecipe: true }];
            for (const options of cases) {
                resetBuildEntry();
                resetPastePreview();
                Render();
                await pasteText(textOf(options));
                const dialog = await dialogOpen();
                expect(apply().disabled).toBe(true);
                tryApply();
                expect(props.onApplyPaste).not.toHaveBeenCalled();
                expect(within(causesOf(dialog)).getByText(message())).toBeDefined();
                cleanup();
            }
        });

        it('checks quality-module sources before applying any repeated-unit split', { timeout: 20_000 }, async () => {
            const cases = ['owner', 'independent', 'dependent', 'unmapped'] as const;
            for (const scenario of cases) {
                resetBuildEntry();
                resetPastePreview();
                const read = (query: BlueprintQuery) => {
                    const answer = blueprintAnswer(query);
                    // The importer test exercises this route across a belt and chest. Supply that worker evidence here
                    // so the two structurally identical units are still offered by the repeat planner.
                    return scenario === 'dependent' && answer.kind === 'build' ? { ...answer, paste_causes: [
                        { code: 'quality-module' as const, entity_number: 12, dependencies: [5], unresolved: [] },
                    ] } : answer;
                };
                answerWithSplits([2], read);
                const worker = validate.getMockImplementation()!;
                const kept = vi.fn();
                validate.mockImplementation(async (query: EngineQuery) => {
                    const answer = await worker(query);
                    if (query.kind !== 'repeated-unit-conversion') return answer;
                    const conversion: EngineAnswers['repeated-unit-conversion'] = answer;
                    if (conversion.kind !== 'available') return conversion;
                    for (const choice of conversion.splits) {
                        if (choice.kind !== 'available') continue;
                        kept(choice.plan.retained.machines.map(machine => machine.sourceId));
                        if (scenario === 'unmapped') choice.plan.retained.machines.pop();
                    }
                    return conversion;
                });
                const { user } = Render();
                await pasteText(circuitCopies(2, false, scenario === 'owner' ? 0 : 1));
                const dialog = await dialogOpen();
                if (scenario !== 'owner') {
                    // Restore matching speeds so the repeat proof chooses the first copy by order.
                    await typeInto(user, inSettings(dialog).getByRole('spinbutton', { name: 'Speed, Machine 3' }), '0.75');
                }
                const split = await inSettings(dialog).findByRole('radio', { name: '1 group × 2 copies: 2 machines' });
                expect(kept).toHaveBeenCalledWith([1, 2]);
                if (scenario === 'independent') expect(apply().disabled).toBe(true);
                await user.click(split);
                if (scenario === 'independent') {
                    expect(apply().disabled).toBe(false);
                    await user.click(apply());
                    expect(props.onApplyPaste).toHaveBeenCalledTimes(1);
                } else {
                    expect(apply().disabled).toBe(true);
                    tryApply();
                    expect(props.onApplyPaste).not.toHaveBeenCalled();
                    expect(within(causesOf(dialog)).getByText(message(scenario === 'owner' ? 3 : 12))).toBeDefined();
                }
                cleanup();
            }
        });

        it('blocks only the product that keeps a quality-module owner for normal and qualified items', { timeout: 20_000 }, async () => {
            const cases = [false, true];
            for (const qualified of cases) {
                resetBuildEntry();
                resetPastePreview();
                await answerWithRealWorker();
                const { user } = Render(data.names);
                await pasteText(textOf({ modules: true, qualified }));
                const dialog = await dialogOpen();
                const product = qualified ? 'Uncommon copper cable' : 'Copper cable';
                await user.click(await within(dialog).findByRole('radio', { name: product }));
                await selectedProduct(dialog, product);
                expect(lastBlueprintQuery().inputs.setpoint?.item).toEqual(fixtureItem('copper-cable', qualified ? 'uncommon' : 'normal'));
                expect(apply().disabled).toBe(true);
                tryApply();
                expect(props.onApplyPaste).not.toHaveBeenCalled();
                expect(within(causesOf(dialog)).getByText(message())).toBeDefined();
                await user.click(inScope(dialog).getByRole('radio', { name: /^iron.gear.wheel$/i }));
                await selectedProduct(dialog, 'iron.gear.wheel');
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                await user.click(apply());
                expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].machines.map(machine => machine.recipe?.name)).toEqual(['iron-gear-wheel']);
                cleanup();
            }
        });
    });

    describe('exact repeats without a suggested setpoint', () => {
        const open_setpoint = { item: fixtureItem("iron-plate"), items_per_second: 2.5, copies: 3 };
        const split_name = '1 group × 6 copies: 2 machines';
        function repeatedPair(with_belts = false) {
            const entities = [1.5, 9.5].flatMap((x, index) => {
                const id = index * 5 + 1;
                return [
                    { entity_number: id, name: 'assembling-machine-2', position: { x, y: 1.5 }, recipe: 'copper-cable' },
                    { entity_number: id + 1, name: 'fast-inserter', position: { x, y: 3.5 }, direction: 0 },
                    { entity_number: id + 2, name: 'assembling-machine-2', position: { x, y: 5.5 }, recipe: 'electronic-circuit' },
                    ...(with_belts ? [
                        { entity_number: id + 3, name: 'fast-inserter', position: { x, y: 7.5 }, direction: 0 },
                        { entity_number: id + 4, name: 'transport-belt', position: { x, y: 8.5 }, direction: 4 },
                        { entity_number: 100 + index, name: 'steel-chest', position: { x: x - 1, y: 8.5 } },
                    ] : []),
                ];
            });
            return encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', entities, version: 562949954076673 } } as never);
        }
        function noSuggestion(query: Extract<EngineQuery, { kind: 'pasted-blueprint' }>) {
            const answer = blueprintAnswer(query);
            if (answer.kind !== 'build') throw new Error('no build');
            return { ...answer, suggested_target: Option.none };
        }
        async function openRepeat(target: ConfigFormData['setpoint'] = open_setpoint, text = repeatedPair()) {
            props.current_form.setpoint = { ...target };
            props.target = props.current_form.setpoint;
            const view = Render();
            await pasteText(text);
            const dialog = await dialogOpen();
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            return { ...view, dialog, setpoint: within(inSettings(dialog).getByRole('group', { name: 'Setpoint' })) };
        }
        function disabledSplit(dialog: HTMLElement, name = split_name) {
            const split = within(dialog).queryByRole<HTMLInputElement>('radio', { name });
            expect(split).not.toBeNull();
            expect(split?.disabled).toBe(true);
        }

        it('shows the exact disabled split with an empty setpoint row over either destination', { timeout: 20_000 }, async () => {
            const cases = [
                ['an existing setpoint', open_setpoint],
                ['an empty build', { ...open_setpoint, item: null, copies: 1 }],
            ] as const;
            for (const [destination, target] of cases) {
                resetBuildEntry();
                resetPastePreview();
                await answerWithRealWorker();
                const worker = validate.getMockImplementation()!;
                validate.mockImplementation(query => query.kind === 'pasted-blueprint' ? noSuggestion(query) : worker(query));
                const { dialog, setpoint } = await openRepeat(target);
                expect(setpoint.getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value, destination).toBe('');
                expect(dialog.querySelector('#paste-target-caption')).toBeNull();
                await vi.waitFor(() => disabledSplit(dialog, `1 group × ${2 * target.copies} copies: 2 machines`));
                expect(within(dialog).getByText('Set a setpoint to check these splits.')).toBeDefined();
                const pasted = noSuggestion(lastBlueprintQuery());
                expect(asked('repeated-unit-structure')).toEqual([{
                    kind: 'repeated-unit-structure', source: { machines: pasted.machines, inserters: pasted.inserters, belts: [], chests: [] },
                }]);
                expect(asked('repeated-unit-conversion')).toEqual([]);
                expect(props.onApplyPaste).not.toHaveBeenCalled();
                expect(props.onUndoable).not.toHaveBeenCalled();
                cleanup();
            }
        });

        it('keeps Whole build and disables a split when Setpoint is cleared during or after Check', { timeout: 20_000 }, async () => {
            const cases = ['checked', 'pending'] as const;
            for (const check of cases) {
                resetBuildEntry();
                resetPastePreview();
                await answerWithRealWorker();
                const worker = validate.getMockImplementation()!;
                answerWithSplits([2]);
                const checked = validate.getMockImplementation()!;
                let release: (() => void) | undefined;
                validate.mockImplementation(async query => {
                    if (query.kind === 'pasted-blueprint') return noSuggestion(query);
                    if (query.kind !== 'repeated-unit-conversion') return worker(query);
                    const answer = await checked(query);
                    if (check === 'pending' && query.config.setpoint.item.name === 'stone') {
                        await new Promise<void>(resolve => { release = resolve; });
                    }
                    return answer;
                });
                const { dialog, setpoint, user } = await openRepeat();
                await pickItem(user, setpoint.getByRole('button', { name: 'Setpoint item' }), 'stone', /^stone$/i);
                const rate = setpoint.getByRole('textbox', { name: 'Items per Second' });
                fireEvent.change(rate, { target: { value: '4' } });
                fireEvent.blur(rate);
                const box = setpoint.getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
                expect(box.checked).toBe(true);
                if (check === 'pending') {
                    await vi.waitFor(() => expect(release).toBeDefined());
                } else {
                    const split = await within(dialog).findByRole<HTMLInputElement>('radio', { name: split_name });
                    await vi.waitFor(() => expect(split.disabled).toBe(false));
                }
                expect(asked('repeated-unit-conversion')).toContainEqual(expect.objectContaining({
                    config: expect.objectContaining({ setpoint: { item: fixtureItem("stone"), items_per_second: 4, copies: 3 } }),
                }));
                await user.click(box);
                await vi.waitFor(() => {
                    expect(lastBlueprintQuery().inputs.setpoint?.item).toEqual(open_setpoint.item);
                    expect(apply().disabled).toBe(false);
                });
                if (release) await act(async () => { release!(); });
                await vi.waitFor(() => disabledSplit(dialog));
                expect(inSettings(dialog).getByRole<HTMLInputElement>('radio', { name: 'Whole build: 4 machines' }).checked).toBe(true);
                expect(within(dialog).getByText('Select the Setpoint box to check these splits.')).toBeDefined();
                expect(asked('repeated-unit-conversion')).not.toContainEqual(expect.objectContaining({
                    config: expect.objectContaining({ setpoint: expect.objectContaining({ item: open_setpoint.item }) }),
                }));
                await user.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
                expect(next.machines.map(machine => machine.recipe?.name)).toEqual(['copper-cable', 'electronic-circuit', 'copper-cable', 'electronic-circuit']);
                expect(next.setpoint).toMatchObject(open_setpoint);
                cleanup();
            }
        });

        it('checks a rate at 0.5 copies against the whole build it is committed to, so no split is chosen against it', { timeout: 20_000 }, async () => {
            await answerWithRealWorker();
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(query => {
                if (query.kind === 'pasted-blueprint') return noSuggestion(query);
                if (query.kind !== 'repeated-unit-conversion') return worker(query);
                const proved = planRepeatedUnitConversion(query.config, { split: 2 });
                if (proved.kind !== 'available') return worker(query);
                const checked = { kind: 'available', plan: proved, validation: {} };
                return { ...checked, splits: [{ ...checked, split: 2 }] };
            });
            props.item_names = [...(props.item_names ?? []), 'electronic-circuit'];
            const { user, dialog, setpoint } = await openRepeat({ item: fixtureItem('electronic-circuit'), items_per_second: 1, copies: 1 }, repeatedPair(true));
            await pickItem(user, setpoint.getByRole('button', { name: 'Setpoint item' }), 'electronic', /^electronic.circuit$/i);
            const split = () => within(dialog).queryByRole<HTMLInputElement>('radio', { name: /^1 group × / });
            const whole = () => within(dialog).getByRole<HTMLInputElement>('radio', { name: /^Whole build/ });
            await vi.waitFor(() => expect(split()?.disabled).toBe(false));
            const rate = () => setpoint.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
            await typeInto(user, setpoint.getByRole('spinbutton', { name: /^Copies/ }), '0.5');
            await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toMatchObject({ copies: 0.5 }));
            // past the exact precision at 0.5 copies, within it at 1
            await typeInto(user, rate(), '6000000000000000/6000000000000001');
            await within(dialog).findByText('The selection contains invalid or unsupported configuration fields.');
            expect(asked('repeated-unit-conversion').at(-1)).toMatchObject({ config: { setpoint: {
                copies: 0.5, items_per_second: { numerator: 6000000000000000, denominator: 6000000000000001 },
            } } });
            // the rate is the whole build's, at 0.5 copies: Import stays off and says why, and Check proves no split from it
            expect(apply().disabled).toBe(true);
            expect(importLine()).toBe('This rate exceeds the supported precision. Change the rate or Copies.');
            expect(whole().checked).toBe(true);
            expect(split()?.disabled ?? true).toBe(true);
            // a rate exact at 0.5: the split is proved again, and once chosen it imports its own Copies
            await typeInto(user, rate(), '1/2');
            await vi.waitFor(() => expect(split()?.disabled).toBe(false));
            await user.click(split()!);
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            expect(split()!.checked).toBe(true);
            await user.click(apply());
            const [next] = vi.mocked(props.onApplyPaste).mock.calls[0];
            expect(next.setpoint).toMatchObject({ items_per_second: { numerator: 1, denominator: 2 }, copies: 1 });
        });

        it('keeps a split disabled after a failed Check and removes it when a category is retained', async () => {
            await answerWithRealWorker();
            const worker = validate.getMockImplementation()!;
            const message = 'The unit cannot hold that rate.';
            validate.mockImplementation(query => {
                if (query.kind === 'pasted-blueprint') return noSuggestion(query);
                if (query.kind === 'repeated-unit-conversion') return {
                    kind: 'unavailable', stage: 'check', repeatedGroups: 2, reason: { code: 'candidate-check-failed', message },
                };
                return worker(query);
            });
            const { user, dialog, setpoint } = await openRepeat();
            await pickItem(user, setpoint.getByRole('button', { name: 'Setpoint item' }), 'stone', /^stone$/i);
            expect(await within(dialog).findByText(message)).toBeDefined();
            disabledSplit(dialog);
            await user.click(inSettings(dialog).getByRole('checkbox', { name: /^Machines \(/ }));
            expect(within(dialog).queryByRole('radio', { name: split_name })).toBeNull();
        });

        it('applies the output lines of the chosen split or whole build', { timeout: 20_000 }, async () => {
            const cases = ['split', 'whole'] as const;
            for (const choice of cases) {
                resetBuildEntry();
                resetPastePreview();
                await answerWithRealWorker();
                const worker = validate.getMockImplementation()!;
                const graphOf = (copies: number, outlets: { inserter: number; copy: number; belt: number; entity: number }[]) => ({
                    copies, side_loads: [], splitters: [], fallbacks: [],
                    lines: outlets.map((_, index) => ({ id: `${index + 1}/1`, length: 256, end: 'shut' as const })),
                    drops: outlets.map(({ inserter, copy, entity }, index) => ({ inserter, copy, entity, line: `${index + 1}/1`, spot: 128 })),
                    terminal_lanes: outlets.map(({ belt }, index) => ({ line: `${index + 1}/1`, belt, lane: 1, physical: 1 as const })),
                });
                const original = graphOf(1, [{ inserter: 2, copy: 1, belt: 1, entity: 4 }, { inserter: 4, copy: 1, belt: 2, entity: 9 }]);
                const reduced = graphOf(2, [{ inserter: 2, copy: 1, belt: 1, entity: 4 }, { inserter: 2, copy: 2, belt: 1, entity: 9 }]);
                validate.mockImplementation(query => {
                    if (query.kind === 'pasted-blueprint') return {
                        ...noSuggestion(query), output_lines: original, output_lines_item: fixtureItem('electronic-circuit'),
                    };
                    if (query.kind !== 'repeated-unit-conversion') return worker(query);
                    const plan = planRepeatedUnitConversion(query.config, { split: 2 });
                    if (plan.kind !== 'available') throw new Error(plan.reason.message);
                    const checked = { kind: 'available', plan, validation: {} };
                    return { ...checked, splits: [{ ...checked, split: 2 }] };
                });
                props.item_names = [...(props.item_names ?? []), 'electronic-circuit'];
                const { user, dialog, setpoint } = await openRepeat({ item: fixtureItem("electronic-circuit"), items_per_second: 1, copies: 1 }, repeatedPair(true));
                const radio = await inSettings(dialog).findByRole<HTMLInputElement>('radio', { name: '1 group × 2 copies: 2 machines' });
                expect(radio.disabled).toBe(true);
                expect(asked('repeated-unit-structure')).toContainEqual(expect.objectContaining({
                    source: expect.objectContaining({ output_lines: original }),
                }));
                await pickItem(user, setpoint.getByRole('button', { name: 'Setpoint item' }), 'electronic', /^electronic.circuit$/i);
                await vi.waitFor(() => expect(radio.disabled).toBe(false));
                if (choice === 'split') await user.click(radio);
                await user.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
                expect(next.output_lines).toEqual(choice === 'split' ? reduced : original);
                expect(next.belts.map(belt => belt.type)).toEqual(choice === 'split' ? ['transport-belt'] : ['transport-belt', 'transport-belt']);
                expect(next.setpoint).toMatchObject({ item: { name: "electronic-circuit", quality: "normal" }, copies: choice === 'split' ? 2 : 1 });
                expect(next.machines).toHaveLength(choice === 'split' ? 2 : 4);
                cleanup();
            }
        });
    });

    it('counts a drill with an open ore question even if its target has no row', async () => {
        const text = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [
            { entity_number: 1, name: 'electric-mining-drill', position: { x: 1.5, y: 4.5 }, direction: 0 },
            { entity_number: 2, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } },
            { entity_number: 3, name: 'electric-mining-drill', position: { x: 10.5, y: 4.5 }, direction: 0 },
        ] } } as never);
        const { user } = Render();
        await pasteText(text);
        const dialog = await dialogOpen();
        const drills = within(dialog.querySelector<HTMLElement>('[data-paste-category="drills"]')!);
        expect(drills.queryByText('2 of the 2 read are not imported: 1 wait for an answer, 1 left out: it drops into nothing the site reads.')).not.toBeNull();
        await user.click(inEditor(dialog).getByRole('button', { name: /iron.ore/i }));
        // the answered drill stays in the editor, marked answered
        await vi.waitFor(() => expect(inEditor(dialog) && dialog.querySelector('[data-question^="drill-ore:"][data-answered]')).not.toBeNull());
        expect(drills.queryByText('2 of the 2 read are not imported: 1 left out: what it drops into is left out, 1 left out: it drops into nothing the site reads.')).not.toBeNull();
    });

    it("opens a lane's item picker inside the paste dialog by keyboard, and Escape gives the focus back to the lane's field there", async () => {
        const at = (entity_number: number, name: string, x: number, y: number, more = {}) => ({ entity_number, name, position: { x, y }, ...more });
        const text = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [
            ...Array.from({ length: 10 }, (_, i) => at(i + 1, 'turbo-transport-belt', 0.5, i + 0.5, { direction: 8 })),
            at(20, 'stack-inserter', 1.5, 2.5, { direction: 12 }), at(21, 'biochamber', 3.5, 2.5, { recipe: 'jellynut-processing' }),
        ] } } as never);
        const { user } = Render();
        await pasteText(text);
        const dialog = await dialogOpen();
        // the lane's field in the editor below the drawing opens the item picker
        const question = await vi.waitFor(() => dialog.querySelector<HTMLElement>('[data-question^="lane-item:"]')!);
        const another = question.querySelector<HTMLElement>('[aria-haspopup="dialog"]')!;
        act(() => another.focus());
        await user.keyboard('{Enter}');
        const picker = await screen.findByRole('dialog', { name: /^Choose an item/ });
        await vi.waitFor(() => expect(picker.contains(document.activeElement)).toBe(true));
        await user.keyboard('{Escape}');
        await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: /^Choose an item/ })).toBeNull());
        expect(screen.getByRole('dialog', { name: 'Confirm Import from Factorio' })).toBe(dialog);
        await vi.waitFor(() => expect(document.activeElement).toBe(another));
        expect(dialog.contains(document.activeElement)).toBe(true);
    });

    it('shows and applies the lowered molten iron setpoint read by the WASM worker', async () => {
        const send = await answerWithRealWorker();
        seedProfiles('ore-melting', [{ id: 'ore-melting', name: molten.research.profile, template: null, bonuses: molten.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: molten.blueprint } as never));
        const dialog = await dialogOpen();
        const rate = within(dialog).queryByRole<HTMLInputElement>('textbox', { name: 'Fluid per Second' });
        expect(rate?.value).toBe('93.75');
        expect(inSettings(dialog).getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toBe('Molten iron');
        expect(dialog.textContent).toContain('The clock assumes fluid can always leave the machine.');
        expect(apply().disabled).toBe(false);
        await typeInto(user, rate!, '75');
        await user.click(apply());
        const accepted = vi.mocked(props.onApplyPaste).mock.calls[0]?.[0];
        expect(accepted?.setpoint).toMatchObject({ item: { name: "molten-iron", quality: "normal" }, items_per_second: 75 });
        const config = formDataToConfig(accepted!);
        expect(config.output_lines).toBeUndefined();
        expect(await send({ type: 'query', requestId: 102, query: { kind: 'paste-refusals', config } })).toMatchObject({
            type: 'answer', answer: [],
        });
        expect(await send({ type: 'validate', requestId: 100, config })).toMatchObject({ type: 'validated' });
        expect(await send({ type: 'plan', runId: 101, config, streamLogs: false })).toMatchObject({
            type: 'primary-completed',
            primary: { alternatives: [expect.objectContaining({
                assessment: expect.objectContaining({ holds: true, product_kind: 'fluid', items_per_second: 75 }),
                ranking: expect.objectContaining({ meets_target_rate: true, rate_off_target: 0 }),
            })] },
        });
    });

    const pooled_fixtures = [
        ['iron', ironFluidChain],
        ['copper', copperFluidChain],
    ] as const;
    const handFluidConfig = (metal: 'iron' | 'copper', copies = 1) =>
        parseConfigFromJson(JSON.stringify(withConfigFormat(fluidRateHandConfig(metal, copies))));

    const pooledCapacities = (metal: 'iron' | 'copper') => ({
        type: 'validated', validation: {
            fluid_topology: {
                machines: [
                    { boxes: [{ capacity: { volume: 2250, source: 'measured', version: '2.1.24', build: 87808 } }] },
                    { boxes: [{ capacity: { volume: 220, source: 'measured', version: '2.1.24', build: 87808 } }] },
                ],
                segments: [{ capacity: { volume: metal === 'iron' ? 100 : 25300 } }],
            },
            fluid_balance: { verdict: 'Steady' },
        },
    });

    it.each(pooled_fixtures)('checks the pasted pooled %s fluid setpoint with the WASM worker', async (metal, fixture) => {
        const send = await answerWithRealWorker();
        seedProfiles('ore-melting', [{ id: 'ore-melting', name: molten.research.profile, template: null, bonuses: molten.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser(fixture as never));
        const dialog = await dialogOpen();
        const item = inSettings(dialog).getByRole<HTMLInputElement>('button', { name: 'Setpoint item' });
        await pickItem(user, item, `molten ${metal}`, new RegExp(`^Molten ${metal}$`, 'i'));
        const rate = await within(dialog).findByRole<HTMLInputElement>('textbox', { name: 'Fluid per Second' });
        await typeInto(user, rate, '25');
        expect(dialog.textContent).toContain('The clock uses fluid made and used over each period.');
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const form = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        const config = formDataToConfig(form);
        expect(await send({ type: 'validate', requestId: 103, config })).toMatchObject(pooledCapacities(metal));
    });

    it.each(pooled_fixtures)('refuses stale %s topology in Check and Generate', async metal => {
        const send = await answerWithRealWorker();
        const original = handFluidConfig(metal);
        const machines = original.machines.map(machine => machine.id === 2
            ? { ...machine, position: { x: 25, y: 25 } } : machine);
        const config = { ...original, machines };
        const message = 'Paste the build again: its fluid connections no longer match the machines.';
        expect(await send({ type: 'validate', requestId: 110, config })).toMatchObject({
            type: 'validation-failed', message,
            diagnostics: [{ kind: 'field', path: ['fluid_topology'], message }],
        });
        expect(await send({ type: 'plan', runId: 111, config, streamLogs: false })).toMatchObject({ type: 'error', message });
    });

    it('explains how to close an open fluid boundary in the WASM worker', async () => {
        const send = await answerWithRealWorker();
        const original = handFluidConfig('iron');
        const config = { ...original, fluid_topology: {
            ...original.fluid_topology!,
            boundaries: [{ entity_number: 20, kind: 'infinity-pipe' as const, segment: 'segment:20:1' }],
        } };
        const message = 'Close the open pipe end, or include the whole pipe system in the paste.';
        expect(await send({ type: 'validate', requestId: 112, config })).toMatchObject({
            type: 'validation-failed', message,
            diagnostics: [{ kind: 'field', path: ['fluid_topology'], message }],
        });
    });

    it.each([
        ['copper', copperFluidChain, 25300, false],
        ['iron selection cut', ironFluidChain, 100, true],
    ] as const)('writes the %s fluid topology to the exported build and keeps it on reload', async (name, fixture, capacity, cut) => {
        await answerWithRealWorker();
        const { user, rerender, container } = Render();
        await pasteText(encodeBlueprintFileBrowser(fixture as never));
        const dialog = await dialogOpen();
        if (cut) {
            await user.click(await inScope(dialog).findByRole('radio', { name: /^Section 1: 1 machine/ }));
            await within(dialog).findByText('Section 1 picked: 1 machine');
        }
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const accepted = vi.mocked(props.onApplyPaste).mock.calls[0]?.[0];
        expect(accepted?.machines).toHaveLength(cut ? 1 : 2);
        const config = formDataToConfig(accepted!);
        expect(config).toMatchObject({ fluid_topology: {
            systems: [{ id: 'system:10:1', fluid: name === 'copper' ? 'molten-copper' : 'molten-iron' }],
            segments: [{ id: 'segment:20:1', boxes: cut ? ['10:1'] : ['10:1', '30:1'], capacity: { volume: capacity } }],
            ...(cut && { diagnostics: expect.arrayContaining([
                { reason: 'selection-cut', entity_number: 20, other_entity_number: 30, port: '20:1:1:1', box: '20:1' },
            ]) }),
        } });
        const blobs: Blob[] = [];
        const createURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(file => {
            if (!(file instanceof Blob)) throw new TypeError('Expected a build file blob');
            blobs.push(file);
            return 'blob:fluid-build';
        });
        const revokeURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        try {
            const save = async () => {
                await user.click(await screen.findByRole('button', { name: 'More options' }));
                await user.click(screen.getByRole('menuitem', { name: 'Save configuration file' }));
                return blobs.at(-1)!.text();
            };
            rerender({ config });
            const json = await save();
            const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
            fireEvent.change(input, { target: { files: [new File([json], 'build.json')] } });
            await vi.waitFor(() => expect(props.onImport).toHaveBeenCalledTimes(1));
            const [loaded] = vi.mocked(props.onImport).mock.calls[0];
            expect(loaded.fluid_topology).toEqual(config.fluid_topology);
            const reopened = configToFormData(loaded);
            for (const { machine_id, direction, mirror } of config.fluid_topology!.machines) {
                expect(reopened.machines.find(machine => machine.id === machine_id)).toMatchObject({ direction, mirror });
            }
            rerender({ current_form: reopened, config: formDataToConfig(reopened) });
            expect(JSON.parse(await save()).fluid_topology).toEqual(config.fluid_topology);
            expect(blobs).toHaveLength(2);
        } finally {
            createURL.mockRestore();
            revokeURL.mockRestore();
        }
    });

    it('switches a lava paste from stone to molten iron and keeps the chosen lower rate', async () => {
        const send = await answerWithRealWorker();
        seedProfiles('lava-melting', [{ id: 'lava-melting', name: lava.research.profile, template: null, bonuses: lava.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: lava.blueprint } as never));
        const dialog = await dialogOpen();
        const item = inSettings(dialog).getByRole<HTMLInputElement>('button', { name: 'Setpoint item' });
        expect(item.value).toBe('Stone');
        expect(inSettings(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' }).value).toBe('3.75');
        await pickItem(user, item, 'molten iron', /^Molten iron$/);
        const fluidRate = () => within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Fluid per Second' });
        await vi.waitFor(() => expect(fluidRate().value).toBe('93.75'));
        expect(dialog.textContent).toContain('The clock assumes fluid can always leave the machine.');
        await typeInto(user, fluidRate(), '75');
        await typeInto(user, inSettings(dialog).getByRole('spinbutton', { name: 'Copies' }), '2');
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toEqual({ item: { name: "molten-iron", quality: "normal" }, copies: 2 }));
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        expect(item.value).toBe('Molten iron');
        expect(fluidRate().value).toBe('75');
        await user.click(apply());
        const config = formDataToConfig(vi.mocked(props.onApplyPaste).mock.calls[0]![0]);
        const reopened = parseConfigFromJson(JSON.stringify(config));
        expect(reopened.setpoint).toMatchObject({ item: fixtureItem("molten-iron"), items_per_second: 75, copies: 2 });
        expect(await send({ type: 'validate', requestId: 100, config: reopened })).toMatchObject({ type: 'validated' });
        const result = await send({ type: 'plan', runId: 101, config: reopened, streamLogs: false });
        expect(result.type).toBe('primary-completed');
        if (result.type !== 'primary-completed') return;
        const clock = result.primary?.alternatives[0];
        expect(clock?.assessment).toMatchObject({ holds: true, product_kind: 'fluid', items_per_second: 75 });
        expect(clock?.ranking).toMatchObject({ meets_target_rate: true, holds_expected_output: true, rate_off_target: 0 });
    });

    it("gives the paste dialog's setpoint rate the unit of the product picked, a fluid's even when no pasted machine makes it", async () => {
        await answerWithRealWorker();
        seedProfiles('lava-melting', [{ id: 'lava-melting', name: lava.research.profile, template: null, bonuses: lava.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: lava.blueprint } as never));
        const dialog = await dialogOpen();
        const row = () => within(inSettings(dialog).getByRole('group', { name: 'Setpoint' }));
        await pickItem(user, row().getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }), 'molten copper', /^Molten copper$/);
        await vi.waitFor(() => expect(row().getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toBe('Molten copper'));
        expect(row().getByRole('textbox', { name: 'Fluid per Second' })).toBeDefined();
    });

    it("takes 2.5 and 16/7 in the paste dialog's setpoint rate, and imports the fraction exactly", async () => {
        await answerWithRealWorker();
        seedProfiles('lava-melting', [{ id: 'lava-melting', name: lava.research.profile, template: null, bonuses: lava.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: lava.blueprint } as never));
        const dialog = await dialogOpen();
        const rate = () => within(inSettings(dialog).getByRole('group', { name: 'Setpoint' })).getByRole<HTMLInputElement>('textbox', { name: /^Items per second$/i });
        const refused = () => within(dialog).queryByText(/^Enter a whole number, decimal or fraction\.$|must be/);
        await typeInto(user, rate(), '2.5');
        expect(rate().value).toBe('2.5');
        expect(refused()).toBeNull();
        await typeInto(user, rate(), '16/');
        await vi.waitFor(() => expect(apply().disabled).toBe(true));
        expect(within(dialog).getAllByText("Correct the setpoint's rate.").length).toBeGreaterThan(0);
        await typeInto(user, rate(), '16/7');
        expect(rate().value).toBe('16/7');
        expect(refused()).toBeNull();
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const config = formDataToConfig(vi.mocked(props.onApplyPaste).mock.calls[0]![0]);
        expect(config.setpoint.items_per_second).toEqual({ numerator: 16, denominator: 7 });
        expect(parseConfigFromJson(JSON.stringify(config)).setpoint.items_per_second).toEqual({ numerator: 16, denominator: 7 });
    });

    it("keeps Import off for a paste rate past the exact precision, until the rate or Copies is corrected", async () => {
        await answerWithRealWorker();
        seedProfiles('lava-melting', [{ id: 'lava-melting', name: lava.research.profile, template: null, bonuses: lava.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: lava.blueprint } as never));
        const dialog = await dialogOpen();
        const row = () => within(inSettings(dialog).getByRole('group', { name: 'Setpoint' }));
        const rate = () => row().getByRole<HTMLInputElement>('textbox', { name: /^Items per second$/i });
        const copies = () => row().getByRole<HTMLInputElement>('spinbutton', { name: /^Copies/ });
        const precision = 'This rate exceeds the supported precision. Change the rate or Copies.';
        await typeInto(user, copies(), '1');
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        // both operands read, but a tick's share of the rate needs a denominator past the exact limit
        await typeInto(user, rate(), '1/9007199254740991');
        await vi.waitFor(() => expect(apply().disabled).toBe(true));
        // the field reads the rate; Import says it is past the precision of the build it makes
        expect(importLine()).toBe(precision);
        expect(row().queryByText(precision)).toBeNull();
        await typeInto(user, rate(), '16/7');
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        expect(within(dialog).queryByText(precision)).toBeNull();
        // a rate exact for one copy and not for two: Copies corrects it
        await typeInto(user, rate(), '1/150000000000000');
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await typeInto(user, copies(), '2');
        await vi.waitFor(() => expect(apply().disabled).toBe(true));
        expect(importLine()).toBe(precision);
        await typeInto(user, copies(), '1');
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        expect(within(dialog).queryByText(precision)).toBeNull();
        await user.click(apply());
        const config = formDataToConfig(vi.mocked(props.onApplyPaste).mock.calls[0]![0]);
        expect(config.setpoint).toMatchObject({ items_per_second: { numerator: 1, denominator: 150000000000000 }, copies: 1 });
    });

    it("imports a fraction refused at two copies once Copies is corrected to one, never the rate held before", async () => {
        await answerWithRealWorker();
        seedProfiles('lava-melting', [{ id: 'lava-melting', name: lava.research.profile, template: null, bonuses: lava.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: lava.blueprint } as never));
        const dialog = await dialogOpen();
        const row = () => within(inSettings(dialog).getByRole('group', { name: 'Setpoint' }));
        const rate = () => row().getByRole<HTMLInputElement>('textbox', { name: /^Items per second$/i });
        const copies = () => row().getByRole<HTMLInputElement>('spinbutton', { name: /^Copies/ });
        const precision = 'This rate exceeds the supported precision. Change the rate or Copies.';
        await typeInto(user, copies(), '2');
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toMatchObject({ copies: 2 }));
        // past the precision at two copies: Import stays off and says why
        await typeInto(user, rate(), '1/150000000000000');
        await vi.waitFor(() => expect(apply().disabled).toBe(true));
        expect(importLine()).toBe(precision);
        await typeInto(user, copies(), '1');
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        expect(rate().value).toBe('1/150000000000000');
        await user.click(apply());
        const config = formDataToConfig(vi.mocked(props.onApplyPaste).mock.calls[0]![0]);
        expect(config.setpoint).toMatchObject({ items_per_second: { numerator: 1, denominator: 150000000000000 }, copies: 1 });
    });

    it("takes partial copies such as 0.5 and 2.25 in the paste dialog, explains a bad count and keeps it, and imports the count", async () => {
        await answerWithRealWorker();
        seedProfiles('lava-melting', [{ id: 'lava-melting', name: lava.research.profile, template: null, bonuses: lava.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: lava.blueprint } as never));
        const dialog = await dialogOpen();
        const row = () => within(inSettings(dialog).getByRole('group', { name: 'Setpoint' }));
        const copies = () => row().getByRole<HTMLInputElement>('spinbutton', { name: /^Copies/ });
        await typeInto(user, copies(), '0.5');
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toMatchObject({ copies: 0.5 }));
        expect(row().queryByText(/^Use a whole number or a short decimal|^Set Copies/)).toBeNull();
        await typeInto(user, copies(), '0.1234');
        expect(row().getByText('Use a whole number or a short decimal for Copies, such as 0.5 or 2.25.')).toBeDefined();
        expect(copies().value).toBe('0.1234');
        // the bad count is not imported in silence: Import stays off and says why
        expect(apply().disabled).toBe(true);
        expect(within(dialog).getAllByText("Correct the setpoint's copies.").length).toBeGreaterThan(0);
        await typeInto(user, copies(), '2.25');
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toMatchObject({ copies: 2.25 }));
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const config = formDataToConfig(vi.mocked(props.onApplyPaste).mock.calls[0]![0]);
        expect(config.setpoint.copies).toBe(2.25);
        expect(parseConfigFromJson(JSON.stringify(config)).setpoint.copies).toBe(2.25);
    });

    function requesterBlueprint(quality?: string) {
        return encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [
            { entity_number: 1, name: 'requester-chest', position: { x: 0.5, y: -0.5 },
                request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: 'iron-plate', count: 1, quality }] }] } },
            { entity_number: 2, name: 'bulk-inserter', position: { x: 0.5, y: 0.5 } },
            { entity_number: 3, name: 'assembling-machine-2', position: { x: 0.5, y: 2.5 }, recipe: 'iron-gear-wheel' },
        ] } } as never);
    }

    it('applies actual worker requester rows and credits them in Check', async () => {
        await answerWithRealWorker();
        const { user } = Render();
        await pasteText(requesterBlueprint());
        const dialog = await dialogOpen();
        expect(within(dialog).getByText(/Requester chest 1 is treated as having its requested items available/)).toBeDefined();
        await user.click(apply());
        const accepted = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        const config = formDataToConfig(accepted);
        expect(config.chests).toContainEqual(expect.objectContaining({
            type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 100 }],
        }));
        expect(config.inserters).toContainEqual(expect.objectContaining({
            source: { type: 'chest', id: config.chests![0].id }, sink: { type: 'machine', id: config.machines[0].id },
        }));
        const check = async (value: typeof config) => validate.getMockImplementation()!({ kind: 'inserter-coverage', config: value });
        const missing = expect.objectContaining({ kind: 'missing_input_inserter', item_name: fixtureItem('iron-plate'), machine_id: config.machines[0].id });
        expect(await check(config)).toMatchObject({ refusal: null, issues: expect.not.arrayContaining([missing]) });
        expect(await check({ ...config, inserters: [] })).toMatchObject({ refusal: null, issues: expect.arrayContaining([missing]) });
    });

    it('names an unsupported requester in the real worker Apply gate', async () => {
        await answerWithRealWorker();
        Render();
        await pasteText(requesterBlueprint('rare'));
        const dialog = await dialogOpen();
        expect(within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' }).textContent)
            .toContain('Requester chest 1 cannot supply this build because it requests rare iron plate');
        expect(apply().disabled).toBe(true);
        tryApply();
        expect(props.onApplyPaste).not.toHaveBeenCalled();
    });

    it('restores the original paste, with the chests the unit leaves out, when Whole build is chosen again', async () => {
        answerWithSplits([2]);
        const { user } = Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        const whole = await inSettings(dialog).findByRole('radio', { name: 'Whole build: 2 machines' });
        await user.click(inSettings(dialog).getByRole('radio', { name: '1 group × 2 copies: 1 machines' }));
        await user.click(whole);
        expect(dialog.textContent).toContain('Copies 1 → 1. Machines 2 → 2. Inserters 10 → 10. Belts 3 → 3. Chests 4 → 4.');
        await user.click(apply());
        const original = blueprintAnswer(lastBlueprintQuery());
        if (original.kind !== 'build') throw new Error('no build');
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.machines).toHaveLength(2);
        expect(next.inserters).toHaveLength(10);
        expect(next.chests.map(chest => chest.id)).toEqual(original.chests.map(chest => chest.id));
        expect(next.chests).toHaveLength(4);
        expect(next.setpoint.copies).toBe(1);
    });

    it('replaces an existing chest with the empty candidate and shows the same committed counts throughout', async () => {
        await answerWithRealWorker();
        props.current_form.chests = [{ id: 75, _uuid: 'previous', type: 'buffer-chest', item_filter: fixtureItem("iron-plate"), storage_size: 16 }];
        const { user } = Render();
        // the whole paste has chests and the unit none: a paste with no chest at all keeps the build's own
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        await user.click(await inSettings(dialog).findByRole('radio', { name: '1 group × 2 copies: 1 machines' }));
        expect(dialog.textContent).toContain('Chests 4 → 0.');
        expect(dialog.querySelectorAll('[data-unit-frame][data-kept="true"]')).toHaveLength(1);
        expect(dialog.querySelectorAll('[data-unit-frame][data-kept="false"]')).toHaveLength(1);
        expect.soft(dialog.querySelector('#paste-machines-counts')?.textContent).toContain('1 after import.');
        expect.soft(dialog.querySelector('#paste-inserters-counts')?.textContent).toContain('3 after import.');
        expect.soft(dialog.querySelector('#paste-chests-counts')?.textContent).toContain('0 after import.');
        expect.soft(inSettings(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'Copies' }).value).toBe('2');
        expect.soft(inSettings(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(true);
        await user.click(apply());
        const accepted = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(accepted.machines).toHaveLength(1);
        expect(accepted.inserters).toHaveLength(3);
        expect(accepted.chests).toEqual([]);
        expect(accepted.setpoint.copy_offset).toEqual({ x: 9, y: 0 });
    });

    it('remaps all ten retained inserters and their saved research from sparse source IDs', async () => {
        await answerWithRealWorker();
        const worker = validate.getMockImplementation()!;
        validate.mockImplementation(async (query: EngineQuery) => {
            const answer = await worker(query);
            if (query.kind !== 'pasted-blueprint' || answer.kind !== 'build') return answer;
            const sparse = <T extends { id: number }>(row: T): T => ({ ...row, id: row.id + 1000 });
            return { ...answer, inserters: answer.inserters.map(sparse),
                entities: answer.entities.map((entity: (typeof answer.entities)[number]) => entity.row?.list === 'inserters' ? { ...entity, row: sparse(entity.row) } : entity),
                layout: { ...answer.layout, inserter_lines: answer.layout.inserter_lines.map(sparse) },
                research: { ...answer.research, base: { ...answer.research.base, inserters: answer.research.base.inserters.map(sparse) } } };
        });
        Render();
        await pasteText(circuitCopies(2, true));
        const dialog = await dialogOpen();
        fireEvent.click(await within(dialog).findByLabelText('1 group × 2 copies: 2 machines', { selector: 'input[type="radio"]' }));
        fireEvent.click(apply());
        const accepted = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(accepted.inserters).toHaveLength(10);
        expect(accepted.research!.base.inserters.map(row => row.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        const finite = templateOf('all-finite-research')!;
        const later = applyResearch(formDataToConfig(accepted), accepted.research!.base,
            { profile: finite.name, template: 'all-finite-research', bonuses: finite.bonuses }, data);
        expect(later.block.base.inserters).toHaveLength(10);
        expect(later.build.inserters.every(row => row.stack_size !== undefined)).toBe(true);
    });

    it('shows the split target as required, then restores original Copies when only its rate is edited', async () => {
        await answerWithRealWorker();
        props.current_form.setpoint = { item: fixtureItem("utility-science-pack"), items_per_second: 0.1, copies: 1 };
        props.target = props.current_form.setpoint;
        const { user } = Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        expect(inSettings(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(false);
        await user.click(await inSettings(dialog).findByRole('radio', { name: '1 group × 2 copies: 1 machines' }));
        const target_box = inSettings(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
        expect([target_box.checked, target_box.disabled]).toEqual([true, true]);
        expect(inSettings(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'Copies' }).value).toBe('2');
        expect.soft(dialog.querySelector('#paste-target-caption')?.textContent).toContain('0.1/s');
        expect.soft(dialog.querySelector('#paste-target-caption')?.textContent).not.toContain('The target needs');
        const rate = inSettings(dialog).getByRole('textbox', { name: 'Items per Second' });
        fireEvent.change(rate, { target: { value: '0.12' } }); fireEvent.blur(rate);
        expect((await inSettings(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 2 machines' })).checked).toBe(true);
        expect(inSettings(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'Copies' }).value).toBe('1');
        await user.click(apply());
        const accepted = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(accepted.machines).toHaveLength(2);
        expect(accepted.setpoint).toMatchObject({ copies: 1, items_per_second: 0.12 });
    });

    it.each([
        ['profile', async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
            await user.click(within(dialog).getByRole('combobox', { name: 'Research profile' }));
            await user.click(await screen.findByRole('option', { name: /^All research/ }));
        }],
        ['copies', async (dialog: HTMLElement) => {
            const copies = inSettings(dialog).getByRole('spinbutton', { name: 'Copies' });
            fireEvent.change(copies, { target: { value: '3' } }); fireEvent.blur(copies);
        }],
    ] as const)('discards a selected split when the %s changes, gates the pending answer and plans from its new result', async (_name, change) => {
        answerWithSplits([2]);
        const { user } = Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        await user.click(await inSettings(dialog).findByRole('radio', { name: '1 group × 2 copies: 1 machines' }));
        const worker = validate.getMockImplementation()!;
        let release: (() => void) | undefined;
        validate.mockImplementation((query: EngineQuery) => query.kind === 'pasted-blueprint'
            ? new Promise(resolve => { release = () => resolve(blueprintAnswer(query)); }) : worker(query));
        await change(dialog, user);
        expect(apply().disabled).toBe(true);
        tryApply();
        expect(props.onApplyPaste).not.toHaveBeenCalled();
        validate.mockImplementation(worker);
        await act(async () => { release!(); });
        if (_name === 'copies') {
            // More than one stated copy asks how its belts are shared; that import gate remains in force.
            expect(within(dialog).queryByRole('radio', { name: '1 group × 2 copies: 1 machines' })).toBeNull();
            expect(apply().disabled).toBe(true);
            const sharing = [...inReview(dialog) && dialog.querySelectorAll('[data-review-key^="lane-sharing:"]')].map(entry => entry.getAttribute('data-review-key')!);
            expect(sharing.length).toBeGreaterThan(0);
            for (const key of sharing) fireEvent.click(within(editKey(dialog, key)).getByRole('radio', { name: 'Yes, one belt for all copies' }));
        }
        if (_name === 'profile') {
            // Four-item stacks allow the importer to walk the shared outlet of the two groups.
            expect(await within(dialog).findByText('Plan as: whole build only')).toBeDefined();
            expect(within(dialog).queryByRole('radio', { name: '1 group × 2 copies: 1 machines' })).toBeNull();
        } else {
            const whole = await inSettings(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 2 machines' });
            expect(whole.checked).toBe(true);
            await user.click(inSettings(dialog).getByRole('radio', { name: '1 group × 6 copies: 1 machines' }));
            expect(dialog.textContent).toContain('Copies 3 → 6. Machines 2 → 1. Inserters 10 → 3.');
        }
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.machines).toHaveLength(_name === 'copies' ? 1 : 2);
        expect(next.inserters).toHaveLength(_name === 'copies' ? 3 : 10);
        expect(next.chests).toHaveLength(_name === 'copies' ? 0 : 4);
        expect(next.setpoint.copies).toBe(_name === 'copies' ? 6 : lastBlueprintQuery().inputs.setpoint?.copies);
        if (_name === 'profile') {
            expect(next.output_lines).toMatchObject({ copies: 1, drops: [{ inserter: 5 }, { inserter: 8 }], fallbacks: [] });
        }
    });

    it('resets a split after an answered lane is changed, even if the worker returns the same entity lists', async () => {
        answerWithSplits([2]);
        const worker = validate.getMockImplementation()!;
        let answer_key = '';
        validate.mockImplementation(async (query: EngineQuery) => {
            if (query.kind !== 'pasted-blueprint') return worker(query);
            const answer = blueprintAnswer({ ...query, inputs: { ...query.inputs, answers: {} } });
            if (answer.kind !== 'build') return answer;
            const first = answer.layout.lines[0].first;
            answer_key = `lane-item:${first}:1`;
            // the asked lane is not drop-fed: a drop-fed lane is never asked, and its answer would not be kept
            const lines = answer.layout.lines.map((line, index) => index === 0 ? { ...line, drop_fed_lanes: line.drop_fed_lanes?.filter(lane => lane !== 1) } : line);
            return { ...answer, layout: { ...answer.layout, lines }, questions: query.inputs.answers?.[answer_key] ? [] : [{ key: answer_key, kind: 'lane-item',
                subject: { label: 'Belt 1', entity_number: first, lane: 1 }, candidates: [fixtureItem('iron-plate'), fixtureItem('copper-ore')] }] };
        });
        const { user } = Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        fireEvent.click(await within(dialog).findByRole('button', { name: /^iron.plate$/i }));
        await user.click(await inSettings(dialog).findByRole('radio', { name: '1 group × 2 copies: 1 machines' }));
        // the plan's ask may start the session again: Review all opens the answered lane
        fireEvent.click(within(await vi.waitFor(() => editKey(dialog, answer_key))).getByRole('button', { name: /^copper.ore$/i }));
        expect(lastBlueprintQuery().inputs.answers?.[answer_key]).toEqual(fixtureItem("copper-ore"));
        const whole = await inSettings(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 2 machines' });
        expect(whole.checked).toBe(true);
        await user.click(apply());
        expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].machines).toHaveLength(2);
    });

    it('keeps the empty prompt for a blank text and asks nothing', async () => {
        Render();
        await pasteText('  \n ');
        expect((await pastePrompt()).textContent).toContain(PASTE_PROMPTS.empty.text);
        expect(validate).not.toHaveBeenCalled();
    });

    it('says that labs are not supported for a blueprint of an inserter into a lab, from the real import, and opens no dialog', async () => {
        const entities = [
            { entity_number: 1, name: 'infinity-chest', position: { x: 0.5, y: 0.5 } },
            // an inserter's direction is the side it picks up from: 0 north
            { entity_number: 2, name: 'inserter', position: { x: 0.5, y: 1.5 }, direction: 0 },
            { entity_number: 3, name: 'lab', position: { x: 0.5, y: 3.5 } },
        ];
        Render();
        await pasteText(encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', entities, version: 562949954076673 } } as never));
        // settled: the prompt or the confirm dialog is shown
        await screen.findByRole('dialog', { name: /^(Paste from Factorio|Confirm Import from Factorio)$/ });
        expect.soft(screen.queryByText('Labs are not supported yet. This build cannot be clocked.')).not.toBeNull();
        expect(screen.queryByRole('dialog', { name: 'Confirm Import from Factorio' })).toBeNull();
    });

    function qualityLaneText(mixed: boolean, second_product = false) {
        const at = (entity_number: number, name: string, x: number, y: number, fields = {}) => ({ entity_number, name, position: { x, y }, ...fields });
        const stock = (quality: string) => ({ infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality, count: 100, mode: 'at-least' }] } });
        const extra = mixed ? -1 : 1;
        const feed_x = mixed ? 1.5 : 0.5;
        const entities = [
            at(1, 'infinity-chest', 0.5, -1.5, stock('normal')),
            at(2, 'stack-inserter', 0.5, -0.5, { direction: 0, quality: 'legendary' }),
            ...[0, 1, 2, 3].map(x => at(3 + x, 'turbo-transport-belt', x + 0.5, 0.5, { direction: 4 })),
            at(7, 'infinity-chest', feed_x, 0.5 + extra * 2, stock('uncommon')),
            at(8, 'stack-inserter', feed_x, 0.5 + extra, { direction: mixed ? 0 : 8, quality: 'legendary' }),
            at(9, 'stack-inserter', 2.5, 1.5, { direction: 0, quality: 'legendary', use_filters: true,
                filters: [{ index: 1, name: 'iron-plate', quality: 'uncommon', comparator: '=' }],
                control_behavior: { circuit_set_filters: true } }),
            at(10, 'assembling-machine-3', 2.5, 3.5, { recipe: 'iron-gear-wheel', recipe_quality: 'uncommon' }),
            at(11, 'stack-inserter', 2.5, 5.5, { direction: 0, quality: 'legendary' }),
            at(12, 'steel-chest', 2.5, 6.5),
            at(13, 'steel-chest', -0.5, 0.5),
            ...(second_product ? [
                at(20, 'infinity-chest', 12.5, -1.5, stock('normal')),
                at(21, 'stack-inserter', 12.5, -0.5, { direction: 0, quality: 'legendary' }),
                at(22, 'assembling-machine-3', 12.5, 1.5, { recipe: 'iron-gear-wheel' }),
            ] : []),
        ];
        return encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', entities, version: 562949954076673 } } as never);
    }

    it('reports proven mixed quality on the same physical lane through a held-item re-ask', async () => {
        const send = await answerWithRealWorker();
        const text = qualityLaneText(true);
        const result = await send({ type: 'query', requestId: 55, query: {
            kind: 'pasted-blueprint', text, inputs: { research: researchChoiceOf(openProfileStore(null).find('no-research')!), answers: {} },
        } });
        expect(result).toMatchObject({ type: 'answer', answer: {
            layout: { drop_lanes: expect.arrayContaining([
                expect.objectContaining({ inserter: 2, piece: 3, line: 2 }),
                expect.objectContaining({ inserter: 8, piece: 4, line: 2 }),
            ]) },
            paste_causes: [expect.objectContaining({ code: 'mixed-quality-lane', entity_number: 3, lane: 2, items: [{ name: "iron-plate", quality: "normal" }, { name: "iron-plate", quality: "uncommon" }] })],
        } });
        const { rerender } = Render(data.names);
        await pasteText(text);
        const dialog = await dialogOpen();
        const reason = 'Belt 3, lane 2 carries Iron plate and Uncommon iron plate. Put each quality on a separate lane.';
        expect(within(within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' })).queryByText(reason)).not.toBeNull();
        const lane = dialog.querySelector<HTMLElement>('[data-question="lane-item:3:2"]')!;
        for (const name of ['Iron plate', 'Uncommon iron plate']) {
            const choice = within(lane).getByRole('button', { name });
            expect(choice.querySelector('img')?.getAttribute('src'), choice.outerHTML).toBe('/icons/iron-plate.png');
        }
        const setpoint = { item: fixtureItem("iron-gear-wheel", "uncommon"), copies: 2, items_per_second: 4 };
        rerender({ target: setpoint, current_form: { ...props.current_form, setpoint } });
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toMatchObject({ item: setpoint.item }));
        expect(within(within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' })).queryByText(reason)).not.toBeNull();
        expect(apply().disabled).toBe(true);
        tryApply();
        expect(props.onApplyPaste).not.toHaveBeenCalled();
    });

    it('keeps both lane keys and the chosen qualified setpoint when applying and reopening the paste', async () => {
        const send = await answerWithRealWorker();
        const setpoint = { item: fixtureItem("iron-gear-wheel", "uncommon"), copies: 1, items_per_second: 4 };
        props.target = setpoint;
        const { user } = Render(data.names);
        await pasteText(qualityLaneText(false));
        const dialog = await dialogOpen();
        const filter_row = inSettings(dialog).getByRole('group', { name: /inserter .* filters/i });
        expect(within(filter_row).queryByRole('button', { name: /uncommon iron plate/i })).not.toBeNull();
        expect(dialog.textContent).not.toMatch(/iron-(?:plate|gear-wheel)\/uncommon/);
        const filter = within(filter_row).getByRole('button', { name: /uncommon iron plate/i });
        fireEvent.contextMenu(filter);
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.inserterFilters).toEqual({ 9: [] }));
        fireEvent.click(within(filter_row).getByRole('button', { name: 'Add filter 1' }));
        const dialog_picker = within(await screen.findByRole('dialog', { name: 'Choose an inserter filter' }));
        fireEvent.change(dialog_picker.getByLabelText('Search items'), { target: { value: 'iron plate' } });
        fireEvent.click(dialog_picker.getByRole('button', { name: 'Iron plate' }));
        fireEvent.click(within(dialog_picker.getByRole('radiogroup', { name: 'Quality' })).getByRole('radio', { name: 'Uncommon' }));
        fireEvent.click(dialog_picker.getByRole('button', { name: 'Apply' }));
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs).toMatchObject({
            setpoint: { item: setpoint.item, copies: 1 }, inserterFilters: { 9: [fixtureItem('iron-plate', 'uncommon')] },
        }));
        const picker = inSettings(dialog).getByRole<HTMLInputElement>('button', { name: 'Setpoint item' });
        fireEvent.click(picker);
        const choices = screen.getByRole('dialog', { name: /^Choose an item/ });
        fireEvent.change(within(choices).getByRole('textbox', { name: 'Search items' }), { target: { value: 'iron gear' } });
        const gear_tile = within(choices).getByRole('button', { name: 'Iron gear wheel' });
        expect(gear_tile.querySelector('img')?.getAttribute('src'), gear_tile.outerHTML).toBe('/icons/iron-gear-wheel.png');
        fireEvent.click(gear_tile);
        fireEvent.click(within(within(choices).getByRole('radiogroup', { name: 'Quality' })).getByRole('radio', { name: 'Uncommon' }));
        fireEvent.click(within(choices).getByRole('button', { name: 'Apply' }));
        expect([picker.value, picker.closest('[title]')?.getAttribute('title')]).toEqual(['Iron gear wheel', 'Uncommon iron gear wheel']);
        const target = inSettings(dialog).getByRole('checkbox', { name: /setpoint/i });
        if (!(target as HTMLInputElement).checked) await user.click(target);
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const applied = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        const saved = JSON.parse(JSON.stringify(withConfigFormat(applied)));
        const reopened = await send({ type: 'query', requestId: 1, query: { kind: 'saved-config', config: saved } });
        expect(reopened).toMatchObject({ type: 'answer', answer: { problem: null, form: {
            setpoint: { item: setpoint.item },
            belts: [expect.objectContaining({ lanes: expect.arrayContaining([
                expect.objectContaining({ ingredient: fixtureItem('iron-plate') }),
                expect.objectContaining({ ingredient: fixtureItem('iron-plate', 'uncommon') }),
            ]) })],
            machines: [expect.objectContaining({ recipe: fixtureItem('iron-gear-wheel', 'uncommon') })],
        } } });
        const config = formDataToConfig(applied);
        const ordinary = { id: 99, recipe: fixtureItem('iron-gear-wheel'), crafting_speed: 1, productivity: 0 };
        const file = await send({ type: 'query', requestId: 2, query: { kind: 'config-file', config: withConfigFormat({
            ...config, machines: [...config.machines, ordinary],
        }) } });
        expect(file).toMatchObject({ type: 'answer', answer: {
            setpoint: { item: setpoint.item }, belts: config.belts,
            machines: [...config.machines, ordinary], inserters: config.inserters,
        } });
        if (file.type !== 'answer') return;
        const reopened_config = file.answer as EngineAnswers['config-file'];
        const gear = 'iron-gear-wheel';
        const output = FactorioDataService.findRecipe(gear)!;
        const outputs = reopened_config.machines.map(machine => {
            const quality = machine.recipe.quality;
            return setpointOutputOfRecipe(recipeWithItemQuality(output, quality));
        });
        expect(outputs).toEqual([
            expect.objectContaining({ item: setpoint.item }), expect.objectContaining({ item: itemRef(gear) }),
        ]);
        const change = vi.fn();
        cleanup();
        function ReopenedSetpoint() {
            const [item, setItem] = useState<ItemRef | null>(reopened_config.setpoint.item);
            return <SetpointForm item={item} counts="made" copies={1} items_per_second={2} machines_max={null}
                item_names={[gear]} made_items={[itemRef(gear), setpoint.item]}
                onItemChange={next => { change(next); setItem(next); }} onCopiesChange={vi.fn()} onItemsPerSecondChange={vi.fn()} onCountsChange={vi.fn()} />;
        }
        render(<GameNamesContext.Provider value={data.names!}><ReopenedSetpoint /></GameNamesContext.Provider>);
        const itemField = () => screen.getByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME });
        expect([itemField().value, itemField().closest('[title]')?.getAttribute('title')]).toEqual(['Iron gear wheel', 'Uncommon iron gear wheel']);
        for (const label of ['Iron gear wheel', 'Uncommon iron gear wheel']) {
            fireEvent.click(itemField());
            const picker = screen.getByRole('dialog');
            fireEvent.click(within(picker).getByRole('button', { name: label }));
            fireEvent.click(within(picker).getByRole('button', { name: 'Apply' }));
        }
        expect(change.mock.calls).toEqual([[itemRef(gear)], [setpoint.item]]);
    });

    it('chooses either terminal gear quality by its accessible name', async () => {
        await answerWithRealWorker();
        Render(data.names);
        await pasteText(qualityLaneText(false, true));
        const dialog = await dialogOpen();
        const choices = within(inScope(dialog).getByRole('radiogroup', { name: 'Section to clock' }));
        const normal = choices.getByRole<HTMLInputElement>('radio', { name: 'Iron gear wheel' });
        const uncommon = choices.getByRole<HTMLInputElement>('radio', { name: 'Uncommon iron gear wheel' });
        expect(normal.checked).toBe(false);
        expect(uncommon.checked).toBe(false);
        fireEvent.click(uncommon);
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.product).toEqual(fixtureItem('iron-gear-wheel', 'uncommon')));
        await selectedProduct(dialog, 'Uncommon iron gear wheel');
        expect(dialog.textContent).not.toContain('iron-gear-wheel/uncommon');
    });

    it('leaves the answer of a drill that a recheck no longer reads out of the next ask', async () => {
        const { user } = Render();
        await pasteText(iron);
        const dialog = await dialogOpen();
        await user.click(inEditor(dialog).getByRole('button', { name: /iron.ore/i }));
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.answers).toEqual({ 'drill-ore:1': fixtureItem('iron-ore') }));
        // from here the import reads no drill: the answer about it no longer applies
        validate.mockImplementation(async (query: EngineQuery) => {
            if (query.kind !== 'pasted-blueprint') return incoming;
            const answer = blueprintAnswer(query);
            return answer.kind === 'problem' ? answer : { ...answer, layout: { ...answer.layout, drills: [] } };
        });
        const asks = asked('pasted-blueprint').length;
        const copies = inSettings(dialog).getByRole('spinbutton', { name: 'Copies' });
        fireEvent.change(copies, { target: { value: '2' } });
        fireEvent.blur(copies);
        await vi.waitFor(() => expect(asked('pasted-blueprint').length).toBeGreaterThan(asks + 1));
        expect(lastBlueprintQuery().inputs.answers).toEqual({});
    });

    it('shows the chooser, the counts, the question, the setpoint, the machines and the notes, and imports nothing while the question is open', async () => {
        const { user } = Render();
        await pasteText(iron);
        const dialog = await dialogOpen();
        expect(within(dialog).getByRole('combobox', { name: 'Research profile' })).toBeDefined();
        expect(dialog.textContent).toMatch(/Numbers used: mining \+0 %, stack inserter 5, bulk inserter 1, inserter 1, belt stacks 1/);
        // while the drill's ore is asked, the furnaces have no recipe: they are not clocked, so the Read line names no machine
        const readLine = () => /Read: [^.]*\./.exec(dialog.textContent ?? '')?.[0] ?? '';
        expect(readLine()).not.toMatch(/machine/);
        expect(readLine()).toMatch(/\d+ inserters?/);
        const direct = importBlueprint(iron, lastBlueprintQuery().inputs, data);
        if (direct.kind !== 'build') throw new Error('no build');
        expect(direct.layout.held_back.drills).toHaveLength(1);
        const drills = dialog.querySelector<HTMLElement>('[data-paste-category="drills"]')!;
        expect(within(drills).getByText('1 of the 1 read are not imported: 1 wait for an answer.')).toBeDefined();
        expect(dialog.textContent?.includes('Not read: ')).toBe(notReadText(direct.ignored, id => id, leftOutRows(direct.notes, direct.entities)) !== null);
        expect(inEditor(dialog).getByRole('button', { name: 'Drill 1 mines' })).toBeDefined();
        // the candidates as item icons, each an answer
        expect(within(dialog).getByRole('button', { name: /iron.ore/i })).toBeDefined();
        expect(inSettings(dialog).getByRole('group', { name: 'Setpoint' })).toBeDefined();
        expect(within(dialog).queryByRole('region', { name: 'Notes' }) !== null).toBe(direct.notes.some(note => note.code !== 'world:unknown-name'));
        expect(apply().disabled).toBe(true);
        tryApply();
        expect(props.onApplyPaste).not.toHaveBeenCalled();

        await user.click(inEditor(dialog).getByRole('button', { name: /iron.ore/i }));
        await inSettings(document.body).findByRole('checkbox', { name: /^Drills \(1\)/ });
        expect(readLine()).toMatch(/\b2 machines\b/);
        // the machines wait on the ore their recipe comes from; once answered, each shows what its values are made of
        const values = inSettings(dialog).getByRole('group', { name: 'Machine values' });
        expect(values.textContent).toMatch(/speed [\d.]+ \(\d+ beacons?, \d+ modules?\); productivity [\d.]+ % = base [\d.]+ \+ modules [\d.]+ \+ research [\d.]+, at most \d+/);
        expect(lastBlueprintQuery().inputs.answers).toEqual({ 'drill-ore:1': fixtureItem("iron-ore") });
        // the answered drill stays editable in the editor, marked answered
        expect(inEditor(dialog) && dialog.querySelector('[data-question="drill-ore:1"][data-answered]')).not.toBeNull();
        expect(apply().disabled).toBe(false);
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.drills!.configs.map(drill => drill.mined_item_name)).toEqual([{ name: "iron-ore", quality: "normal" }]);
        expect(next.research).toMatchObject({ profile: 'No research', template: 'no-research' });
        expect(next.machines.every(machine => machine._prototype_source === 'blueprint')).toBe(true);
        expect(next.setpoint.item).toEqual(fixtureItem("iron-plate"));
    });

    it('keeps the generic unread wording out of the notes of a pasted build', async () => {
        const { user } = Render();
        await pasteText(iron);
        const dialog = await dialogOpen();
        await user.click(inEditor(dialog).getByRole('button', { name: /iron.ore/i }));
        await inSettings(dialog).findByRole('checkbox', { name: /^Drills \(1\)/ });
        const notes = await withNotes(dialog).findByRole('region', { name: 'Notes' });
        expect(notes.querySelector('[data-note="flows:drop-lane-outside-pin"]')).not.toBeNull();
        expect(notes.textContent).not.toMatch(/worked out by a rule/i);
    });

    // the answers the worker is asked for while they are held back, each as the function that gives it
    const held_answers: Array<() => void> = [];
    const holdBlueprintAnswers = () => validate.mockImplementation((query: EngineQuery) => query.kind === 'pasted-blueprint'
        ? new Promise(resolve => { held_answers.push(() => resolve(blueprintAnswer(query))); })
        : Promise.resolve(incoming));
    const stopHolding = () => validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? blueprintAnswer(query) : incoming);
    const releaseHeldAnswers = () => act(() => { held_answers.splice(0).forEach(answer => answer()); });
    /** Pastes the iron build and answers its drill ore, to the point where both asks of the answer are in and the button is on */
    async function reachSettledBuild(user: ReturnType<typeof userEvent.setup>) {
        held_answers.length = 0;
        await pasteText(iron);
        const dialog = await dialogOpen();
        await user.click(inEditor(dialog).getByRole('button', { name: /iron.ore/i }));
        await inSettings(document.body).findByRole('checkbox', { name: /^Drills \(1\)/ });
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        // the answer, then the suggested item
        expect(lastBlueprintQuery().inputs.setpoint).toEqual({ item: { name: "iron-plate", quality: "normal" }, copies: 1 });
        return dialog;
    }

    it('imports nothing while the answer to a changed research profile is out, and saves that profile\'s numbers once it is in', async () => {
        const { user } = Render();
        const dialog = await reachSettledBuild(user);
        const before = importBlueprint(iron, lastBlueprintQuery().inputs, data);
        if (before.kind !== 'build') throw new Error('no build');
        holdBlueprintAnswers();
        const finite = templateOf('all-finite-research')!;
        await user.click(within(dialog).getByRole('combobox', { name: 'Research profile' }));
        await user.click(await screen.findByRole('option', { name: new RegExp(`^${finite.name}`) }));
        await vi.waitFor(() => expect(held_answers.length).toBeGreaterThan(0));
        // in the gap the preview still holds the answer of the previous profile
        tryApply();
        expect(props.onApplyPaste).not.toHaveBeenCalled();
        expect(apply().disabled).toBe(true);

        stopHolding();
        releaseHeldAnswers();
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        const after = importBlueprint(iron, lastBlueprintQuery().inputs, data);
        if (after.kind !== 'build') throw new Error('no build');
        expect(lastBlueprintQuery().inputs.research).toMatchObject({ template: 'all-finite-research' });
        expect(next.research).toMatchObject({ template: 'all-finite-research' });
        expect(next.drills!.configs.map(drill => drill.productivity)).toEqual(after.drills.map(drill => drill.productivity));
        expect(next.drills!.configs[0].productivity).toBeCloseTo(before.drills[0].productivity + finite.bonuses.mining_drill_productivity_bonus, 6);
    });

    it('keeps Import off until a changed item or copy count receives a preview', { timeout: 20_000 }, async () => {
        const cases = [
            ['the setpoint item', async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
                await pickItem(user, within(inSettings(dialog).getByRole('group', { name: 'Setpoint' })).getByRole('button', { name: 'Setpoint item' }), 'stone', /^stone$/i);
            }],
            ['the copies', async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
                const copies = within(inSettings(dialog).getByRole('group', { name: 'Setpoint' })).getByRole('spinbutton', { name: 'Copies' });
                await user.clear(copies);
                await user.type(copies, '3');
                await user.tab();
            }],
        ] as const;
        for (const [field, change] of cases) {
            resetBuildEntry();
            resetPastePreview();
            const { user } = Render();
            const dialog = await reachSettledBuild(user);
            holdBlueprintAnswers();
            await change(dialog, user);
            await vi.waitFor(() => expect(held_answers.length).toBeGreaterThan(0));
            expect(apply().disabled, field).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();

            stopHolding();
            const query = lastBlueprintQuery();
            releaseHeldAnswers();
            const answer = blueprintAnswer(query);
            // the button follows the answer: on for a build with no open question
            await vi.waitFor(() => expect(apply().disabled).toBe(!(answer.kind === 'build' && answer.questions.length === 0)));
            cleanup();
        }
    });

    it('opens the button again for a new paste after a cancel in the gap', async () => {
        const { user } = Render();
        const dialog = await reachSettledBuild(user);
        holdBlueprintAnswers();
        await user.click(within(dialog).getByRole('combobox', { name: 'Research profile' }));
        await user.click(await screen.findByRole('option', { name: new RegExp(`^${templateOf('all-finite-research')!.name}`) }));
        await vi.waitFor(() => expect(held_answers.length).toBeGreaterThan(0));
        expect(apply().disabled).toBe(true);
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Confirm Import from Factorio' })).toBeNull());

        stopHolding();
        const again = await reachSettledBuild(user);
        expect(within(again).getByRole('button', { name: 'Import Selected' })).toBeDefined();
        expect(apply().disabled).toBe(false);
    });

    /** Picks the finite-research profile, which asks the import again, and waits until that answer is held back */
    async function changeProfileAndHold(dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) {
        holdBlueprintAnswers();
        await user.click(within(dialog).getByRole('combobox', { name: 'Research profile' }));
        await user.click(await screen.findByRole('option', { name: new RegExp(`^${templateOf('all-finite-research')!.name}`) }));
        await vi.waitFor(() => expect(held_answers.length).toBeGreaterThan(0));
    }
    /** Clears a field, types the value and leaves the field, as a user commits it */
    async function typeInto(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, value: string) {
        await user.clear(field);
        await user.type(field, value);
        await user.tab();
    }

    it('keeps machine speed and setpoint edits made during a research re-ask', async () => {
        const { user } = Render();
        const dialog = await reachSettledBuild(user);
        await changeProfileAndHold(dialog, user);
        const speeds = within(inSettings(dialog).getByRole('group', { name: 'Machine values' })).getAllByRole('spinbutton', { name: /^Speed, / });
        await typeInto(user, speeds[0], '7.5');
        const rate = within(inSettings(dialog).getByRole('group', { name: 'Setpoint' })).getByRole('textbox', { name: 'Items per Second' });
        await typeInto(user, rate, '37.5');
        // typing in the gap does not ask: the one answer that is out is the one that comes
        expect(held_answers.length).toBe(1);

        stopHolding();
        releaseHeldAnswers();
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.machines[0].crafting_speed).toBe(7.5);
        expect(next.setpoint.items_per_second).toBe(37.5);
        const after = importBlueprint(iron, lastBlueprintQuery().inputs, data);
        if (after.kind !== 'build') throw new Error('no build');
        expect(next.research).toMatchObject({ template: 'all-finite-research' });
        expect(next.drills!.configs.map(drill => drill.productivity)).toEqual(after.drills.map(drill => drill.productivity));
    });

    it('still moves the setpoint to the new suggestion when nothing was typed in the gap', async () => {
        const { user } = Render();
        const dialog = await reachSettledBuild(user);
        const before = importBlueprint(iron, lastBlueprintQuery().inputs, data);
        if (before.kind !== 'build' || before.suggested_target === null) throw new Error('no suggestion');
        await changeProfileAndHold(dialog, user);
        stopHolding();
        releaseHeldAnswers();
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        const after = importBlueprint(iron, lastBlueprintQuery().inputs, data);
        if (after.kind !== 'build' || after.suggested_target === null) throw new Error('no suggestion');
        expect(next.setpoint.items_per_second).toEqual(targetToFill(after.suggested_target).items_per_second);
        // the profile moves the suggested rate, so a fix that took the rate shown before the answer would fail here
        expect(targetToFill(after.suggested_target).items_per_second).not.toEqual(targetToFill(before.suggested_target).items_per_second);
    });

    describe('fuel lane questions', () => {
        const at = (entity_number: number, name: string, x: number, y: number, more: object = {}) =>
            ({ entity_number, name, position: { x, y }, ...more });
        const taker = (n: number, y: number, more: object = {}) => [
            at(n, 'stack-inserter', 1.5, y, { direction: 12, ...more }),
            at(n + 1, 'biochamber', 3.5, y, { recipe: 'jellynut-processing' }),
        ];
        const line = Array.from({ length: 10 }, (_, i) => at(i + 1, 'turbo-transport-belt', 0.5, i + 0.5, { direction: 8 }));
        const fuelQuestion = (dialog: HTMLElement, lane: number) =>
            inEditor(dialog) && dialog.querySelector<HTMLElement>(`[data-question="lane-item:1:${lane}"]`)!;
        const answerLane = (dialog: HTMLElement, lane: number, item: string) => act(async () => {
            const row = within(fuelQuestion(dialog, lane));
            fireEvent.click(row.getByLabelText(item, { selector: 'button' }));
        });
        const importSelected = (dialog: HTMLElement) => within(dialog).getByText<HTMLButtonElement>('Import Selected', { selector: 'button' });
        const paste = async (entities: ReturnType<typeof at>[]) => {
            // The real importer supplies the fuel choices. The default test catalog keeps the item picker small.
            const rendered = Render();
            const text = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never);
            await act(async () => { await pasteText(text); });
            return { ...rendered, dialog: await dialogOpen() };
        };

        it('requires both fuel lane answers, keeps them editable, and applies the chosen items', async () => {
            const { dialog } = await paste([...line, ...taker(20, 2.5)]);
            const first = fuelQuestion(dialog, 1);
            const second = fuelQuestion(dialog, 2);
            expect(first).not.toBeNull();
            expect(second).not.toBeNull();
            const nutrients = within(first).getByRole('button', { name: /nutrients/i });
            expect(nutrients.getAttribute('aria-pressed')).toBe('false');
            expect(importSelected(dialog).disabled).toBe(true);
            fireEvent.click(importSelected(dialog));
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            await answerLane(dialog, 1, 'nutrients');
            expect(fuelQuestion(dialog, 1).hasAttribute('data-answered')).toBe(true);
            expect(importSelected(dialog).disabled).toBe(true);
            await answerLane(dialog, 2, 'jellynut');
            expect(importSelected(dialog).disabled).toBe(false);
            expect(fuelQuestion(dialog, 1).querySelector('[aria-haspopup="dialog"]')).toHaveProperty('disabled', false);
            fireEvent.click(importSelected(dialog));
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].belts[0].lanes.map(lane => lane.ingredient)).toEqual([{ name: "nutrients", quality: "normal" }, { name: "jellynut", quality: "normal" }]);
        });

        it('blocks Apply and names a conflicting downstream dropper until the answer is corrected', async () => {
            const { dialog } = await paste([
                ...line, ...taker(20, 2.5), ...taker(30, 7.5),
                at(40, 'infinity-chest', -1.5, 4.5, { infinity_settings: { filters: [{ index: 1, name: 'jellynut', count: 50, mode: 'at-least' }] } }),
                at(41, 'stack-inserter', -0.5, 4.5, { direction: 12 }),
            ]);
            const row = () => fuelQuestion(dialog, 1);
            expect(row()).not.toBeNull();
            expect(row().getAttribute('aria-label')).toMatch(/^Belt 1, [a-z]+, lane 1, /);
            await answerLane(dialog, 1, 'nutrients');
            const conflict = 'Inserter 41 brings jellynut to this lane. The selected item conflicts with that feed.';
            expect(within(row()).getByText(conflict)).toBeTruthy();
            await answerLane(dialog, 2, 'nutrients');
            expect(fuelQuestion(dialog, 2).hasAttribute('data-answered')).toBe(true);
            expect(within(row()).getByText(conflict)).toBeTruthy();
            expect(importSelected(dialog).disabled).toBe(true);
            fireEvent.click(importSelected(dialog));
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            await answerLane(dialog, 1, 'jellynut');
            expect(importSelected(dialog).disabled).toBe(false);
            expect(within(row()).queryByText(/inserter 41.*jellynut/i)).toBeNull();
        });
    });

    it('fills the lane that holds the other ingredient when one lane is answered, asks no second question, and saves both lanes', async () => {
        // a belt of two ingredients that nothing puts on it: a taker into a machine of logistic science packs and a taker into a chest
        const belt = (entity_number: number, y: number) => ({ entity_number, name: 'transport-belt', position: { x: 0.5, y }, direction: 8 });
        const entities = [
            belt(1, 0.5), belt(2, 1.5), belt(3, 2.5), belt(4, 3.5),
            { entity_number: 5, name: 'stack-inserter', position: { x: 1.5, y: 0.5 }, direction: 12 },
            { entity_number: 6, name: 'assembling-machine-3', position: { x: 3.5, y: 0.5 }, recipe: 'logistic-science-pack' },
            { entity_number: 7, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 12 },
            { entity_number: 8, name: 'steel-chest', position: { x: 2.5, y: 3.5 } },
        ];
        const { user } = Render();
        await pasteText(encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never));
        const dialog = await dialogOpen();
        const question = (lane: number) => dialog.querySelector<HTMLElement>(`[data-question="lane-item:1:${lane}"]`);
        expect(question(1)).not.toBeNull();
        expect(question(2)).not.toBeNull();
        expect(apply().disabled).toBe(true);

        await user.click(within(question(1)!).getByRole('button', { name: /^inserter$/i }));
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        expect(lastBlueprintQuery().inputs.answers).toEqual({ 'lane-item:1:1': fixtureItem("inserter") });
        expect(question(2)).not.toBeNull();
        expect(question(2)!.getAttribute('data-answered')).toBeNull();
        expect(within(question(2)!).getByRole('button', { name: /^transport-belt, selected, inferred$/i }).getAttribute('aria-pressed')).toBe('true');
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.belts.map(belt => belt.lanes.map(lane => lane.ingredient))).toEqual([[{ name: "inserter", quality: "normal" }, { name: "transport-belt", quality: "normal" }]]);
    });

    it('asks the rate of a lane that a throttle empties, keeps Import Selected off until it is answered, and saves the lane as an export at that rate', async () => {
        // a belt of iron plate going south: a taker into a machine of gears, and below it an inserter that takes into an infinity chest that removes every item
        const belt = (entity_number: number, y: number) => ({ entity_number, name: 'transport-belt', position: { x: 0.5, y }, direction: 8 });
        const entities = [
            belt(1, 0.5), belt(2, 1.5), belt(3, 2.5), belt(4, 3.5), belt(5, 4.5), belt(6, 5.5),
            { entity_number: 10, name: 'stack-inserter', position: { x: 1.5, y: 0.5 }, direction: 12 },
            { entity_number: 11, name: 'assembling-machine-1', position: { x: 3.5, y: 0.5 }, recipe: 'iron-gear-wheel' },
            { entity_number: 12, name: 'stack-inserter', position: { x: -0.5, y: 5.5 }, direction: 4 },
            { entity_number: 13, name: 'infinity-chest', position: { x: -1.5, y: 5.5 }, infinity_settings: { remove_unfiltered_items: true } },
        ];
        const { user } = Render();
        await pasteText(encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never));
        const dialog = await dialogOpen();
        const row = () => dialog.querySelector<HTMLElement>('[data-question="lane-export:1:2"]');
        expect(row()).not.toBeNull();
        expect(apply().disabled).toBe(true);

        const field = within(row()!).getByRole('spinbutton', { name: /a second leave Belt 1, lane 2\?$/ });
        await user.type(field, '40');
        await user.tab();
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.answers).toEqual({ 'lane-export:1:2': '40' }));
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        // the answered row stays, marked
        expect(row()!.getAttribute('data-answered')).toBe('');
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.belts.map(belt => [belt.strategy, belt.lanes.map(lane => lane.consumption_per_second)])).toEqual([['export', [undefined, 40]]]);
    });

    describe('cut into parts', () => {
        const made = madeScaffold.trim();
        const cutBlueprintAnswer = reuseBlueprintAnswers(blueprintAnswer);
        // the dialog's own page names the recipes; here they show as their ids
        const PART_2 = /^Section 2: (?:3 copies, )?3 machines/, PART_1 = /^Section 1: (?:4 copies, )?4 machines/;
        /** A radio of the section picker, or of Plan as (a split or the whole build) in Import settings */
        const radio = (dialog: HTMLElement, name: string | RegExp) => (/^(\^?1 group|Whole build)/.test(typeof name === 'string' ? name : name.source) ? inSettings(dialog) : inScope(dialog))
            .getByRole<HTMLInputElement>('radio', { name });
        // Settle only the selections a test uses. Each worker request gets its own answer values.
        const settled_answers = new Map<string, ImportInputs['answers']>();
        const answersOf = (selection: readonly number[] = []) => {
            const key = selection.join(',');
            const settled = settled_answers.get(key);
            if (settled) return structuredClone(settled);
            const research = JSON.parse(allResearchJson);
            const answers: Record<string, ItemRef | string | null> = {};
            for (let round = 0; round < 20; round++) {
                const build = importBlueprint(made, { research, answers, selection }, data);
                if (build.kind !== 'build' || build.questions.length === 0) break;
                for (const question of build.questions) answers[question.key] = question.kind === 'lane-export' ? '10' : question.candidates[0];
            }
            settled_answers.set(key, answers);
            return structuredClone(answers);
        };
        const part1 = [63, 68, 73, 78] as const, part2 = [100, 105, 110] as const;
        const selectionsAsked = () => asked('pasted-blueprint').map(query => (query as Extract<EngineQuery, { kind: 'pasted-blueprint' }>).inputs.selection);
        const copySection = () => {
            const entities = [
                { entity_number: 10, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'copper-cable' },
                { entity_number: 20, name: 'assembling-machine-2', position: { x: 6.5, y: 1.5 }, recipe: 'copper-cable' },
                { entity_number: 30, name: 'assembling-machine-2', position: { x: 11.5, y: 1.5 }, recipe: 'electronic-circuit' },
            ];
            return encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never);
        };
        const COPY_SECTION = /^Section 1: 2 copies, 2 machines/;
        beforeEach(() => {
            // the profile of the made build's own numbers, so its cut asks what its own research gives
            window.localStorage.clear();
            window.localStorage.setItem(PROFILES_KEY, JSON.stringify({ version: 1, profiles: [], lastUsed: 'all-finite-research' }));
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? cutBlueprintAnswer(query) : incoming);
        });

        it("checks a paste rate at the copy section's own Copies once the split's proof refuses it, and imports the section as drawn", async () => {
            answerWithSplits([2]);
            const { user } = Render();
            await pasteText(copySection());
            const dialog = await dialogOpen();
            await user.click(radio(dialog, COPY_SECTION));
            const row = () => within(inSettings(dialog).getByRole('group', { name: 'Setpoint' }));
            const split = () => inSettings(dialog).queryByRole<HTMLInputElement>('radio', { name: /^1 group × 2 copies/ });
            // the section imports as 1 group × 2 copies: Copies is the split's, and fixed
            await vi.waitFor(() => expect(split()?.checked).toBe(true));
            expect(row().getByRole<HTMLInputElement>('spinbutton', { name: 'Copies' }).value).toBe('2');
            // exact at the section's 1 copy, past the precision at the split's 2: the proof refuses the split, so
            // Import makes the section as drawn, at 1 copy, where the rate is exact
            await typeInto(user, row().getByRole('textbox', { name: 'Items per Second' }), '1/150000000000000');
            await within(dialog).findByText(/This section will import with all its machines\.$/);
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            expect(split()?.checked ?? false).toBe(false);
            expect(within(dialog).queryByText(/supported precision/)).toBeNull();
            await user.click(apply());
            const [next] = vi.mocked(props.onApplyPaste).mock.calls[0];
            expect(next.setpoint).toMatchObject({ items_per_second: { numerator: 1, denominator: 150000000000000 }, copies: 1 });
            expect(next.machines.map(machine => machine.recipe?.name)).toEqual(['copper-cable', 'copper-cable']);
        });

        it("checks a paste rate at the Copies of a refused copy section's fallback, never at the split Check ruled out", async () => {
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind === 'pasted-blueprint') return blueprintAnswer(query);
                if (query.kind === 'repeated-unit-conversion') {
                    return { kind: 'unavailable', stage: 'check', repeatedGroups: 2,
                        reason: { code: 'candidate-check-failed', message: 'The checked split cannot hold the setpoint.' } };
                }
                return incoming;
            });
            props.target = { ...props.target, copies: 2 };
            props.current_form.setpoint.copies = 2;
            const { user } = Render();
            await pasteText(copySection());
            const dialog = await dialogOpen();
            await user.click(radio(dialog, COPY_SECTION));
            const panel = within(dialog);
            await panel.findByText('The copies split did not pass Check. This section will import with all its machines.');
            // exact at the fallback's 2 copies, past the precision at the 4 of the split Check ruled out
            await typeInto(user, inSettings(document.body).getByRole('textbox', { name: 'Items per Second' }), '1/75000000000000');
            await panel.findByText('The copies split did not pass Check. This section will import with all its machines.');
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            expect(panel.queryByText(/supported precision/)).toBeNull();
            await user.click(apply());
            const [next] = vi.mocked(props.onApplyPaste).mock.calls[0];
            expect(next.setpoint).toMatchObject({ items_per_second: { numerator: 1, denominator: 75000000000000 }, copies: 2 });
            expect(next.machines.map(machine => machine.recipe?.name)).toEqual(['copper-cable', 'copper-cable']);
        });

        it("checks a paste rate at the Copies of the build Import would make once the split's proof refuses the edited source", async () => {
            answerWithSplits([2]);
            props.target = { ...props.target, copies: 0.5 };
            props.current_form.setpoint.copies = 0.5;
            const { user } = Render();
            await pasteText(copySection());
            const dialog = await dialogOpen();
            await user.click(radio(dialog, COPY_SECTION));
            const panel = within(dialog);
            // the section imports as 1 group × 1 copy: twice the paste's 0.5
            await vi.waitFor(() => expect(radio(dialog, /^1 group × 1 cop/).checked).toBe(true));
            // within the precision at the split's 1 copy, past it at the paste's 0.5, where the proof reads the source
            await user.clear(inSettings(dialog).getByRole('textbox', { name: 'Items per Second' }));
            await user.paste('6000000000000000/6000000000000001');
            await user.tab();
            await panel.findByText(/^The copies split did not pass Check\./);
            // Import would make the whole section at 0.5 copies: it stays off, and says why, of that build
            await vi.waitFor(() => expect(importLine()).toBe('This rate exceeds the supported precision. Change the rate or Copies.'));
            expect(apply().disabled).toBe(true);
            // the field reads the rate; it checks no Copies of a build
            expect(within(inSettings(document.body).getByRole('group', { name: 'Setpoint' })).queryByText(/supported precision/)).toBeNull();
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            // an exact rate: the split passes Check again and imports its own Copies
            await typeInto(user, inSettings(document.body).getByRole('textbox', { name: 'Items per Second' }), '2');
            await vi.waitFor(() => expect(radio(dialog, /^1 group × 1 cop/).checked).toBe(true));
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            const [next] = vi.mocked(props.onApplyPaste).mock.calls[0];
            expect(next.setpoint).toMatchObject({ items_per_second: 2, copies: 1 });
        });

        it('defaults an exact copy section to the checked split and imports its Copies count', async () => {
            answerWithSplits([2]);
            const check = validate.getMockImplementation()!;
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind === 'repeated-unit-conversion' && query.config.machines.length === 2) await held;
                return check(query);
            });
            const { user } = Render();
            await pasteText(copySection());
            const dialog = await dialogOpen();
            await user.click(radio(dialog, COPY_SECTION));
            await within(dialog).findByText('Checking this section for import as copies…');
            await typeInto(user, inSettings(dialog).getByRole('spinbutton', { name: 'Copies' }), '2');
            await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint?.copies).toBe(2));
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            await act(async () => { release(); await held; });
            await vi.waitFor(() => {
                expect(inSettings(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'Copies' }).value).toBe('4');
                expect(apply().disabled).toBe(false);
            });
            expect(radio(dialog, /^1 group × 4 copies/).checked).toBe(true);
            expect(within(dialog).getByText(/^Copies 2 → 4\. Machines 2 → 1\./)).toBeDefined();
            await user.click(apply());
            const [next] = vi.mocked(props.onApplyPaste).mock.calls[0];
            expect(next.setpoint.copies).toBe(4);
            expect(next.machines.map(machine => machine.recipe?.name)).toEqual(['copper-cable']);
        });

        it.each([true, false])('imports a refused copy section as drawn with Setpoint checked %s', async (with_setpoint) => {
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind === 'pasted-blueprint') return blueprintAnswer(query);
                if (query.kind === 'repeated-unit-conversion') {
                    return { kind: 'unavailable', stage: 'check', repeatedGroups: 2,
                        reason: { code: 'candidate-check-failed', message: 'The checked split cannot hold the setpoint.' } };
                }
                return incoming;
            });
            props.target = { ...props.target, copies: 2 };
            props.current_form.setpoint.copies = 2;
            const { user } = Render();
            await pasteText(copySection());
            const dialog = await dialogOpen();
            await user.click(radio(dialog, COPY_SECTION));
            const panel = within(dialog);
            await panel.findByText('The copies split did not pass Check. This section will import with all its machines.');
            expect(panel.getByText(/^Copies 2 → 2\. Machines 2 → 2\./)).toBeDefined();
            if (!with_setpoint) {
                await user.click(inSettings(document.body).getByRole('checkbox', { name: 'Setpoint' }));
                await panel.findByText('Select the Setpoint box to check the copies split. This section will import with all its machines.');
            }
            expect(inSettings(document.body).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(with_setpoint);
            expect(inSettings(document.body).getByRole<HTMLInputElement>('spinbutton', { name: 'Copies' }).value).toBe('2');
            expect(apply().disabled).toBe(false);
            await user.click(apply());
            const [next] = vi.mocked(props.onApplyPaste).mock.calls[0];
            expect(next.setpoint.copies).toBe(2);
            expect(next.machines.map(machine => machine.recipe?.name)).toEqual(['copper-cable', 'copper-cable']);
        });

        it('starts with no selection, asks the import again with the unit keys of a picked part, and shows only the engine\'s selection', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            expect(radio(await inScope(dialog).findByRole('radiogroup', { name: 'Section to clock' }), 'The whole paste (7 machines)').checked).toBe(true);
            expect(selectionsAsked().every(selection => selection === undefined)).toBe(true);
            // the answer to the next ask is held, as when the worker is slow
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => { if (query.kind === 'pasted-blueprint' && query.inputs.selection) await held; return worker(query); });
            await user.click(radio(dialog, PART_2));
            expect(lastBlueprintQuery().inputs.selection).toEqual([100, 105, 110]);
            // while the ask is out the dialog still shows the engine's last answer, and imports nothing
            expect(radio(dialog, 'The whole paste (7 machines)').checked).toBe(true);
            expect(radio(dialog, PART_2).checked).toBe(false);
            expect(apply().disabled).toBe(true);
            await act(async () => { release(); await held; });
            await within(dialog).findByText('Section 2 picked: 3 machines');
            expect(radio(dialog, PART_2).checked).toBe(true);
            expect(radio(dialog, 'The whole paste (7 machines)').checked).toBe(false);
        });

        it('keeps the answers across a change of selection, and returns to the whole paste with the empty set', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            await user.click(await inScope(dialog).findByRole('radio', { name: PART_2 }));
            await within(dialog).findByText('Section 2 picked: 3 machines');
            // the cut asks again about the lane the whole paste leaves empty
            const question = await vi.waitFor(() => editKey(dialog, 'lane-item:24:1'));
            fireEvent.click(within(question).getAllByRole('button')[0]);
            const answered = lastBlueprintQuery().inputs.answers!['lane-item:24:1'];
            expect(answered).toBeDefined();
            await user.click(radio(dialog, 'The whole paste (7 machines)'));
            expect(lastBlueprintQuery().inputs.selection).toBeUndefined();
            expect(lastBlueprintQuery().inputs.answers).toEqual({ 'lane-item:24:1': answered });
        });

        it('restores the whole paste\'s questions as they were when the whole paste is chosen again', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            const rowsOf = () => { inReview(dialog); return [...dialog.querySelectorAll('[data-review-key]')].map(row => `${row.getAttribute('data-review-key')}${row.hasAttribute('data-answered') ? ' answered' : ''}`); };
            await inScope(dialog).findByRole('radiogroup', { name: 'Section to clock' });
            const before = rowsOf();
            expect(before.length).toBeGreaterThan(0);
            await user.click(await inScope(dialog).findByRole('radio', { name: PART_2 }));
            const question = await vi.waitFor(() => editKey(dialog, 'lane-item:24:1'));
            fireEvent.click(within(question).getAllByRole('button')[0]);
            await vi.waitFor(() => expect(inReview(dialog) && dialog.querySelector('[data-review-key="lane-item:24:1"][data-answered]')).not.toBeNull());
            await user.click(radio(dialog, 'The whole paste (7 machines)'));
            await within(dialog).findByText('The whole paste: 7 machines');
            expect(rowsOf()).toEqual(before);
        });

        it('clears the requested units when the engine answers the whole paste, so no part looks picked and the next ask carries none', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint'
                ? worker({ ...query, inputs: { ...query.inputs, selection: undefined } }) : worker(query));
            await user.click(await inScope(dialog).findByRole('radio', { name: PART_2 }));
            expect(lastBlueprintQuery().inputs.selection).toEqual([100, 105, 110]);
            await within(dialog).findByText('The whole paste: 7 machines');
            expect(radio(dialog, 'The whole paste (7 machines)').checked).toBe(true);
            expect(dialog.querySelector('[data-part-status]')!.textContent).toBe('The whole paste: 7 machines');
            // a later ask (the copies) asks for the whole paste, not for the units that were requested
            const copies = inSettings(dialog).getByRole('spinbutton', { name: 'Copies' });
            await user.clear(copies);
            await user.type(copies, '2');
            await user.tab();
            expect(lastBlueprintQuery().inputs.setpoint?.copies).toBe(2);
            expect(lastBlueprintQuery().inputs.selection).toBeUndefined();
        });

        it('applies the output lines of the view it applies: the cut\'s own graph for a part, the whole paste\'s for the whole', async () => {
            const graphOf = (entity: number) => ({ lines: [{ id: `${entity}/1`, length: 128, end: 'loader' as const }], side_loads: [], splitters: [],
                drops: [{ inserter: 1, copy: 1, entity, line: `${entity}/1`, spot: 64 }], terminal_lanes: [{ line: `${entity}/1`, belt: 1, lane: 1, physical: 1 as const }],
                copies: 1, fallbacks: [] });
            const CUT = graphOf(100), WHOLE = graphOf(63);
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return worker(query);
                const answers = { ...answersOf(query.inputs.selection ? part2 : []), ...query.inputs.answers };
                const answer = await worker({ ...query, inputs: { ...query.inputs, answers } });
                if (answer.kind !== 'build') return answer;
                // each view's graph is walked for the item it suggests, which the dialog fills in as the setpoint
                const item = Option.isSome(answer.suggested_target) ? answer.suggested_target.value.target.item : '';
                return query.inputs.selection
                    ? { ...answer, output_lines: CUT, output_lines_item: item, whole: answer.whole === null ? null : { ...answer.whole, output_lines: WHOLE, output_lines_item: item } }
                    : { ...answer, output_lines: WHOLE, output_lines_item: item };
            });
            const applied = async (part: boolean) => {
                const { user } = Render();
                await pasteText(made);
                const dialog = await dialogOpen();
                await inScope(dialog).findByRole('radiogroup', { name: 'Section to clock' });
                if (part) {
                    await user.click(radio(dialog, PART_2));
                    await within(dialog).findByText('Section 2 picked: 3 machines');
                }
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                await user.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls.at(-1)![0];
                cleanup();
                return next;
            };
            const cut = await applied(true);
            expect([cut.machines.length, cut.output_lines]).toEqual([3, CUT]);
            for (const field of ['whole', 'units', 'parts', 'selection']) expect(cut).not.toHaveProperty(field);
            const whole = await applied(false);
            expect([whole.machines.length, whole.output_lines]).toEqual([7, WHOLE]);
        });

        it('brings back the answered rows of the whole paste when it is chosen again after a part', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            await inScope(dialog).findByRole('radiogroup', { name: 'Section to clock' });
            const first = await vi.waitFor(() => editKey(dialog, 'lane-item:1:1'));
            fireEvent.click(within(first).getAllByRole('button')[0]);
            await vi.waitFor(() => expect(inReview(dialog) && dialog.querySelector('[data-review-key="lane-item:1:1"][data-answered]')).not.toBeNull());
            await user.click(radio(dialog, PART_2));
            await within(dialog).findByText('Section 2 picked: 3 machines');
            await user.click(radio(dialog, 'The whole paste (7 machines)'));
            await within(dialog).findByText('The whole paste: 7 machines');
            // the engine no longer asks the lane, and its row and its mark are back
            expect(inReview(dialog) && dialog.querySelector('[data-review-key="lane-item:1:1"][data-answered]')).not.toBeNull();
        });

        describe('across a pick', () => {
            const settleEverySelection = () => {
                const plain = validate.getMockImplementation()!;
                validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint'
                    ? plain({ ...query, inputs: { ...query.inputs, answers: { ...answersOf(query.inputs.selection), ...query.inputs.answers } } }) : plain(query));
            };
            const setpointOf = (dialog: HTMLElement) => within(inSettings(dialog).getByRole('group', { name: 'Setpoint' }));
            const itemOf = (dialog: HTMLElement) => setpointOf(dialog).getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value;
            const pickPart = (dialog: HTMLElement, name: string | RegExp) =>
                fireEvent.click(inScope(dialog).getByLabelText(name, { selector: 'input[type="radio"]' }));
            const fill = (field: HTMLElement, value: string) => {
                fireEvent.change(field, { target: { value } });
                fireEvent.blur(field);
            };

            it('keeps a typed machine value and a typed setpoint, by entity number', async () => {
                settleEverySelection();
                Render();
                await act(async () => { await pasteText(made); });
                const dialog = await dialogOpen();
                await inScope(dialog).findByRole('radiogroup', { name: 'Section to clock' });
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                const whole_item = itemOf(dialog);
                fill(within(inSettings(dialog).getByRole('group', { name: 'Machine values' })).getByRole('spinbutton', { name: 'Speed, Machine 5' }), '7.5');
                fill(setpointOf(dialog).getByRole('textbox', { name: 'Items per Second' }), '3');
                pickPart(dialog, PART_1);
                await within(dialog).findByText('Section 1 picked: 4 machines');
                expect(itemOf(dialog)).toBe(whole_item);
                pickPart(dialog, PART_2);
                await within(dialog).findByText('Section 2 picked: 3 machines');
                expect(itemOf(dialog)).toBe(whole_item);
                expect(setpointOf(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' }).value).toBe('3');
                // entity 100 is machine 5 of the whole paste; its typed speed is still on it
                expect(within(inSettings(dialog).getByRole('group', { name: 'Machine values' })).getByRole<HTMLInputElement>('spinbutton', { name: 'Speed, Machine 5' }).value).toBe('7.5');
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                fireEvent.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
                expect(next.setpoint.items_per_second).toBe(3);
                expect(next.machines.map(machine => machine.crafting_speed)).toContain(7.5);
            });

            it('moves an untyped setpoint to the suggestion of each selection', async () => {
                settleEverySelection();
                Render();
                await act(async () => { await pasteText(made); });
                const dialog = await dialogOpen();
                await inScope(dialog).findByRole('radiogroup', { name: 'Section to clock' });
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                const whole_item = itemOf(dialog);
                pickPart(dialog, PART_1);
                await within(dialog).findByText('Section 1 picked: 4 machines');
                await vi.waitFor(() => expect(itemOf(dialog)).toMatch(/advanced.circuit/i));
                pickPart(dialog, PART_2);
                await within(dialog).findByText('Section 2 picked: 3 machines');
                await vi.waitFor(() => expect(itemOf(dialog)).toMatch(/chemical.science/i));
                pickPart(dialog, 'The whole paste (7 machines)');
                await within(dialog).findByText('The whole paste: 7 machines');
                await vi.waitFor(() => expect(itemOf(dialog)).toBe(whole_item));
            });
        });

        it('ends the box on Escape and keeps the dialog, its selection and its answers; a second Escape cancels as before', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            await user.click(await inScope(dialog).findByRole('radio', { name: PART_2 }));
            await within(dialog).findByText('Section 2 picked: 3 machines');
            const toggle = within(dialog).getByRole('button', { name: 'Draw a box' });
            await user.click(toggle);
            expect(toggle.getAttribute('aria-pressed')).toBe('true');
            await user.keyboard('{Escape}');
            // the box mode is off, and the dialog, the selection and the question rows are as they were
            expect(screen.queryByRole('dialog', { name: 'Confirm Import from Factorio' })).not.toBeNull();
            expect(within(dialog).getByRole('button', { name: 'Draw a box' }).getAttribute('aria-pressed')).toBe('false');
            expect(within(dialog).getByText('Section 2 picked: 3 machines')).toBeDefined();
            expect(radio(dialog, PART_2).checked).toBe(true);
            // with the mode off, Escape cancels the paste
            await user.keyboard('{Escape}');
            await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Confirm Import from Factorio' })).toBeNull());
            expect(props.onApplyPaste).not.toHaveBeenCalled();
        });

        it('asks Plan as of the cut\'s config and returns it to the whole build when the selection changes', async () => {
            answerWithSplits([2], cutBlueprintAnswer);
            const plain = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return plain(query);
                const { selection, answers } = query.inputs;
                const settled = selection ? answersOf(selection[0] === part1[0] ? part1 : part2) : {};
                return plain({ ...query, inputs: { ...query.inputs, answers: { ...settled, ...answers } } });
            });
            Render();
            await act(async () => { await pasteText(made); });
            const dialog = await dialogOpen();
            const panel = within(dialog);
            const radio_input = { selector: 'input[type="radio"]' };
            const split_label = /groups? × 2 copies/;
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            onTestFinished(() => { vi.useRealTimers(); });
            // Run the existing Plan as debounce for each cut, then flush its real reply.
            const checkPlan = () => act(async () => { await vi.runOnlyPendingTimersAsync(); });
            const checkedMachineCounts = () => asked('repeated-unit-conversion')
                .map(query => (query as Extract<EngineQuery, { kind: 'repeated-unit-conversion' }>).config.machines.length);
            await act(async () => { fireEvent.click(panel.getByLabelText(PART_1, radio_input)); });
            expect(panel.getByText('Section 1 picked: 4 machines')).toBeDefined();
            await checkPlan();
            // the check is of the cut's four machines, not of the paste's seven
            const split = panel.getByLabelText<HTMLInputElement>(split_label, radio_input);
            const configs = checkedMachineCounts();
            expect(configs).toContain(4);
            expect(configs).not.toContain(7);
            await act(async () => { fireEvent.click(split); });
            expect(split.checked).toBe(true);
            await act(async () => { fireEvent.click(panel.getByLabelText(PART_2, radio_input)); });
            expect(panel.getByText('Section 2 picked: 3 machines')).toBeDefined();
            await checkPlan();
            // Three units cannot split in two. Check that Plan as asked about the new cut and hides the refused split.
            expect(checkedMachineCounts()).toContain(3);
            expect(dialog.querySelector('[data-plan-as]')).toBeNull();
            // the choice made for the other section is gone, and Import writes the cut as it is
            expect(panel.queryByLabelText(split_label, radio_input)).toBeNull();
            const import_selected = panel.getByText<HTMLButtonElement>('Import Selected', { selector: 'button' });
            expect(import_selected.disabled).toBe(false);
            fireEvent.click(import_selected);
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].machines).toHaveLength(3);
        });

        it('asks Plan as of the cut\'s ten machines on the first part of a larger paste, not of its twenty-two', async () => {
            const logistic = logisticScaffold.trim();
            const research = JSON.parse(allResearchJson);
            const whole = importBlueprint(logistic, { research, answers: {} }, data);
            if (whole.kind !== 'build') throw new Error('no build');
            const first = whole.units.filter(unit => unit.part === whole.parts[0].key).map(unit => unit.key);
            expect(first).toHaveLength(10);
            const settled = (() => {
                const answers: Record<string, ItemRef | string | null> = {};
                for (let round = 0; round < 20; round++) {
                    const build = importBlueprint(logistic, { research, answers, selection: first }, data);
                    if (build.kind !== 'build' || build.questions.length === 0) break;
                    const previous = { ...answers };
                    for (const question of build.questions) answers[question.key] = question.kind === 'lane-export' ? '10' : question.candidates[0];
                    // Some questions stay open with these answers. Repeating an identical query cannot settle them.
                    if (Object.keys(answers).every(key => answers[key] === previous[key])) break;
                }
                return answers;
            })();
            const read = reuseBlueprintAnswers(blueprintAnswer);
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint'
                ? read({ ...query, inputs: { ...query.inputs, answers: { ...(query.inputs.selection ? settled : {}), ...query.inputs.answers } } }) : incoming);
            Render();
            await act(async () => { await pasteText(logistic); });
            const dialog = await dialogOpen();
            const panel = within(dialog);
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            onTestFinished(() => { vi.useRealTimers(); });
            await act(async () => { fireEvent.click(panel.getByLabelText(/^Section 1:/, { selector: 'input[type="radio"]' })); });
            expect(panel.getByText(/^Section 1 picked: 10 machines/)).toBeDefined();
            await act(async () => { await vi.runOnlyPendingTimersAsync(); });
            const last = asked('repeated-unit-conversion').at(-1) as Extract<EngineQuery, { kind: 'repeated-unit-conversion' }>;
            expect(last.config.machines).toHaveLength(10);
            expect(whole.machines).toHaveLength(22);
        });
    });

    it('opens a blueprint saved as a text file, and a build file as before', async () => {
        const { container } = render(<ConfigImportExport {...props} />);
        const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
        expect(input.accept).toMatch(/\.txt/);
        fireEvent.change(input, { target: { files: [new File([iron], 'iron.txt', { type: 'text/plain' })] } });
        await dialogOpen();
        expect(asked('pasted-blueprint').length).toBeGreaterThan(0);
        expect(asked('config-file')).toEqual([]);
    });

    describe('the machine rows', () => {
        const speedFields = (dialog: HTMLElement) => within(inSettings(dialog).getByRole('group', { name: 'Machine values' })).getAllByRole<HTMLInputElement>('spinbutton', { name: /^Speed, / });
        /** The machine name a row's fields carry after "Speed, " or "Productivity, " */
        const rowOf = (field: string) => field.replace(/^(Speed|Productivity), /, '');
        const UNIT_VALUES_NOTE = 'Machine values after import. A change applies to that machine in every copy.';

        it('list only the kept unit\'s machines when a split is chosen, and the whole build\'s again on Whole build', async () => {
            answerWithSplits([2]);
            const { user } = Render();
            await pasteText(twoUnitScaffold.trim());
            const dialog = await dialogOpen();
            const whole = await inSettings(dialog).findByRole('radio', { name: 'Whole build: 2 machines' });
            expect(speedFields(dialog)).toHaveLength(2);
            await user.click(inSettings(dialog).getByRole('radio', { name: '1 group × 2 copies: 1 machines' }));
            expect(dialog.textContent).toContain('Copies 1 → 2.');
            expect(speedFields(dialog).map(field => field.getAttribute('aria-label'))).toEqual(['Speed, Machine 1']);
            expect(dialog.textContent).toContain(UNIT_VALUES_NOTE);
            await user.click(whole);
            expect(speedFields(dialog)).toHaveLength(2);
            expect(dialog.textContent).not.toContain(UNIT_VALUES_NOTE);
        });

        describe('of two copies of a unit of two machines', () => {
            const unit_plan = '1 group × 2 copies: 2 machines';

            it('list the 2 machines of the kept unit, numbered as the List numbers them after import', async () => {
                answerWithSplits([2]);
                const { user } = Render();
                await pasteText(circuitCopies(2));
                const dialog = await dialogOpen();
                await inSettings(dialog).findByRole('radio', { name: 'Whole build: 4 machines' });
                expect(speedFields(dialog)).toHaveLength(4);
                await user.click(inSettings(dialog).getByRole('radio', { name: unit_plan }));
                const labels = speedFields(dialog).map(field => rowOf(field.getAttribute('aria-label')!));
                expect(labels).toHaveLength(2);
                await user.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
                expect(next.machines.map(machine => machine.recipe?.name)).toEqual(['copper-cable', 'electronic-circuit']);
                expect(labels).toEqual(next.machines.map(machine => `Machine ${machine.id}`));
            });

            it('keep the unit plan when a value is changed, and import it on that machine only', async () => {
                answerWithSplits([2]);
                const { user } = Render();
                await pasteText(circuitCopies(2));
                const dialog = await dialogOpen();
                await inSettings(dialog).findByRole('radio', { name: 'Whole build: 4 machines' });
                await user.click(inSettings(dialog).getByRole('radio', { name: unit_plan }));
                const values = inSettings(dialog).getByRole('group', { name: 'Machine values' });
                const before = within(values).getAllByRole<HTMLInputElement>('spinbutton', { name: /^Speed, / }).map(field => Number(field.value));
                await typeInto(user, inSettings(values).getByRole('spinbutton', { name: 'Speed, Machine 2' }), '2.5');
                // the plan stays chosen and the list stays the unit's, with the value typed
                expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: unit_plan }).checked).toBe(true);
                expect(speedFields(dialog)).toHaveLength(2);
                expect(inSettings(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'Speed, Machine 2' }).value).toBe('2.5');
                await user.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
                expect(next.setpoint.copies).toBe(2);
                expect(next.machines.map(machine => machine.crafting_speed)).toEqual([before[0], 2.5]);
            });

            /** Pastes the mock, chooses the unit plan and types a speed over its Machine 2; gives the whole build's speeds before */
            async function typedUnderThePlan(user: ReturnType<typeof userEvent.setup>) {
                await pasteText(circuitCopies(2));
                const dialog = await dialogOpen();
                await inSettings(dialog).findByRole('radio', { name: 'Whole build: 4 machines' });
                const whole = speedFields(dialog).map(field => Number(field.value));
                await user.click(inSettings(dialog).getByRole('radio', { name: unit_plan }));
                await typeInto(user, inSettings(dialog).getByRole('spinbutton', { name: 'Speed, Machine 2' }), '2.5');
                return { dialog, whole };
            }

            it('write a value typed under the plan to that machine in every copy when Whole build is chosen', async () => {
                answerWithSplits([2]);
                const { user } = Render();
                const { dialog, whole } = await typedUnderThePlan(user);
                await user.click(inSettings(dialog).getByRole('radio', { name: 'Whole build: 4 machines' }));
                // machine 2 of the unit is machine 2 of the first copy and machine 4 of the second
                await vi.waitFor(() => expect(speedFields(dialog).map(field => Number(field.value))).toEqual([whole[0], 2.5, whole[2], 2.5]));
                await user.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
                expect(next.setpoint.copies).toBe(1);
                expect(next.machines.map(machine => machine.crafting_speed)).toEqual([whole[0], 2.5, whole[2], 2.5]);
            });

            it('drop a value typed under the plan when another change clears the plan', async () => {
                answerWithSplits([2]);
                const { user } = Render();
                const { dialog, whole } = await typedUnderThePlan(user);
                // a category checkbox clears the plan, as every change of what is imported does
                await user.click(inSettings(dialog).getByRole('checkbox', { name: /^Inserters \(/ }));
                await user.click(inSettings(dialog).getByRole('checkbox', { name: /^Inserters \(/ }));
                // the plan is checked again for the changed preview: it comes back on Whole build
                expect((await inSettings(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 4 machines' })).checked).toBe(true);
                expect(speedFields(dialog).map(field => Number(field.value))).toEqual(whole);
                await user.click(apply());
                expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].machines.map(machine => machine.crafting_speed)).toEqual(whole);
            });
        });

        it('keep the split when a value is edited after it is chosen, and import the unit with that value', async () => {
            answerWithSplits([2]);
            const { user } = Render();
            await pasteText(twoUnitScaffold.trim());
            const dialog = await dialogOpen();
            const whole = await inSettings(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 2 machines' });
            const split = inSettings(dialog).getByRole<HTMLInputElement>('radio', { name: '1 group × 2 copies: 1 machines' });
            await user.click(split);
            expect([whole.checked, split.checked]).toEqual([false, true]);
            const [only] = speedFields(dialog);
            const asks = asked('pasted-blueprint').length;
            await typeInto(user, only, '7.5');
            expect(only.value).toBe('7.5');
            const radio = (name: string) => within(dialog).getByRole<HTMLInputElement>('radio', { name }).checked;
            expect([radio('Whole build: 2 machines'), radio('1 group × 2 copies: 1 machines')]).toEqual([false, true]);
            // no new ask of the paste: the change is the unit's
            expect(asked('pasted-blueprint')).toHaveLength(asks);
            await user.click(apply());
            const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(next.machines.map(machine => machine.crafting_speed)).toEqual([7.5]);
            expect(next.inserters).toHaveLength(3);
            expect(next.setpoint.copies).toBe(2);
        });
    });

    // ---------------------------------------------------------------- what stops an import, and why

    describe('what stops an import', () => {
        const IMPORT_HEADING = 'This paste cannot be imported yet:';
        const CLOCK_HEADING = 'After import, the clock generator refuses this build:';
        const importAlert = () => screen.queryByRole('alert', { name: IMPORT_HEADING });
        const clockAlert = () => screen.queryByRole('alert', { name: CLOCK_HEADING });
        /** The text of the elements that describe Import Selected */
        const description = () => {
            const ids = apply().getAttribute('aria-describedby');
            expect(ids).not.toBeNull();
            return ids!.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ');
        };
        /** Checks that the description of Import Selected names the text once: the footer line beside it is the one repeat */
        const describedOnce = (text: string) => expect(description().split(text).length - 1).toBe(1);
        const blueprintOf = (entities: object[]) => encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never);
        const plates = (item: string) => ({ infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: item, count: 50, mode: 'at-least' }] } });
        /** Fixture a of the output lines: a drop from an infinity chest onto a curve that joins a straight belt, whose loader ends in an unfiltered infinity chest */
        const lineMock = () => blueprintOf([
            { entity_number: 1, name: 'turbo-transport-belt', position: { x: 0.5, y: 0.5 }, direction: 4 },
            { entity_number: 2, name: 'turbo-transport-belt', position: { x: 1.5, y: 0.5 }, direction: 4 },
            { entity_number: 3, name: 'turbo-transport-belt', position: { x: 2.5, y: 0.5 }, direction: 4 },
            { entity_number: 4, name: 'turbo-loader', position: { x: 4, y: 0.5 }, direction: 4, type: 'input' },
            { entity_number: 5, name: 'infinity-chest', position: { x: 5.5, y: 0.5 }, infinity_settings: { remove_unfiltered_items: true } },
            { entity_number: 6, name: 'turbo-transport-belt', position: { x: 0.5, y: 1.5 }, direction: 4 },
            { entity_number: 7, name: 'turbo-transport-belt', position: { x: 1.5, y: 1.5 }, direction: 0 },
            { entity_number: 8, name: 'stack-inserter', position: { x: 0.5, y: 2.5 }, direction: 8 },
            { entity_number: 9, name: 'infinity-chest', position: { x: 0.5, y: 3.5 }, ...plates('iron-plate') },
        ]);
        /**
         * Two inserters from infinity chests into steel chests (11, 14), an inserter (30) that takes from a left bend into a steel
         * chest, and one (31) that drops iron plates onto the belt before the bend: imported as inserters 1 to 4, inserter 3 with
         * the note of its bend pickup
         */
        const bendMock = () => {
            const kept = (n: number, x: number) => [
                { entity_number: n, name: 'infinity-chest', position: { x, y: 10.5 }, ...plates('iron-plate') },
                // an inserter's direction is the side it picks up from: 0 north, 8 south, 12 west
                { entity_number: n + 1, name: 'fast-inserter', position: { x, y: 11.5 }, direction: 0 },
                { entity_number: n + 2, name: 'steel-chest', position: { x, y: 12.5 } },
            ];
            return blueprintOf([
                ...kept(10, 10.5), ...kept(13, 12.5),
                { entity_number: 1, name: 'transport-belt', position: { x: 0.5, y: 0.5 }, direction: 4 },
                { entity_number: 2, name: 'transport-belt', position: { x: 1.5, y: 0.5 }, direction: 0 },
                { entity_number: 3, name: 'transport-belt', position: { x: 1.5, y: -0.5 }, direction: 0 },
                { entity_number: 30, name: 'fast-inserter', position: { x: 2.5, y: 0.5 }, direction: 12 },
                { entity_number: 33, name: 'steel-chest', position: { x: 3.5, y: 0.5 } },
                { entity_number: 31, name: 'fast-inserter', position: { x: 0.5, y: 1.5 }, direction: 8 },
                { entity_number: 32, name: 'infinity-chest', position: { x: 0.5, y: 2.5 }, ...plates('iron-plate') },
                { entity_number: 34, name: 'steel-chest', position: { x: -0.5, y: 0.5 } },
            ]);
        };
        /** Pastes the text and waits for an Import Selected that is on: no question, no ask out */
        async function pasteReady(text: string) {
            const view = Render();
            await pasteText(text);
            const dialog = await dialogOpen();
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            return { ...view, dialog };
        }
        /** Types copies into the setpoint row, which asks the import again */
        const typeCopies = (dialog: HTMLElement, copies: string) => {
            const field = inSettings(dialog).getByRole('spinbutton', { name: 'Copies' });
            fireEvent.change(field, { target: { value: copies } }); fireEvent.blur(field);
        };
        const untick = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: RegExp) => {
            const box = within(dialog).getByRole<HTMLInputElement>('checkbox', { name });
            if (box.checked) await user.click(box);
        };

        describe('an import cause, one for each condition', () => {
            it('reports progress before the re-ask fails and names the failure afterward', async () => {
                const { dialog } = await pasteReady(twoUnitScaffold.trim());
                let fail!: (error: Error) => void;
                const reply = new Promise((_resolve, reject) => { fail = reject; });
                validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? reply : incoming);
                expect(importAlert()).toBeNull();
                expect(apply().disabled).toBe(false);
                typeCopies(dialog, '3');
                await vi.waitFor(() => expect(apply().disabled).toBe(true));
                describedOnce('Reading the blueprint again…');
                expect(importAlert()).toBeNull();
                fail(new Error('lost'));
                await vi.waitFor(() => expect(importAlert()).not.toBeNull());
                expect(within(importAlert()!).queryByText(BLUEPRINT_FAILED_PROMPT.text)).not.toBeNull();
                describedOnce(BLUEPRINT_FAILED_PROMPT.text);
            });

            it('offers Retry after a failed re-ask, which asks again with the values that were tried', async () => {
                const { dialog, user } = await pasteReady(twoUnitScaffold.trim());
                const real = validate.getMockImplementation()!;
                validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? Promise.reject(new Error('lost')) : real(query));
                typeCopies(dialog, '3');
                await vi.waitFor(() => expect(importAlert()).not.toBeNull());
                const asks = asked('pasted-blueprint').length;
                validate.mockImplementation(real);
                await user.click(within(importAlert()!).getByRole('button', { name: 'Retry' }));
                await vi.waitFor(() => expect(asked('pasted-blueprint').length).toBe(asks + 1));
                expect(lastBlueprintQuery().inputs.setpoint?.copies).toBe(3);
                await vi.waitFor(() => expect(importAlert()?.textContent ?? '').not.toContain(BLUEPRINT_FAILED_PROMPT.text));
                expect(inSettings(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'Copies' }).value).toBe('3');
            });

            it('links the footer cause to what it names: the first open question, or the list of causes', async () => {
                const { user } = Render();
                await pasteText(iron);
                const dialog = await dialogOpen();
                inSettings(dialog);
                const cause = within(dialog).getByRole('button', { name: /^Answer the \d+ open questions?\.$/ });
                await user.click(cause);
                expect(screen.getByRole('button', { name: /^Import settings/ }).getAttribute('aria-pressed')).toBe('false');
                const question = within(screen.getByRole('region', { name: 'Question' }));
                const heading = question.getByRole('heading', { level: 3 });
                expect(document.activeElement).toBe(heading);
                expect(question.getAllByRole('group').length).toBeGreaterThan(0);
                // on the question already, the link takes the focus back to it
                cause.focus();
                await user.click(cause);
                expect(document.activeElement).toBe(heading);
            });

            it('links a cause that is not a question to the list of causes, and is no longer Ready to import', async () => {
                const { dialog, user } = await pasteReady(twoUnitScaffold.trim());
                expect(within(dialog).getByRole('heading', { name: 'Ready to import' })).toBeDefined();
                const real = validate.getMockImplementation()!;
                validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? Promise.reject(new Error('lost')) : real(query));
                typeCopies(dialog, '3');
                await vi.waitFor(() => expect(importAlert()).not.toBeNull());
                await user.click(within(dialog).getByRole('button', { name: BLUEPRINT_FAILED_PROMPT.text }));
                expect(document.activeElement).toBe(within(importAlert()!).getByRole('list'));
                expect(within(dialog).queryByRole('heading', { name: 'Ready to import' })).toBeNull();
                expect(within(dialog).getByRole('heading', { name: 'Import settings' })).toBeDefined();
            });

            it('keeps the open question count as the reason while the re-ask shows progress', async () => {
                Render();
                await pasteText(iron);
                const dialog = await dialogOpen();
                const open = blueprintAnswer(lastBlueprintQuery());
                if (open.kind !== 'build') throw new Error('no build');
                // the mock: questions are open, so their cause is the first one
                expect(open.questions.length).toBeGreaterThan(0);
                const words = `Answer the ${open.questions.length} open question${open.questions.length === 1 ? '' : 's'}.`;
                expect(apply().disabled).toBe(true);
                expect(within(importAlert()!).queryByText(words)).not.toBeNull();
                describedOnce(words);
                validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? new Promise(() => {}) : incoming);
                const asks = asked('pasted-blueprint').length;
                typeCopies(dialog, '3');
                await vi.waitFor(() => expect(asked('pasted-blueprint').length).toBeGreaterThan(asks));
                expect(importAlert()).not.toBeNull();
                expect(within(importAlert()!).queryByText(words)).not.toBeNull();
                expect(within(importAlert()!).queryByText('Reading the blueprint again…')).toBeNull();
                describedOnce('Reading the blueprint again…');
                describedOnce(words);
                expect(screen.queryAllByRole('status').some(it => it.textContent === 'Reading the blueprint again…')).toBe(true);
            });

            it('gives the geometry problem', async () => {
                props.current_form.inserters = [{ id: 1, _uuid: 'kept-drop', source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1, drop: { lane: 1, position: 0.5 } } }];
                const { user, dialog } = await pasteReady(lineMock());
                await untick(user, dialog, /^Inserters \(/);
                // the crossings are acknowledged, so the geometry problem is the one condition left
                await user.click(inSettings(dialog).getByRole('checkbox', { name: /^I understand these parts/ }));
                expect(apply().disabled).toBe(true);
                expect(importAlert()).not.toBeNull();
                expect(within(importAlert()!).queryByText(/^Inserter 1 has an imported drop position tied to its route\./)).not.toBeNull();
                expect(description().match(/Inserter 1 has an imported drop position tied to its route\./g)).toHaveLength(1);
            });

            it('says that the crossings wait for their box', async () => {
                const { user, dialog } = await pasteReady(circuitCopies(1));
                await untick(user, dialog, /^Machines \(/);
                expect(within(dialog).queryByRole('region', { name: 'Cross-category references' })).not.toBeNull();
                expect(apply().disabled).toBe(true);
                expect(importAlert()).not.toBeNull();
                expect(within(importAlert()!).queryByText('Select the box under the entity-number warning.')).not.toBeNull();
                describedOnce('Select the box under the entity-number warning.');
            });

            it('says that nothing is selected', async () => {
                const { user, dialog } = await pasteReady(twoUnitScaffold.trim());
                for (const name of [/^Setpoint$/, /^Machines \(/, /^Drills \(/, /^Inserters \(/, /^Belts \(/, /^Chests \(/]) {
                    const box = within(dialog).queryByRole<HTMLInputElement>('checkbox', { name });
                    if (box && box.checked && !box.disabled) await user.click(box);
                }
                expect(apply().disabled).toBe(true);
                expect(importAlert()).not.toBeNull();
                expect(within(importAlert()!).queryByText('Nothing is selected to import.')).not.toBeNull();
                describedOnce('Nothing is selected to import.');
            });

            it('draws no import alert, and Import is on, where no condition holds (control)', async () => {
                await pasteReady(twoUnitScaffold.trim());
                expect(apply().disabled).toBe(false);
                expect(importAlert()).toBeNull();
            });
        });

        it('draws the import alert first, before the choice and the questions', async () => {
            Render();
            await pasteText(iron);
            const dialog = await dialogOpen();
            const alert = importAlert();
            expect(alert).not.toBeNull();
            const follows = (first: Element, second: Element) => (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
            expect(follows(alert!, within(dialog).getByText(/^Choose what to import\./))).toBe(true);
            expect(follows(alert!, within(dialog).getByRole('region', { name: 'Question' }))).toBe(true);
        });

        describe('a clock cause', () => {
            const BLACKLIST = (id: number) => `Inserter ${id}: \`filter_mode\` "blacklist" is refused: filters that are a blacklist, naming the items an inserter leaves, are out of scope.`;
            const BEND = 'Pickup captured as unsupported (transport-belt: bend). A supported model and a new capture are required before generation.';
            type Recorded = { inserters: { id?: number }[] };
            const inserterIds = (config: unknown) => (config as Recorded).inserters.map((inserter, index) => inserter.id ?? index + 1);

            it('names the inserter the scope refusal names, and leaves Import on', async () => {
                refusals.answer = () => [{ inserter_ids: [2], text: BLACKLIST(2), kind: 'scope' }];
                await pasteReady(circuitCopies(1));
                await vi.waitFor(() => expect(clockAlert()).not.toBeNull());
                expect(within(clockAlert()!).queryByText(BLACKLIST(2))).not.toBeNull();
                expect(apply().disabled).toBe(false);
            });

            it('names each of two refused inserters, a bend capture and a blacklist', async () => {
                refusals.answer = () => [{ inserter_ids: [3], text: BEND, kind: 'capture' }, { inserter_ids: [2], text: BLACKLIST(2), kind: 'scope' }];
                await pasteReady(circuitCopies(1));
                await vi.waitFor(() => expect(clockAlert()).not.toBeNull());
                expect(within(clockAlert()!).queryByText(`Inserter 3: ${BEND}`)).not.toBeNull();
                expect(within(clockAlert()!).queryByText(BLACKLIST(2))).not.toBeNull();
            });

            it('reads the build Import would make: with Inserters unticked, the open build\'s inserters', async () => {
                props.current_form.inserters = [{ id: 4, _uuid: 'open-4', source: { type: 'chest', id: 1 }, sink: { type: 'chest', id: 2 } }];
                refusals.answer = config => inserterIds(config).filter(id => id === 2 || id === 4).map(id => ({ inserter_ids: [id], text: BLACKLIST(id), kind: 'scope' }));
                const { user } = Render();
                await pasteText(circuitCopies(1));
                const dialog = await dialogOpen();
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                await untick(user, dialog, /^Inserters \(/);
                await vi.waitFor(() => expect(refusals.configs.length).toBeGreaterThan(0));
                await vi.waitFor(() => expect(inserterIds(refusals.configs.at(-1))).toEqual([4]));
                await vi.waitFor(() => expect(clockAlert()).not.toBeNull());
                expect(within(clockAlert()!).queryByText(BLACKLIST(4))).not.toBeNull();
                expect(within(clockAlert()!).queryByText(BLACKLIST(2))).toBeNull();
            });

            it('reads the build Import would make: with a split picked, the candidate\'s inserters', async () => {
                answerWithSplits([2]);
                const { user } = Render();
                await pasteText(twoUnitScaffold.trim());
                const dialog = await dialogOpen();
                await user.click(await inSettings(dialog).findByRole('radio', { name: '1 group × 2 copies: 1 machines' }));
                await vi.waitFor(() => expect(refusals.configs.length).toBeGreaterThan(0));
                await vi.waitFor(() => expect((refusals.configs.at(-1) as Recorded).inserters).toHaveLength(3));
            });

            it('gives a bend pickup on a pasted inserter in its note\'s words, and Notes does not repeat that note', async () => {
                refusals.answer = () => [{ inserter_ids: [3], text: BEND, kind: 'capture' }];
                await pasteReady(bendMock());
                const dialog = await dialogOpen();
                await vi.waitFor(() => expect(clockAlert()).not.toBeNull());
                expect(within(clockAlert()!).queryByText('Inserter 3: this belt bend pickup is not supported.')).not.toBeNull();
                const notes = within(dialog).queryByRole('region', { name: 'Notes' });
                expect(notes?.querySelector('[data-note="pickup:bend"]') ?? null).toBeNull();
            });
        });

        describe('what the import leaves out', () => {
            const southBelt = (n: number, y: number) => ({ entity_number: n, name: 'transport-belt', position: { x: 0.5, y }, direction: 8 });
            /**
             * While its lane question is open: an inserter (1) that drops onto nothing, a line (3 to 6) held back by the question with
             * the inserter (7) that takes from it, a line (9, 10) no lane flow reaches, an inserter (11) of direction 1, a steel chest
             * (12) whose machine takes two items, and a chest (15) nothing touches
             */
            const fault2 = () => blueprintOf([
                { entity_number: 1, name: 'fast-inserter', position: { x: 10.5, y: 0.5 }, direction: 0 },
                { entity_number: 2, name: 'infinity-chest', position: { x: 10.5, y: -0.5 }, ...plates('iron-plate') },
                southBelt(3, 0.5), southBelt(4, 1.5), southBelt(5, 2.5), southBelt(6, 3.5),
                { entity_number: 7, name: 'stack-inserter', position: { x: 1.5, y: 0.5 }, direction: 12 },
                { entity_number: 8, name: 'assembling-machine-3', position: { x: 3.5, y: 0.5 }, recipe: 'logistic-science-pack' },
                { entity_number: 9, name: 'transport-belt', position: { x: 20.5, y: 0.5 }, direction: 4 },
                { entity_number: 10, name: 'transport-belt', position: { x: 21.5, y: 0.5 }, direction: 4 },
                { entity_number: 11, name: 'fast-inserter', position: { x: 30.5, y: 0.5 }, direction: 1 },
                { entity_number: 12, name: 'steel-chest', position: { x: 40.5, y: -0.5 } },
                { entity_number: 13, name: 'fast-inserter', position: { x: 40.5, y: 0.5 }, direction: 0 },
                { entity_number: 14, name: 'assembling-machine-2', position: { x: 40.5, y: 2.5 }, recipe: 'electronic-circuit' },
                { entity_number: 15, name: 'wooden-chest', position: { x: 50.5, y: 0.5 } },
            ]);
            const row = (dialog: HTMLElement, category: string) => dialog.querySelector<HTMLElement>(`[data-paste-category="${category}"]`)!;

            it('names what each row leaves out, with counts and reasons, while the lane question is open', async () => {
                Render();
                await pasteText(fault2());
                const dialog = await dialogOpen();
                const open = blueprintAnswer(lastBlueprintQuery());
                if (open.kind !== 'build') throw new Error('no build');
                expect(open.questions.length).toBeGreaterThan(0);
                const inserters = within(row(dialog, 'inserters'));
                expect(inserters.queryByText(/^4 of the 4 read are not imported: 1 wait for an answer, /)).not.toBeNull();
                const line = inserters.getByText(/read are not imported/).textContent!;
                expect(line).toContain('1 left out: it drops onto the ground');
                expect(line).toContain('1 left out: it takes from nothing the site reads');
                // the inserter of direction 1 is counted once, under its geometry note
                const counts = [...line.matchAll(/(?:: |, )(\d+) /g)].map(match => Number(match[1]));
                expect(counts.reduce((sum, n) => sum + n, 0)).toBe(4);
                const belts = within(row(dialog, 'belts'));
                expect(belts.queryByText('2 of the 2 read are not imported: 1 wait for an answer, 1 left out: nothing the site reads moves on it.')).not.toBeNull();
                // the chests: the infinity chest is imported, the steel chest is left out; the untouched chest is not read
                const chests = within(row(dialog, 'chests'));
                expect(chests.queryByText('1 of the 2 read are not imported: 1 left out: the site does not know the one item it holds.')).not.toBeNull();
            });

            it('draws no left-out line for a split\'s candidate or for an unticked category (control)', async () => {
                answerWithSplits([2]);
                const { user } = Render();
                await pasteText(twoUnitScaffold.trim());
                const dialog = await dialogOpen();
                await user.click(await inSettings(dialog).findByRole('radio', { name: '1 group × 2 copies: 1 machines' }));
                expect(dialog.textContent).toContain('Machines 2 → 1.');
                expect(within(row(dialog, 'machines')).queryByText(/read are not imported/)).toBeNull();
                cleanup();
                const next = Render();
                await pasteText(bendMock());
                const other = await dialogOpen();
                await untick(next.user, other, /^Inserters \(/);
                expect(within(row(other, 'inserters')).queryByText(/read are not imported/)).toBeNull();
            });
        });

        describe('the setpoint row over an open build\'s setpoint', () => {
            const A = fixtureItem('iron-gear-wheel'), B = fixtureItem('copper-cable');
            /** The paste's own answer, with the suggestion B at 3/s, lowered to what Belt 1 carries from the 4.5/s its machines make */
            const answerB = () => validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return incoming;
                const answer = blueprintAnswer(query);
                return answer.kind === 'problem' ? answer : { ...answer, suggested_target: Option.some({
                    target: { item: B, items_per_second: 3, copies: 1 }, source: 'inferred', belt_limit: { belt_id: 1, machines_per_second: 4.5 } }) };
            });
            const askedItems = () => asked('pasted-blueprint').map(query => (query as Extract<EngineQuery, { kind: 'pasted-blueprint' }>).inputs.setpoint?.item);
            const openSetpoint = () => {
                props.current_form.setpoint = { item: A, items_per_second: 2.5, copies: 1 };
                props.target = props.current_form.setpoint;
            };
            const rowOf = (dialog: HTMLElement) => within(inSettings(dialog).getByRole('group', { name: 'Setpoint' }));

            it('starts from the paste\'s suggestion, and asks with the item that holds after import', async () => {
                openSetpoint();
                answerB();
                const { user } = Render();
                await pasteText(bendMock());
                const dialog = await dialogOpen();
                const setpoint = rowOf(dialog);
                expect(setpoint.getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toMatch(/copper.cable/i);
                const rate = setpoint.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' }).value;
                expect(rate).toBe('3');
                expect(rate).not.toBe('2.5');
                expect(rate).not.toBe('4.5');
                const caption = dialog.querySelector('#paste-target-caption')?.textContent ?? '';
                expect(caption).toContain('Estimated from the imported machines, lowered to what Belt 1 carries. The machines make up to 4.5/s.');
                expect(setpoint.getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(false);
                expect(askedItems()).toEqual([A]);
                await user.click(setpoint.getByRole('checkbox', { name: 'Setpoint' }));
                await vi.waitFor(() => expect(askedItems()).toHaveLength(2));
                await user.click(setpoint.getByRole('checkbox', { name: 'Setpoint' }));
                await vi.waitFor(() => expect(askedItems()).toHaveLength(3));
                expect(askedItems()).toEqual([A, B, A]);
            });

            it('asks with B once a rate edit ticks the row', async () => {
                openSetpoint();
                answerB();
                Render();
                await pasteText(bendMock());
                const dialog = await dialogOpen();
                const setpoint = rowOf(dialog);
                expect(setpoint.getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toMatch(/copper.cable/i);
                const rate = setpoint.getByRole('textbox', { name: 'Items per Second' });
                fireEvent.change(rate, { target: { value: '2' } }); fireEvent.blur(rate);
                await vi.waitFor(() => expect(askedItems()).toHaveLength(2));
                expect(askedItems()).toEqual([A, B]);
                expect(setpoint.getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toMatch(/copper.cable/i);
            });

            it('keeps the open build\'s setpoint when the row stays unticked (control)', async () => {
                openSetpoint();
                answerB();
                const { user } = Render();
                await pasteText(bendMock());
                await dialogOpen();
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                await user.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
                expect(next.setpoint).toMatchObject({ item: A, items_per_second: 2.5, copies: 1 });
            });

            it('asks with the open build\'s item once the ticked row is cleared, as Apply then keeps it', async () => {
                openSetpoint();
                answerB();
                const { user } = Render();
                await pasteText(bendMock());
                const dialog = await dialogOpen();
                const setpoint = rowOf(dialog);
                await user.click(setpoint.getByRole('checkbox', { name: 'Setpoint' }));
                await vi.waitFor(() => expect(askedItems()).toHaveLength(2));
                await user.click(setpoint.getByRole('button', { name: 'Setpoint item' }));
                await user.click(within(screen.getByRole('dialog', { name: /^Choose an item/ })).getByRole('button', { name: 'Clear item' }));
                expect(setpoint.getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toBe('');
                await vi.waitFor(() => expect(askedItems()).toHaveLength(3));
                expect(askedItems()).toEqual([A, B, A]);
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                await user.click(apply());
                expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint).toMatchObject({ item: A, items_per_second: 2.5 });
            });

            describe('a paste with no suggestion', () => {
                /** Pastes the bend mock, which has no machine, over the open setpoint, and checks that its answer suggests nothing */
                async function pasteNoSuggestion() {
                    openSetpoint();
                    const view = Render();
                    await pasteText(bendMock());
                    const dialog = await dialogOpen();
                    const open = blueprintAnswer(lastBlueprintQuery());
                    if (open.kind !== 'build') throw new Error('no build');
                    expect(Option.toNullable(open.suggested_target)).toBeNull();
                    return { ...view, dialog, setpoint: rowOf(dialog) };
                }

                it('shows an empty setpoint and uses the open build’s item for a Copies edit', async () => {
                    const { dialog, setpoint } = await pasteNoSuggestion();
                    expect(setpoint.getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value).toBe('');
                    expect(setpoint.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' }).value).not.toBe('2.5');
                    expect(dialog.querySelector('#paste-target-caption')).toBeNull();
                    expect(within(dialog).queryByRole('group', { name: 'Plan as' })).toBeNull();
                    expect(asked('repeated-unit-structure')).toEqual([]);
                    expect(askedItems()).toEqual([A]);
                    typeCopies(dialog, '2');
                    await vi.waitFor(() => expect(askedItems()).toHaveLength(2));
                    expect(askedItems()).toEqual([A, A]);
                });
            });

            describe('a section with no suggestion', () => {
                /** Two clockable sections and a standalone machine with no recipe */
                const sectioned = () => {
                    const plates = (name: string) => ({ infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name, count: 50, mode: 'at-least' }] } });
                    return encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [
                        { entity_number: 1, name: 'infinity-chest', position: { x: 0.5, y: -0.5 }, ...plates('copper-plate') },
                        { entity_number: 2, name: 'fast-inserter', position: { x: 0.5, y: 0.5 }, direction: 0 },
                        { entity_number: 3, name: 'assembling-machine-2', position: { x: 0.5, y: 2.5 }, recipe: B.name },
                        { entity_number: 4, name: 'fast-inserter', position: { x: 0.5, y: 4.5 }, direction: 0 },
                        { entity_number: 5, name: 'steel-chest', position: { x: 0.5, y: 5.5 } },
                        { entity_number: 6, name: 'electric-furnace', position: { x: 30.5, y: 2.5 }, recipe: 'copper-plate' },
                        { entity_number: 7, name: 'infinity-chest', position: { x: 30.5, y: -0.5 }, ...plates('copper-ore') },
                        { entity_number: 8, name: 'fast-inserter', position: { x: 30.5, y: 0.5 }, direction: 0 },
                        { entity_number: 9, name: 'fast-inserter', position: { x: 30.5, y: 4.5 }, direction: 0 },
                        { entity_number: 10, name: 'steel-chest', position: { x: 30.5, y: 5.5 } },
                        { entity_number: 11, name: 'assembling-machine-2', position: { x: 40.5, y: 2.5 } },
                    ] } } as never);
                };
                const NO_SUGGESTION = /^Section 2: 1 machine/, CABLE = /^Section 1: 1 machine/, WHOLE = /^The whole paste/;
                beforeEach(() => {
                    validate.mockImplementation(async (query: EngineQuery) => {
                        if (query.kind !== 'pasted-blueprint') return incoming;
                        const answer = blueprintAnswer(query);
                        // Exercise a missing suggestion on a section that still imports its real machine and inserters.
                        return answer.kind === 'build' && query.inputs.selection?.includes(6)
                            ? { ...answer, suggested_target: Option.none } : answer;
                    });
                });
                const itemOf = (dialog: HTMLElement) => rowOf(dialog).getByRole<HTMLInputElement>('button', { name: 'Setpoint item' }).value;
                const rateOf = (dialog: HTMLElement) => rowOf(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
                const captionOf = (dialog: HTMLElement) => dialog.querySelector('#paste-target-caption');
                const settled = (dialog: HTMLElement) => vi.waitFor(() => expect(within(dialog).queryAllByText('Reading the blueprint again…')).toHaveLength(0));
                /** Picks a section and waits until the dialog shows the engine's answer for it */
                async function pick(dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>, name: RegExp, status: string) {
                    await user.click(inScope(dialog).getByRole('radio', { name }));
                    await within(dialog).findByText(status);
                    await settled(dialog);
                }
                /** Ticks the setpoint row where it can be ticked (an empty row cannot), and waits for the ask that can follow */
                async function tickRow(dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) {
                    const tick = rowOf(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
                    if (!tick.checked && !tick.disabled) await user.click(tick);
                    await settled(dialog);
                }
                /** Pastes the two sections, over the open setpoint where `open`, and ticks the setpoint row */
                async function pasteSections(open: boolean) {
                    if (open) openSetpoint();
                    const view = Render();
                    await pasteText(sectioned());
                    const dialog = await dialogOpen();
                    await inScope(dialog).findByRole('radiogroup', { name: 'Section to clock' });
                    await tickRow(dialog, view.user);
                    return { ...view, dialog };
                }
                const keptSetpoint = (open: boolean) => open ? { item: A, items_per_second: 2.5, copies: 1 } : createDefaultConfig().setpoint;
                const OVER = [['over an open build\'s setpoint', true], ['over a build with no setpoint', false]] as const;

                it('offers the two clockable sections and keeps the machine with no recipe in the layout', async () => {
                    const { dialog } = await pasteSections(true);
                    const picker = inScope(dialog).getByRole('radiogroup', { name: 'Section to clock' });
                    expect(within(picker).getAllByRole('radio')).toHaveLength(3);
                    expect([...dialog.querySelectorAll('[data-not-clocked]')].map(item => item.textContent)).toEqual([expect.stringMatching(/not clocked: it has no recipe/)]);
                });

                it.each(OVER)('clears the row when the section suggests nothing, %s, and keeps the build\'s setpoint', async (_name, open) => {
                    const { user, dialog } = await pasteSections(open);
                    expect(itemOf(dialog)).toMatch(/copper.cable/i);
                    await pick(dialog, user, NO_SUGGESTION, 'Section 2 picked: 1 machine');
                    expect(itemOf(dialog)).toBe('');
                    expect(rateOf(dialog).value).not.toBe('3');
                    expect(captionOf(dialog)).toBeNull();
                    await vi.waitFor(() => expect(apply().disabled).toBe(false));
                    await user.click(apply());
                    expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint).toEqual(keptSetpoint(open));
                });

                it.each(OVER)('clears the row when the whole paste suggests nothing after a section that did, %s, and Import keeps the build\'s setpoint', async (_name, open) => {
                    validate.mockImplementation(async (query: EngineQuery) => {
                        if (query.kind !== 'pasted-blueprint') return incoming;
                        const answer = blueprintAnswer(query);
                        return answer.kind === 'build' && !query.inputs.selection ? { ...answer, suggested_target: Option.none } : answer;
                    });
                    const { user, dialog } = await pasteSections(open);
                    expect(itemOf(dialog)).toBe('');
                    await pick(dialog, user, CABLE, 'Section 1 picked: 1 machine');
                    expect(itemOf(dialog)).toMatch(/copper.cable/i);
                    await tickRow(dialog, user);
                    expect(rowOf(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(true);
                    await pick(dialog, user, WHOLE, 'The whole paste: 2 machines');
                    expect(itemOf(dialog)).toBe('');
                    expect(captionOf(dialog)).toBeNull();
                    await vi.waitFor(() => expect(apply().disabled).toBe(false));
                    await user.click(apply());
                    expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint).toEqual(keptSetpoint(open));
                });

                it('follows the whole paste\'s suggestion again when it is picked after that section, and imports it (control)', async () => {
                    const { user, dialog } = await pasteSections(true);
                    await pick(dialog, user, NO_SUGGESTION, 'Section 2 picked: 1 machine');
                    await pick(dialog, user, WHOLE, 'The whole paste: 2 machines');
                    expect(itemOf(dialog)).toMatch(/copper.cable/i);
                    expect(captionOf(dialog)).not.toBeNull();
                    await vi.waitFor(() => expect(apply().disabled).toBe(false));
                    await user.click(apply());
                    expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint).toMatchObject({ item: B, items_per_second: 3 });
                });

                it('keeps a typed setpoint on that section, and imports it (control)', async () => {
                    const { user, dialog } = await pasteSections(true);
                    await typeInto(user, rateOf(dialog), '2');
                    await settled(dialog);
                    await pick(dialog, user, NO_SUGGESTION, 'Section 2 picked: 1 machine');
                    expect(itemOf(dialog)).toMatch(/copper.cable/i);
                    expect(rateOf(dialog).value).toBe('2');
                    await vi.waitFor(() => expect(apply().disabled).toBe(false));
                    await user.click(apply());
                    expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint).toMatchObject({ item: B, items_per_second: 2 });
                });

                it('empties the item but keeps a rate typed while that section\'s answer is out, as an answer\'s item does, and asks with the item that holds', async () => {
                    const { user, dialog } = await pasteSections(true);
                    let release!: () => void;
                    const held = new Promise<void>(resolve => { release = resolve; });
                    const worker = validate.getMockImplementation()!;
                    validate.mockImplementation(async (query: EngineQuery) => { if (query.kind === 'pasted-blueprint' && query.inputs.selection) await held; return worker(query); });
                    await user.click(inScope(dialog).getByRole('radio', { name: NO_SUGGESTION }));
                    expect(lastBlueprintQuery().inputs.selection).toBeDefined();
                    await typeInto(user, rateOf(dialog), '2');
                    await act(async () => { release(); await held; });
                    await inScope(dialog).findByText('Section 2 picked: 1 machine');
                    await settled(dialog);
                    expect(itemOf(dialog)).toBe('');
                    expect(rateOf(dialog).value).toBe('2');
                    // the import is asked last with the open build's item, which holds after import
                    expect(askedItems().at(-1)).toEqual(A);
                    await vi.waitFor(() => expect(apply().disabled).toBe(false));
                    await user.click(apply());
                    expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint).toEqual(keptSetpoint(true));
                });

                describe('returning to the whole paste from the section with no suggestion', () => {
                    async function pasteEmptySection(ticked = false) {
                        openSetpoint();
                        const view = Render();
                        await pasteText(sectioned());
                        const dialog = await dialogOpen();
                        await inScope(dialog).findByRole('radiogroup', { name: 'Section to clock' });
                        expect(rowOf(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(false);
                        if (ticked) await tickRow(dialog, view.user);
                        await pick(dialog, view.user, NO_SUGGESTION, 'Section 2 picked: 1 machine');
                        expect(itemOf(dialog)).toBe('');
                        return { ...view, dialog };
                    }

                    it.each([
                        { when: 'before', ticked: false },
                        { when: 'during', ticked: false },
                        { when: 'during', ticked: true },
                        { when: 'after', ticked: false },
                    ])('asks and imports with Iron gear wheel when picked $when the re-read (initially ticked: $ticked)', async ({ when, ticked }) => {
                        props.item_names = [A.name, B.name];
                        const { user, dialog } = await pasteEmptySection(ticked);
                        const chooseGear = async () => {
                            await pickItem(user, rowOf(dialog).getByRole('button', { name: 'Setpoint item' }), A.name, A.name);
                            expect(itemOf(dialog)).toBe(A.name);
                            expect(rowOf(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(true);
                        };
                        const before_read = askedItems().length;
                        if (when === 'before') await chooseGear();

                        let release!: () => void;
                        const held = new Promise<void>(resolve => { release = resolve; });
                        const worker = validate.getMockImplementation()!;
                        validate.mockImplementation(async (query: EngineQuery) => {
                            if (query.kind === 'pasted-blueprint') await held;
                            return worker(query);
                        });
                        try {
                            await user.click(inScope(dialog).getByRole('radio', { name: WHOLE }));
                            await within(dialog).findByText('Reading the blueprint again…');
                            expect(apply().disabled).toBe(true);
                            if (when === 'during') await chooseGear();
                            expect(askedItems().slice(before_read)).toEqual([A]);
                        } finally {
                            await act(async () => { release(); await held; });
                        }
                        await inScope(dialog).findByText('The whole paste: 2 machines', { exact: true });
                        await settled(dialog);
                        if (when === 'after') await chooseGear();

                        const shown_item = itemOf(dialog);
                        await vi.waitFor(() => expect(apply().disabled).toBe(false));
                        await user.click(apply());
                        expect({
                            shownItem: shown_item,
                            askedItems: askedItems().slice(before_read),
                            appliedItem: vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint.item,
                        }).toEqual({ shownItem: A.name, askedItems: [A], appliedItem: A });
                    });

                    /** The row, the last ask and what Apply writes: all with the whole paste's item B, at the typed 2/s */
                    async function expectOneItem(dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) {
                        expect(itemOf(dialog)).toMatch(/copper.cable/i);
                        expect(rateOf(dialog).value).toBe('2');
                        expect(rowOf(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(true);
                        expect(askedItems().at(-1)).toEqual(B);
                        await vi.waitFor(() => expect(apply().disabled).toBe(false));
                        await user.click(apply());
                        const applied = vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint;
                        expect(applied).toMatchObject({ item: B, items_per_second: 2 });
                        expect(askedItems().at(-1)).toEqual(applied.item);
                    }

                    it('asks again with the item the answer puts in the row, where the rate was typed while that answer was out', async () => {
                        const { user, dialog } = await pasteEmptySection();
                        let release!: () => void;
                        const held = new Promise<void>(resolve => { release = resolve; });
                        const worker = validate.getMockImplementation()!;
                        validate.mockImplementation(async (query: EngineQuery) => { if (query.kind === 'pasted-blueprint') await held; return worker(query); });
                        await user.click(inScope(dialog).getByRole('radio', { name: WHOLE }));
                        await within(dialog).findByText('Reading the blueprint again…');
                        const asks = askedItems().length;
                        expect(askedItems().at(-1)).toEqual(A);
                        await typeInto(user, rateOf(dialog), '2');
                        // the typed rate ticks the empty row, and the item that holds is still the open build's: no new ask yet
                        expect(askedItems()).toHaveLength(asks);
                        await act(async () => { release(); await held; });
                        await inScope(dialog).findByText('The whole paste: 2 machines', { exact: true });
                        await settled(dialog);
                        await expectOneItem(dialog, user);
                    });

                    it('asks with the item in the row, where the rate was typed after that answer (control)', async () => {
                        const { user, dialog } = await pasteEmptySection();
                        await pick(dialog, user, WHOLE, 'The whole paste: 2 machines');
                        expect(askedItems().at(-1)).toEqual(A);
                        await typeInto(user, rateOf(dialog), '2');
                        await settled(dialog);
                        await expectOneItem(dialog, user);
                    });
                });
            });
        });
    });
});

it('only opens the most recently chosen file, even if the first read finishes last', async () => {
    props.onEntryStart = vi.fn();
    const { container } = Render();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    let finish!: (text: string) => void;
    const first = new File([], 'first.json');
    vi.spyOn(first, 'text').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    fireEvent.change(input, { target: { files: [first] } });
    expect(props.onEntryStart).toHaveBeenCalledOnce();
    const second = new File(['{"format":2,"setpoint":{}}'], 'second.json');
    await act(async () => { fireEvent.change(input, { target: { files: [second] } }); });
    expect(props.onImport).toHaveBeenCalledOnce();
    await act(async () => finish('{"format":2,"setpoint":{}}'));
    expect(props.onImport).toHaveBeenCalledOnce();
    expect(props.onUndoable).toHaveBeenCalledOnce();
});

describe('a configuration of another format', () => {
    const old = { setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 }, machines: [] };
    // the worker refuses it at its door, before any check, with the message its answer carries
    const refusing = (problem: 'old' | 'newer') => validate.mockImplementation(async (request: EngineQuery) => {
        if (request.kind === 'config-file') throw new Error(REFUSED_CONFIG_ERRORS[problem]);
        return incoming;
    });

    it.each(['old', 'newer'] as const)('opened as a file (%s), says so in place of the build, with Paste a blueprint', async problem => {
        refusing(problem);
        const { container } = render(<ConfigImportExport {...props} />);
        const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
        fireEvent.change(input, { target: { files: [new File([JSON.stringify(old)], 'build.json')] } });
        const dialog = await screen.findByRole('dialog', { name: problem === 'old' ? 'This configuration is no longer supported' : 'This configuration was made by a newer version of the site' });
        expect(within(dialog).getByRole('button', { name: 'Paste a blueprint' })).toBeDefined();
        expect(props.onImport).not.toHaveBeenCalled();
        expect(props.onBuildReplaced).not.toHaveBeenCalled();
    });

    it('pasted, is refused for its format without asking the engine', async () => {
        Render();
        await navigator.clipboard.writeText(JSON.stringify(old));
        act(() => entry.current!.pasteFromFactorio());
        expect(await screen.findByRole('dialog', { name: 'This configuration is no longer supported' })).toBeDefined();
        expect(validate).not.toHaveBeenCalled();
    });

    it('is what Save configuration file writes: the format first, and the file opens again', async () => {
        const blobs: Blob[] = [];
        vi.stubGlobal('URL', Object.assign(Object.create(URL), { createObjectURL: (blob: Blob) => { blobs.push(blob); return 'blob:saved'; }, revokeObjectURL: vi.fn() }));
        try {
            const build = { setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] };
            props = { ...props, config: build as never };
            const { user } = Render();
            await user.click(screen.getByRole('button', { name: 'More options' }));
            await user.click(screen.getByRole('menuitem', { name: 'Save configuration file' }));
            expect(blobs).toHaveLength(1);
            const saved = JSON.parse(await blobs[0].text()) as Record<string, unknown>;
            expect(Object.keys(saved)[0]).toBe('format');
            expect(saved.format).toBe(2);
            expect(configFormatProblem(saved)).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('pasted with this format, is a build file to open, as before', async () => {
        Render();
        await navigator.clipboard.writeText(JSON.stringify({ format: 2, ...old }));
        act(() => entry.current!.pasteFromFactorio());
        expect(await screen.findByText(PASTE_PROMPTS['build-file'].text)).toBeDefined();
        expect(screen.queryByRole('dialog', { name: 'This configuration is no longer supported' })).toBeNull();
    });

    it.each([['lcm', 3, 'LCM Override'], ['ignored_lcm_ingredients', [{ name: 'coal', quality: 'normal' }], 'Exclude from LCM']] as const)(
        'pasted with this format and the retired overrides.%s, names the setting, not the Open instruction', async (key, value, name) => {
            Render();
            await navigator.clipboard.writeText(JSON.stringify({ format: 2, ...old, overrides: { [key]: value } }));
            act(() => entry.current!.pasteFromFactorio());
            expect(await screen.findByText(new RegExp(`This build uses the ${name} setting, which this version removed\\. Remove it from the file to load the build\\.`))).toBeDefined();
            expect(screen.queryByText(PASTE_PROMPTS['build-file'].text)).toBeNull();
        });
});

describe('non-blocking output-end question on paste', () => {
    const GAME = JSON.parse(factorioData) as FactorioData;
    const RESEARCH = JSON.parse(allResearchJson) as ImportInputs['research'];
    const mock_bp = encodeBlueprintFileBrowser({
        blueprint: {
            item: 'blueprint',
            label: 'minimal output underground end',
            version: 562954250027018,
            entities: [
                { entity_number: 1, name: 'infinity-chest', position: { x: 1.5, y: 0.5 }, infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', count: 50, mode: 'exactly' }] } },
                { entity_number: 2, name: 'stack-inserter', quality: 'legendary', position: { x: 2.5, y: 0.5 }, direction: 12 },
                { entity_number: 3, name: 'assembling-machine-3', position: { x: 4.5, y: 0.5 }, recipe: 'iron-gear-wheel' },
                { entity_number: 4, name: 'stack-inserter', quality: 'legendary', position: { x: 6.5, y: 0.5 }, direction: 12 },
                { entity_number: 5, name: 'turbo-transport-belt', position: { x: 7.5, y: 0.5 }, direction: 8 },
                { entity_number: 6, name: 'turbo-transport-belt', position: { x: 6.5, y: 1.5 }, direction: 4 },
                { entity_number: 7, name: 'turbo-transport-belt', position: { x: 7.5, y: 1.5 }, direction: 4 },
                { entity_number: 8, name: 'turbo-underground-belt', position: { x: 8.5, y: 1.5 }, direction: 4, type: 'input' },
            ],
        },
    } as never);

    const setupPaste = () => {
        FactorioDataService.initialize(GAME);
        window.localStorage.clear();
        window.localStorage.setItem(PROFILES_KEY, JSON.stringify({ version: 1, profiles: [], lastUsed: 'no-research' }));
        props.current_form = createDefaultConfig();
        props.target = props.current_form.setpoint;
        props.item_names = ['iron-plate', 'iron-gear-wheel'];
        const queries: EngineQuery[] = [];
        validate.mockImplementation(async (query: EngineQuery) => {
            queries.push(query);
            if (query.kind !== 'pasted-blueprint') return incoming;
            const outcome = importBlueprint(query.text, { ...query.inputs, research: RESEARCH }, GAME);
            if (outcome.kind !== 'build') throw new Error(`unexpected: ${JSON.stringify(outcome)}`);
            return { ...outcome, guidance: Option.none, suggested_target: Option.fromNullable(outcome.suggested_target) };
        });
        return queries;
    };

    it('does not block import when only an output-end question is open, and applies the draining default', async () => {
        setupPaste();
        const { user } = Render();
        await navigator.clipboard.writeText(mock_bp);
        act(() => entry.current!.pasteFromFactorio());
        const dialog = await screen.findByRole('dialog', { name: 'Confirm Import from Factorio' });
        // a question with a default is not open: Review all opens it
        const q_row = await waitFor(() => editKey(dialog, 'output-end:8'));
        expect(within(q_row).getByRole<HTMLInputElement>('radio', { name: /drains/i }).checked).toBe(true);
        await waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const applied = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(applied.output_lines && 'lines' in applied.output_lines && applied.output_lines.lines.find(l => l.id === 'drain/8/2')).toEqual({ id: 'drain/8/2', length: 128, end: 'loader' });
    });

    it('re-queries and applies end: shut when Stops here (shut) is selected', async () => {
        const queries = setupPaste();
        const { user } = Render();
        await navigator.clipboard.writeText(mock_bp);
        act(() => entry.current!.pasteFromFactorio());
        const dialog = await screen.findByRole('dialog', { name: 'Confirm Import from Factorio' });
        // a question with a default is not open: Review all opens it
        const q_row = await waitFor(() => editKey(dialog, 'output-end:8'));
        await user.click(within(q_row).getByRole('radio', { name: /stops here/i }));
        await waitFor(() => expect(queries.some(q => q.kind === 'pasted-blueprint' && q.inputs.answers['output-end:8'] === 'shut')).toBe(true));
        // With the output end shut, the suggested rate drops to 0; typing a positive rate lets the user still import the shut graph.
        const rate = inSettings(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
        await waitFor(() => expect(rate.value).toBe('0'));
        await user.clear(rate);
        await user.type(rate, '1');
        await user.tab();
        await waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const applied = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(applied.output_lines && 'lines' in applied.output_lines && applied.output_lines.lines.find(l => l.id === '8/2')).toMatchObject({ end: 'shut' });
    });
    describe('the wide confirm dialog', () => {
        const openPaste = async () => {
            const queries = setupPaste();
            const { user } = Render();
            await navigator.clipboard.writeText(mock_bp);
            act(() => entry.current!.pasteFromFactorio());
            const dialog = await screen.findByRole('dialog', { name: 'Confirm Import from Factorio' });
            await waitFor(() => expect(within(dialog).getByRole('heading', { name: 'Ready to import' })).toBeDefined());
            return { queries, user, dialog };
        };
        const asked = (queries: EngineQuery[]) => queries.filter(query => query.kind === 'pasted-blueprint');

        it('is the bounded dialog, starts on the subject heading, and keeps Cancel, Review all, Next and Import Selected in place', async () => {
            const { dialog } = await openPaste();
            expect(dialog.closest('[data-bounded]') ?? dialog.querySelector('[data-bounded]')).not.toBeNull();
            await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('heading', { name: 'Ready to import' })));
            const footer = apply().parentElement!;
            const names = [...footer.querySelectorAll('button')].map(button => button.textContent);
            expect(names).toEqual(['Cancel', 'Review all', 'Next', 'Import Selected']);
            // with nothing open there is no destination: Next keeps its place without being offered
            expect([...footer.querySelectorAll('button')].find(button => button.textContent === 'Next')!.style.visibility).toBe('hidden');
        });

        it('Use default takes the output end answer away, and the recheck asks without it', async () => {
            const { user, dialog, queries } = await openPaste();
            await user.click(within(dialog).getByRole('button', { name: /^Edit Belt \d+, underground entrance 8/ }));
            await user.click(within(dialog).getByRole('radio', { name: /stops here/i }));
            await waitFor(() => expect(asked(queries).at(-1)!.inputs.answers['output-end:8']).toBe('shut'));
            await user.click(await within(dialog).findByRole('button', { name: 'Use default' }));
            await waitFor(() => expect(asked(queries).at(-1)!.inputs.answers).not.toHaveProperty('output-end:8'));
            await waitFor(() => expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: /drains/i }).checked).toBe(true));
        });

        it('asks a recheck of the same paste without its route geometry, and keeps the geometry it has', async () => {
            const { user, dialog, queries } = await openPaste();
            expect(asked(queries)[0].inputs.omitRouteGeometry).toBeUndefined();
            await user.click(within(dialog).getByRole('button', { name: /^Edit Belt \d+, underground entrance 8/ }));
            const built = scenes.inputs.length;
            expect(built).toBeGreaterThan(0);
            await user.click(within(dialog).getByRole('radio', { name: /stops here/i }));
            await waitFor(() => expect(asked(queries).at(-1)!.inputs.answers['output-end:8']).toBe('shut'));
            expect(asked(queries).at(-1)!.inputs.omitRouteGeometry).toBe(true);
            expect(within(dialog).getByRole('application')).toBeDefined();
            // the answer and its recheck repaint the drawing without building its scene again
            await waitFor(() => expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: /stops here/i }).checked).toBe(true));
            expect(scenes.inputs.length).toBe(built);
        });

        it('imports nothing on Enter in a field', async () => {
            const { user, dialog } = await openPaste();
            const rate = inSettings(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
            await user.click(rate);
            await user.keyboard('{Enter}');
            expect(props.onApplyPaste).not.toHaveBeenCalled();
        });
    });
});
