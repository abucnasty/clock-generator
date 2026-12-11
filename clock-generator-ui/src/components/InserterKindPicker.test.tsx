// @vitest-environment happy-dom
// Type and Quality picks of an inserter, in the List row's General settings and the edit dialog's Settings (other-inserters P8)
import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { infinityChest, inserter, machine, names, show } from '../test/fixtures';
import type { InserterFormData } from '../utils/configForm/formData';
import { INSERTER_TIMING_ASSUMPTION } from '../utils/inserterMetadata';
import { InserterEditor } from './InserterEditor';
import { InsertersForm } from './InsertersForm';
import { EntityEditDialog } from './EntityEditDialog';

// the game's names of the five kinds, as the page has them from its game data
const GAME_NAMES = names({ inserter: 'Inserter', 'long-handed-inserter': 'Long-handed inserter', 'fast-inserter': 'Fast inserter',
    'bulk-inserter': 'Bulk inserter', 'stack-inserter': 'Stack inserter', 'burner-inserter': 'Burner inserter', automatic: 'automatic' });
const TYPES = ['Automatic', 'Inserter', 'Long-handed inserter', 'Fast inserter', 'Bulk inserter', 'Stack inserter'];
const QUALITIES = ['Automatic', 'Normal', 'Uncommon', 'Rare', 'Epic', 'Legendary'];
const type = () => screen.getByRole('combobox', { name: 'Type, Inserter 2' });
const quality = () => screen.getByRole('combobox', { name: 'Quality, Inserter 2' });
const optionsOf = async (user: UserEvent, field: HTMLElement) => {
    await user.click(field);
    return within(screen.getByRole('listbox')).getAllByRole('option');
};
const pick = async (user: UserEvent, field: HTMLElement, name: string) => {
    const option = (await optionsOf(user, field)).find(it => it.textContent === name);
    expect(option, name).toBeDefined();
    await user.click(option!);
};
/** The asset and quality pip an inserter icon draws */
const pictures = (icon: Element) => [...icon.querySelectorAll('img')].map(img => img.getAttribute('src'));
const assetOf = (kind: string, grade: string) => [`/icons/${kind}.png`, `/images/inserter-preview/badge-${grade}.png`];

