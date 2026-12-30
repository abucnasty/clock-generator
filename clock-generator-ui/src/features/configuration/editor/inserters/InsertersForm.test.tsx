// @vitest-environment happy-dom
import { ConfigSchema, FactorioDataService } from 'clock-generator/browser';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { BELT_PICKUP_LAYOUT_LABELS, itemRef as fixtureItem, type ItemRef } from 'clock-generator/light';
import { cleanup, screen, within, render } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { expect, it, vi, describe } from 'vitest';
import { belt, bufferChest, build, infinityChest, inserter, machine, show, names } from '@/test/fixtures';
import { configurationActions, configured } from '@/test/configured';
import type { InserterFormData } from '@/utils/configForm/formData';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { duplicateEntity } from '@/utils/configForm/edits';
import { readSavedConfig, serializeConfig } from '@/features/configuration/build/savedBuild';
import { describeEnableRule } from '@/utils/enableRuleLabel';
import { DROP_ROUTE_READ_ONLY, INSERTER_TIMING_ASSUMPTION } from '@/utils/inserterMetadata';
import { InserterEditor } from './InserterEditor';
import { updateInserter } from './inserterEdits';
import { InsertersForm } from './InsertersForm';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { EntityEditDialog } from '../EntityEditDialog';
import { InserterStackSizeControl } from '@/components/fields/InserterStackSizeControl';

const base = inserter(2, { filters: [{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }] });
// two items on its lanes, so an inserter taking from it has a pickup type and a nearest lane
const mixed_belt = belt(1, { lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4 }] });
const showForm = (fields: Partial<InserterFormData> = {}) => show(configured(<InsertersForm inserters={[{ ...base, ...fields }]} machines={[machine()]}
    belts={[mixed_belt]} chests={[infinityChest()]} item_names={['iron-plate', 'copper-plate', 'iron-gear-wheel']} getRecipeInfo={() => null} />));
const route = (side: 'Source' | 'Destination') => screen.getByRole<HTMLInputElement>('combobox', { name: `${side}, Inserter 2` });
const slots = () => within(screen.getByRole('group', { name: 'Inserter filter slots' }));
const slotNames = () => slots().getAllByRole('button').map(slot => slot.getAttribute('aria-label'));
const slotPictures = () => slots().queryAllByRole('presentation').map(picture => picture.getAttribute('src'));
const optionsOf = async (user: UserEvent, field: HTMLElement) => {
    await user.click(field);
    return within(screen.getByRole('listbox')).getAllByRole('option');
};
const pick = async (user: UserEvent, field: HTMLElement, name: string) => {
    const option = (await optionsOf(user, field)).find(it => it.textContent === name);
    expect(option, name).toBeDefined();
    await user.click(option!);
};
const useAutomatic = () => screen.queryByRole('button', { name: 'Use automatic filters' });

it.each(['List', 'dialog'])('%s offers only another inserter’s non-Auto rule to copy', async view => {
    const fixed = { overrides: { enable_control: { mode: 'ALWAYS' as const } } };
    const rows = [inserter(1, fixed), inserter(2), inserter(3, { overrides: { enable_control: { mode: 'AUTO' } } }), inserter(4, fixed)];
    const common = { machines: [machine()], inserters: rows, belts: [], chests: [bufferChest()], item_names: [], getRecipeInfo: () => null };
    const { user } = show(view === 'List'
        ? configured(<InsertersForm {...common} />)
        : configured(<EntityEditDialog open entity_type="inserter" entity_id={1} onClose={vi.fn()} />,
            { config: build({ machines: common.machines, inserters: rows, chests: common.chests }) }));
    if (view === 'List') await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 1' }));
    await user.click(screen.getByRole('tab', { name: /^Enable control override/ }));
    await user.click(screen.getByRole('combobox', { name: 'Copy from another inserter' }));
    const choices = screen.getAllByRole('option');
    expect(choices).toHaveLength(1);
    expect(choices[0].textContent).toContain('Inserter 4');
});

it('shows the editable source → five filter slots → destination workbench without a Routes/Filters toggle', () => {
    showForm();
    expect([route('Source').readOnly, route('Destination').readOnly]).toEqual([false, false]);
    expect(slotNames()).toHaveLength(5);
    expect(screen.queryByRole('group', { name: 'Inserter view' })).toBeNull();
    for (const toggle of [/Routes$/, /Filters$/]) expect(screen.queryByText(toggle)).toBeNull();
});

it.each([
    { mode: 'automatic', filters: undefined, slots: ['Add filter 1', 'Add filter 2', 'Add filter 3', 'Add filter 4', 'Add filter 5'], pictures: [], explicit: false },
    { mode: 'explicit', filters: ['iron-plate', 'copper-plate'], slots: ['Filter 1: iron-plate', 'Filter 2: copper-plate', 'Add filter 3', 'Add filter 4', 'Add filter 5'],
        pictures: ['/icons/iron-plate.png', '/icons/copper-plate.png'], explicit: true },
])('shows $mode filters in their slots, with the way back to automatic only when explicit', ({ filters, slots, pictures, explicit }) => {
    showForm({ filters: filters?.map(name => fixtureItem(name)) });
    expect(slotNames()).toEqual(slots);
    expect(slotPictures()).toEqual(pictures);
    // nothing to infer from a machine without recipe data
    expect([screen.queryByText('No items inferred. Choose an item to set an explicit filter.'), useAutomatic()].map(Boolean)).toEqual([!explicit, explicit]);
    expect(screen.queryByText('Filters · Explicit')).toBeNull();
});

