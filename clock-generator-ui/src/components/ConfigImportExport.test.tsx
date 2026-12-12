// @vitest-environment happy-dom
import { useState } from 'react';
import { coreAssets } from '../test/coreWasm';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { configFormatProblem, Option, parseItemKey } from 'clock-generator/light';
import { ConfigImportExport, type BuildEntryHandle } from './ConfigImportExport';
import { createDefaultConfig } from '../utils/configForm/formData';
import { REFUSED_CONFIG_ERRORS, type EngineAnswers, type EngineQuery, type PastedEntities, type WorkerRequest, type WorkerResponse } from '../worker/types';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import ironScaffold from '../../../clock-generator/resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.scaffold?raw';
import { applyResearch, encodeBlueprintFileBrowser, FactorioDataService, importBlueprint, parseConfigFromJson, pasteRefusals, planRepeatedUnitConversion, withConfigFormat, recipeWithItemQuality, setpointOutputOfRecipe, type FactorioData } from 'clock-generator/browser';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import { readSavedConfig } from '../hooks/usePersistedConfigForm';
// two units of one machine each: the split flows paste this. Its dialog is a sixth of the accumulator's, whose 54 machine rows
// make every render and query of a case slow
import twoUnitScaffold from '../../../clock-generator/resources/config-samples/science/utility/utility-120-processing-unit-and-lds-on-one-belt.scaffold?raw';
import madeScaffold from '../../../clock-generator/src/import/fixtures/parts/chemical-blade.scaffold?raw';
import allResearchJson from '../../../clock-generator/src/import/fixtures/parts/all-research.json?raw';
import logisticScaffold from '../../../clock-generator/resources/config-samples/science/logistic/logistic-240.scaffold?raw';
import { BLUEPRINT_FAILED_PROMPT, BLUEPRINT_PROMPTS, leftOutRows, notReadText } from '../utils/blueprintPaste';
import { NO_TARGET_NOTE, targetToFill } from '../utils/pasteTarget';
import { openProfileStore, PROFILES_KEY, templateOf } from '../utils/researchProfiles';
import { researchChoiceOf } from '../utils/researchLine';
import { PASTE_PROMPTS } from '../utils/wayIn';
import molten from '../../../clock-generator/src/import/fixtures/fluid-setpoint-mock.json';
import ironFluidChain from '../../../clock-generator/src/import/fixtures/fluid-rate/iron.json';
import copperFluidChain from '../../../clock-generator/src/import/fixtures/fluid-rate/copper.json';
import { fluidRateHandConfig } from '../../../clock-generator/tests/fixtures/fluid-rate-hand-config';
import lava from '../../../clock-generator/src/import/fixtures/fluid-setpoint-mixed-recipe.json';
import { SetpointForm } from './SetpointForm';
import { GameNamesContext } from '../hooks/useGameNames';
import { workerAnswerOf } from '../test/madeBuild';