describe.each(['workbench', 'stacked'] as const)('the %s editor', layout => {
    const showEditor = (fields: Partial<InserterFormData> = {}, onChange = vi.fn()) => {
        const value = inserter(2, fields);
        return { onChange, ...show(<InserterEditor value={value} label="Inserter 2" layout={layout}
            machines={[machine()]} inserters={[value]} belts={[]} chests={[infinityChest()]} itemNames={['iron-plate']} getRecipeInfo={() => null}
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

    it('keeps an explicit Stack inserter of Legendary quality explicit', () => {
        showEditor({ prototype: 'stack-inserter', quality: 'legendary' });
        expect([type().textContent, quality().textContent]).toEqual(['Stack inserter', 'Legendary']);
        expect(screen.queryByText(INSERTER_TIMING_ASSUMPTION)).toBeNull();
    });

    it.each([
        { from: {}, field: type, choice: 'Fast inserter', sent: { prototype: 'fast-inserter' } },
        { from: { prototype: 'fast-inserter' }, field: type, choice: 'Automatic', sent: { prototype: undefined } },
        { from: {}, field: quality, choice: 'Rare', sent: { quality: 'rare' } },
        { from: { quality: 'rare' }, field: quality, choice: 'Automatic', sent: { quality: undefined } },
        // the hand is never sent: an explicit 5 stays 5, an omitted hand stays omitted
        { from: { prototype: 'stack-inserter', stack_size: 5 }, field: type, choice: 'Fast inserter', sent: { prototype: 'fast-inserter' } },
    ] as const)('sends only the field chosen: $choice from $from', async ({ from, field, choice, sent }) => {
        const { user, onChange } = showEditor(from as Partial<InserterFormData>);
        await pick(user, field(), choice);
        expect(onChange).toHaveBeenCalledOnce();
        expect(onChange.mock.calls[0][0]).toStrictEqual(sent);
    });

    it('shows a loaded kind outside the list as the current value, and replaces it when another is chosen', async () => {
        const { user, onChange } = showEditor({ prototype: 'burner-inserter' });
        expect(type().textContent).toBe('Burner inserter');
        expect((await optionsOf(user, type())).map(it => it.textContent)).toEqual([...TYPES.slice(0, 1), 'Burner inserter', ...TYPES.slice(1)]);
        await user.keyboard('{Escape}');
        await pick(user, type(), 'Inserter');
        expect(onChange.mock.calls[0][0]).toStrictEqual({ prototype: 'inserter' });
    });

    it('keeps a loaded prototype named automatic distinct from the Automatic option', async () => {
        const { user } = showEditor({ prototype: 'automatic' });
        const options = await optionsOf(user, type());
        expect(options.map(option => option.textContent)).toEqual(['Automatic', 'automatic', ...TYPES.slice(1)]);
        expect(options[1].getAttribute('aria-selected')).toBe('true');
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

    it('offers every kind on a hand-made row', async () => {
        const { user } = showEditor({ prototype: 'fast-inserter' });
        expect((await optionsOf(user, type())).filter(it => it.getAttribute('aria-disabled') === 'true')).toEqual([]);
    });

    it('follows the kind with an omitted hand, and keeps an explicit one', () => {
        const fast = showEditor({ prototype: 'fast-inserter' });
        expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Stack size' }).value).toBe('4');
        fast.unmount();
        showEditor({ prototype: 'fast-inserter', stack_size: 5 });
        expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Stack size' }).value).toBe('5');
    });
});

describe('the List row', () => {
    const showRows = (rows: InserterFormData[], onUpdate = vi.fn()) => ({ onUpdate, ...show(<InsertersForm inserters={rows} machines={[machine()]}
        belts={[]} chests={[infinityChest()]} itemNames={['iron-plate']} getRecipeInfo={() => null}
        onAdd={vi.fn()} onUpdate={onUpdate} onRemove={vi.fn()} onReorder={vi.fn()} onDuplicate={vi.fn()} onBulkUpdate={vi.fn()} />, { names: GAME_NAMES }) });

    it('puts Type and Quality in General beside the stack size, and commits a pick live', async () => {
        const { user, onUpdate } = showRows([inserter(1), inserter(2)]);
        await user.click(screen.getByRole('button', { name: 'Entity details for Inserter 2' }));
        const general = within(screen.getByRole('tabpanel', { name: 'General' }));
        expect(general.getByRole('combobox', { name: 'Type, Inserter 2' })).toBeDefined();
        expect(general.getByRole('combobox', { name: 'Quality, Inserter 2' })).toBeDefined();
        expect(general.getByRole('textbox', { name: 'Stack size' })).toBeDefined();
        await pick(user, type(), 'Fast inserter');
        expect(onUpdate.mock.calls).toEqual([[1, { prototype: 'fast-inserter' }]]);
    });

    it('draws each row\'s own kind and quality, Automatic as Stack and Legendary', () => {
        showRows([inserter(1), inserter(2, { prototype: 'fast-inserter', quality: 'rare' }), inserter(3, { quality: 'epic' })]);
        const icon = (id: number) => document.getElementById(`entity-inserter-${id}`)!.querySelector('[role="img"]')!;
        expect([1, 2, 3].map(id => pictures(icon(id)))).toEqual([assetOf('stack-inserter', 'legendary'), assetOf('fast-inserter', 'rare'), assetOf('stack-inserter', 'epic')]);
    });

    it.each([
        { name: 'an omitted hand follows the kind', row: { prototype: 'fast-inserter' }, shown: 'Stack 4' },
        { name: 'a manual hand of 5 on Fast stays 5', row: { prototype: 'fast-inserter', stack_size: 5 }, shown: 'Stack 5' },
    ])('summarises the resulting hand: $name', ({ row, shown }) => {
        showRows([inserter(2, row as Partial<InserterFormData>)]);
        expect(screen.getByText(/^Stack /).textContent).toMatch(new RegExp(`^${shown} ·`));
    });
});

describe('the edit dialog', () => {
    const showDialog = (row: Partial<InserterFormData> = {}) => {
        const onUpdateInserter = vi.fn();
        const onClose = vi.fn();
        const view = show(<EntityEditDialog open onClose={onClose} entityType="inserter" entityId={2} machines={[machine()]}
            inserters={[inserter(1), inserter(2, row)]} belts={[]} chests={[infinityChest()]} recipeNames={['iron-gear-wheel']} itemNames={['iron-plate']}
            getRecipeInfo={() => null} onPatchMachine={vi.fn()} onUpdateInserter={onUpdateInserter} onUpdateBelt={vi.fn()} onUpdateChest={vi.fn()}
            onSwitchChestType={vi.fn()} />, { names: GAME_NAMES });
        const titleIcon = () => pictures(document.getElementById('entity-edit-bar')!);
        const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
        return { ...view, onUpdateInserter, onClose, titleIcon, save };
    };

    it('puts Type and Quality at the top of Settings, before the route', () => {
        showDialog();
        const settings = screen.getByRole('tabpanel', { name: /Settings/ });
        const fields = within(settings).getAllByRole('combobox').map(it => it.getAttribute('aria-label') ?? it.textContent);
        expect(fields.slice(0, 2)).toEqual(['Type, Inserter 2', 'Quality, Inserter 2']);
        expect(within(settings).queryByText(/^Type: /)).toBeNull();
    });

    it('draws the title icon from the draft, and saves only the fields picked', async () => {
        const { user, onUpdateInserter, titleIcon, save } = showDialog();
        expect(titleIcon()).toEqual(assetOf('stack-inserter', 'legendary'));
        await pick(user, type(), 'Fast inserter');
        expect(titleIcon()).toEqual(assetOf('fast-inserter', 'legendary'));
        await user.click(save());
        expect(onUpdateInserter.mock.calls).toEqual([[1, { prototype: 'fast-inserter' }]]);
    });

    it('saves Rare with Type left on Automatic', async () => {
        const { user, onUpdateInserter, titleIcon, save } = showDialog();
        await pick(user, quality(), 'Rare');
        expect(titleIcon()).toEqual(assetOf('stack-inserter', 'rare'));
        await user.click(save());
        expect(onUpdateInserter.mock.calls).toEqual([[1, { quality: 'rare' }]]);
    });

    it('saves a return to Automatic as removed fields', async () => {
        const { user, onUpdateInserter, save } = showDialog({ prototype: 'bulk-inserter', quality: 'epic' });
        await pick(user, type(), 'Automatic');
        await pick(user, quality(), 'Automatic');
        await user.click(save());
        expect(onUpdateInserter.mock.calls).toEqual([[1, { prototype: undefined, quality: undefined }]]);
    });

    it('counts a pick undone as no change', async () => {
        const { user, save } = showDialog();
        await pick(user, type(), 'Fast inserter');
        expect(save().disabled).toBe(false);
        await pick(user, type(), 'Automatic');
        expect(save().disabled).toBe(true);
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