it('shows the exclusions and explains how the blacklist works', () => {
    showForm({ source: { type: 'belt', id: 1 }, filter_mode: 'blacklist' });
    expect(screen.getByText('Blacklist')).toBeDefined();
    expect(screen.getByText('The inserter skips the listed items.')).toBeDefined();
    expect(slotNames()).toContain('Filter 1: iron-plate');
});

it('labels a blacklist once in the compact inserter row', () => {
    const value = { ...base, filter_mode: 'blacklist' as const };
    show(<InserterEditor value={value} label="Inserter 2" layout="row" machines={[machine()]}
        inserters={[value]} belts={[mixed_belt]} chests={[infinityChest()]} item_names={['iron-plate', 'copper-plate']}
        getRecipeInfo={() => null} onChange={vi.fn()} />);
    expect(screen.getAllByText(/\bBlacklist\b/)).toHaveLength(1);
});

describe.each(['List', 'dialog'])('filter edits in the %s', view => {
    const iron = fixtureItem('iron-plate'), copper = fixtureItem('copper-plate'), gear = fixtureItem('iron-gear-wheel');
    /** Edits a real build: `done` saves the dialog's draft, and gives the inserter the build then has */
    function edit(fields: Partial<InserterFormData>, chest = infinityChest()) {
        const row = inserter(2, { source: { type: 'belt', id: 1 }, ...fields });
        const updated = vi.fn();
        const kept = vi.fn<(row: InserterFormData) => void>();
        const saved = () => kept.mock.lastCall![0];
        function Page() {
            const [config, setConfig] = useState(() => build({ inserters: [row], belts: [mixed_belt], chests: [chest] }));
            const [open, setOpen] = useState(true);
            useEffect(() => kept(config.inserters[0]), [config]);
            const actions = { ...configurationActions(), updateInserter: (index: number, updates: Partial<InserterFormData>) => {
                updated();
                setConfig(prev => updateInserter(prev, index, updates));
            } };
            const item_names = ['iron-plate', 'copper-plate', 'iron-gear-wheel'];
            return configured(view === 'List' ? <InsertersForm {...config} drills={[]} item_names={item_names} getRecipeInfo={() => null} />
                : <EntityEditDialog open={open} entity_type="inserter" entity_id={2} onClose={() => setOpen(false)} />,
            { config, actions, state: { item_names_composite: item_names } });
        }
        const { user } = show(<Page />);
        const slot = (name: RegExp) => slots().getByRole('button', { name });
        const press = (name: string) => user.click(screen.getByRole('button', { name }));
        return {
            press, updated, saved,
            remove: (name: RegExp) => user.pointer({ keys: '[MouseRight]', target: slot(name) }),
            pick: async (name: RegExp, item: string) => {
                await user.click(slot(name));
                const picker = within(screen.getByRole('dialog', { name: 'Choose an inserter filter' }));
                await user.type(picker.getByRole('textbox', { name: 'Search items' }), item);
                await user.click(picker.getByRole('button', { name: item }));
                await user.click(picker.getByRole('button', { name: 'Apply' }));
            },
            done: async () => {
                if (view === 'dialog') await press('Save');
                return saved();
            },
        };
    }
    type Editing = ReturnType<typeof edit>;
    const emptied = [
        ['Use automatic filters', ({ press }: Editing) => press('Use automatic filters')],
        ['removing the last filter', ({ remove }: Editing) => remove(/^Filter 1/)],
    ] as const;

    it.each(emptied)('drops the blacklist after %s, and shows so before Save', async (_how, empty) => {
        for (const [picked, item] of [['iron-plate', iron], ['copper-plate', copper]] as const) {
            const editing = edit({ filters: [copper], filter_mode: 'blacklist' });
            await empty(editing);
            await editing.pick(/^(Filter|Add filter) 1/, picked);
            // the belt's other item is inferred beside the first
            await editing.remove(/^Filter 2/);
            expect.soft(screen.queryByText('Blacklist')).toBeNull();
            const saved = await editing.done();
            expect(saved.filters).toEqual([item]);
            expect(saved).not.toHaveProperty('filter_mode');
            cleanup();
        }
    });

    it('infers from the edited filters what a chest filled from a belt takes', async () => {
        const editing = edit({ filters: [copper], filter_mode: 'blacklist' }, infinityChest(1, { remove_unfiltered_items: false }));
        await editing.press('Use automatic filters');
        await editing.pick(/filter 2/i, 'iron-gear-wheel');
        expect((await editing.done()).filters).toEqual([gear]);
    });

    it('keeps a blacklist while a filter remains', async () => {
        const editing = edit({ filters: [iron, copper], filter_mode: 'blacklist' });
        await editing.pick(/^Filter 1/, 'iron-gear-wheel');
        await editing.remove(/^Filter 2/);
        await editing.pick(/^Add filter 2/, 'iron-plate');
        expect(screen.getByText('Blacklist')).toBeDefined();
        expect(await editing.done()).toMatchObject({ filters: [gear, iron], filter_mode: 'blacklist' });
    });

    it('edits filters without a blacklist', async () => {
        const editing = edit({ filters: [copper] });
        await editing.press('Use automatic filters');
        await editing.pick(/^Filter 1/, 'iron-gear-wheel');
        const saved = await editing.done();
        expect(saved.filters).toEqual([gear, copper]);
        expect(saved).not.toHaveProperty('filter_mode');
    });

    it.runIf(view === 'dialog')('changes nothing on Cancel, or without a change to save', async () => {
        const editing = edit({ filters: [copper], filter_mode: 'blacklist' });
        const before = editing.saved();
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
        await editing.pick(/^Add filter 2/, 'iron-plate');
        await editing.remove(/^Filter 2/);
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
        await editing.press('Use automatic filters');
        await editing.press('Cancel');
        await editing.press('Discard');
        expect(editing.updated).not.toHaveBeenCalled();
        expect(editing.saved()).toBe(before);
    });
});