const validate = vi.hoisted(() => vi.fn());
// each render of a machine row's field (its input named "Speed, …" or "Productivity, …"); the other fields are not counted
const machineFieldRenders = vi.hoisted(() => [] as string[]);
vi.mock('./NumberField', async importOriginal => {
    const actual = await importOriginal<typeof import('./NumberField')>();
    const Real = actual.NumberField;
    return { ...actual, NumberField: (fieldProps: Parameters<typeof Real>[0]) => {
        if (fieldProps.inputAriaLabel !== undefined && /^(Speed|Productivity), /.test(fieldProps.inputAriaLabel)) machineFieldRenders.push(fieldProps.inputAriaLabel);
        return <Real {...fieldProps} />;
    } };
});
vi.mock('../hooks/useDisplayPreferences', () => ({ useDisplayPreferences: () => ({ scheme: 'dark', setScheme: vi.fn() }) }));
// the clock generator's refusals of the build an import would make: each query's config is recorded, and the case answers it
const refusals = vi.hoisted(() => ({ configs: [] as unknown[], answer: (() => []) as (config: unknown) => unknown }));
vi.mock('../worker/engineClient', () => ({ askEngine: async (request: EngineQuery) => {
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
function Render(gameNames?: Parameters<typeof GameNamesContext.Provider>[0]['value']) {
    const component = () => gameNames ? <GameNamesContext.Provider value={gameNames}><ConfigImportExport {...props} /></GameNamesContext.Provider>
        : <ConfigImportExport {...props} />;
    const view = render(component());
    const rerender = (next: Partial<Props>) => { props = { ...props, ...next }; view.rerender(component()); };
    return { user: userEvent.setup(), rerender, container: view.container };
}
const testPage = window.location.href;
const apply = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Import Selected' });
// a disabled Apply takes no pointer events; a click dispatched on it still must not import
const tryApply = () => fireEvent.click(apply());
beforeEach(() => {
    // Happy DOM follows the mocked download links to blob URLs.
    if (window.location.href !== testPage) {
        (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(testPage);
    }
    vi.clearAllMocks(); entry = { current: null };
    refusals.configs.length = 0;
    refusals.answer = () => [];
    const currentForm = createDefaultConfig();
    currentForm.inserters = [{ id: 1, _uuid: 'existing-inserter', source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 0 } }];
    incoming = { machines: [{ id: 1, recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0, prototype: 'assembling-machine-1' }],
        drills: [], inserters: [], belts: [], chests: [], guidance: Option.none, suggested_target: Option.none };
    validate.mockResolvedValue(incoming);
    props = { ref: entry, config: null, currentForm, target: currentForm.setpoint, onImport: vi.fn(), onApplyPaste: vi.fn(), onReset: vi.fn(), onBuildReplaced: vi.fn(), onUndoable: vi.fn(), onShowIntro: vi.fn(),
        pasteIsNextStep: false, buildName: null, buildTitle: 'Test build' };
});

it('shows no Research profiles item in the menu without its prop, as on the site', async () => {
    const { user } = Render();
    await user.click(screen.getByRole('button', { name: 'More options' }));
    const names = screen.getAllByRole('menuitem').map(item => item.textContent);
    expect(names).toContain('Copy share link');
    expect(names.some(name => name?.includes('Research profiles'))).toBe(false);
});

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

// ---------------------------------------------------------------- a pasted blueprint

describe('a pasted blueprint', () => {
    type BlueprintQuery = Extract<EngineQuery, { kind: 'pasted-blueprint' }>;
    const data = JSON.parse(factorioData) as FactorioData;
    const iron = ironScaffold.trim();
    const qualityModule = { items: [{ id: { name: 'quality-module' }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }] };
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
    const seedProfiles = (lastUsed: string | null, profiles: unknown[] = []) =>
        window.localStorage.setItem(PROFILES_KEY, JSON.stringify({ version: 1, profiles, lastUsed }));
    const ownProfile = (id: string, name: string, mining: number) => ({
        id, name, template: 'no-research',
        bonuses: { mining_drill_productivity_bonus: mining, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
    });
    beforeEach(() => {
        // as the worker loads it: the suggested setpoint reads the data service
        FactorioDataService.initialize(data);
        window.localStorage.clear();
        // the user chose No research before; the tests of the start with no choice clear this
        seedProfiles('no-research');
        validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? blueprintAnswer(query) : incoming);
        props.currentForm = createDefaultConfig();
        props.target = props.currentForm.setpoint;
        props.itemNames = ['iron-ore', 'iron-plate', 'copper-ore', 'stone'];
    });
    /** Copies the text in the game and pastes it from the intro card */
    async function pasteText(text: string) {
        await navigator.clipboard.writeText(text);
        act(() => entry.current!.pasteFromFactorio());
    }
    const dialogOpen = () => screen.findByRole('dialog', { name: 'Confirm Import from Factorio' });
    const pastePrompt = () => screen.findByRole('dialog', { name: 'Paste from Factorio' });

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
        expect(panel.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toBe('');
        expect(panel.queryByText(NO_TARGET_NOTE)).not.toBeNull();
    });

    describe('circuit settings in a paste', () => {
        const checkText = (row: number) => `Inserter ${row} gets its filters from the circuit network. Check the filters shown here and change them if needed.`;
        const filtersOf = (dialog: HTMLElement, row = 2) => within(dialog).getByRole('group', { name: `Inserter ${row} filters` });
        const slotsOf = (dialog: HTMLElement, row = 2) => within(filtersOf(dialog, row));
        const slot = (dialog: HTMLElement, name: RegExp, row = 2) => slotsOf(dialog, row).getByRole('button', { name });
        const clearSlot = (dialog: HTMLElement, name: RegExp) => fireEvent.contextMenu(slot(dialog, name));
        const cause = () => screen.queryByRole('alert', { name: 'This paste cannot be imported yet:' });
        const reading = 'Reading the blueprint again…';
        const settled = () => vi.waitFor(() => expect(screen.queryAllByText(reading)).toHaveLength(0));
        const circuitAnswer = reuseBlueprintAnswers(blueprintAnswer);
        const missingRecipe = 'Machine 40 gets its recipe from the circuit network. Turn off Set recipe, choose a recipe in Factorio, and paste again.';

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

        it('keeps the exact uncommon blacklist when applied and reopened', async () => {
            const quality = 'uncommon', comparator = '=', filters = ['iron-plate/uncommon'];
            await answerWithRealWorker();
            refusals.answer = config => pasteRefusals(config as Parameters<typeof pasteRefusals>[0]);
            const { user } = Render();
            await pasteText(beltBlacklist({ name: 'iron-plate', quality, comparator }));
            const dialog = await dialogOpen();
            await vi.waitFor(() => expect(screen.queryByText(/a blacklist, which is not supported/)).not.toBeNull());
            expect(await within(dialog).findByText(/filters that are a blacklist, naming the items an inserter leaves, are out of scope/)).toBeDefined();
            expect(apply().disabled).toBe(false);
            await user.click(apply());
            const applied = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            const saved = JSON.stringify(applied);
            const reopened = formDataToConfig(readSavedConfig(saved)!);
            expect(reopened.inserters.find(arm => arm.source.type === 'belt')).toMatchObject({ filters, filter_mode: 'blacklist' });
        });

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
                for (const setpoint of [undefined, { item: 'iron-gear-wheel/uncommon', copies: 2 }]) {
                    const result = await send({ type: 'query', requestId: 57, query: {
                        kind: 'pasted-blueprint', text, inputs: { research, answers: {}, setpoint },
                    } });
                    expect(result).toMatchObject({ type: 'answer', answer: { paste_causes: [cause] } });
                }
            }
        });

        it('explains an unknown filter quality using the base item name and blocks Apply', async () => {
            await answerWithRealWorker();
            Render(data.names);
            await pasteText(beltBlacklist({ name: 'iron-plate', quality: 'unknown-quality-in-fixture', comparator: '=' }, 'whitelist'));
            const dialog = await dialogOpen();
            const alert = within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' });
            expect(within(alert).queryByText('The filter on Inserter 6 names an unknown quality for Iron plate. Choose an exact quality filter.')).not.toBeNull();
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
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
            expect(arm).toMatchObject({ filters: ['copper-plate'], filter_mode: 'blacklist' });
            const checked = await send({ type: 'validate', requestId: 62, config: applied });
            expect(checked).toMatchObject({ type: 'validated', requestId: 62 });
            expect(checked.type === 'validated' && checked.validation.transfer_plan.entities.find(entity => entity.entity_number === arm?.id)?.item_transfers)
                .toEqual([expect.objectContaining({ item_name: 'iron-plate' })]);
        });

        function blueprint(settings: { filters?: 'empty' | 'stored'; recipe?: 'missing' | 'fixed' | 'saved'; singleProduct?: boolean; blacklist?: boolean; modules?: boolean } = {}) {
            const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({ entity_number, name, position: { x, y }, ...fields });
            const stock = (name: string) => ({ infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name, count: 50, mode: 'at-least' }] } });
            const arm = (isCircuit: boolean) => ({
                direction: 0,
                use_filters: true,
                filters: isCircuit && settings.filters === 'empty' ? [{ index: 1 }] : [{ index: 1, name: 'iron-plate' }, { index: 2, name: 'stone' }],
                ...(isCircuit && { control_behavior: { circuit_set_filters: true } }),
                ...(isCircuit && settings.blacklist && { filter_mode: 'blacklist' }),
            });
            const firstInput = settings.singleProduct ? 'iron-plate' : 'copper-plate';
            const firstRecipe = settings.singleProduct ? 'iron-gear-wheel' : 'copper-cable';
            const entities = [
                at(1, 'infinity-chest', 0.5, -0.5, stock(firstInput)),
                at(2, 'fast-inserter', 0.5, 0.5, {
                    ...arm(false), filters: [{ index: 1, name: firstInput }],
                    control_behavior: { circuit_enabled: true, circuit_condition: { first_signal: { type: 'item', name: firstInput }, comparator: '>', constant: 0 } },
                }),
                at(3, 'assembling-machine-2', 0.5, 2.5, { recipe: firstRecipe }),
                at(11, 'infinity-chest', 20.5, -0.5, stock('iron-plate')),
                at(12, 'fast-inserter', 20.5, 0.5, arm(true)),
                at(13, 'assembling-machine-2', 20.5, 2.5, { recipe: 'iron-gear-wheel', ...(settings.modules && qualityModule) }),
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
            await pasteText(blueprint({ singleProduct: true }));
            const dialog = await dialogOpen();
            expect(within(dialog).queryByRole('group', { name: 'Inserter 2 filters' })).not.toBeNull();
            expect(within(dialog).queryByRole('group', { name: 'Inserter 1 filters' })).toBeNull();
            expect(slotsOf(dialog).getByText(checkText(2))).toBeDefined();
            expect(slotsOf(dialog).getByText('please check')).toBeDefined();
            expect(slot(dialog, /Filter 1: iron-plate/)).toBeDefined();
            expect(slot(dialog, /Filter 2: Stone/i)).toBeDefined();
            expect(within(dialog).getByText('Dropped the circuit condition of inserter 1. The generated clock controls it.')).toBeDefined();
            expect(cause()).toBeNull();
            await pickItem(dialog, /Filter 1: iron-plate/, /copper-ore/);
            clearSlot(dialog, /Filter 2: Stone/i);
            await settled();
            fireEvent.click(apply());
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].inserters.map(i => i.filters)).toEqual([['iron-plate'], ['copper-ore']]);
        });

        it.each([false, true])('keeps circuit blacklist edits or clears them to automatic: clear=%s', async clear => {
            refusals.answer = config => pasteRefusals(config as Parameters<typeof pasteRefusals>[0]);
            Render();
            await pasteText(blueprint({ blacklist: true, singleProduct: true }));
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
                expect(applied).toMatchObject({ filters: ['copper-ore'], filter_mode: 'blacklist' });
            }
        });

        it('starts a circuit filter without usable saved items in automatic mode', async () => {
            Render();
            await pasteText(blueprint({ filters: 'empty', singleProduct: true }));
            const dialog = await dialogOpen();
            expect(within(dialog).queryByRole('group', { name: 'Inserter 2 filters' })).not.toBeNull();
            expect(slot(dialog, /Add filter 1/)).toBeDefined();
            expect(cause()).toBeNull();
            expect(apply().disabled).toBe(false);
        });

        it('labels the circuit filter of an inserter with no layout row by its paste entity number', async () => {
            Render();
            await pasteText(blueprint({ recipe: 'missing' }));
            const dialog = await dialogOpen();
            const filters = filtersOf(dialog, 42);
            expect(within(filters).getByText('Inserter 42 filters')).toBeDefined();
            expect(within(filters).getByText(checkText(42))).toBeDefined();
        });

        it('shows the machine number from the missing recipe refusal on its layout box', async () => {
            Render();
            await pasteText(blueprint({ recipe: 'missing' }));
            const dialog = await dialogOpen();
            expect(cause()?.textContent).toContain(missingRecipe);
            const box = within(dialog).getByRole('img', { name: /not clocked: a circuit wire sets its recipe/ });
            expect(within(box).getByText('Machine 40', { selector: 'text, tspan' })).toBeDefined();
            expect(within(dialog).getByRole('img', { name: /^Machine 40.*not clocked/ })).toBe(box);
        });

        it('blocks the whole paste for a missing wired recipe even when a healthy section is selected', async () => {
            await answerWithRealWorker();
            const { user } = Render();
            await pasteText(blueprint({ recipe: 'missing' }));
            const dialog = await dialogOpen();
            expect(cause()?.textContent ?? '').toContain(missingRecipe);
            expect(dialog.querySelector('[data-note="circuit:wired-recipe"]')).not.toBeNull();
            expect(cause()!.compareDocumentPosition(filtersOf(dialog)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            expect(props.onUndoable).not.toHaveBeenCalled();
            expect(within(dialog).getByRole('radio', { name: /copper.cable/i })).toBeDefined();
            await user.click(within(dialog).getByRole('radio', { name: /iron.gear.wheel/i }));
            await within(dialog).findByText(/Selected product: iron.gear.wheel/i);
            expect(lastBlueprintQuery().inputs.product).toBe('iron-gear-wheel');
            const reply = workerResponse.type === 'answer' && workerResponse.answer;
            expect(reply).toMatchObject({ selection: { product: 'iron-gear-wheel', units: [13] }, layout: { not_clocked: [expect.objectContaining({ entity_number: 40, code: 'circuit:wired-recipe' })] } });
            expect(cause()?.textContent).toContain(missingRecipe);
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            expect(props.onUndoable).not.toHaveBeenCalled();
            await pasteText(blueprint({ recipe: 'fixed' }));
            const fixed = await dialogOpen();
            await user.click(await within(fixed).findByRole('radio', { name: /iron.gear.wheel/i }));
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            expect(cause()).toBeNull();
        });

        it('keeps the latest filter edit through deferred replies, research and a renumbered selection, then resets on repaste', async () => {
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? circuitAnswer(query) : incoming);
            Render();
            await pasteText(blueprint());
            const dialog = await dialogOpen();
            expect(within(dialog).queryByRole('group', { name: 'Inserter 2 filters' })).not.toBeNull();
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
            expect(lastBlueprintQuery().inputs).toMatchObject({ inserterFilters: { 12: ['iron-ore'] } });
            fireEvent.click(within(dialog).getByLabelText(/iron.gear.wheel/i, { selector: 'input[type="radio"]' }));
            await within(dialog).findByText(/Selected product: iron.gear.wheel/i);
            await settled();
            expect(slot(dialog, /Filter 1: iron-ore/, 1)).toBeDefined();
            fireEvent.click(apply());
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].inserters.map(i => i.filters)).toEqual([['iron-ore']]);

            await pasteText(blueprint());
            const refreshed = within(await screen.findByRole('group', { name: 'Inserter 2 filters' }));
            expect(refreshed.getByRole('button', { name: /Filter 1: iron-plate/ })).toBeDefined();
            expect(refreshed.getByRole('button', { name: /Filter 2: Stone/i })).toBeDefined();
            expect(lastBlueprintQuery().inputs).not.toMatchObject({ inserterFilters: { 12: ['iron-ore'] } });
        });

        it.each([false, true])('keeps Import gated while a filter edit is reread for a newly held setpoint item (quality modules: %s)', async modules => {
            props.currentForm.setpoint = { item: 'iron-plate', items_per_second: 1, copies: 1 };
            props.target = props.currentForm.setpoint;
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return worker(query);
                const answer = blueprintAnswer(query);
                return answer.kind === 'build' ? { ...answer, suggested_target: Option.none } : answer;
            });
            const { user } = Render();
            await pasteText(blueprint({ singleProduct: true, modules }));
            const dialog = await dialogOpen();
            expect(within(dialog).queryByRole('group', { name: 'Inserter 2 filters' })).not.toBeNull();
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
            expect(lastBlueprintQuery().inputs.setpoint?.item).toBe('iron-plate');
            const first = modules ? 1 : 0;
            expect(releases).toHaveLength(first + 1);
            const setpoint = within(within(dialog).getByRole('group', { name: 'Setpoint' }));
            expect(setpoint.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toBe('');
            await typeInto(user, setpoint.getByRole('textbox', { name: 'Items per second' }), '2');
            expect(releases).toHaveLength(first + 1);
            await act(async () => { releases[first](); });
            expect(releases).toHaveLength(first + 2);
            expect(lastBlueprintQuery().inputs.setpoint?.item).not.toBe('iron-plate');
            expect(lastBlueprintQuery().inputs).toMatchObject({ inserterFilters: { 12: [modules ? 'copper-ore' : 'iron-plate'] } });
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
                return;
            }
            await user.click(apply());
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].inserters[1].filters).toEqual(['iron-plate']);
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
        const engineSection = encode([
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
        const coproductData: FactorioData = { ...data, recipe: { ...data.recipe, 'iron-gear-wheel': {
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
        const realAnswer = (query: Extract<EngineQuery, { kind: 'pasted-blueprint' }>, gameData = data) =>
            workerAnswerOf(query.text, query.inputs, query.inputs.research, gameData);
        const nutrientBlueprint = nutrientReturn();
        const nutrientAnswer = reuseBlueprintAnswers(realAnswer);
        const firstFilterEdit = { 101: ['nutrients'] };
        const secondFilterEdit = { ...firstFilterEdit, 201: ['nutrients'] };
        beforeAll(() => {
            FactorioDataService.initialize(data);
            const research = researchChoiceOf(openProfileStore(null).find('no-research')!);
            const inputs = { research, answers: {}, setpoint: { copies: 1 } };
            // Both product-count cases ask for these same imports before their replies diverge.
            nutrientAnswer({ kind: 'pasted-blueprint', text: nutrientBlueprint, inputs });
            for (const inserterFilters of [firstFilterEdit, secondFilterEdit]) {
                nutrientAnswer({ kind: 'pasted-blueprint', text: nutrientBlueprint, inputs: { ...inputs, inserterFilters } });
            }
        });
        const status = (dialog: HTMLElement, item: string) =>
            within(dialog).findByText(new RegExp(`^Selected product: ${item}\\.$`, 'i'));
        const choice = (dialog: HTMLElement, name: RegExp) => within(dialog).getByRole<HTMLInputElement>('radio', { name });
        const assertBlocked = () => {
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
        };
        beforeEach(() => {
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? realAnswer(query) : incoming);
            props.currentForm.setpoint = { item: 'stone', items_per_second: 2, copies: 1 };
            props.target = props.currentForm.setpoint;
        });

        const sectionInstruction = 'This section has more than one product. Choose one as the setpoint.';
        const sectionPicker = (dialog: HTMLElement) => within(within(dialog).getByRole('radiogroup', { name: 'Section to clock' }));
        const selectSection = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: RegExp) =>
            user.click(sectionPicker(dialog).getByRole('radio', { name }));
        async function openTwoProductSection() {
            seedProfiles('all-finite-research');
            const { user } = Render();
            await pasteText(engineSection);
            const dialog = await dialogOpen();
            const whole = realAnswer(lastBlueprintQuery());
            expect(whole.products?.map(product => product.item)).toEqual(['steam-engine']);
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
                instruction: sectionInstruction,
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
        ])('unknown setpoint note for a $name', ({ open, pickerName, instruction: pickerInstruction, products, selected }) => {
            it.each([
                { target: 'an empty setpoint', empty: true },
                { target: 'a stone setpoint', empty: false },
            ])('omits the note while the picker is pending with $target', async ({ empty }) => {
                if (empty) props.currentForm.setpoint = createDefaultConfig().setpoint;
                props.target = props.currentForm.setpoint;
                const { dialog } = await open();
                const panel = within(dialog);
                const picker = within(await panel.findByRole('radiogroup', { name: pickerName }));
                expect(panel.getAllByText(pickerInstruction).length).toBeGreaterThan(0);
                const alert = panel.getByRole('alert', { name: 'This paste cannot be imported yet:' });
                expect(alert.textContent).toContain(pickerInstruction);
                const radios = picker.getAllByRole<HTMLInputElement>('radio');
                expect(radios.map(radio => radio.value).sort()).toEqual([...products].sort());
                expect(radios.every(radio => !radio.checked)).toBe(true);
                assertBlocked();
                expect(panel.queryByText(NO_TARGET_NOTE)).toBeNull();
            });

            it('omits the note once the chosen product supplies the setpoint', async () => {
                props.currentForm.setpoint = createDefaultConfig().setpoint;
                props.target = props.currentForm.setpoint;
                const { user, dialog } = await open();
                const panel = within(dialog);
                const picker = within(await panel.findByRole('radiogroup', { name: pickerName }));
                await user.click(picker.getByRole('radio', { name: new RegExp(`^${selected.label}$`, 'i') }));
                await status(dialog, selected.label);
                const setpoint = panel.getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
                expect(setpoint.checked).toBe(true);
                expect(setpoint.disabled).toBe(true);
                expect(panel.queryByText(NO_TARGET_NOTE)).toBeNull();
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                await user.click(apply());
                expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint.item).toBe(selected.item);
            });
        });

        it('chooses the slower product inside the hand-cut section and applies it over the destination item', async () => {
            const { user, dialog } = await openTwoProductSection();
            const alert = within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' });
            expect(alert.textContent).toContain(sectionInstruction);
            assertBlocked();
            expect(within(dialog).queryByRole('combobox', { name: 'Setpoint item' })).toBeNull();
            expect(asked('repeated-unit-conversion').some(query =>
                query.kind === 'repeated-unit-conversion' && query.config.machines.length === 2)).toBe(false);
            await user.click(choice(dialog, /^Pipe$/i));
            await status(dialog, 'pipe');
            const reply = realAnswer(lastBlueprintQuery());
            expect(reply.entities.filter(entity => entity.row?.list === 'machines').map(entity => entity.entity_number)).toEqual([2]);
            const setpoint = within(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
            expect(setpoint.disabled).toBe(true);
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            const form = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(form.setpoint).toEqual({ item: 'pipe', items_per_second: 1, copies: 1 });
            expect(form.machines.map(machine => machine.recipe)).toEqual(['pipe']);
            expect(form.inserters).toHaveLength(2);
        });

        it('keeps whole-paste and other-section navigation while a hand-cut product is pending or settled', { timeout: 15_000 }, async () => {
            const { user, dialog } = await openTwoProductSection();
            expect(within(dialog).queryByRole('radiogroup', { name: 'Product to clock' })).not.toBeNull();
            await selectSection(user, dialog, /The whole paste/);
            await within(dialog).findByText('The whole paste: 3 machines');
            await selectSection(user, dialog, /Section 1.*2 machines/);
            await within(dialog).findAllByText(sectionInstruction);
            await selectSection(user, dialog, /Section 2.*1 machine/);
            await within(dialog).findByText('Section 2 picked: 1 machine');
            await selectSection(user, dialog, /Section 1.*2 machines/);
            await user.click(await within(dialog).findByRole('radio', { name: /^Pipe$/i }));
            await status(dialog, 'pipe');
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind === 'pasted-blueprint' && query.inputs.sectionProduct === 'iron-gear-wheel') await held;
                return worker(query);
            });
            await user.click(choice(dialog, /^iron.gear.wheel$/i));
            assertBlocked();
            await user.click(within(dialog).getByRole('button', { name: 'Clear product selection' }));
            await act(async () => { release(); await held; });
            await within(dialog).findAllByText(sectionInstruction);
            expect(choice(dialog, /^Pipe$/i).checked).toBe(false);
            expect(choice(dialog, /^iron.gear.wheel$/i).checked).toBe(false);
            await within(dialog).findByText('Section 1 picked: 2 machines');
            assertBlocked();
            await user.click(choice(dialog, /^Pipe$/i));
            await status(dialog, 'pipe');
            await selectSection(user, dialog, /Section 2.*1 machine/);
            await within(dialog).findByText('Section 2 picked: 1 machine');
            await selectSection(user, dialog, /Section 1.*2 machines/);
            await user.click(await within(dialog).findByRole('radio', { name: /^iron.gear.wheel$/i }));
            await status(dialog, 'iron.gear.wheel');
            await selectSection(user, dialog, /The whole paste/);
            await within(dialog).findByText('The whole paste: 3 machines');
            await selectSection(user, dialog, /Section 1.*2 machines/);
            await user.click(await within(dialog).findByRole('radio', { name: /^iron.gear.wheel$/i }));
            await status(dialog, 'iron.gear.wheel');
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            const form = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(form.setpoint).toEqual({ item: 'iron-gear-wheel', items_per_second: 1.5, copies: 1 });
            expect(form.machines.map(machine => machine.recipe)).toEqual(['iron-gear-wheel']);
        });

        it('asks for a hand-cut product before export rates and still blocks on unanswered lanes after selection', { timeout: 15_000 }, async () => {
            const { user, dialog } = await openTwoProductSection();
            expect.soft(dialog.querySelector('[data-question^="lane-export:"]')).toBeNull();
            const picker = within(dialog).getByRole('radiogroup', { name: 'Product to clock' });
            expect(within(picker).getAllByRole<HTMLInputElement>('radio').map(radio => [radio.value, radio.checked]))
                .toEqual([['iron-gear-wheel', false], ['pipe', false]]);
            assertBlocked();
            await user.click(choice(dialog, /^Pipe$/i));
            await status(dialog, 'pipe');
            const copies = within(dialog).getByRole('textbox', { name: 'Copies' });
            await user.clear(copies);
            await user.type(copies, '2');
            await user.tab();
            const sharing = await vi.waitFor(() => {
                const row = dialog.querySelector<HTMLElement>('[data-question="lane-sharing:30"]');
                expect(row).not.toBeNull();
                return row!;
            });
            assertBlocked();
            await user.click(within(sharing).getAllByRole<HTMLInputElement>('radio').find(radio => radio.value === 'per_copy')!);
            const rate = within(dialog).getByRole('textbox', { name: 'Items per second' });
            await user.clear(rate);
            await user.type(rate, '0.75');
            await user.tab();
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint).toEqual({ item: 'pipe', items_per_second: 0.75, copies: 2 });
        });

        // Each case waits for a fresh blueprint read after each of three filter edits, slow on CI runners.
        it.each([1, 0])('restores the optional setpoint when filter edits leave %i product choices', { timeout: 10_000 }, async count => {
            props.currentForm = createDefaultConfig();
            props.target = props.currentForm.setpoint;
            props.itemNames = ['bioflux', 'nutrients', 'rocket-fuel'];
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return incoming;
                const answer = nutrientAnswer(query);
                return count === 0 && query.inputs.inserterFilters?.[201]?.includes('nutrients')
                    ? { ...answer, products: [], suggested_target: Option.none } : answer;
            });
            Render();
            await act(async () => { await pasteText(nutrientBlueprint); });
            const dialog = await dialogOpen();
            const panel = within(dialog);
            const editFilter = async (index: number, from: string, to: string) => {
                const group = panel.getAllByRole('group', { name: /^Inserter \d+ filters$/ })[index];
                fireEvent.click(within(group).getByRole('button', { name: new RegExp(`Filter 1: ${from}`, 'i') }));
                const picker = within(await screen.findByRole('dialog', { name: 'Choose an inserter filter' }));
                fireEvent.change(picker.getByRole('textbox', { name: 'Search items' }), { target: { value: to } });
                fireEvent.click(picker.getByRole('button', { name: new RegExp(`^${to}$`, 'i') }));
                await act(async () => { fireEvent.click(picker.getByRole('button', { name: 'Apply' })); });
                expect(panel.queryAllByText('Reading the blueprint again…')).toHaveLength(0);
            };

            await editFilter(0, 'bioflux', 'nutrients');
            expect(lastBlueprintQuery().inputs.inserterFilters).toEqual(firstFilterEdit);
            expect(choice(dialog, /nutrients/i).checked).toBe(false);
            expect(choice(dialog, /rocket.fuel/i).checked).toBe(false);
            assertBlocked();

            await editFilter(1, 'bioflux', 'nutrients');
            expect(lastBlueprintQuery().inputs.inserterFilters).toEqual(secondFilterEdit);
            expect(panel.queryByRole('radio', { name: /^rocket.fuel$/i })).toBeNull();
            const causes = panel.queryByRole('alert', { name: 'This paste cannot be imported yet:' });
            expect(causes?.textContent ?? '').not.toContain(instruction);
            expect(apply().disabled).toBe(true);
            const otherLane = dialog.querySelector<HTMLElement>('[data-question="lane-item:3:2"]')!;
            await act(async () => { fireEvent.click(within(otherLane).getByRole('button', { name: /^nutrients$/i })); });
            expect(apply().disabled).toBe(false);
            expect(panel.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value)
                .toMatch(count === 1 ? /rocket.fuel/i : /^$/);

            await editFilter(1, 'nutrients', 'bioflux');
            expect(choice(dialog, /nutrients/i).checked).toBe(false);
            assertBlocked();
        });

        it.each([false, true])('requires one product even with a destination setpoint (open lane: %s)', async open => {
            const { user } = Render();
            await pasteText(independent(open));
            const dialog = await dialogOpen();
            const alert = within(dialog).queryByRole('alert', { name: 'This paste cannot be imported yet:' });
            expect(alert?.textContent ?? '').toContain(instruction);
            expect(choice(dialog, /iron.gear.wheel/i).checked).toBe(false);
            expect(choice(dialog, /copper.cable/i).checked).toBe(false);
            expect(dialog.querySelectorAll('[data-layout-part]')).toHaveLength(2);
            expect(within(dialog).queryByRole('combobox', { name: 'Setpoint item' })).toBeNull();
            assertBlocked();
            const machines = within(dialog).getByRole('checkbox', { name: /^Machines \(/ });
            await user.click(machines);
            assertBlocked();
            const crossings = within(dialog).getByRole('checkbox', { name: /^I understand these parts/ });
            await user.click(crossings);
            assertBlocked();
            expect(asked('repeated-unit-conversion')).toHaveLength(0);
            if (open) expect(alert?.textContent).toMatch(/Answer the \d+ questions? below/);
        });

        it('rejects stale product previews while switching and after clearing, then applies the current section', async () => {
            const { user } = Render();
            await pasteText(independent(false));
            const dialog = await dialogOpen();
            expect(within(dialog).queryByRole('radio', { name: /iron.gear.wheel/i })).not.toBeNull();
            await user.click(choice(dialog, /iron.gear.wheel/i));
            await status(dialog, 'iron.gear.wheel');
            const setpoint = within(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
            if (setpoint.checked && !setpoint.disabled) await user.click(setpoint);
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind === 'pasted-blueprint' && 'product' in query.inputs && query.inputs.product === 'copper-cable') await held;
                return worker(query);
            });
            const layout = within(dialog).getByRole('group', { name: 'The layout of the build' });
            fireEvent.click(within(layout).getByRole('button', { name: /^Machine 2\b/i }));
            expect(lastBlueprintQuery().inputs).toMatchObject({ product: 'copper-cable' });
            assertBlocked();
            await user.click(within(dialog).getByRole('button', { name: 'Clear selection' }));
            await act(async () => { release(); await held; });
            assertBlocked();
            expect(choice(dialog, /copper.cable/i).checked).toBe(false);
            await user.click(choice(dialog, /copper.cable/i));
            await status(dialog, 'copper.cable');
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            expect(props.onApplyPaste).toHaveBeenCalledTimes(1);
            const form = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(form.setpoint).toEqual({ item: 'copper-cable', items_per_second: 3, copies: 1 });
            expect(form.machines.map(machine => machine.recipe)).toEqual(['copper-cable']);
            expect(form.inserters).toHaveLength(2);
        });

        it('applies either product and its own walk from a single physical unit', async () => {
            seedProfiles('all-finite-research');
            FactorioDataService.initialize(coproductData);
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return incoming;
                const answer = realAnswer(query, coproductData);
                const exports = answer.questions.filter(question => question.kind === 'lane-export');
                return exports.length === 0 ? answer
                    : realAnswer({ ...query, inputs: { ...query.inputs, answers: {
                        ...query.inputs.answers, ...Object.fromEntries(exports.map(question => [question.key, '0.1'])),
                    } } }, coproductData);
            });
            const applyChoice = async (name: string, item: string, drop: number) => {
                const { user } = Render();
                await pasteText(coproduct());
                const dialog = await dialogOpen();
                expect(within(dialog).queryByRole('radio', { name: new RegExp(name, 'i') })).not.toBeNull();
                await user.click(choice(dialog, new RegExp(name, 'i')));
                await status(dialog, name);
                const request = lastBlueprintQuery();
                expect(realAnswer(request, coproductData).selection).toMatchObject({ product: item, units: [1] });
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                await user.click(apply());
                const form = vi.mocked(props.onApplyPaste).mock.calls.at(-1)![0];
                expect(form.setpoint.item).toBe(item);
                expect(form.machines.map(machine => machine.recipe)).toEqual(['iron-gear-wheel', 'iron-stick']);
                expect(form.output_lines).toMatchObject({ drops: [{ entity: drop }] });
            };
            await applyChoice('iron.gear.wheel', 'iron-gear-wheel', 28);
            cleanup();
            await applyChoice('iron.stick', 'iron-stick', 38);
            expect(props.onApplyPaste).toHaveBeenCalledTimes(2);
        });

        it('keeps Import gated when a lane answer invalidates the selected product', async () => {
            FactorioDataService.initialize(coproductData);
            validate.mockImplementation(async (query: EngineQuery) => query.kind !== 'pasted-blueprint' ? incoming : realAnswer(
                Object.values(query.inputs.answers).includes('0.1') ? { ...query, text: independent(false) } : query, coproductData,
            ));
            const { user } = Render();
            await pasteText(coproduct());
            const dialog = await dialogOpen();
            await user.click(choice(dialog, /iron.stick/i));
            await status(dialog, 'iron.stick');
            const row = dialog.querySelector<HTMLElement>('[data-question^="lane-export:"]');
            expect(row).not.toBeNull();
            const input = within(row!).getByRole('textbox');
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
    function circuitCopies(copies: number, parallel = false, qualityOwner?: number): string {
        const entities: object[] = [];
        const add = (name: string, x: number, y: number, more: object = {}) => entities.push({ entity_number: entities.length + 1, name, position: { x, y }, ...more });
        const plates = (item: string) => ({ infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: item, count: 50, mode: 'at-least' }] } });
        for (let copy = 0; copy < copies; copy++) {
            const x = 0.5 + (parallel ? 8 : 7) * copy;
            // an inserter's direction is the side it picks up from: 0 north, 4 east
            add('infinity-chest', x, -1.5, plates('copper-plate'));
            add('fast-inserter', x, -0.5, { direction: 0 });
            add('assembling-machine-2', x, 1.5, { recipe: 'copper-cable', ...(copy === qualityOwner && qualityModule) });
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
    let workerPort: { postMessage: (response: WorkerResponse) => void; onmessage: ((event: { data: WorkerRequest }) => Promise<void>) | null } | undefined;
    let workerResponse: WorkerResponse;
    /** Drives the real worker handler at the transport boundary, restoring the browser's self before React sees its answer. */
    async function answerWithRealWorker() {
        const browserSelf = globalThis.self;
        if (!workerPort) {
            workerPort = { postMessage: response => { workerResponse = response; }, onmessage: null };
            vi.stubGlobal('self', workerPort);
            try { await import('../worker/simulation.worker'); } finally { vi.stubGlobal('self', browserSelf); }
        }
        const send = async (request: WorkerRequest) => {
            vi.stubGlobal('self', workerPort);
            try { await workerPort!.onmessage!({ data: request }); return workerResponse; }
            finally { vi.stubGlobal('self', browserSelf); }
        };
        expect(await send({ type: 'initialize', factorioData, core: coreAssets })).toEqual({ type: 'initialized' });
        validate.mockImplementation(async (query: EngineQuery) => {
            const result = await send({ type: 'query', requestId: 99, query });
            if (result.type !== 'answer') throw new Error(JSON.stringify(result));
            return result.answer;
        });
        return send;
    }

    describe('installed quality modules in a paste', () => {
        const textOf = (options: { modules?: boolean; noRecipe?: boolean; unknownArm?: boolean; sectionOnly?: boolean; unitPicker?: boolean; qualified?: boolean } = {}) => {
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
                    ...(options.modules && qualityModule), ...(options.noRecipe && { recipe: undefined }),
                    ...(options.qualified && { recipe_quality: 'uncommon' }),
                }, options.qualified ? 'uncommon' : 'normal').slice(0, options.unitPicker ? 3 : 5),
                ...(!options.sectionOnly ? section(91, 20.5, 'iron-plate', 'iron-gear-wheel') : []),
                ...(options.unknownArm ? [{ entity_number: 101, name: 'fast-inserter', position: { x: 3.5, y: 0.5 }, direction: 2 }] : []),
            ] } } as never);
        };
        const message = (number = 73) => `Machine ${number} holds quality modules. Quality chance is not modelled yet.`;
        const causesOf = (dialog: HTMLElement) => within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' });

        it.each(['whole', 'cut'] as const)('returns the %s evidence through the real worker', async view => {
            const send = await answerWithRealWorker();
            const research = researchChoiceOf(openProfileStore(null).find('no-research')!);
            const selection = view === 'cut' ? [93] : undefined;
            const response = await send({ type: 'query', requestId: 72, query: {
                kind: 'pasted-blueprint', text: textOf({ modules: true }), inputs: { research, answers: {}, selection },
            } });
            const paste_causes = [{ code: 'quality-module', entity_number: 73, dependencies: [74, 75] }];
            expect(response).toMatchObject({ type: 'answer', answer: {
                kind: 'build', paste_causes, whole: view === 'whole' ? null : { paste_causes },
            } });
        });

        it.each([{ modules: true, sectionOnly: true }, { modules: true, noRecipe: true }])('blocks whole Apply with the original owner number for %o', async options => {
            Render();
            await pasteText(textOf(options));
            const dialog = await dialogOpen();
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            expect(within(causesOf(dialog)).getByText(message())).toBeDefined();
        });

        it('applies a clean paste', async () => {
            const { user } = Render();
            await pasteText(textOf({ sectionOnly: true }));
            await dialogOpen();
            await user.click(apply());
            expect(props.onApplyPaste).toHaveBeenCalledTimes(1);
        });

        it('keeps the quality refusal after editing speed and acknowledging an omitted machine category', async () => {
            const { user } = Render();
            await pasteText(textOf({ modules: true, sectionOnly: true }));
            const dialog = await dialogOpen();
            await typeInto(user, within(dialog).getByRole('textbox', { name: 'Speed, Machine 1' }), '2.5');
            await user.click(within(dialog).getByRole('checkbox', { name: /^Machines \(/ }));
            const crossing = within(dialog).getByRole('checkbox', { name: /^I understand these parts/ });
            const cause = causesOf(dialog);
            expect(within(cause).getAllByRole('listitem').map(item => item.textContent)).toEqual([
                message(), 'Select the box under the entity-number warning.',
            ]);
            await user.click(crossing);
            expect(within(cause).getAllByRole('listitem').map(item => item.textContent)).toEqual([message()]);
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
        });

        it.each(['owner', 'independent', 'dependent', 'unmapped'] as const)('uses the original sources of a repeated-unit split when it is %s', async scenario => {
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
                await typeInto(user, within(dialog).getByRole('textbox', { name: 'Speed, Machine 3' }), '0.75');
            }
            const split = await within(dialog).findByRole('radio', { name: '1 unit × 2 copies: 2 machines' });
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
        });

        it.each([false, true])('uses the selected section and its unresolved evidence (%s)', async unknownArm => {
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return incoming;
                const answer = blueprintAnswer(query);
                // Show the unit picker to exercise the importer's separate unit-selection path.
                return answer.kind === 'build' ? { ...answer, products: [] } : answer;
            });
            const { user } = Render();
            await pasteText(textOf({ modules: true, unknownArm, unitPicker: true }));
            const dialog = await dialogOpen();
            await user.click(await within(dialog).findByRole('radio', { name: /^Section 2: 1 machine/ }));
            await vi.waitFor(() => expect(within(dialog).queryAllByText('Reading the blueprint again…')).toHaveLength(0));
            expect(apply().disabled).toBe(unknownArm);
            tryApply();
            if (unknownArm) {
                expect(props.onApplyPaste).not.toHaveBeenCalled();
                expect(within(causesOf(dialog)).getByText(message())).toBeDefined();
            } else {
                expect(props.onApplyPaste).toHaveBeenCalledTimes(1);
            }
        });

        it.each([false, true])('blocks the selected product that keeps the owner and applies the independent product (qualified: %s)', async qualified => {
            await answerWithRealWorker();
            const { user } = Render(data.names);
            await pasteText(textOf({ modules: true, qualified }));
            const dialog = await dialogOpen();
            const product = qualified ? 'Uncommon copper cable' : 'Copper cable';
            await user.click(await within(dialog).findByRole('radio', { name: product }));
            await within(dialog).findByText(`Selected product: ${product}.`);
            expect(lastBlueprintQuery().inputs.setpoint?.item).toBe(qualified ? 'copper-cable/uncommon' : 'copper-cable');
            expect(apply().disabled).toBe(true);
            tryApply();
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            expect(within(causesOf(dialog)).getByText(message())).toBeDefined();
            await user.click(within(dialog).getByRole('radio', { name: /^iron.gear.wheel$/i }));
            await within(dialog).findByText(/Selected product: iron.gear.wheel/i);
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].machines.map(machine => machine.recipe)).toEqual(['iron-gear-wheel']);
        });
    });

    describe('exact repeats without a suggested setpoint', () => {
        const openSetpoint = { item: 'iron-plate', items_per_second: 2.5, copies: 3 };
        const splitName = '1 unit × 6 copies: 2 machines';
        function repeatedPair(withBelts = false) {
            const entities = [1.5, 9.5].flatMap((x, index) => {
                const id = index * 5 + 1;
                return [
                    { entity_number: id, name: 'assembling-machine-2', position: { x, y: 1.5 }, recipe: 'copper-cable' },
                    { entity_number: id + 1, name: 'fast-inserter', position: { x, y: 3.5 }, direction: 0 },
                    { entity_number: id + 2, name: 'assembling-machine-2', position: { x, y: 5.5 }, recipe: 'electronic-circuit' },
                    ...(withBelts ? [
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
        async function openRepeat(target = openSetpoint, text = repeatedPair()) {
            props.currentForm.setpoint = { ...target };
            props.target = props.currentForm.setpoint;
            const view = Render();
            await pasteText(text);
            const dialog = await dialogOpen();
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            return { ...view, dialog, setpoint: within(within(dialog).getByRole('group', { name: 'Setpoint' })) };
        }
        function disabledSplit(dialog: HTMLElement, name = splitName) {
            const split = within(dialog).queryByRole<HTMLInputElement>('radio', { name });
            expect(split).not.toBeNull();
            expect(split?.disabled).toBe(true);
        }

        it.each([
            ['an existing setpoint', openSetpoint],
            ['an empty build', { ...openSetpoint, item: '', copies: 1 }],
        ] as const)('shows the exact split over %s while the Setpoint row is empty and makes no edit', async (_name, target) => {
            await answerWithRealWorker();
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(query => query.kind === 'pasted-blueprint' ? noSuggestion(query) : worker(query));
            const { dialog, setpoint } = await openRepeat(target);
            expect(setpoint.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toBe('');
            expect(dialog.querySelector('#paste-target-caption')).toBeNull();
            await vi.waitFor(() => disabledSplit(dialog, `1 unit × ${2 * target.copies} copies: 2 machines`));
            expect(within(dialog).getByText('Set a setpoint to check these splits.')).toBeDefined();
            const pasted = noSuggestion(lastBlueprintQuery());
            expect(asked('repeated-unit-structure')).toEqual([{
                kind: 'repeated-unit-structure', source: { machines: pasted.machines, inserters: pasted.inserters, belts: [], chests: [] },
            }]);
            expect(asked('repeated-unit-conversion')).toEqual([]);
            expect(props.onApplyPaste).not.toHaveBeenCalled();
            expect(props.onUndoable).not.toHaveBeenCalled();
        });

        it.each(['checked', 'pending'] as const)('keeps Whole build and disables the split after clearing Setpoint with a %s Check', async check => {
            await answerWithRealWorker();
            const worker = validate.getMockImplementation()!;
            answerWithSplits([2]);
            const checked = validate.getMockImplementation()!;
            let release: (() => void) | undefined;
            validate.mockImplementation(async query => {
                if (query.kind === 'pasted-blueprint') return noSuggestion(query);
                if (query.kind !== 'repeated-unit-conversion') return worker(query);
                const answer = await checked(query);
                if (check === 'pending' && query.config.setpoint.item === 'stone') {
                    await new Promise<void>(resolve => { release = resolve; });
                }
                return answer;
            });
            const { dialog, setpoint, user } = await openRepeat();
            await user.click(setpoint.getByRole('combobox', { name: 'Setpoint item' }));
            await user.click(await screen.findByRole('option', { name: /^stone/i }));
            const rate = setpoint.getByRole('textbox', { name: 'Items per second' });
            fireEvent.change(rate, { target: { value: '4' } });
            fireEvent.blur(rate);
            const box = setpoint.getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
            expect(box.checked).toBe(true);
            if (check === 'pending') {
                await vi.waitFor(() => expect(release).toBeDefined());
            } else {
                const split = await within(dialog).findByRole<HTMLInputElement>('radio', { name: splitName });
                await vi.waitFor(() => expect(split.disabled).toBe(false));
            }
            expect(asked('repeated-unit-conversion')).toContainEqual(expect.objectContaining({
                config: expect.objectContaining({ setpoint: { item: 'stone', items_per_second: 4, copies: 3 } }),
            }));
            await user.click(box);
            await vi.waitFor(() => {
                expect(lastBlueprintQuery().inputs.setpoint?.item).toBe(openSetpoint.item);
                expect(apply().disabled).toBe(false);
            });
            if (release) await act(async () => { release!(); });
            await vi.waitFor(() => disabledSplit(dialog));
            expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: 'Whole build: 4 machines' }).checked).toBe(true);
            expect(within(dialog).getByText('Select the Setpoint box to check these splits.')).toBeDefined();
            expect(asked('repeated-unit-conversion')).not.toContainEqual(expect.objectContaining({
                config: expect.objectContaining({ setpoint: expect.objectContaining({ item: openSetpoint.item }) }),
            }));
            await user.click(apply());
            const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(next.machines.map(machine => machine.recipe)).toEqual(['copper-cable', 'electronic-circuit', 'copper-cable', 'electronic-circuit']);
            expect(next.setpoint).toMatchObject(openSetpoint);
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
            await user.click(setpoint.getByRole('combobox', { name: 'Setpoint item' }));
            await user.click(await screen.findByRole('option', { name: /^stone/i }));
            expect(await within(dialog).findByText(message)).toBeDefined();
            disabledSplit(dialog);
            await user.click(within(dialog).getByRole('checkbox', { name: /^Machines \(/ }));
            expect(within(dialog).queryByRole('radio', { name: splitName })).toBeNull();
        });

        it.each(['split', 'whole'] as const)('applies the %s build with its own output lines on basic belts', async choice => {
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
                    ...noSuggestion(query), output_lines: original, output_lines_item: 'electronic-circuit',
                };
                if (query.kind !== 'repeated-unit-conversion') return worker(query);
                const proved = planRepeatedUnitConversion(query.config, { split: 2 });
                if (proved.kind !== 'available') throw new Error(proved.reason.message);
                const plan = { ...proved, candidate: { ...proved.candidate, output_lines: reduced } };
                const checked = { kind: 'available', plan, validation: {} };
                return { ...checked, splits: [{ ...checked, split: 2 }] };
            });
            props.itemNames = [...(props.itemNames ?? []), 'electronic-circuit'];
            const { user, dialog, setpoint } = await openRepeat({ item: 'electronic-circuit', items_per_second: 1, copies: 1 }, repeatedPair(true));
            const radio = await within(dialog).findByRole<HTMLInputElement>('radio', { name: '1 unit × 2 copies: 2 machines' });
            expect(radio.disabled).toBe(true);
            expect(asked('repeated-unit-structure')).toContainEqual(expect.objectContaining({
                source: expect.objectContaining({ output_lines: original }),
            }));
            await user.click(setpoint.getByRole('combobox', { name: 'Setpoint item' }));
            await user.click(await screen.findByRole('option', { name: /^electronic.circuit/i }));
            await vi.waitFor(() => expect(radio.disabled).toBe(false));
            if (choice === 'split') await user.click(radio);
            await user.click(apply());
            const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(next.output_lines).toEqual(choice === 'split' ? reduced : original);
            expect(next.belts.map(belt => belt.type)).toEqual(choice === 'split' ? ['transport-belt'] : ['transport-belt', 'transport-belt']);
            expect(next.setpoint).toMatchObject({ item: 'electronic-circuit', copies: choice === 'split' ? 2 : 1 });
            expect(next.machines).toHaveLength(choice === 'split' ? 2 : 4);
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
        await user.click(within(dialog).getByRole('button', { name: /iron.ore/i }));
        await vi.waitFor(() => expect(within(dialog).queryByRole('combobox', { name: 'Drill 1 mines' })).toBeNull());
        expect(drills.queryByText('2 of the 2 read are not imported: 1 left out: what it drops into is left out, 1 left out: it drops into nothing the site reads.')).not.toBeNull();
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
        expect(within(dialog).getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toBe('Molten iron');
        expect(dialog.textContent).toContain('The clock assumes fluid can always leave the machine.');
        expect(apply().disabled).toBe(false);
        await typeInto(user, rate!, '75');
        await user.click(apply());
        const accepted = vi.mocked(props.onApplyPaste).mock.calls[0]?.[0];
        expect(accepted?.setpoint).toMatchObject({ item: 'molten-iron', items_per_second: 75 });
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

    const pooledFixtures = [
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

    it.each(pooledFixtures)('checks the pasted pooled %s fluid setpoint with the WASM worker', async (metal, fixture) => {
        const send = await answerWithRealWorker();
        seedProfiles('ore-melting', [{ id: 'ore-melting', name: molten.research.profile, template: null, bonuses: molten.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser(fixture as never));
        const dialog = await dialogOpen();
        const item = within(dialog).getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' });
        await user.click(item);
        await user.click(await screen.findByRole('option', { name: new RegExp(`^Molten ${metal}`, 'i') }));
        const rate = await within(dialog).findByRole<HTMLInputElement>('textbox', { name: 'Fluid per Second' });
        await typeInto(user, rate, '25');
        expect(dialog.textContent).toContain('The clock uses fluid made and used over each period.');
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const form = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        const config = formDataToConfig(form);
        expect(await send({ type: 'validate', requestId: 103, config })).toMatchObject(pooledCapacities(metal));
    });

    const importedPooledConfig = (metal: 'iron' | 'copper', fixture: (typeof pooledFixtures)[number][1]) => {
        const hand = handFluidConfig(metal);
        const imported = importBlueprint(encodeBlueprintFileBrowser(fixture as never),
            { research: molten.research, answers: {}, setpoint: hand.setpoint }, data);
        if (imported.kind !== 'build') throw new Error(imported.problem);
        return { hand, config: { ...hand, fluid_topology: imported.fluid_topology } };
    };

    it.each(pooledFixtures)('reloads and checks the imported pooled %s fluid setpoint with the WASM worker', async (metal, fixture) => {
        const send = await answerWithRealWorker();
        const { hand, config } = importedPooledConfig(metal, fixture);
        const checked = await send({ type: 'validate', requestId: 103, config });
        expect(checked).toMatchObject(pooledCapacities(metal));
        const reloaded = parseConfigFromJson(JSON.stringify(withConfigFormat(config)));
        expect(await send({ type: 'validate', requestId: 103, config: reloaded })).toEqual(checked);
        const mismatched = { ...reloaded, machines: reloaded.machines.map(machine =>
            machine.recipe === `casting-${metal}` ? { ...machine, productivity: 51 } : machine) };
        const capacityMessage = 'The fluid storage capacity is unknown for this build.';
        expect(await send({ type: 'validate', requestId: 105, config: mismatched })).toMatchObject({
            type: 'validation-failed', message: capacityMessage,
            diagnostics: [{ kind: 'field', path: ['fluid_topology'], message: capacityMessage }],
        });
        expect(await send({ type: 'validate', requestId: 103, config: hand })).toEqual(checked);
    });

    it.each(pooledFixtures)('refuses a disconnected %s paste in the WASM worker', async (metal, fixture) => {
        const send = await answerWithRealWorker();
        const config = handFluidConfig(metal);
        const disconnectedBlueprint = { ...fixture.blueprint, entities: fixture.blueprint.entities.filter(entity => entity.entity_number !== 20) };
        const disconnected = importBlueprint(encodeBlueprintFileBrowser({ blueprint: disconnectedBlueprint } as never),
            { research: molten.research, answers: {}, setpoint: config.setpoint }, data);
        if (disconnected.kind !== 'build') throw new Error(disconnected.problem);
        const disconnectedConfig = { ...config, fluid_topology: disconnected.fluid_topology };
        const portMessage = 'Connect the foundry ports for the selected fluid.';
        expect(await send({ type: 'validate', requestId: 109, config: disconnectedConfig })).toMatchObject({
            type: 'validation-failed', message: portMessage,
            diagnostics: [{ kind: 'field', path: ['fluid_topology'], message: portMessage }],
        });
    });

    it.each(pooledFixtures)('refuses stale %s topology in Check and Generate', async metal => {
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
        ['iron', ironFluidChain, 100, false],
        ['copper', copperFluidChain, 25300, false],
        ['iron selection cut', ironFluidChain, 100, true],
    ] as const)('writes the %s fluid topology to the exported build and keeps it on reload', async (name, fixture, capacity, cut) => {
        await answerWithRealWorker();
        const { user, rerender, container } = Render();
        await pasteText(encodeBlueprintFileBrowser(fixture as never));
        const dialog = await dialogOpen();
        if (cut) {
            await user.click(await within(dialog).findByRole('radio', { name: /^Section 1: 1 machine/ }));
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
            rerender({ currentForm: reopened, config: formDataToConfig(reopened) });
            expect(JSON.parse(await save()).fluid_topology).toEqual(config.fluid_topology);
            expect(blobs).toHaveLength(2);
        } finally {
            createURL.mockRestore();
            revokeURL.mockRestore();
        }
    });

    it.each([['direction', 8], ['mirror', false]] as const)('leaves fluid topology out when the machine %s changes', async (field, value) => {
        await answerWithRealWorker();
        const { user } = Render();
        await pasteText(encodeBlueprintFileBrowser(copperFluidChain as never));
        await dialogOpen();
        await user.click(apply());
        const form = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(formDataToConfig(form).fluid_topology).toBeDefined();
        const [melter, caster] = form.machines;
        expect(formDataToConfig({ ...form, machines: [melter, { ...caster, [field]: value }] }).fluid_topology).toBeUndefined();
    });

    it('switches a lava paste from stone to molten iron and keeps the chosen lower rate', async () => {
        const send = await answerWithRealWorker();
        seedProfiles('lava-melting', [{ id: 'lava-melting', name: lava.research.profile, template: null, bonuses: lava.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        await pasteText(encodeBlueprintFileBrowser({ blueprint: lava.blueprint } as never));
        const dialog = await dialogOpen();
        const item = within(dialog).getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' });
        expect(item.value).toBe('Stone');
        expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Items per second' }).value).toBe('3.75');
        await user.click(item);
        const fluid = screen.queryByRole('option', { name: /^Molten iron/ });
        expect(fluid).not.toBeNull();
        await user.click(fluid!);
        const fluidRate = () => within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Fluid per Second' });
        await vi.waitFor(() => expect(fluidRate().value).toBe('93.75'));
        expect(dialog.textContent).toContain('The clock assumes fluid can always leave the machine.');
        await typeInto(user, fluidRate(), '75');
        await typeInto(user, within(dialog).getByRole('textbox', { name: 'Copies' }), '2');
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toEqual({ item: 'molten-iron', copies: 2 }));
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        expect(item.value).toBe('Molten iron');
        expect(fluidRate().value).toBe('75');
        await user.click(apply());
        const config = formDataToConfig(vi.mocked(props.onApplyPaste).mock.calls[0]![0]);
        const reopened = parseConfigFromJson(JSON.stringify(config));
        expect(reopened.setpoint).toMatchObject({ item: 'molten-iron', items_per_second: 75, copies: 2 });
        expect(await send({ type: 'validate', requestId: 100, config: reopened })).toMatchObject({ type: 'validated' });
        const result = await send({ type: 'plan', runId: 101, config: reopened, streamLogs: false });
        expect(result.type).toBe('primary-completed');
        if (result.type !== 'primary-completed') return;
        const clock = result.primary?.alternatives[0];
        expect(clock?.assessment).toMatchObject({ holds: true, product_kind: 'fluid', items_per_second: 75 });
        expect(clock?.ranking).toMatchObject({ meets_target_rate: true, holds_expected_output: true, rate_off_target: 0 });
    });

    it('keeps an explicit molten iron pick when it asks about the paste again', async () => {
        await answerWithRealWorker();
        seedProfiles('ore-melting', [{ id: 'ore-melting', name: molten.research.profile, template: null, bonuses: molten.research.bonuses }]);
        const user = userEvent.setup();
        render(<GameNamesContext.Provider value={data.names!}><ConfigImportExport {...props} /></GameNamesContext.Provider>);
        const blueprint = { ...molten.blueprint, entities: [...molten.blueprint.entities,
            { entity_number: 6, name: 'assembling-machine-3', position: { x: 8.5, y: 0.5 }, recipe: 'iron-gear-wheel' }] };
        await pasteText(encodeBlueprintFileBrowser({ blueprint } as never));
        const dialog = await dialogOpen();
        const item = within(dialog).getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' });
        expect(item.value).toBe('Iron gear wheel');
        await user.click(item);
        await user.click(await screen.findByRole('option', { name: /^Molten iron/ }));
        const rate = within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Fluid per Second' });
        await typeInto(user, rate, '75');
        await typeInto(user, within(dialog).getByRole('textbox', { name: 'Copies' }), '2');
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toEqual({ item: 'molten-iron', copies: 2 }));
        await vi.waitFor(() => expect(item.value).toBe('Molten iron'));
        expect(rate.value).toBe('75');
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
            type: 'infinity-chest', item_filter: [{ item_name: 'iron-plate', request_count: 100 }],
        }));
        expect(config.inserters).toContainEqual(expect.objectContaining({
            source: { type: 'chest', id: config.chests![0].id }, sink: { type: 'machine', id: config.machines[0].id },
        }));
        const check = async (value: typeof config) => validate.getMockImplementation()!({ kind: 'inserter-coverage', config: value });
        const missing = expect.objectContaining({ kind: 'missing_input_inserter', item_name: 'iron-plate', machine_id: config.machines[0].id });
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

    it('previews a worker split on the original layout and applies its candidate only on Import', async () => {
        answerWithSplits([2]);
        const { user } = Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        const whole = await within(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 2 machines' });
        expect(whole.checked).toBe(true);
        expect(within(dialog).queryByText('Use simpler version')).toBeNull();
        expect(within(dialog).getByRole('group', { name: 'The layout of the build' })).toBeDefined();
        expect(dialog.querySelectorAll('[data-unit-frame]')).toHaveLength(2);
        await user.click(within(dialog).getByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
        expect(dialog.textContent).toContain('Copies 1 → 2. Machines 2 → 1. Inserters 10 → 3.');
        expect(dialog.querySelectorAll('[data-unit-frame][data-kept="true"]')).toHaveLength(1);
        expect(dialog.querySelectorAll('[data-unit-frame][data-kept="false"]')).toHaveLength(1);
        expect(within(dialog).getByRole('group', { name: 'The layout of the build' })).toBeDefined();
        expect(props.onApplyPaste).not.toHaveBeenCalled();
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.machines).toHaveLength(1);
        expect(next.inserters).toHaveLength(3);
        expect(next.chests).toHaveLength(0);
        expect(next.setpoint).toMatchObject({ item: 'utility-science-pack', copies: 2 });
        expect(next.setpoint.copy_offset).toEqual({ x: 9, y: 0 });
        const original = blueprintAnswer(lastBlueprintQuery());
        if (original.kind !== 'build' || Option.isNone(original.suggested_target)) throw new Error('no suggested build');
        expect(next.setpoint.items_per_second).toEqual(targetToFill(original.suggested_target.value).items_per_second);
    });

    it('applies a repeated-unit candidate without the original paste\'s output lines, and the whole build with them', async () => {
        const graph = { lines: [{ id: '1/1', length: 128, end: 'loader' as const }], side_loads: [], splitters: [],
            drops: [{ inserter: 1, copy: 1, entity: 1, line: '1/1', spot: 64 }], terminal_lanes: [{ line: '1/1', belt: 1, lane: 1, physical: 1 as const }], copies: 1, fallbacks: [] };
        const withGraph = async (split: boolean) => {
            answerWithSplits([2]);
            const inner = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                const answer = await inner(query);
                return query.kind === 'pasted-blueprint' && answer.kind === 'build' ? { ...answer, output_lines: graph, output_lines_item: 'utility-science-pack' } : answer;
            });
            const { user } = Render();
            await pasteText(twoUnitScaffold.trim());
            const dialog = await dialogOpen();
            await within(dialog).findByRole('radio', { name: 'Whole build: 2 machines' });
            if (split) await user.click(within(dialog).getByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
            await user.click(apply());
            const next = vi.mocked(props.onApplyPaste).mock.calls.at(-1)![0];
            cleanup();
            return next;
        };
        expect((await withGraph(false)).output_lines).toEqual(graph);
        const candidate = await withGraph(true);
        expect(candidate.setpoint.copies).toBe(2);
        expect(candidate.output_lines).toBeUndefined();
    });

    it('restores the original paste, with the chests the unit leaves out, when Whole build is chosen again', async () => {
        answerWithSplits([2]);
        const { user } = Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        const whole = await within(dialog).findByRole('radio', { name: 'Whole build: 2 machines' });
        await user.click(within(dialog).getByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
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
        props.currentForm.chests = [{ id: 75, _uuid: 'previous', type: 'buffer-chest', item_filter: 'iron-plate', storage_size: 16 }];
        const { user } = Render();
        // the whole paste has chests and the unit none: a paste with no chest at all keeps the build's own
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        await user.click(await within(dialog).findByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
        expect(dialog.textContent).toContain('Chests 4 → 0.');
        expect(dialog.querySelectorAll('[data-unit-frame][data-kept="true"]')).toHaveLength(1);
        expect(dialog.querySelectorAll('[data-unit-frame][data-kept="false"]')).toHaveLength(1);
        expect.soft(dialog.querySelector('#paste-machines-counts')?.textContent).toContain('1 after import.');
        expect.soft(dialog.querySelector('#paste-inserters-counts')?.textContent).toContain('3 after import.');
        expect.soft(dialog.querySelector('#paste-chests-counts')?.textContent).toContain('0 after import.');
        expect.soft(within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Copies' }).value).toBe('2');
        expect.soft(within(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(true);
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
        fireEvent.click(await within(dialog).findByLabelText('1 unit × 2 copies: 2 machines', { selector: 'input[type="radio"]' }));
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
        props.currentForm.setpoint = { item: 'utility-science-pack', items_per_second: 0.1, copies: 1 };
        props.target = props.currentForm.setpoint;
        const { user } = Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        expect(within(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(false);
        await user.click(await within(dialog).findByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
        const targetBox = within(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
        expect([targetBox.checked, targetBox.disabled]).toEqual([true, true]);
        expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Copies' }).value).toBe('2');
        expect.soft(dialog.querySelector('#paste-target-caption')?.textContent).toContain('0.1/s');
        expect.soft(dialog.querySelector('#paste-target-caption')?.textContent).not.toContain('The target needs');
        const rate = within(dialog).getByRole('textbox', { name: 'Items per second' });
        fireEvent.change(rate, { target: { value: '0.12' } }); fireEvent.blur(rate);
        expect((await within(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 2 machines' })).checked).toBe(true);
        expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Copies' }).value).toBe('1');
        await user.click(apply());
        const accepted = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(accepted.machines).toHaveLength(2);
        expect(accepted.setpoint).toMatchObject({ copies: 1, items_per_second: 0.12 });
    });

    it('keeps the current build when a split preview is cancelled', async () => {
        answerWithSplits([2]);
        const before = structuredClone(props.currentForm);
        Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        fireEvent.click(await within(dialog).findByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(props.currentForm).toEqual(before);
        expect(props.onApplyPaste).not.toHaveBeenCalled();
        expect(props.onUndoable).not.toHaveBeenCalled();
    });

    it.each([
        ['profile', async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
            await user.click(within(dialog).getByRole('combobox', { name: 'Research profile' }));
            await user.click(await screen.findByRole('option', { name: /^All research/ }));
        }],
        ['item', async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
            await user.click(within(dialog).getByRole('combobox', { name: 'Setpoint item' }));
            await user.click(await screen.findByRole('option', { name: /^stone/i }));
        }],
        ['copies', async (dialog: HTMLElement) => {
            const copies = within(dialog).getByRole('textbox', { name: 'Copies' });
            fireEvent.change(copies, { target: { value: '3' } }); fireEvent.blur(copies);
        }],
    ] as const)('discards a selected split when the %s changes, gates the pending answer and plans from its new result', async (_name, change) => {
        answerWithSplits([2]);
        const { user } = Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        await user.click(await within(dialog).findByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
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
            expect(within(dialog).queryByRole('radio', { name: '1 unit × 2 copies: 1 machines' })).toBeNull();
            expect(apply().disabled).toBe(true);
            for (const radio of within(dialog).getAllByRole('radio', { name: 'Yes, one belt for all copies' })) fireEvent.click(radio);
        }
        const whole = await within(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 2 machines' });
        expect(whole.checked).toBe(true);
        if (_name === 'copies') {
            await user.click(within(dialog).getByRole('radio', { name: '1 unit × 6 copies: 1 machines' }));
            expect(dialog.textContent).toContain('Copies 3 → 6. Machines 2 → 1. Inserters 10 → 3.');
        }
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.machines).toHaveLength(_name === 'copies' ? 1 : 2);
        expect(next.inserters).toHaveLength(_name === 'copies' ? 3 : 10);
        expect(next.chests).toHaveLength(_name === 'copies' ? 0 : 4);
        expect(next.setpoint.copies).toBe(_name === 'copies' ? 6 : lastBlueprintQuery().inputs.setpoint?.copies);
    });

    it('resets a split after an answered lane is changed, even if the worker returns the same entity lists', async () => {
        answerWithSplits([2]);
        const worker = validate.getMockImplementation()!;
        let answerKey = '';
        validate.mockImplementation(async (query: EngineQuery) => {
            if (query.kind !== 'pasted-blueprint') return worker(query);
            const answer = blueprintAnswer({ ...query, inputs: { ...query.inputs, answers: {} } });
            if (answer.kind !== 'build') return answer;
            const first = answer.layout.lines[0].first;
            answerKey = `lane-item:${first}:1`;
            return { ...answer, questions: query.inputs.answers?.[answerKey] ? [] : [{ key: answerKey, kind: 'lane-item',
                subject: { label: 'Belt 1', entity_number: first, lane: 1 }, candidates: ['iron-plate', 'copper-ore'] }] };
        });
        const { user } = Render();
        await pasteText(twoUnitScaffold.trim());
        const dialog = await dialogOpen();
        fireEvent.click(await within(dialog).findByRole('button', { name: /^iron.plate$/i }));
        await user.click(await within(dialog).findByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
        fireEvent.click(within(dialog).getByRole('button', { name: /^copper.ore$/i }));
        expect(lastBlueprintQuery().inputs.answers?.[answerKey]).toBe('copper-ore');
        const whole = await within(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 2 machines' });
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

    it.each(['{', '['])('says Sidecar exports are no longer supported for JSON that opens with %s and is no build file, and asks the worker nothing', async opening => {
        Render();
        await pasteText(` ${opening === '{' ? JSON.stringify({ machines: incoming.machines }) : '[]'}`);
        expect(await screen.findByRole('dialog', { name: 'Sidecar exports are no longer supported' })).toBeDefined();
        expect(validate).not.toHaveBeenCalled();
    });

    it('sends any other text to the import, with the research of No research and no answer', async () => {
        Render();
        await pasteText(`  ${iron}\n`);
        await dialogOpen();
        const query = asked('pasted-blueprint')[0] as Extract<EngineQuery, { kind: 'pasted-blueprint' }>;
        expect(query.text).toBe(iron);
        expect(query.inputs.answers).toEqual({});
        expect(query.inputs.research).toMatchObject({ profile: 'No research', template: 'no-research', bonuses: { mining_drill_productivity_bonus: 0 } });
    });

    it.each(Object.keys(BLUEPRINT_PROMPTS) as (keyof typeof BLUEPRINT_PROMPTS)[])('says its own prompt for the problem %s', async problem => {
        validate.mockResolvedValue({ kind: 'problem', problem });
        Render();
        await pasteText('0eNqsomething');
        expect((await pastePrompt()).textContent).toContain(BLUEPRINT_PROMPTS[problem].text);
    });

    it('says a book is to be pasted one blueprint at a time, from the real import', async () => {
        Render();
        await pasteText(encodeBlueprintFileBrowser({ blueprint_book: { item: 'blueprint-book', blueprints: [], version: 562949954076673 } } as never));
        expect((await pastePrompt()).textContent).toMatch(/copy one blueprint of it/);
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

    function siloCargoText(quality: string, filterQuality: string) {
        const at = (entity_number: number, name: string, x: number, y: number, fields = {}) => ({ entity_number, name, position: { x, y }, ...fields });
        const entities = [
            at(1, 'infinity-chest', 0.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality, count: 100, mode: 'at-least' }] } }),
            at(2, 'stack-inserter', 0.5, -0.5, { quality: 'legendary', direction: 0 }),
            ...[0, 1, 2].map(x => at(3 + x, 'turbo-transport-belt', x + 0.5, 0.5, { direction: 4 })),
            at(6, 'stack-inserter', 1.5, 1.5, { quality: 'legendary', direction: 0, use_filters: true,
                filter_mode: 'whitelist', filters: [{ index: 1, name: 'iron-plate', quality: filterQuality, comparator: '=' }] }),
            at(7, 'rocket-silo', 1.5, 6.5, { recipe: 'rocket-part', recipe_quality: 'rare' }),
            at(8, 'steel-chest', -0.5, 0.5),
        ];
        return encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', entities, version: 562949954076673 } } as never);
    }

    function qualityLaneText(mixed: boolean, secondProduct = false) {
        const at = (entity_number: number, name: string, x: number, y: number, fields = {}) => ({ entity_number, name, position: { x, y }, ...fields });
        const stock = (quality: string) => ({ infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality, count: 100, mode: 'at-least' }] } });
        const extra = mixed ? -1 : 1;
        const feedX = mixed ? 1.5 : 0.5;
        const entities = [
            at(1, 'infinity-chest', 0.5, -1.5, stock('normal')),
            at(2, 'stack-inserter', 0.5, -0.5, { direction: 0, quality: 'legendary' }),
            ...[0, 1, 2, 3].map(x => at(3 + x, 'turbo-transport-belt', x + 0.5, 0.5, { direction: 4 })),
            at(7, 'infinity-chest', feedX, 0.5 + extra * 2, stock('uncommon')),
            at(8, 'stack-inserter', feedX, 0.5 + extra, { direction: mixed ? 0 : 8, quality: 'legendary' }),
            at(9, 'stack-inserter', 2.5, 1.5, { direction: 0, quality: 'legendary', use_filters: true,
                filters: [{ index: 1, name: 'iron-plate', quality: 'uncommon', comparator: '=' }],
                control_behavior: { circuit_set_filters: true } }),
            at(10, 'assembling-machine-3', 2.5, 3.5, { recipe: 'iron-gear-wheel', recipe_quality: 'uncommon' }),
            at(11, 'stack-inserter', 2.5, 5.5, { direction: 0, quality: 'legendary' }),
            at(12, 'steel-chest', 2.5, 6.5),
            at(13, 'steel-chest', -0.5, 0.5),
            ...(secondProduct ? [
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
            paste_causes: [expect.objectContaining({ code: 'mixed-quality-lane', entity_number: 3, lane: 2, items: ['iron-plate', 'iron-plate/uncommon'] })],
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
        const setpoint = { item: 'iron-gear-wheel/uncommon', copies: 2, items_per_second: 4 };
        rerender({ target: setpoint, currentForm: { ...props.currentForm, setpoint } });
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toMatchObject({ item: setpoint.item }));
        expect(within(within(dialog).getByRole('alert', { name: 'This paste cannot be imported yet:' })).queryByText(reason)).not.toBeNull();
        expect(apply().disabled).toBe(true);
        tryApply();
        expect(props.onApplyPaste).not.toHaveBeenCalled();
    });

    it('keeps both lane keys and the chosen qualified setpoint when applying and reopening the paste', async () => {
        const send = await answerWithRealWorker();
        const setpoint = { item: 'iron-gear-wheel/uncommon', copies: 1, items_per_second: 4 };
        props.target = setpoint;
        const { user } = Render(data.names);
        await pasteText(qualityLaneText(false));
        const dialog = await dialogOpen();
        const filterRow = within(dialog).getByRole('group', { name: /inserter .* filters/i });
        expect(within(filterRow).queryByRole('button', { name: /uncommon iron plate/i })).not.toBeNull();
        expect(dialog.textContent).not.toMatch(/iron-(?:plate|gear-wheel)\/uncommon/);
        const filter = within(filterRow).getByRole('button', { name: /uncommon iron plate/i });
        fireEvent.contextMenu(filter);
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.inserterFilters).toEqual({ 9: [] }));
        fireEvent.click(within(filterRow).getByRole('button', { name: 'Add filter 1' }));
        const dialogPicker = within(await screen.findByRole('dialog', { name: 'Choose an inserter filter' }));
        fireEvent.change(dialogPicker.getByLabelText('Search items'), { target: { value: 'uncommon iron plate' } });
        fireEvent.click(dialogPicker.getByRole('button', { name: 'Uncommon iron plate' }));
        fireEvent.click(dialogPicker.getByRole('button', { name: 'Apply' }));
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs).toMatchObject({
            setpoint: { item: setpoint.item, copies: 1 }, inserterFilters: { 9: ['iron-plate/uncommon'] },
        }));
        const picker = within(dialog).getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' });
        fireEvent.mouseDown(picker);
        const choices = await screen.findByRole('listbox');
        const qualified = within(choices).getByRole('option', { name: 'Uncommon iron gear wheel' });
        expect(qualified.querySelector('img')?.getAttribute('src'), qualified.outerHTML).toBe('/icons/iron-gear-wheel.png');
        fireEvent.click(qualified);
        const target = within(dialog).getByRole('checkbox', { name: /setpoint/i });
        if (!(target as HTMLInputElement).checked) await user.click(target);
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const applied = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        const saved = JSON.parse(JSON.stringify(withConfigFormat(applied)));
        const reopened = await send({ type: 'query', requestId: 1, query: { kind: 'saved-config', config: saved } });
        expect(reopened).toMatchObject({ type: 'answer', answer: { problem: null, form: {
            setpoint: { item: setpoint.item },
            belts: [expect.objectContaining({ lanes: expect.arrayContaining([
                expect.objectContaining({ ingredient: 'iron-plate' }),
                expect.objectContaining({ ingredient: 'iron-plate/uncommon' }),
            ]) })],
            machines: [expect.objectContaining({ recipe: 'iron-gear-wheel', recipe_quality: 'uncommon', use_recipe_quality: true })],
        } } });
        const config = formDataToConfig(applied);
        const legacy = { id: 99, recipe: 'iron-gear-wheel', recipe_quality: 'rare' as const, crafting_speed: 1, productivity: 0 };
        const file = await send({ type: 'query', requestId: 2, query: { kind: 'config-file', config: withConfigFormat({
            ...config, machines: [...config.machines, legacy],
        }) } });
        expect(file).toMatchObject({ type: 'answer', answer: {
            setpoint: { item: setpoint.item }, belts: config.belts,
            machines: [...config.machines, legacy], inserters: config.inserters,
        } });
        if (file.type !== 'answer') return;
        const reopenedConfig = file.answer as EngineAnswers['config-file'];
        const gear = 'iron-gear-wheel';
        const output = FactorioDataService.findRecipe(gear)!;
        const outputs = reopenedConfig.machines.map(machine => {
            const quality = machine.use_recipe_quality ? parseItemKey(`${gear}/${machine.recipe_quality}`)?.quality : undefined;
            return setpointOutputOfRecipe(recipeWithItemQuality(output, quality));
        });
        expect(outputs).toEqual([
            expect.objectContaining({ item: setpoint.item }), expect.objectContaining({ item: gear }),
        ]);
        const change = vi.fn();
        cleanup();
        function ReopenedSetpoint() {
            const [item, setItem] = useState(reopenedConfig.setpoint.item);
            return <SetpointForm recipe={item} counts="made" copies={1} itemsPerSecond={2} machinesMax={null}
                recipeNames={[gear]} machineRecipes={[gear]} eligibleOutputs={[gear, setpoint.item]}
                recipeOutputOf={name => name === gear ? { kind: 'output', item: gear, choices: [gear, setpoint.item] } : null}
                onRecipeChange={next => { change(next); setItem(next); }} onCopiesChange={vi.fn()} onItemsPerSecondChange={vi.fn()} onCountsChange={vi.fn()} />;
        }
        render(<GameNamesContext.Provider value={data.names!}><ReopenedSetpoint /></GameNamesContext.Provider>);
        const outputPicker = screen.getByRole('combobox', { name: 'Output' });
        expect(outputPicker.textContent).toBe('Uncommon iron gear wheel');
        for (const label of ['Iron gear wheel', 'Uncommon iron gear wheel']) {
            fireEvent.mouseDown(outputPicker);
            fireEvent.click(screen.getByRole('option', { name: label }));
        }
        expect(change.mock.calls).toEqual([[gear], [setpoint.item]]);
    });

    it('chooses either terminal gear quality by its accessible name', async () => {
        await answerWithRealWorker();
        Render(data.names);
        await pasteText(qualityLaneText(false, true));
        const dialog = await dialogOpen();
        const choices = within(within(dialog).getByRole('radiogroup', { name: 'Section to clock' }));
        const normal = choices.getByRole<HTMLInputElement>('radio', { name: 'Iron gear wheel' });
        const uncommon = choices.getByRole<HTMLInputElement>('radio', { name: 'Uncommon iron gear wheel' });
        expect(normal.value).toBe('iron-gear-wheel');
        expect(uncommon.value).toBe('iron-gear-wheel/uncommon');
        fireEvent.click(uncommon);
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.product).toBe(uncommon.value));
        expect(await within(dialog).findByText('Selected product: Uncommon iron gear wheel.')).toBeDefined();
        expect(dialog.textContent).not.toContain(uncommon.value);
    });

    it('names qualified fuel in Import details and keeps the normal fuel title', async () => {
        const send = await answerWithRealWorker();
        validate.mockImplementation(async (query: EngineQuery) => {
            const result = await send({ type: 'query', requestId: 99, query });
            if (result.type !== 'answer') throw new Error(JSON.stringify(result));
            const answer = result.answer as EngineAnswers['pasted-blueprint'];
            if (query.kind !== 'pasted-blueprint' || answer.kind !== 'build') return result.answer;
            const machine = answer.machines[0];
            return { ...answer, machines: [
                { ...machine, fuel: 'coal/uncommon' },
                { ...machine, id: 99, fuel: 'coal' },
            ] };
        });
        Render(data.names);
        await pasteText(qualityLaneText(false));
        const dialog = await dialogOpen();
        fireEvent.click(within(dialog).getByText('Import details'));
        const qualified = within(dialog).getByText(/imported fuel uncommon coal/i);
        const normal = within(dialog).getByText(/imported fuel coal/i);
        expect(qualified.getAttribute('title')).toBe('Uncommon coal');
        expect(normal.getAttribute('title')).toBe('Coal (coal)');
        expect(dialog.textContent).not.toContain('coal/uncommon');
    });

    it('shows matched rare belt cargo with qualified lane and filter keys', async () => {
        const send = await answerWithRealWorker();
        const text = siloCargoText('rare', 'rare');
        const result = await send({ type: 'query', requestId: 72, query: {
            kind: 'pasted-blueprint', text, inputs: { research: researchChoiceOf(openProfileStore(null).find('no-research')!), answers: {} },
        } });
        expect(result).toMatchObject({ type: 'answer', answer: {
            kind: 'build',
            belts: [expect.objectContaining({ lanes: expect.arrayContaining([expect.objectContaining({ ingredient: 'iron-plate/rare' })]) })],
            inserters: expect.arrayContaining([expect.objectContaining({ filters: ['iron-plate/rare'] })]),
        } });
        Render();
        await pasteText(text);
        expect(await dialogOpen()).toBeDefined();
    });

    it.each([['normal', 'rare'], ['rare', 'normal']])('blocks a silo paste with %s cargo and a %s filter', async (quality, filterQuality) => {
        await answerWithRealWorker();
        Render();
        await pasteText(siloCargoText(quality, filterQuality));
        await screen.findByRole('dialog', { name: /^(Paste from Factorio|Confirm Import from Factorio)$/ });
        expect(screen.queryByRole('button', { name: 'Import Selected' })).toBeNull();
        expect(props.onApplyPaste).not.toHaveBeenCalled();
        expect((await pastePrompt()).textContent).toContain("This inserter's filter quality does not match the item on its belt.");
    });

    it('gives its own prompt, not the Sidecar\'s, where the worker throws', async () => {
        validate.mockRejectedValue(new Error('Invalid machine at index 0: bad'));
        Render();
        await pasteText(iron);
        const prompt = await pastePrompt();
        expect(prompt.textContent).toContain(BLUEPRINT_FAILED_PROMPT.text);
        expect(prompt.textContent).not.toMatch(/update the Sidecar mod/);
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
        expect(within(dialog).getByRole('combobox', { name: 'Drill 1 mines' })).toBeDefined();
        // the candidates as item icons, each an answer
        expect(within(dialog).getByRole('button', { name: /iron.ore/i })).toBeDefined();
        expect(within(dialog).getByRole('group', { name: 'Setpoint' })).toBeDefined();
        expect(within(dialog).queryByRole('region', { name: 'Notes' }) !== null).toBe(direct.notes.some(note => note.code !== 'world:unknown-name'));
        expect(apply().disabled).toBe(true);
        tryApply();
        expect(props.onApplyPaste).not.toHaveBeenCalled();

        await user.click(within(dialog).getByRole('button', { name: /iron.ore/i }));
        await screen.findByRole('checkbox', { name: /^Drills \(1\)/ });
        expect(readLine()).toMatch(/\b2 machines\b/);
        // the machines wait on the ore their recipe comes from; once answered, each shows what its values are made of
        const values = within(dialog).getByRole('group', { name: 'Machine values' });
        expect(values.textContent).toMatch(/speed [\d.]+ \(\d+ beacons?, \d+ modules?\); productivity [\d.]+ % = base [\d.]+ \+ modules [\d.]+ \+ research [\d.]+, at most \d+/);
        expect(lastBlueprintQuery().inputs.answers).toEqual({ 'drill-ore:1': 'iron-ore' });
        expect(within(dialog).queryByRole('combobox', { name: 'Drill 1 mines' })).toBeNull();
        expect(apply().disabled).toBe(false);
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.drills!.configs.map(drill => drill.mined_item_name)).toEqual(['iron-ore']);
        expect(next.research).toMatchObject({ profile: 'No research', template: 'no-research' });
        expect(next.machines.every(machine => machine._prototype_source === 'blueprint')).toBe(true);
        expect(next.setpoint.item).toBe('iron-plate');
    });

    it('shows one setpoint row after the questions, the machine values under Machines, and the notes last', async () => {
        const { user } = Render();
        await pasteText(iron);
        const dialog = await dialogOpen();
        const follows = (first: Element, second: Element) => (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        const setpoint = within(dialog).getByRole('group', { name: 'Setpoint' });
        expect(follows(within(dialog).getByRole('group', { name: 'Questions' }), setpoint)).toBe(true);
        // with no item yet, the row writes nothing: its box is off and cannot be ticked
        const box0 = within(setpoint).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' });
        expect([box0.checked, box0.disabled]).toEqual([false, true]);
        await user.click(within(dialog).getByRole('button', { name: /iron.ore/i }));
        const machines = await screen.findByRole('checkbox', { name: /^Machines \(/ });
        // the setpoint is shown once: its checkbox, item, rate and copies in one row
        expect(within(dialog).getAllByRole('group', { name: 'Setpoint' })).toHaveLength(1);
        expect(within(dialog).queryByRole('checkbox', { name: /^Setpoint:/ })).toBeNull();
        expect(within(setpoint).getByRole('checkbox', { name: 'Setpoint' })).toBeDefined();
        expect(within(dialog).getAllByRole('combobox', { name: 'Setpoint item' })).toHaveLength(1);
        const values = within(dialog).getByRole('group', { name: 'Machine values' });
        const box = (name: string) => dialog.querySelector(`[data-paste-category="${name}"]`)!;
        expect(box('machines').contains(values)).toBe(true);
        const notes = await within(dialog).findByRole('region', { name: 'Notes' });
        const order = [setpoint, machines, values, box('drills'), box('inserters'), box('belts'), box('chests'), notes];
        order.slice(1).forEach((element, index) => expect(follows(order[index], element), `row ${index + 1} before row ${index}`).toBe(true));
        expect(follows(box('chests'), notes)).toBe(true);
    });

    it('asks the worker again when the user picks another setpoint item', async () => {
        const { user } = Render();
        await pasteText(iron);
        const dialog = await dialogOpen();
        await user.click(within(dialog).getByRole('button', { name: /iron.ore/i }));
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toEqual({ item: 'iron-plate', copies: 1 }));
        const before = asked('pasted-blueprint').length;
        await user.click(within(within(dialog).getByRole('group', { name: 'Setpoint' })).getByRole('combobox', { name: 'Setpoint item' }));
        await user.click(await screen.findByRole('option', { name: /^stone/i }));
        await vi.waitFor(() => expect(asked('pasted-blueprint').length).toBe(before + 1));
        expect(lastBlueprintQuery().inputs.setpoint).toEqual({ item: 'stone', copies: 1 });
        // the row is ticked for the item the user chose
        expect(within(within(dialog).getByRole('group', { name: 'Setpoint' })).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(true);
    });

    it('marks a value that rests on no read of the game "please check", beside the entity it is about', async () => {
        const { user } = Render();
        await pasteText(iron);
        const dialog = await dialogOpen();
        await user.click(within(dialog).getByRole('button', { name: /iron.ore/i }));
        const notes = await within(dialog).findByRole('region', { name: 'Notes' });
        const direct = importBlueprint(iron, lastBlueprintQuery().inputs, data);
        if (direct.kind !== 'build') throw new Error('no build');
        const checked = direct.notes.filter(note => note.please_check);
        expect(checked.length).toBeGreaterThan(0);
        expect(notes.querySelectorAll('[data-note]').length).toBe(direct.notes.filter(note => note.code !== 'world:unknown-name').length);
        expect(within(notes).getAllByText('please check').length).toBe(checked.length);
        expect(notes.textContent).toMatch(/Belt \d+: [^.]+: its lane is not checked in the game yet\./);
    });

    it('asks the worker again with another profile\'s numbers, and remembers the choice', async () => {
        const { user } = Render();
        await pasteText(iron);
        const dialog = await dialogOpen();
        const before = asked('pasted-blueprint').length;
        await user.click(within(dialog).getByRole('combobox', { name: 'Research profile' }));
        await user.click(await screen.findByRole('option', { name: /All research/ }));
        await screen.findByText(/Numbers used: mining \+30000 %/);
        expect(asked('pasted-blueprint').length).toBe(before + 1);
        expect(lastBlueprintQuery().inputs.research).toMatchObject({ profile: 'All research', template: 'all-finite-research', bonuses: { mining_drill_productivity_bonus: 30000 } });
        expect(JSON.parse(window.localStorage.getItem('clock-generator-research-profiles')!).lastUsed).toBe('all-finite-research');
    });

    describe('where the user has chosen no profile', () => {
        beforeEach(() => window.localStorage.clear());
        const researchOf = () => lastBlueprintQuery().inputs.research as unknown as { profile: string; template: string; bonuses: { mining_drill_productivity_bonus: number; recipes: Record<string, unknown> } };
        const cancelAndWait = async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
            await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
            await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Confirm Import from Factorio' })).toBeNull());
        };

        it('starts the first paste on All research, shows its numbers and does not write the default as a choice', async () => {
            Render();
            await pasteText(iron);
            const dialog = await dialogOpen();
            const research = researchOf();
            expect([research.profile, research.template, research.bonuses.mining_drill_productivity_bonus]).toEqual(['All research', 'all-finite-research', 30000]);
            expect(Object.keys(research.bonuses.recipes)).toHaveLength(18);
            expect(dialog.textContent).toMatch(/Numbers used: mining \+30000 %, stack inserter 16, bulk inserter 12, inserter 4, belt stacks 4/);
            expect(dialog.textContent).toMatch(/18 recipes with research productivity/);
            expect(window.localStorage.getItem(PROFILES_KEY)).toBeNull();
        });

        it('starts on the profile the user chose last, with its numbers', async () => {
            seedProfiles('mine', [ownProfile('mine', 'Mine', 7)]);
            Render();
            await pasteText(iron);
            const dialog = await dialogOpen();
            expect(researchOf()).toMatchObject({ profile: 'Mine', template: 'no-research', bonuses: { mining_drill_productivity_bonus: 7 } });
            expect(dialog.textContent).toMatch(/Numbers used: mining \+7 %/);
        });

        it('asks again with No research when the user picks it, and starts the next paste on it', async () => {
            const { user } = Render();
            await pasteText(iron);
            const dialog = await dialogOpen();
            expect(researchOf().template).toBe('all-finite-research');
            const before = asked('pasted-blueprint').length;
            await user.click(within(dialog).getByRole('combobox', { name: 'Research profile' }));
            await user.click(await screen.findByRole('option', { name: /^No research/ }));
            await vi.waitFor(() => expect(asked('pasted-blueprint').length).toBe(before + 1));
            expect(researchOf()).toMatchObject({ profile: 'No research', template: 'no-research' });
            expect(JSON.parse(window.localStorage.getItem(PROFILES_KEY)!).lastUsed).toBe('no-research');
            await cancelAndWait(dialog, user);
            await pasteText(iron);
            await dialogOpen();
            expect(researchOf()).toMatchObject({ profile: 'No research', template: 'no-research' });
        });

        it('starts on All research when another tab removed the profile that was last used, and keeps the other profiles', async () => {
            seedProfiles('gone', [ownProfile('gone', 'Gone', 7), ownProfile('kept', 'Kept', 9)]);
            Render();
            // another tab removes the profile after this page opened its store
            const written = JSON.stringify({ version: 1, profiles: [ownProfile('kept', 'Kept', 9)], lastUsed: 'gone' });
            window.localStorage.setItem(PROFILES_KEY, written);
            await pasteText(iron);
            await dialogOpen();
            expect(researchOf()).toMatchObject({ profile: 'All research', template: 'all-finite-research' });
            expect(window.localStorage.getItem(PROFILES_KEY)).toBe(written);
        });
    });

    // the answers the worker is asked for while they are held back, each as the function that gives it
    const heldAnswers: Array<() => void> = [];
    const holdBlueprintAnswers = () => validate.mockImplementation((query: EngineQuery) => query.kind === 'pasted-blueprint'
        ? new Promise(resolve => { heldAnswers.push(() => resolve(blueprintAnswer(query))); })
        : Promise.resolve(incoming));
    const stopHolding = () => validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? blueprintAnswer(query) : incoming);
    const releaseHeldAnswers = () => act(() => { heldAnswers.splice(0).forEach(answer => answer()); });
    /** Pastes the iron build and answers its drill ore, to the point where both asks of the answer are in and the button is on */
    async function reachSettledBuild(user: ReturnType<typeof userEvent.setup>) {
        heldAnswers.length = 0;
        await pasteText(iron);
        const dialog = await dialogOpen();
        await user.click(within(dialog).getByRole('button', { name: /iron.ore/i }));
        await screen.findByRole('checkbox', { name: /^Drills \(1\)/ });
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        // the answer, then the suggested item
        expect(lastBlueprintQuery().inputs.setpoint).toEqual({ item: 'iron-plate', copies: 1 });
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
        await vi.waitFor(() => expect(heldAnswers.length).toBeGreaterThan(0));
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

    it.each([
        ['the setpoint item', async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
            await user.click(within(within(dialog).getByRole('group', { name: 'Setpoint' })).getByRole('combobox', { name: 'Setpoint item' }));
            await user.click(await screen.findByRole('option', { name: /^stone/i }));
        }],
        ['the copies', async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
            const copies = within(within(dialog).getByRole('group', { name: 'Setpoint' })).getByRole('textbox', { name: 'Copies' });
            await user.clear(copies);
            await user.type(copies, '3');
            await user.tab();
        }],
    ])('keeps Import Selected off while the answer to changed %s is out, and on again when it is in', async (_name, change) => {
        const { user } = Render();
        const dialog = await reachSettledBuild(user);
        holdBlueprintAnswers();
        await change(dialog, user);
        await vi.waitFor(() => expect(heldAnswers.length).toBeGreaterThan(0));
        expect(apply().disabled).toBe(true);
        tryApply();
        expect(props.onApplyPaste).not.toHaveBeenCalled();

        stopHolding();
        const query = lastBlueprintQuery();
        releaseHeldAnswers();
        const answer = blueprintAnswer(query);
        // the button follows the answer: on for a build with no open question
        await vi.waitFor(() => expect(apply().disabled).toBe(!(answer.kind === 'build' && answer.questions.length === 0)));
    });

    it('opens the button again for a new paste after a cancel in the gap', async () => {
        const { user } = Render();
        const dialog = await reachSettledBuild(user);
        holdBlueprintAnswers();
        await user.click(within(dialog).getByRole('combobox', { name: 'Research profile' }));
        await user.click(await screen.findByRole('option', { name: new RegExp(`^${templateOf('all-finite-research')!.name}`) }));
        await vi.waitFor(() => expect(heldAnswers.length).toBeGreaterThan(0));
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
        await vi.waitFor(() => expect(heldAnswers.length).toBeGreaterThan(0));
    }
    /** Clears a field, types the value and leaves the field, as a user commits it */
    async function typeInto(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, value: string) {
        await user.clear(field);
        await user.type(field, value);
        await user.tab();
    }

    it.each([
        ['a machine\'s speed', async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
            const speeds = within(within(dialog).getByRole('group', { name: 'Machine values' })).getAllByRole('textbox', { name: /^Speed, / });
            await typeInto(user, speeds[0], '7.5');
        }, (next: Parameters<Props['onApplyPaste']>[0]) => expect(next.machines[0].crafting_speed).toBe(7.5)],
        ['the items per second', async (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
            await typeInto(user, within(within(dialog).getByRole('group', { name: 'Setpoint' })).getByRole('textbox', { name: 'Items per second' }), '37.5');
        }, (next: Parameters<Props['onApplyPaste']>[0]) => expect(next.setpoint.items_per_second).toBe(37.5)],
    ])('keeps %s typed while the answer to a changed research profile is out, and saves it with that profile\'s numbers', async (_name, typeInGap, expectTyped) => {
        const { user } = Render();
        const dialog = await reachSettledBuild(user);
        await changeProfileAndHold(dialog, user);
        await typeInGap(dialog, user);
        // typing in the gap does not ask: the one answer that is out is the one that comes
        expect(heldAnswers.length).toBe(1);

        stopHolding();
        releaseHeldAnswers();
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expectTyped(next);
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

    it('asks the worker again when the copies change, and with the setpoint item it was given', async () => {
        const { user } = Render();
        await pasteText(iron);
        const dialog = await dialogOpen();
        // the suggestion follows the answer that settles the drill, and is asked again with its item
        await user.click(within(dialog).getByRole('button', { name: /iron.ore/i }));
        await vi.waitFor(() => expect(lastBlueprintQuery().inputs.setpoint).toEqual({ item: 'iron-plate', copies: 1 }));
        const copies = within(within(dialog).getByRole('group', { name: 'Setpoint' })).getByRole('textbox', { name: 'Copies' });
        await user.clear(copies);
        await user.type(copies, '3');
        await user.tab();
        expect(lastBlueprintQuery().inputs.setpoint).toEqual({ item: 'iron-plate', copies: 3 });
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
            dialog.querySelector<HTMLElement>(`[data-question="lane-item:1:${lane}"]`)!;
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
            expect(within(fuelQuestion(dialog, 1)).getByRole('combobox')).toHaveProperty('disabled', false);
            fireEvent.click(importSelected(dialog));
            expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].belts[0].lanes.map(lane => lane.ingredient)).toEqual(['nutrients', 'jellynut']);
        });

        it('leaves a single compatible fuel choice unselected', async () => {
            const { dialog } = await paste([...line, ...taker(20, 2.5, { use_filters: true, filters: [{ index: 1, name: 'nutrients' }] })]);
            const row = fuelQuestion(dialog, 1);
            expect(row).not.toBeNull();
            expect(within(row).getByRole('button', { name: /nutrients/i }).getAttribute('aria-pressed')).toBe('false');
            expect(importSelected(dialog).disabled).toBe(true);
        });

        it('keeps fuel in Possible items beyond the quick choices', async () => {
            const filter = (items: string[]) => ({ use_filters: true, filters: items.map((name, index) => ({ name, index: index + 1 })) });
            const { dialog, user } = await paste([
                ...line, ...taker(20, 2.5, filter(['accumulator', 'advanced-circuit', 'agricultural-science-pack', 'arithmetic-combinator', 'nutrients'])),
                ...taker(30, 7.5, filter(['artillery-shell', 'automation-science-pack', 'battery', 'bioflux', 'calcite'])),
            ]);
            const row = fuelQuestion(dialog, 1);
            expect(row).not.toBeNull();
            expect(within(row).queryByRole('button', { name: /nutrients/i })).toBeNull();
            const picker = within(row).getByRole('combobox');
            await user.click(picker);
            const listbox = document.getElementById(picker.getAttribute('aria-controls')!)!;
            expect(within(listbox).getByText('Possible items')).toBeTruthy();
            expect(within(listbox).getByRole('option', { name: /nutrients/i })).toBeTruthy();
        });

        it('shows the suggested fuel without choosing it when seeds feed the other lane', async () => {
            const stock = (name: string) => ({ infinity_settings: { filters: [{ index: 1, name, count: 50, mode: 'at-least' }] } });
            const { dialog, user } = await paste([
                ...line, ...taker(20, 3.5),
                at(40, 'infinity-chest', 2.5, 1.5, stock('jellynut-seed')),
                at(41, 'stack-inserter', 1.5, 1.5, { direction: 4 }),
                at(50, 'infinity-chest', 6.5, 3.5, stock('jellynut')),
                at(51, 'stack-inserter', 5.5, 3.5, { direction: 4 }),
            ]);
            const row = fuelQuestion(dialog, 1);
            expect(row).not.toBeNull();
            expect(fuelQuestion(dialog, 2)).toBeNull();
            expect(within(row).getByText(/suggested fuel/i).textContent).toMatch(/nutrients/i);
            expect(within(row).getByRole('button', { name: /nutrients/i }).getAttribute('aria-pressed')).toBe('false');
            await user.click(within(row).getByRole('combobox'));
            const picker = within(row).getByRole('combobox');
            const listbox = document.getElementById(picker.getAttribute('aria-controls')!)!;
            expect(within(listbox).getByText('Possible items')).toBeTruthy();
        });

        it('blocks Apply and names a conflicting downstream dropper until the answer is corrected', async () => {
            const { dialog } = await paste([
                ...line, ...taker(20, 2.5), ...taker(30, 7.5),
                at(40, 'infinity-chest', -1.5, 4.5, { infinity_settings: { filters: [{ index: 1, name: 'jellynut', count: 50, mode: 'at-least' }] } }),
                at(41, 'stack-inserter', -0.5, 4.5, { direction: 12 }),
            ]);
            const row = () => fuelQuestion(dialog, 1);
            expect(row()).not.toBeNull();
            expect(within(row()).getByText('Belt 1, lane 1 holds')).toBeTruthy();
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

    it.each([true, false])('offers catalog items for an empty lane question, with outside feed %s', async outside => {
        props.itemNames = FactorioDataService.getAllItemNames();
        const at = (entity_number: number, name: string, x: number, y: number, more: object = {}) =>
            ({ entity_number, name, position: { x, y }, ...more });
        const entities = [
            at(1, 'turbo-transport-belt', 0.5, 0.5, { direction: 8 }),
            at(2, 'turbo-transport-belt', 0.5, 1.5, { direction: 8 }),
            at(10, 'stack-inserter', 1.5, 1.5, { direction: 12 }),
            at(11, 'steel-chest', 2.5, 1.5),
            at(20, 'assembling-machine-3', 10.5, 0.5, { recipe: 'iron-gear-wheel' }),
            ...(outside ? [] : [at(30, 'steel-chest', 0.5, -0.5)]),
        ];
        const { user } = Render();
        const text = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never);
        await act(async () => { await pasteText(text); });
        const dialog = await dialogOpen();
        const row = (lane: number) => dialog.querySelector<HTMLElement>(`[data-question="lane-item:1:${lane}"]`)!;
        const picker = (lane: number) => within(row(lane)).getByRole('combobox', { name: `Belt 1, lane ${lane} holds` });
        const note = (lane: number) => `Items can enter Belt 1, lane ${lane}, from outside the blueprint. Pick the item it carries.`;
        expect(row(1)).not.toBeNull();
        expect(row(2)).not.toBeNull();
        expect(apply().disabled).toBe(true);
        const choose = async (lane: number, id: string, name: RegExp) => {
            const field = picker(lane);
            fireEvent.change(field, { target: { value: id } });
            const listbox = document.getElementById(field.getAttribute('aria-controls')!)!;
            const option = within(listbox).getByText(name).closest('[role="option"]')!;
            await act(async () => { fireEvent.click(option); });
        };
        if (!outside) {
            expect(within(row(1)).queryByText(note(1))).toBeNull();
            expect(within(row(1)).queryByText('Another item', { selector: 'label' })).not.toBeNull();
            await choose(1, 'raw-fish', /fish/i);
            await vi.waitFor(() => expect(row(1).hasAttribute('data-answered')).toBe(true));
            expect(row(2)).toBeNull();
            return;
        }
        expect(within(row(1)).queryByText(note(1))).not.toBeNull();
        expect(within(row(1)).queryByText('Pick an item', { selector: 'label' })).not.toBeNull();
        expect(within(row(1)).queryByRole('button', { name: /raw fish/i })).toBeNull();
        await choose(1, 'raw-fish', /fish/i);
        await vi.waitFor(() => expect(row(1).hasAttribute('data-answered')).toBe(true));
        expect(lastBlueprintQuery().inputs.answers).toEqual({ 'lane-item:1:1': 'raw-fish' });
        expect(within(row(2)).queryByText(note(2))).not.toBeNull();
        expect(apply().disabled).toBe(true);
        await choose(2, 'copper-plate', /copper.plate/i);
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        expect(lastBlueprintQuery().inputs.answers).toEqual({ 'lane-item:1:1': 'raw-fish', 'lane-item:1:2': 'copper-plate' });
        expect(row(2).hasAttribute('data-answered')).toBe(true);
        expect(picker(1)).toHaveProperty('disabled', false);
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.belts.map(belt => belt.lanes.map(lane => lane.ingredient))).toEqual([['raw-fish', 'copper-plate']]);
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
        await vi.waitFor(() => expect(question(2)).toBeNull());
        expect(lastBlueprintQuery().inputs.answers).toEqual({ 'lane-item:1:1': 'inserter' });
        await vi.waitFor(() => expect(apply().disabled).toBe(false));
        await user.click(apply());
        const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
        expect(next.belts.map(belt => belt.lanes.map(lane => lane.ingredient))).toEqual([['inserter', 'transport-belt']]);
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

        const field = within(row()!).getByRole('textbox', { name: /a second leave Belt 1, lane 2\?$/ });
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
        const PART_2 = /^Section 2: 3 machines/, PART_1 = /^Section 1: 4 machines/;
        const radio = (dialog: HTMLElement, name: string | RegExp) => within(dialog).getByRole<HTMLInputElement>('radio', { name });
        /** The answers that leave a pick with no open question */
        const answersOf = (selection: number[]) => {
            const research = JSON.parse(allResearchJson);
            const answers: Record<string, string> = {};
            for (let round = 0; round < 20; round++) {
                const build = importBlueprint(made, { research, answers, selection }, data);
                if (build.kind !== 'build' || build.questions.length === 0) break;
                for (const question of build.questions) answers[question.key] = question.kind === 'lane-export' ? '10' : question.candidates[0];
            }
            return answers;
        };
        const answersOfPart2 = answersOf([100, 105, 110]), answersOfPart1 = answersOf([63, 68, 73, 78]);
        const selectionsAsked = () => asked('pasted-blueprint').map(query => (query as Extract<EngineQuery, { kind: 'pasted-blueprint' }>).inputs.selection);
        beforeEach(() => {
            // the profile of the made build's own numbers, so its cut asks what its own research gives
            window.localStorage.clear();
            window.localStorage.setItem(PROFILES_KEY, JSON.stringify({ version: 1, profiles: [], lastUsed: 'all-finite-research' }));
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? cutBlueprintAnswer(query) : incoming);
        });

        it('starts with no selection, asks the import again with the unit keys of a picked part, and shows only the engine\'s selection', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            expect(radio(await within(dialog).findByRole('radiogroup', { name: 'Section to clock' }), 'The whole paste (7 machines)').checked).toBe(true);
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
            await user.click(await within(dialog).findByRole('radio', { name: PART_2 }));
            await within(dialog).findByText('Section 2 picked: 3 machines');
            // the cut asks again about the lane the whole paste leaves empty
            const question = await vi.waitFor(() => { const row = dialog.querySelector<HTMLElement>('[data-question="lane-item:24:1"]'); if (!row) throw new Error('not asked'); return row; });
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
            const rowsOf = () => [...dialog.querySelectorAll('[data-question]')].map(row => `${row.getAttribute('data-question')}${row.hasAttribute('data-answered') ? ' answered' : ''}`);
            await within(dialog).findByRole('radiogroup', { name: 'Section to clock' });
            const before = rowsOf();
            await user.click(await within(dialog).findByRole('radio', { name: PART_2 }));
            const question = await vi.waitFor(() => { const row = dialog.querySelector<HTMLElement>('[data-question="lane-item:24:1"]'); if (!row) throw new Error('not asked'); return row; });
            fireEvent.click(within(question).getAllByRole('button')[0]);
            await vi.waitFor(() => expect(dialog.querySelector('[data-question="lane-item:24:1"][data-answered]')).not.toBeNull());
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
            await user.click(await within(dialog).findByRole('radio', { name: PART_2 }));
            expect(lastBlueprintQuery().inputs.selection).toEqual([100, 105, 110]);
            await within(dialog).findByText('The whole paste: 7 machines');
            expect(radio(dialog, 'The whole paste (7 machines)').checked).toBe(true);
            expect(dialog.querySelector('[data-part-status]')!.textContent).toBe('The whole paste: 7 machines');
            // a later ask (the copies) asks for the whole paste, not for the units that were requested
            const copies = within(dialog).getByRole('textbox', { name: 'Copies' });
            await user.clear(copies);
            await user.type(copies, '2');
            await user.tab();
            expect(lastBlueprintQuery().inputs.setpoint?.copies).toBe(2);
            expect(lastBlueprintQuery().inputs.selection).toBeUndefined();
        });

        it('starts a new paste with no selection, and a cancelled dialog drops it', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            await user.click(await within(dialog).findByRole('radio', { name: PART_2 }));
            await within(dialog).findByText('Section 2 picked: 3 machines');
            await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
            await pasteText(made);
            const again = await dialogOpen();
            await within(again).findByRole('radiogroup', { name: 'Section to clock' });
            expect(lastBlueprintQuery().inputs.selection).toBeUndefined();
            expect(radio(again, 'The whole paste (7 machines)').checked).toBe(true);
        });

        it('imports the cut\'s lists and nothing of the whole paste', async () => {
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint'
                ? worker({ ...query, inputs: { ...query.inputs, answers: { ...(query.inputs.selection ? answersOfPart2 : {}), ...query.inputs.answers } } }) : worker(query));
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            await user.click(await within(dialog).findByRole('radio', { name: PART_2 }));
            await within(dialog).findByText('Section 2 picked: 3 machines');
            await vi.waitFor(() => expect(apply().disabled).toBe(false));
            await user.click(apply());
            const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(next.machines).toHaveLength(3);
            for (const field of ['whole', 'units', 'parts', 'selection']) expect(field in next).toBe(false);
        });

        it('applies the output lines of the view it applies: the cut\'s own graph for a part, the whole paste\'s for the whole', async () => {
            const graphOf = (entity: number) => ({ lines: [{ id: `${entity}/1`, length: 128, end: 'loader' as const }], side_loads: [], splitters: [],
                drops: [{ inserter: 1, copy: 1, entity, line: `${entity}/1`, spot: 64 }], terminal_lanes: [{ line: `${entity}/1`, belt: 1, lane: 1, physical: 1 as const }],
                copies: 1, fallbacks: [] });
            const CUT = graphOf(100), WHOLE = graphOf(63);
            const answersOfWhole = answersOf([]);
            const worker = validate.getMockImplementation()!;
            validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return worker(query);
                const answers = { ...(query.inputs.selection ? answersOfPart2 : answersOfWhole), ...query.inputs.answers };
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
                await within(dialog).findByRole('radiogroup', { name: 'Section to clock' });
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
            const whole = await applied(false);
            expect([whole.machines.length, whole.output_lines]).toEqual([7, WHOLE]);
        });

        it('brings back the answered rows of the whole paste when it is chosen again after a part', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            await within(dialog).findByRole('radiogroup', { name: 'Section to clock' });
            const first = await vi.waitFor(() => { const row = dialog.querySelector<HTMLElement>('[data-question="lane-item:1:1"]'); if (!row) throw new Error('not asked'); return row; });
            fireEvent.click(within(first).getAllByRole('button')[0]);
            await vi.waitFor(() => expect(dialog.querySelector('[data-question="lane-item:1:1"][data-answered]')).not.toBeNull());
            await user.click(radio(dialog, PART_2));
            await within(dialog).findByText('Section 2 picked: 3 machines');
            await user.click(radio(dialog, 'The whole paste (7 machines)'));
            await within(dialog).findByText('The whole paste: 7 machines');
            // the engine no longer asks the lane, and its row, its mark and its lane in the editor are back
            expect(dialog.querySelector('[data-question="lane-item:1:1"][data-answered]')).not.toBeNull();
        });

        describe('across a pick', () => {
            const settledAnswers = new Map<string, Record<string, string>>();
            const answersFor = (selection: number[] | undefined) => {
                const key = (selection ?? []).join(',');
                if (key === '63,68,73,78') return answersOfPart1;
                if (key === '100,105,110') return answersOfPart2;
                if (!settledAnswers.has(key)) settledAnswers.set(key, answersOf(selection ?? []));
                return settledAnswers.get(key)!;
            };
            const settleEverySelection = () => {
                const plain = validate.getMockImplementation()!;
                validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint'
                    ? plain({ ...query, inputs: { ...query.inputs, answers: { ...answersFor(query.inputs.selection as number[] | undefined), ...query.inputs.answers } } }) : plain(query));
            };
            const setpointOf = (dialog: HTMLElement) => within(within(dialog).getByRole('group', { name: 'Setpoint' }));
            const itemOf = (dialog: HTMLElement) => setpointOf(dialog).getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value;
            const pickPart = (dialog: HTMLElement, name: string | RegExp) =>
                fireEvent.click(within(dialog).getByLabelText(name, { selector: 'input[type="radio"]' }));
            const fill = (field: HTMLElement, value: string) => {
                fireEvent.change(field, { target: { value } });
                fireEvent.blur(field);
            };

            it('keeps a typed machine value and a typed setpoint, by entity number', async () => {
                settleEverySelection();
                Render();
                await act(async () => { await pasteText(made); });
                const dialog = await dialogOpen();
                await within(dialog).findByRole('radiogroup', { name: 'Section to clock' });
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                const wholeItem = itemOf(dialog);
                fill(within(within(dialog).getByRole('group', { name: 'Machine values' })).getByRole('textbox', { name: 'Speed, Machine 5' }), '7.5');
                fill(setpointOf(dialog).getByRole('textbox', { name: 'Items per second' }), '3');
                pickPart(dialog, PART_1);
                await within(dialog).findByText('Section 1 picked: 4 machines');
                expect(itemOf(dialog)).toBe(wholeItem);
                pickPart(dialog, PART_2);
                await within(dialog).findByText('Section 2 picked: 3 machines');
                expect(itemOf(dialog)).toBe(wholeItem);
                expect(setpointOf(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Items per second' }).value).toBe('3');
                // entity 100 is machine 5 of the whole paste; its typed speed is still on it
                expect(within(within(dialog).getByRole('group', { name: 'Machine values' })).getByRole<HTMLInputElement>('textbox', { name: 'Speed, Machine 5' }).value).toBe('7.5');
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
                await within(dialog).findByRole('radiogroup', { name: 'Section to clock' });
                await vi.waitFor(() => expect(apply().disabled).toBe(false));
                const wholeItem = itemOf(dialog);
                pickPart(dialog, PART_1);
                await within(dialog).findByText('Section 1 picked: 4 machines');
                await vi.waitFor(() => expect(itemOf(dialog)).toMatch(/advanced.circuit/i));
                pickPart(dialog, PART_2);
                await within(dialog).findByText('Section 2 picked: 3 machines');
                await vi.waitFor(() => expect(itemOf(dialog)).toMatch(/chemical.science/i));
                pickPart(dialog, 'The whole paste (7 machines)');
                await within(dialog).findByText('The whole paste: 7 machines');
                await vi.waitFor(() => expect(itemOf(dialog)).toBe(wholeItem));
            });
        });

        it('asks the import for the units a box takes, whole, across both parts, and shows the engine\'s selection and its count', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            await within(dialog).findByRole('radiogroup', { name: 'Section to clock' });
            const svg = dialog.querySelector<SVGSVGElement>('svg[aria-label="The layout of the build"]')!;
            svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 400, width: 800, height: 400, x: 0, y: 0, toJSON: () => ({}) });
            Object.assign(svg, { setPointerCapture: () => {}, releasePointerCapture: () => {} });
            const [x, y, zoom] = /translate\((-?[\d.e+-]+) (-?[\d.e+-]+)\) scale\((-?[\d.e+-]+)\)/.exec(dialog.querySelector('svg g[transform^="translate"]')!.getAttribute('transform')!)!.slice(1).map(Number);
            const centre = (machine: number) => {
                const rect = dialog.querySelectorAll(`g[role="button"][aria-label="Machine ${machine}"] rect`)[1];
                return { x: x + (Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2) * zoom, y: y + (Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2) * zoom };
            };
            await user.click(within(dialog).getByRole('button', { name: 'Draw a box' }));
            const from = centre(4), to = centre(5);
            fireEvent.pointerDown(svg, { clientX: from.x - 6, clientY: from.y - 6, pointerId: 2, button: 0 });
            fireEvent.pointerMove(svg, { clientX: to.x + 6, clientY: to.y + 6, pointerId: 2 });
            expect(dialog.querySelector('[data-box-count]')!.textContent).toBe('The selection takes 2 of 7 machines (2 units)');
            fireEvent.pointerUp(svg, { clientX: to.x + 6, clientY: to.y + 6, pointerId: 2 });
            expect(lastBlueprintQuery().inputs.selection).toEqual([78, 100]);
            await within(dialog).findByText(/^Custom selection: 2 of 7 units, 2 of 7 machines, from section 1 and section 2/);
            expect(dialog.querySelector('[data-box-count]')!.textContent).toBe('The selection takes 2 of 7 machines (2 units)');
            expect(dialog.querySelectorAll('[data-taken-unit]')).toHaveLength(2);
            expect(within(dialog).getByRole('button', { name: 'Draw a box' }).getAttribute('aria-pressed')).toBe('false');
            await user.click(within(dialog).getByRole('button', { name: 'Clear selection' }));
            await within(dialog).findByText('The whole paste: 7 machines');
            expect(lastBlueprintQuery().inputs.selection).toBeUndefined();
            expect(dialog.querySelector('[data-box-count]')!.textContent).toBe('');
        });

        it('ends the box on Escape and keeps the dialog, its selection and its answers; a second Escape cancels as before', async () => {
            const { user } = Render();
            await pasteText(made);
            const dialog = await dialogOpen();
            await user.click(await within(dialog).findByRole('radio', { name: PART_2 }));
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
            validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint'
                ? plain({ ...query, inputs: { ...query.inputs, answers: { ...(query.inputs.selection?.[0] === 63 ? answersOfPart1 : query.inputs.selection ? answersOfPart2 : {}), ...query.inputs.answers } } }) : plain(query));
            Render();
            await act(async () => { await pasteText(made); });
            const dialog = await dialogOpen();
            const panel = within(dialog);
            const radioInput = { selector: 'input[type="radio"]' };
            const splitLabel = /units? × 2 copies/;
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            onTestFinished(() => { vi.useRealTimers(); });
            // Run the existing Plan as debounce for each cut, then flush its real reply.
            const checkPlan = () => act(async () => { await vi.runOnlyPendingTimersAsync(); });
            const checkedMachineCounts = () => asked('repeated-unit-conversion')
                .map(query => (query as Extract<EngineQuery, { kind: 'repeated-unit-conversion' }>).config.machines.length);
            await act(async () => { fireEvent.click(panel.getByLabelText(PART_1, radioInput)); });
            expect(panel.getByText('Section 1 picked: 4 machines')).toBeDefined();
            await checkPlan();
            // the check is of the cut's four machines, not of the paste's seven
            const split = panel.getByLabelText<HTMLInputElement>(splitLabel, radioInput);
            const configs = checkedMachineCounts();
            expect(configs).toContain(4);
            expect(configs).not.toContain(7);
            await act(async () => { fireEvent.click(split); });
            expect(split.checked).toBe(true);
            await act(async () => { fireEvent.click(panel.getByLabelText(PART_2, radioInput)); });
            expect(panel.getByText('Section 2 picked: 3 machines')).toBeDefined();
            await checkPlan();
            // Three units cannot split in two. Check that Plan as asked about the new cut and hides the refused split.
            expect(checkedMachineCounts()).toContain(3);
            expect(dialog.querySelector('[data-plan-as]')).toBeNull();
            // the choice made for the other section is gone, and Import writes the cut as it is
            expect(panel.queryByLabelText(splitLabel, radioInput)).toBeNull();
            const importSelected = panel.getByText<HTMLButtonElement>('Import Selected', { selector: 'button' });
            expect(importSelected.disabled).toBe(false);
            fireEvent.click(importSelected);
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
                const answers: Record<string, string> = {};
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

    it('opens a build file as before', async () => {
        const { container } = render(<ConfigImportExport {...props} />);
        const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
        fireEvent.change(input, { target: { files: [new File([JSON.stringify({ format: 1, setpoint: { item: 'iron-plate', items_per_second: 1, copies: 1 }, machines: [] })], 'build.json')] } });
        await vi.waitFor(() => expect(asked('config-file').length).toBe(1));
        expect(asked('pasted-blueprint')).toEqual([]);
    });

    describe('the machine rows', () => {
        const speedFields = (dialog: HTMLElement) => within(within(dialog).getByRole('group', { name: 'Machine values' })).getAllByRole<HTMLInputElement>('textbox', { name: /^Speed, / });
        /** The machine name a row's fields carry after "Speed, " or "Productivity, " */
        const rowOf = (field: string) => field.replace(/^(Speed|Productivity), /, '');
        const UNIT_VALUES_NOTE = 'Values of the kept unit, numbered as after import. A change applies to that machine in every copy.';

        it('list only the kept unit\'s machines when a split is chosen, and the whole build\'s again on Whole build', async () => {
            answerWithSplits([2]);
            const { user } = Render();
            await pasteText(twoUnitScaffold.trim());
            const dialog = await dialogOpen();
            const whole = await within(dialog).findByRole('radio', { name: 'Whole build: 2 machines' });
            expect(speedFields(dialog)).toHaveLength(2);
            await user.click(within(dialog).getByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
            expect(dialog.textContent).toContain('Copies 1 → 2.');
            expect(speedFields(dialog).map(field => field.getAttribute('aria-label'))).toEqual(['Speed, Machine 1']);
            expect(dialog.textContent).toContain(UNIT_VALUES_NOTE);
            await user.click(whole);
            expect(speedFields(dialog)).toHaveLength(2);
            expect(dialog.textContent).not.toContain(UNIT_VALUES_NOTE);
        });

        describe('of two copies of a unit of two machines', () => {
            const unitPlan = '1 unit × 2 copies: 2 machines';

            it('list the 2 machines of the kept unit, numbered as the List numbers them after import', async () => {
                answerWithSplits([2]);
                const { user } = Render();
                await pasteText(circuitCopies(2));
                const dialog = await dialogOpen();
                await within(dialog).findByRole('radio', { name: 'Whole build: 4 machines' });
                expect(speedFields(dialog)).toHaveLength(4);
                await user.click(within(dialog).getByRole('radio', { name: unitPlan }));
                const labels = speedFields(dialog).map(field => rowOf(field.getAttribute('aria-label')!));
                expect(labels).toHaveLength(2);
                await user.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
                expect(next.machines.map(machine => machine.recipe)).toEqual(['copper-cable', 'electronic-circuit']);
                expect(labels).toEqual(next.machines.map(machine => `Machine ${machine.id}`));
            });

            it('keep the unit plan when a value is changed, and import it on that machine only', async () => {
                answerWithSplits([2]);
                const { user } = Render();
                await pasteText(circuitCopies(2));
                const dialog = await dialogOpen();
                await within(dialog).findByRole('radio', { name: 'Whole build: 4 machines' });
                await user.click(within(dialog).getByRole('radio', { name: unitPlan }));
                const values = within(dialog).getByRole('group', { name: 'Machine values' });
                const before = within(values).getAllByRole<HTMLInputElement>('textbox', { name: /^Speed, / }).map(field => Number(field.value));
                await typeInto(user, within(values).getByRole('textbox', { name: 'Speed, Machine 2' }), '2.5');
                // the plan stays chosen and the list stays the unit's, with the value typed
                expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: unitPlan }).checked).toBe(true);
                expect(speedFields(dialog)).toHaveLength(2);
                expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Speed, Machine 2' }).value).toBe('2.5');
                await user.click(apply());
                const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
                expect(next.setpoint.copies).toBe(2);
                expect(next.machines.map(machine => machine.crafting_speed)).toEqual([before[0], 2.5]);
            });

            /** Pastes the mock, chooses the unit plan and types a speed over its Machine 2; gives the whole build's speeds before */
            async function typedUnderThePlan(user: ReturnType<typeof userEvent.setup>) {
                await pasteText(circuitCopies(2));
                const dialog = await dialogOpen();
                await within(dialog).findByRole('radio', { name: 'Whole build: 4 machines' });
                const whole = speedFields(dialog).map(field => Number(field.value));
                await user.click(within(dialog).getByRole('radio', { name: unitPlan }));
                await typeInto(user, within(dialog).getByRole('textbox', { name: 'Speed, Machine 2' }), '2.5');
                return { dialog, whole };
            }

            it('write a value typed under the plan to that machine in every copy when Whole build is chosen', async () => {
                answerWithSplits([2]);
                const { user } = Render();
                const { dialog, whole } = await typedUnderThePlan(user);
                await user.click(within(dialog).getByRole('radio', { name: 'Whole build: 4 machines' }));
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
                await user.click(within(dialog).getByRole('checkbox', { name: /^Inserters \(/ }));
                await user.click(within(dialog).getByRole('checkbox', { name: /^Inserters \(/ }));
                // the plan is checked again for the changed preview: it comes back on Whole build
                expect((await within(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 4 machines' })).checked).toBe(true);
                expect(speedFields(dialog).map(field => Number(field.value))).toEqual(whole);
                await user.click(apply());
                expect(vi.mocked(props.onApplyPaste).mock.calls[0][0].machines.map(machine => machine.crafting_speed)).toEqual(whole);
            });
        });

        it('draw only the row whose value is edited', async () => {
            answerWithSplits([2]);
            const { user } = Render();
            await pasteText(twoUnitScaffold.trim());
            const dialog = await dialogOpen();
            await within(dialog).findByRole('radio', { name: 'Whole build: 2 machines' });
            const [first, second] = speedFields(dialog);
            await typeInto(user, first, '7.5');
            machineFieldRenders.length = 0;
            await typeInto(user, second, '8.5');
            expect(second.value).toBe('8.5');
            expect(machineFieldRenders.length).toBeGreaterThan(0);
            expect(new Set(machineFieldRenders.map(rowOf))).toEqual(new Set([rowOf(second.getAttribute('aria-label')!)]));
        });

        it('send the values edited in two rows to the build', async () => {
            answerWithSplits([2]);
            const { user } = Render();
            await pasteText(twoUnitScaffold.trim());
            const dialog = await dialogOpen();
            await within(dialog).findByRole('radio', { name: 'Whole build: 2 machines' });
            const [first, second] = speedFields(dialog);
            await typeInto(user, first, '7.5');
            await typeInto(user, second, '8.5');
            await user.click(apply());
            const next = vi.mocked(props.onApplyPaste).mock.calls[0][0];
            expect(next.machines.map(machine => machine.crafting_speed).sort()).toEqual([7.5, 8.5]);
        });

        it('keep the split when a value is edited after it is chosen, and import the unit with that value', async () => {
            answerWithSplits([2]);
            const { user } = Render();
            await pasteText(twoUnitScaffold.trim());
            const dialog = await dialogOpen();
            const whole = await within(dialog).findByRole<HTMLInputElement>('radio', { name: 'Whole build: 2 machines' });
            const split = within(dialog).getByRole<HTMLInputElement>('radio', { name: '1 unit × 2 copies: 1 machines' });
            await user.click(split);
            expect([whole.checked, split.checked]).toEqual([false, true]);
            const [only] = speedFields(dialog);
            const asks = asked('pasted-blueprint').length;
            await typeInto(user, only, '7.5');
            expect(only.value).toBe('7.5');
            const radio = (name: string) => within(dialog).getByRole<HTMLInputElement>('radio', { name }).checked;
            expect([radio('Whole build: 2 machines'), radio('1 unit × 2 copies: 1 machines')]).toEqual([false, true]);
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
            const field = within(dialog).getByRole('textbox', { name: 'Copies' });
            fireEvent.change(field, { target: { value: copies } }); fireEvent.blur(field);
        };
        const untick = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: RegExp) => {
            const box = within(dialog).getByRole<HTMLInputElement>('checkbox', { name });
            if (box.checked) await user.click(box);
        };

        describe('an import cause, one for each condition', () => {
            it('says that the last ask failed', async () => {
                const { dialog } = await pasteReady(twoUnitScaffold.trim());
                validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? Promise.reject(new Error('lost')) : incoming);
                typeCopies(dialog, '3');
                await vi.waitFor(() => expect(apply().disabled).toBe(true));
                // the failed answer comes after the ask, which keeps Import off in the meantime
                await vi.waitFor(() => expect(importAlert()).not.toBeNull());
                expect(within(importAlert()!).queryByText(BLUEPRINT_FAILED_PROMPT.text)).not.toBeNull();
                describedOnce(BLUEPRINT_FAILED_PROMPT.text);
            });

            it('says how many questions are open', async () => {
                Render();
                await pasteText(iron);
                await dialogOpen();
                const open = blueprintAnswer(lastBlueprintQuery());
                if (open.kind !== 'build') throw new Error('no build');
                const words = `Answer the ${open.questions.length} question${open.questions.length === 1 ? '' : 's'} below.`;
                expect(apply().disabled).toBe(true);
                expect(importAlert()).not.toBeNull();
                expect(within(importAlert()!).queryByText(words)).not.toBeNull();
                describedOnce(words);
            });

            it('shows an ask still out as progress, not as an error', async () => {
                const { dialog } = await pasteReady(twoUnitScaffold.trim());
                validate.mockImplementation(async (query: EngineQuery) => query.kind === 'pasted-blueprint' ? new Promise(() => {}) : incoming);
                typeCopies(dialog, '3');
                await vi.waitFor(() => expect(apply().disabled).toBe(true));
                describedOnce('Reading the blueprint again…');
                expect(importAlert()).toBeNull();
            });

            it('still shows an ask still out as progress while questions are open', async () => {
                Render();
                await pasteText(iron);
                const dialog = await dialogOpen();
                const open = blueprintAnswer(lastBlueprintQuery());
                if (open.kind !== 'build') throw new Error('no build');
                // the mock: questions are open, so their cause is the first one
                expect(open.questions.length).toBeGreaterThan(0);
                const words = `Answer the ${open.questions.length} question${open.questions.length === 1 ? '' : 's'} below.`;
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
                props.currentForm.inserters = [{ id: 1, _uuid: 'kept-drop', source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1, drop: { lane: 1, position: 0.5 } } }];
                const { user, dialog } = await pasteReady(lineMock());
                await untick(user, dialog, /^Inserters \(/);
                // the crossings are acknowledged, so the geometry problem is the one condition left
                await user.click(within(dialog).getByRole('checkbox', { name: /^I understand these parts/ }));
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
            expect(follows(alert!, within(dialog).getByRole('group', { name: 'Questions' }))).toBe(true);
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
                props.currentForm.inserters = [{ id: 4, _uuid: 'open-4', source: { type: 'chest', id: 1 }, sink: { type: 'chest', id: 2 } }];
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
                await user.click(await within(dialog).findByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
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
                expect(line).toContain('1 left out: it drops into nothing the site reads');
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
                await user.click(await within(dialog).findByRole('radio', { name: '1 unit × 2 copies: 1 machines' }));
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
            const A = 'iron-gear-wheel', B = 'copper-cable';
            /** The paste's own answer, with the suggestion B at 3/s, lowered to what Belt 1 carries from the 4.5/s its machines make */
            const answerB = () => validate.mockImplementation(async (query: EngineQuery) => {
                if (query.kind !== 'pasted-blueprint') return incoming;
                const answer = blueprintAnswer(query);
                return answer.kind === 'problem' ? answer : { ...answer, suggested_target: Option.some({
                    target: { item: B, items_per_second: 3, copies: 1 }, source: 'inferred', belt_limit: { belt_id: 1, machines_per_second: 4.5 } }) };
            });
            const askedItems = () => asked('pasted-blueprint').map(query => (query as Extract<EngineQuery, { kind: 'pasted-blueprint' }>).inputs.setpoint?.item);
            const openSetpoint = () => {
                props.currentForm.setpoint = { item: A, items_per_second: 2.5, copies: 1 };
                props.target = props.currentForm.setpoint;
            };
            const rowOf = (dialog: HTMLElement) => within(within(dialog).getByRole('group', { name: 'Setpoint' }));

            it('starts from the paste\'s suggestion, and asks with the item that holds after import', async () => {
                openSetpoint();
                answerB();
                const { user } = Render();
                await pasteText(bendMock());
                const dialog = await dialogOpen();
                const setpoint = rowOf(dialog);
                expect(setpoint.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toMatch(/copper.cable/i);
                const rate = setpoint.getByRole<HTMLInputElement>('textbox', { name: 'Items per second' }).value;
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
                expect(setpoint.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toMatch(/copper.cable/i);
                const rate = setpoint.getByRole('textbox', { name: 'Items per second' });
                fireEvent.change(rate, { target: { value: '2' } }); fireEvent.blur(rate);
                await vi.waitFor(() => expect(askedItems()).toHaveLength(2));
                expect(askedItems()).toEqual([A, B]);
                expect(setpoint.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toMatch(/copper.cable/i);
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
                // the field shows its clear button once it has the focus
                await user.click(setpoint.getByRole('combobox', { name: 'Setpoint item' }));
                await user.click(setpoint.getByRole('button', { name: 'Clear' }));
                expect(setpoint.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toBe('');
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

                it('starts the row empty, with no estimate, not from the open build', async () => {
                    const { dialog, setpoint } = await pasteNoSuggestion();
                    expect(setpoint.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toBe('');
                    expect(setpoint.getByRole<HTMLInputElement>('textbox', { name: 'Items per second' }).value).not.toBe('2.5');
                    expect(dialog.querySelector('#paste-target-caption')).toBeNull();
                    expect(within(dialog).queryByRole('group', { name: 'Plan as' })).toBeNull();
                    expect(asked('repeated-unit-structure')).toEqual([]);
                    expect(askedItems()).toEqual([A]);
                });

                it('asks with the open build\'s item after a Copies edit on the empty row', async () => {
                    const { dialog, setpoint } = await pasteNoSuggestion();
                    expect(setpoint.getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value).toBe('');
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
                        { entity_number: 3, name: 'assembling-machine-2', position: { x: 0.5, y: 2.5 }, recipe: B },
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
                const itemOf = (dialog: HTMLElement) => rowOf(dialog).getByRole<HTMLInputElement>('combobox', { name: 'Setpoint item' }).value;
                const rateOf = (dialog: HTMLElement) => rowOf(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Items per second' });
                const captionOf = (dialog: HTMLElement) => dialog.querySelector('#paste-target-caption');
                const settled = (dialog: HTMLElement) => vi.waitFor(() => expect(within(dialog).queryAllByText('Reading the blueprint again…')).toHaveLength(0));
                /** Picks a section and waits until the dialog shows the engine's answer for it */
                async function pick(dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>, name: RegExp, status: string) {
                    await user.click(within(dialog).getByRole('radio', { name }));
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
                    await within(dialog).findByRole('radiogroup', { name: 'Section to clock' });
                    await tickRow(dialog, view.user);
                    return { ...view, dialog };
                }
                const keptSetpoint = (open: boolean) => open ? { item: A, items_per_second: 2.5, copies: 1 } : createDefaultConfig().setpoint;
                const OVER = [['over an open build\'s setpoint', true], ['over a build with no setpoint', false]] as const;

                it('offers the two clockable sections and keeps the machine with no recipe in the layout', async () => {
                    const { dialog } = await pasteSections(true);
                    const picker = within(dialog).getByRole('radiogroup', { name: 'Section to clock' });
                    expect(within(picker).getAllByRole('radio')).toHaveLength(3);
                    expect(within(dialog).getByRole('img', { name: /not clocked: it has no recipe/ })).toBeDefined();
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
                    await user.click(within(dialog).getByRole('radio', { name: NO_SUGGESTION }));
                    expect(lastBlueprintQuery().inputs.selection).toBeDefined();
                    await typeInto(user, rateOf(dialog), '2');
                    await act(async () => { release(); await held; });
                    await within(dialog).findByText('Section 2 picked: 1 machine');
                    await settled(dialog);
                    expect(itemOf(dialog)).toBe('');
                    expect(rateOf(dialog).value).toBe('2');
                    // the import is asked last with the open build's item, which holds after import
                    expect(askedItems().at(-1)).toBe(A);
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
                        await within(dialog).findByRole('radiogroup', { name: 'Section to clock' });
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
                        props.itemNames = [A, B];
                        const { user, dialog } = await pasteEmptySection(ticked);
                        const chooseGear = async () => {
                            await user.click(rowOf(dialog).getByRole('combobox', { name: 'Setpoint item' }));
                            await user.click(await screen.findByRole('option', { name: A }));
                            expect(itemOf(dialog)).toBe(A);
                            expect(rowOf(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(true);
                        };
                        const beforeRead = askedItems().length;
                        if (when === 'before') await chooseGear();

                        let release!: () => void;
                        const held = new Promise<void>(resolve => { release = resolve; });
                        const worker = validate.getMockImplementation()!;
                        validate.mockImplementation(async (query: EngineQuery) => {
                            if (query.kind === 'pasted-blueprint') await held;
                            return worker(query);
                        });
                        try {
                            await user.click(within(dialog).getByRole('radio', { name: WHOLE }));
                            await within(dialog).findByText('Reading the blueprint again…');
                            expect(apply().disabled).toBe(true);
                            if (when === 'during') await chooseGear();
                            expect(askedItems().slice(beforeRead)).toEqual([A]);
                        } finally {
                            await act(async () => { release(); await held; });
                        }
                        await within(dialog).findByText('The whole paste: 2 machines', { exact: true });
                        await settled(dialog);
                        if (when === 'after') await chooseGear();

                        const shownItem = itemOf(dialog);
                        await vi.waitFor(() => expect(apply().disabled).toBe(false));
                        await user.click(apply());
                        expect({
                            shownItem,
                            askedItems: askedItems().slice(beforeRead),
                            appliedItem: vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint.item,
                        }).toEqual({ shownItem: A, askedItems: [A], appliedItem: A });
                    });

                    /** The row, the last ask and what Apply writes: all with the whole paste's item B, at the typed 2/s */
                    async function expectOneItem(dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) {
                        expect(itemOf(dialog)).toMatch(/copper.cable/i);
                        expect(rateOf(dialog).value).toBe('2');
                        expect(rowOf(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Setpoint' }).checked).toBe(true);
                        expect(askedItems().at(-1)).toBe(B);
                        await vi.waitFor(() => expect(apply().disabled).toBe(false));
                        await user.click(apply());
                        const applied = vi.mocked(props.onApplyPaste).mock.calls[0][0].setpoint;
                        expect(applied).toMatchObject({ item: B, items_per_second: 2 });
                        expect(askedItems().at(-1)).toBe(applied.item);
                    }

                    it('asks again with the item the answer puts in the row, where the rate was typed while that answer was out', async () => {
                        const { user, dialog } = await pasteEmptySection();
                        let release!: () => void;
                        const held = new Promise<void>(resolve => { release = resolve; });
                        const worker = validate.getMockImplementation()!;
                        validate.mockImplementation(async (query: EngineQuery) => { if (query.kind === 'pasted-blueprint') await held; return worker(query); });
                        await user.click(within(dialog).getByRole('radio', { name: WHOLE }));
                        await within(dialog).findByText('Reading the blueprint again…');
                        const asks = askedItems().length;
                        expect(askedItems().at(-1)).toBe(A);
                        await typeInto(user, rateOf(dialog), '2');
                        // the typed rate ticks the empty row, and the item that holds is still the open build's: no new ask yet
                        expect(askedItems()).toHaveLength(asks);
                        await act(async () => { release(); await held; });
                        await within(dialog).findByText('The whole paste: 2 machines', { exact: true });
                        await settled(dialog);
                        await expectOneItem(dialog, user);
                    });

                    it('asks with the item in the row, where the rate was typed after that answer (control)', async () => {
                        const { user, dialog } = await pasteEmptySection();
                        await pick(dialog, user, WHOLE, 'The whole paste: 2 machines');
                        expect(askedItems().at(-1)).toBe(A);
                        await typeInto(user, rateOf(dialog), '2');
                        await settled(dialog);
                        await expectOneItem(dialog, user);
                    });
                });
            });
        });
    });
});

describe('a configuration of another format', () => {
    const old = { setpoint: { item: 'iron-plate', items_per_second: 1, copies: 1 }, machines: [] };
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

    it('opened as a file, an export of the Sidecar mod gets its message and opens nothing', async () => {
        const { container } = render(<ConfigImportExport {...props} />);
        const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
        fireEvent.change(input, { target: { files: [new File([JSON.stringify({ sidecar_version: '0.16.0', machines: [] })], 'export.json')] } });
        const dialog = await screen.findByRole('dialog', { name: 'Sidecar exports are no longer supported' });
        expect(within(dialog).getByRole('button', { name: 'Paste a blueprint' })).toBeDefined();
        expect(validate).not.toHaveBeenCalled();
        expect(props.onImport).not.toHaveBeenCalled();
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
            const build = { setpoint: { item: 'iron-plate', items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] };
            props = { ...props, config: build as never };
            const { user } = Render();
            await user.click(screen.getByRole('button', { name: 'More options' }));
            await user.click(screen.getByRole('menuitem', { name: 'Save configuration file' }));
            expect(blobs).toHaveLength(1);
            const saved = JSON.parse(await blobs[0].text()) as Record<string, unknown>;
            expect(Object.keys(saved)[0]).toBe('format');
            expect(saved.format).toBe(1);
            expect(configFormatProblem(saved)).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('pasted with this format, is a build file to open, as before', async () => {
        Render();
        await navigator.clipboard.writeText(JSON.stringify({ format: 1, ...old }));
        act(() => entry.current!.pasteFromFactorio());
        expect(await screen.findByText(PASTE_PROMPTS['build-file'].text)).toBeDefined();
        expect(screen.queryByRole('dialog', { name: 'This configuration is no longer supported' })).toBeNull();
    });
});