it('keeps an imported drop destination read-only', () => {
    showForm({ sink: { ...base.sink, drop: { lane: 1, position: 0.5 } } } as Partial<InserterFormData>);
    expect([route('Source').readOnly, route('Destination').readOnly]).toEqual([true, true]);
    expect(screen.getByText(`Drop: lane 1, position 0.5. ${DROP_ROUTE_READ_ONLY}`)).toBeDefined();
});

it('says an imported drop that names no lane may land on either lane', () => {
    showForm({ sink: { ...base.sink, drop: { position: -94 } } } as Partial<InserterFormData>);
    expect(screen.getByText(`Drop: either lane, position -94. ${DROP_ROUTE_READ_ONLY}`)).toBeDefined();
});

it('keeps advanced stack settings out of the default workbench view, in Entity details', async () => {
    const { user } = showForm({ source: { type: 'belt', id: 1 } });
    const advanced = () => [screen.queryByRole('spinbutton', { name: 'Stack size' }), screen.queryByRole('combobox', { name: 'Picks up from, Inserter 2' }),
        screen.queryByRole('combobox', { name: 'Nearest lane of the belt, Inserter 2' })];
    expect(advanced()).toEqual([null, null, null]);
    await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 2' }));
    expect(advanced()).not.toContain(null);
});

it.each([
    { stack: 'automatic', stack_size: undefined, shown: 16 },
    { stack: 'overridden', stack_size: 1, shown: 1 },
])('shows only the effective $stack stack size in the row summary', ({ stack_size, shown }) => {
    showForm({ stack_size });
    expect(screen.getByText(/^Stack /).textContent).toBe(`Stack ${shown} · ${describeEnableRule(undefined).chip}`);
    expect(document.body.textContent).not.toMatch(/\((automatic|explicit)\)/);
});

it('keeps every imported filter editable when a legacy list exceeds five slots', () => {
    const filters = ['iron-plate', 'copper-plate', 'iron-gear-wheel', 'battery', 'stone', 'coal'];
    showForm({ filters: filters?.map(name => fixtureItem(name)) });
    // one slot each, and none to add a seventh
    expect(slotNames()).toEqual(filters.map((item, index) => `Filter ${index + 1}: ${item}`));
    expect(slotPictures()).toEqual(filters.map(item => `/icons/${item}.png`));
});

it('retains unavailable endpoint identities in the editable route', () => {
    showForm({ source: { type: 'machine', id: 99 }, sink: { type: 'chest', id: 98 } });
    expect([route('Source').getAttribute('aria-invalid'), route('Destination').getAttribute('aria-invalid')]).toEqual(['true', 'true']);
    expect(screen.getByText('Machine 99 is unavailable.')).toBeDefined();
    expect(screen.getByText('Chest 98 is unavailable.')).toBeDefined();
    expect(useAutomatic()).not.toBeNull();
});

it('outlines the rows of the inserters the engine refuses (#650), in the theme error colour, and no other', () => {
    const rows = [inserter(2), inserter(3), inserter(4), inserter(5)];
    show(configured(<InsertersForm inserters={rows} refused_ids={new Set([3, 5])} machines={[machine()]}
        belts={[mixed_belt]} chests={[infinityChest()]} item_names={['iron-plate']} getRecipeInfo={() => null} />));
    const row = (id: number) => document.getElementById(`entity-inserter-${id}`)!;
    expect([2, 3, 4, 5].map(id => row(id).getAttribute('data-refused'))).toEqual([null, 'true', null, 'true']);
    // the error token of the theme, not a colour written in the row
    const outline = (id: number) => getComputedStyle(row(id)).outline;
    expect(outline(3)).toBe(outline(5));
    expect(outline(3)).toMatch(/solid.*2px|2px.*solid/);
    expect(outline(2)).not.toMatch(/2px/);
});

describe("Editor layouts", () => {
    const value = inserter(2, { filters: [{ name: "iron-plate", quality: "normal" }] });
    const showEditor = (layout: 'workbench' | 'stacked') => show(<InserterEditor value={value} label="Inserter 2" layout={layout}
        machines={[machine()]} inserters={[value]} belts={[]} chests={[infinityChest()]} item_names={['iron-plate']} getRecipeInfo={() => null}
        onChange={vi.fn()} identity={<span>Inserter identity</span>} route_actions={<button>Route actions</button>}
        rowSettings={fields => <section aria-label="General settings">{fields}</section>} />, { names: names() });
    // the route: where it picks up, where it drops, and what it moves
    const ROUTE = [['combobox', 'Source, Inserter 2'], ['combobox', 'Destination, Inserter 2'], ['group', 'Inserter filter slots']] as const;

    it('uses workbench route controls and sends only advanced fields to General', () => {
        showEditor('workbench');
        expect(screen.getByText('Inserter identity')).toBeDefined();
        expect(screen.getByRole('button', { name: 'Route actions' })).toBeDefined();
        for (const [role, name] of ROUTE) expect(screen.getByRole(role, { name })).toBeDefined();
        const general = within(screen.getByRole('region', { name: 'General settings' }));
        expect(general.getByRole('spinbutton', { name: 'Stack size' })).toBeDefined();
        for (const [role, name] of ROUTE) expect(general.queryByRole(role, { name })).toBeNull();
    });

    it('preserves the stacked diagram editor with inline endpoints and filter controls', () => {
        showEditor('stacked');
        expect(screen.queryByRole('region', { name: 'General settings' })).toBeNull();
        for (const [role, name] of ROUTE) expect(screen.getByRole(role, { name })).toBeDefined();
        expect(screen.getByText('Explicit · Set by hand')).toBeDefined();
        expect(screen.getByRole('spinbutton', { name: 'Stack size' })).toBeDefined();
    });
});

describe("Inserter type and quality", () => {
    // the game's names of the five kinds, as the page has them from its game data
    const GAME_NAMES = names({ inserter: 'Inserter', 'long-handed-inserter': 'Long-handed inserter', 'fast-inserter': 'Fast inserter',
        'bulk-inserter': 'Bulk inserter', 'stack-inserter': 'Stack inserter', 'burner-inserter': 'Burner inserter', automatic: 'automatic' });
    const TYPES = ['Automatic', 'Inserter', 'Long-handed inserter', 'Fast inserter', 'Bulk inserter', 'Stack inserter'];
    const QUALITIES = ['Automatic', 'Normal', 'Uncommon', 'Rare', 'Epic', 'Legendary'];
    const type = () => screen.getByRole('combobox', { name: 'Type, Inserter 2' });
    const quality = () => screen.getByRole('combobox', { name: 'Quality, Inserter 2' });
    /** The asset and quality pip an inserter icon draws */
    const pictures = (icon: Element) => [...icon.querySelectorAll('img')].map(img => img.getAttribute('src'));
    const assetOf = (kind: string, grade: string) => [`/icons/${kind}.png`, `/images/inserter-preview/badge-${grade}.png`];

    describe('the workbench controls', () => {
        const showEditor = (fields: Partial<InserterFormData> = {}, onChange = vi.fn()) => {
            const value = inserter(2, fields);
            return { onChange, ...show(<InserterEditor value={value} label="Inserter 2" layout="workbench"
                machines={[machine()]} inserters={[value]} belts={[]} chests={[infinityChest()]} item_names={['iron-plate']} getRecipeInfo={() => null}
                onChange={onChange} rowSettings={fields => <section aria-label="General settings">{fields}</section>} />, { names: GAME_NAMES }) };
        };

        it('offers Automatic and the five electric kinds, and Automatic and the five qualities, without the burner inserter', async () => {
            const { user } = showEditor();
            expect((await optionsOf(user, type())).map(it => it.textContent)).toEqual(TYPES);
            await user.keyboard('{Escape}');
            expect((await optionsOf(user, quality())).map(it => it.textContent)).toEqual(QUALITIES);
        });

        it('shows omitted fields as Automatic with the Stack and Legendary assumption, and explicit ones as chosen', () => {
            showEditor();
            expect([type().textContent, quality().textContent]).toEqual(['Automatic', 'Automatic']);
            expect(screen.getByText(INSERTER_TIMING_ASSUMPTION)).toBeDefined();
        });

        it.each([
            { from: {}, field: quality, choice: 'Rare', sent: { quality: 'rare' } },
            { from: { quality: 'rare' }, field: quality, choice: 'Automatic', sent: { quality: undefined } },
            // the hand is never sent: an explicit 5 stays 5, an omitted hand stays omitted
            { from: { prototype: 'stack-inserter', stack_size: 5 }, field: type, choice: 'Fast inserter', sent: { prototype: 'fast-inserter' } },
        ] as const)('sends only the field chosen: $choice from $from', async ({ from, field, choice, sent }) => {
            const { user, onChange } = showEditor(from as Partial<InserterFormData>);
            await pick(user, field(), choice);
            expect(onChange.mock.calls).toStrictEqual([[sent]]);
        });

        it('clears a loaded prototype named automatic when Automatic is chosen', async () => {
            const { user, onChange } = showEditor({ prototype: 'automatic' });
            await pick(user, type(), 'Automatic');
            expect(onChange.mock.calls).toStrictEqual([[{ prototype: undefined }]]);
        });

        it('offers only kinds of the same reach on a row with captured geometry (INS-8)', async () => {
            const { user } = showEditor({ prototype: 'fast-inserter', position: { x: 0.5, y: 0.5 }, direction: 4 });
            const disabled = (await optionsOf(user, type())).filter(it => it.getAttribute('aria-disabled') === 'true').map(it => it.textContent);
            expect(disabled).toEqual([expect.stringMatching(/^Long-handed inserter/)]);
        });

        it('offers only long reach on an imported long-handed row, Automatic included', async () => {
            const { user } = showEditor({ prototype: 'long-handed-inserter', position: { x: 0.5, y: 0.5 }, direction: 4 });
            const offered = (await optionsOf(user, type())).filter(it => it.getAttribute('aria-disabled') !== 'true').map(it => it.textContent);
            expect(offered).toEqual(['Long-handed inserter']);
        });

    });

    describe('the List row', () => {
        function showRows(rows: InserterFormData[]) {
            const onUpdate = vi.fn();
            const actions = { ...configurationActions(), updateInserter: onUpdate };
            const list = (inserters: InserterFormData[]) => configured(<InsertersForm inserters={inserters} machines={[machine()]}
                belts={[]} chests={[infinityChest()]} item_names={['iron-plate']} getRecipeInfo={() => null} />, { actions });
            const { user, rerender } = show(list(rows), { names: GAME_NAMES });
            return { user, onUpdate, refresh: (next: InserterFormData[]) => rerender(list(next)) };
        }

        it('retires matched List rules and commits only a pending choice despite a conflicting refresh', async () => {
            const { user, onUpdate, refresh } = showRows([inserter(2)]);
            await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 2' }));
            await user.click(screen.getByRole('tab', { name: 'Enable control override' }));
            await user.click(screen.getByRole('radio', { name: /^Always on/ }));
            refresh([inserter(2, { overrides: { enable_control: { mode: 'ALWAYS' } } })]);
            refresh([inserter(2)]);
            expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Auto/ }).checked).toBe(true);
            const always = screen.getByRole('radio', { name: /^Always on/ });
            await user.click(always);
            refresh([inserter(2, { overrides: { animation: { pickup_duration_ticks: 4 }, enable_control: { mode: 'CLOCKED', ranges: [] } } })]);
            expect(document.activeElement).toBe(always);
            await user.click(screen.getByRole('button', { name: 'Save' }));
            expect(onUpdate.mock.calls).toStrictEqual([[0, { overrides: { enable_control: { mode: 'ALWAYS' } } }]]);
        });

        it('puts Type and Quality in General beside the stack size, and commits a pick live', async () => {
            const { user, onUpdate } = showRows([inserter(1), inserter(2)]);
            await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 2' }));
            const general = within(screen.getByRole('tabpanel', { name: 'General' }));
            expect(general.getByRole('combobox', { name: 'Type, Inserter 2' })).toBeDefined();
            expect(general.getByRole('combobox', { name: 'Quality, Inserter 2' })).toBeDefined();
            expect(general.getByRole('spinbutton', { name: 'Stack size' })).toBeDefined();
            await pick(user, type(), 'Fast inserter');
            expect(onUpdate.mock.calls).toEqual([[1, { prototype: 'fast-inserter' }]]);
        });

        it('draws each row\'s own kind and quality, Automatic as Stack and Legendary', () => {
            showRows([inserter(1), inserter(2, { prototype: 'fast-inserter', quality: 'rare' }), inserter(3, { quality: 'epic' })]);
            const icon = (id: number) => document.getElementById(`entity-inserter-${id}`)!.querySelector('[role="img"]')!;
            expect([1, 2, 3].map(id => pictures(icon(id)))).toEqual([assetOf('stack-inserter', 'legendary'), assetOf('fast-inserter', 'rare'), assetOf('stack-inserter', 'epic')]);
        });

    });

    describe('the edit dialog', () => {
        const showDialog = (row: Partial<InserterFormData> = {}) => {
            const actions = configurationActions();
            const onUpdateInserter = actions.updateInserter;
            const onClose = vi.fn();
            const view = show(configured(<EntityEditDialog open onClose={onClose} entity_type="inserter" entity_id={2} />, {
                config: build({ machines: [machine()], inserters: [inserter(1), inserter(2, row)], chests: [infinityChest()] }),
                state: { recipe_names: ['iron-gear-wheel'], item_names_composite: ['iron-plate'] }, actions,
            }), { names: GAME_NAMES });
            const titleIcon = () => pictures(document.getElementById('entity-edit-bar')!);
            const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
            return { ...view, onUpdateInserter, onClose, titleIcon, save };
        };

        it('draws the title icon from the draft, and saves only the fields picked', async () => {
            const { user, onUpdateInserter, titleIcon, save } = showDialog();
            expect(titleIcon()).toEqual(assetOf('stack-inserter', 'legendary'));
            await pick(user, type(), 'Fast inserter');
            expect(titleIcon()).toEqual(assetOf('fast-inserter', 'legendary'));
            await user.click(save());
            expect(onUpdateInserter.mock.calls).toEqual([[1, { prototype: 'fast-inserter' }]]);
        });

        it('saves a return to Automatic as removed fields', async () => {
            const { user, onUpdateInserter, save } = showDialog({ prototype: 'bulk-inserter', quality: 'epic' });
            await pick(user, type(), 'Automatic');
            await pick(user, quality(), 'Automatic');
            await user.click(save());
            expect(onUpdateInserter.mock.calls).toStrictEqual([[1, { prototype: undefined, quality: undefined }]]);
        });

        it('discards a pick and its icon on Cancel', async () => {
            const { user, onUpdateInserter, onClose, titleIcon } = showDialog({ prototype: 'fast-inserter', quality: 'rare' });
            await pick(user, type(), 'Bulk inserter');
            expect(titleIcon()).toEqual(assetOf('bulk-inserter', 'rare'));
            await user.click(screen.getByRole('button', { name: 'Cancel' }));
            await user.click(await screen.findByRole('button', { name: 'Discard' }));
            expect(onUpdateInserter).not.toHaveBeenCalled();
            expect(onClose).toHaveBeenCalled();
        });
    });
});

describe("Stack size overrides", () => {
    type Value = Pick<InserterFormData, 'prototype' | 'stack_size'>;
    const automatic: Value = { prototype: undefined, stack_size: undefined };
    const unknown: Value = { prototype: 'modded-inserter', stack_size: undefined };
    const control = (value: Value, onChange = vi.fn()) =>
        <InserterStackSizeControl value={value} label="Inserter 3" id="stack-3" onChange={onChange} />;
    function Render(value: Value = automatic) {
        const onChange = vi.fn();
        const view = render(control(value, onChange));
        return { ...view, onChange, user: userEvent.setup(), rerender: (next: Value) => view.rerender(control(next, onChange)) };
    }
    const checkbox = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Override stack size, Inserter 3' });
    const number = () => screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Stack size' });
    const shows = (checked: boolean, value: string, disabled: boolean) =>
        expect({ checked: checkbox().checked, value: number().value, disabled: number().disabled }).toEqual({ checked, value, disabled });

    it('renders automatic capacity unchecked with a disabled numeric field, and checks into the current capacity', async () => {
        const { user, onChange } = Render();
        shows(false, '16', true);
        expect(number().id).toBe('stack-3');
        await user.click(checkbox());
        expect(onChange).toHaveBeenCalledWith(16);
    });

    it('turns off only from the checkbox and ignores a transient null while editing', async () => {
        const { user, onChange } = Render({ prototype: undefined, stack_size: 16 });
        await user.clear(number());
        expect(onChange).not.toHaveBeenCalled();
        shows(true, '', false);
        await user.type(number(), '7');
        expect(onChange).toHaveBeenCalledWith(7);

        await user.click(checkbox());
        expect(onChange).toHaveBeenLastCalledWith(undefined);
    });

    it('restores a blank numeric draft on leaving the control without clearing the saved override', async () => {
        const { user, onChange } = Render({ prototype: 'stack-inserter', stack_size: 16 });
        await user.clear(number());
        shows(true, '', false);
        await user.click(document.body);
        shows(true, '16', false);
        expect(onChange).not.toHaveBeenCalled();
    });

    it('allows an unknown capacity to be overridden without inventing an initial number', async () => {
        const { user, onChange } = Render(unknown);
        shows(false, '', true);
        expect(number().placeholder).toBe('Unavailable');
        await user.click(checkbox());
        expect(onChange).not.toHaveBeenCalled();

        shows(true, '', false);
        expect(number().placeholder).toBe('Unavailable');
        await user.type(number(), '5');
        expect(onChange).toHaveBeenCalledExactlyOnceWith(5);
        await user.clear(number());
        expect(onChange).toHaveBeenCalledOnce();
    });
});

it('shows a plain name and quality pip in the nearest-lane option', async () => {
    const ore = fixtureItem('copper-ore', 'uncommon');
    const value = inserter(2, { source: { type: 'belt', id: 1, near_lane: 1 } });
    const qualified_belt = belt(1, { lanes: [{ ingredient: ore, stack_size: 1 }, mixed_belt.lanes[1]] });
    const { user } = show(<InserterEditor value={value} label="Inserter 2" layout="stacked" machines={[]}
        inserters={[value]} belts={[qualified_belt]} chests={[]} item_names={['copper-ore']} getRecipeInfo={() => null} onChange={() => {}} />,
        { names: names({ 'copper-ore': 'Copper ore' }) });
    await user.click(screen.getByRole('combobox', { name: 'Nearest lane of the belt, Inserter 2' }));
    const option = screen.getByRole('option', { name: 'Lane 1: Uncommon copper ore' });
    expect(option.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
    expect(within(option).getByText('Copper ore').getAttribute('aria-hidden')).toBe('true');
});

it('shows qualified belt and chest contents in the Source picker', async () => {
    const ore = fixtureItem('copper-ore', 'uncommon');
    const value = inserter(2, { source: { type: 'chest', id: 1 } });
    const { user } = show(<InserterEditor value={value} label="Inserter 2" layout="stacked" machines={[]}
        inserters={[value]} belts={[belt(1, { lanes: [{ ingredient: ore, stack_size: 1 }, { ingredient: ore, stack_size: 1 }] })]}
        chests={[bufferChest(1, { item_filter: ore })]} item_names={['copper-ore']} getRecipeInfo={() => null} onChange={() => {}} />,
        { names: names({ 'copper-ore': 'Copper ore' }) });
    const source = route('Source');
    expect(source.value).toBe('Chest 1 - Copper ore');
    await user.click(source);
    const list = within(screen.getByRole('listbox'));
    for (const [entity, text, count] of [['Belt 1', 'Copper ore · Copper ore', 2], ['Chest 1', 'Copper ore', 1]] as const) {
        const option = list.getByRole('option', { name: new RegExp(entity + '.*Uncommon copper ore', 'i') });
        const label = within(option).getByText(text);
        expect(label.getAttribute('title')).toMatch(/Uncommon copper ore/i);
        // Count only the content pips, apart from the two lanes drawn on the belt badge.
        expect(label.parentElement?.querySelectorAll('img[src$="/badge-uncommon.png"]')).toHaveLength(count);
    }
    await user.type(source, 'uncommon');
    expect(list.getAllByRole('option')).toHaveLength(2);
});

describe.each(['List', 'dialog'])('the lane of a front pickup, in the %s', view => {
    const FRONT = 'Straight belt end — front pickup', SIDE = 'Straight belt — side pickup', BEND = BELT_PICKUP_LAYOUT_LABELS['bend-right-upstream'];
    const [iron, copper] = [fixtureItem('iron-plate'), fixtureItem('copper-plate')];
    const lanesOf = (...items: (ItemRef | null)[]) => items.map(ingredient => ({ ingredient, stack_size: 4 })) as [never, never];

    /** Inserter 2, which takes from belt 1, in an editor that keeps what is edited */
    async function openEditor(items: (ItemRef | null)[], fields: Partial<InserterFormData['source']> = {}) {
        let form = build({ machines: [machine()], belts: [belt(1, { lanes: lanesOf(...items) })],
            inserters: [inserter(1), inserter(2, { source: { type: 'belt', id: 1, ...fields }, sink: { type: 'machine', id: 1 } })], chests: [infinityChest()] });
        const page = () => configured(view === 'List'
            ? <InsertersForm {...form} drills={[]} item_names={[]} getRecipeInfo={() => null} />
            : <EntityEditDialog open entity_type="inserter" entity_id={2} onClose={vi.fn()} />, { config: form, actions: { ...configurationActions(),
            updateInserter: (index: number, updates: Partial<InserterFormData>) => { form = updateInserter(form, index, updates); rerender(page()); } } });
        const { user, rerender } = show(page(), { names: names({ 'iron-plate': 'Iron plate', 'copper-plate': 'Copper plate' }) });
        if (view === 'List') await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 2' }));
        const pickup = () => screen.getByRole('combobox', { name: 'Picks up from, Inserter 2' });
        const lane = () => screen.queryByRole('combobox', { name: 'Nearest lane of the belt, Inserter 2' });
        /** The inserter's source and the build that Check gets */
        const saved = async () => {
            const save = screen.queryByRole<HTMLButtonElement>('button', { name: 'Save' });
            if (save && !save.disabled) await user.click(save);
            const config = formDataToConfig(form);
            return { config, source: config.inserters[1].source };
        };
        /** In the list, opens the details of an inserter, which a new render leaves shut */
        const expand = async (id: number) => {
            const details = screen.queryByRole('button', { name: `Entity details for Inserter ${id}` });
            if (details) await user.click(details);
        };
        /** Saves the build as the page does, and opens the saved text again */
        const reopen = async () => {
            const save = screen.queryByRole<HTMLButtonElement>('button', { name: 'Save' });
            if (save && !save.disabled) await user.click(save);
            form = readSavedConfig(serializeConfig(form))!;
            rerender(page());
            if (view === 'List') await expand(2);
        };
        /** Duplicates an inserter as its row's Duplicate does */
        const duplicate = async (index: number) => {
            form = duplicateEntity(form, 'inserters', index);
            rerender(page());
            await expand(index + 2);
        };
        return { user, pickup, lane, saved, reopen, duplicate };
    }

    it.each([
        { lanes: 'the same item on both lanes', items: [iron, iron], options: ['Lane 1: Iron plate', 'Lane 2: Iron plate'] },
        { lanes: 'an empty lane 2', items: [iron, null], options: ['Lane 1: Iron plate', 'Lane 2: empty'] },
        { lanes: 'two items', items: [iron, copper], options: ['Lane 1: Iron plate', 'Lane 2: Copper plate'] },
    ])('is offered with $lanes, starts on lane 1, and Check takes lane 2', async ({ items, options }) => {
        FactorioDataService.initialize(JSON.parse(factorioData));
        const { user, pickup, lane, saved } = await openEditor(items);
        await pick(user, pickup(), FRONT);
        expect(lane()?.textContent).toBe(options[0]);
        expect(lane()!.getAttribute('aria-describedby')).toBeNull();
        await user.click(lane()!);
        expect(screen.getAllByRole('option').map(option => [option.textContent, option.getAttribute('aria-disabled')]))
            .toEqual([['Not set', 'true'], [options[0], null], [options[1], null]]);
        await user.click(screen.getByRole('option', { name: options[1] }));
        const { config, source } = await saved();
        expect(source).toEqual({ type: 'belt', id: 1, near_lane: 2, pickup_length: 1, pickup_layout: 'front-straight-end' });
        expect(ConfigSchema.safeParse(config).error?.issues ?? []).toEqual([]);
    });

    it('keeps a lane that is already set', async () => {
        const { user, pickup, lane } = await openEditor([iron, iron], { near_lane: 2 });
        await pick(user, pickup(), FRONT);
        expect(lane()?.textContent).toBe('Lane 2: Iron plate');
    });

    const side = { pickup_layout: 'side-straight', pickup_length: 1 } as const;
    const captured = { ...side, near_lane: 1, pickup_capture: { status: 'supported', model: 'belt', model_version: 2, entity_type: 'transport-belt' } } as const;
    const mapped = { pickup_length: 1, near_lane: 2, pickup_lane_lines: [2, 1] as (1 | 2)[] } as const;
    const followers = [
        { from: 'no lane', fields: {}, to: SIDE, after: side },
        { from: 'lane 2', fields: { near_lane: 2 }, to: SIDE, after: { ...side, near_lane: 2 } },
        { from: 'a captured side pickup', fields: captured, to: SIDE, after: captured },
        { from: 'a mapped bend', fields: { ...mapped, pickup_layout: 'bend-left-open-side' }, to: BEND, after: { ...mapped, pickup_layout: 'bend-right-upstream' } },
    ] as const;
    it.each(followers.flatMap(follower => [false, true].map(reopened => ({ ...follower, reopened }))))(
        'leaves nothing behind when another pickup follows, from $from, reopened $reopened', async ({ fields, to, after, reopened }) => {
        const { user, pickup, lane, saved, reopen } = await openEditor([iron, copper], fields);
        await pick(user, pickup(), FRONT);
        await pick(user, lane()!, lane()!.textContent === 'Lane 1: Iron plate' ? 'Lane 2: Copper plate' : 'Lane 1: Iron plate');
        if (reopened) await reopen();
        await pick(user, pickup(), to);
        // as the pickup chosen directly gives
        expect((await saved()).source).toEqual({ type: 'belt', id: 1, ...after });
    });

    it.skipIf(view !== 'List')('leaves no lane on a copy made after the build was opened again', async () => {
        const { user, pickup, lane, saved, reopen, duplicate } = await openEditor([iron, copper]);
        await pick(user, pickup(), FRONT);
        await pick(user, lane()!, 'Lane 2: Copper plate');
        await reopen();
        await duplicate(1);
        await pick(user, screen.getByRole('combobox', { name: 'Picks up from, Inserter 3' }), SIDE);
        expect((await saved()).config.inserters[2].source).toEqual({ type: 'belt', id: 1, ...side });
    });

    it('shows no field for another pickup of a belt with one item', async () => {
        const { user, pickup, lane } = await openEditor([iron, iron]);
        expect(lane()).toBeNull();
        await pick(user, pickup(), FRONT);
        await pick(user, pickup(), SIDE);
        expect(lane()).toBeNull();
    });

    it('offers Not set and its help for another pickup of a belt with two items', async () => {
        const { user, lane } = await openEditor([iron, copper]);
        const field = screen.getByRole('combobox', { name: 'Nearest lane of the belt, Inserter 2', description: /^An inserter takes from the lane nearest/ });
        expect(field.textContent).toBe('Not set');
        await user.click(lane()!);
        expect(screen.getAllByRole('option').map(option => option.getAttribute('aria-disabled'))).toEqual([null, null, null]);
    });
});
