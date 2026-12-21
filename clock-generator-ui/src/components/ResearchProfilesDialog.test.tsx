// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import type { StorageLike } from '../utils/buildLibrary';
import { PROFILES_KEY, openProfileStore } from '../utils/researchProfiles';
import { RESEARCH_TEMPLATES as TEMPLATES } from 'clock-generator/light';
import { ResearchProfilesDialog } from './ResearchProfilesDialog';

const NAMES = { item: {}, recipe: { 'plastic-bar': 'Plastic bar', 'low-density-structure': 'Low density structure', 'steel-plate': 'Steel plate', 'iron-gear-wheel': 'Iron gear wheel' } };
const RECIPES = ['plastic-bar', 'low-density-structure', 'steel-plate', 'iron-gear-wheel'];

function memoryStorage() {
    const items = new Map<string, string>();
    const setItem = vi.fn((key: string, value: string) => { items.set(key, value); });
    const storage: StorageLike = {
        getItem: key => items.get(key) ?? null,
        setItem,
        removeItem: key => { items.delete(key); },
        key: i => [...items.keys()][i] ?? null,
        get length() { return items.size; },
    };
    return { storage, items, setItem };
}

function counter() {
    let n = 0;
    return () => `id-${++n}`;
}

/** Puts the store as the page keeps it into the storage, without a write that the test counts */
function seedStore(memory: ReturnType<typeof memoryStorage>, last_used: string | null, profiles: unknown[] = []) {
    memory.items.set(PROFILES_KEY, JSON.stringify({ version: 1, profiles, lastUsed: last_used }));
}

function openDialog(storage: StorageLike = memoryStorage().storage) {
    const onClose = vi.fn();
    const view = show(<ResearchProfilesDialog open onClose={onClose} recipe_options={RECIPES} storage={storage} newId={counter()} />, { names: NAMES });
    return { ...view, onClose };
}

/** Creates template-based profiles through the same store used by the dialog. */
function profilesNamed(...names: string[]) {
    const memory = memoryStorage();
    const store = openProfileStore(memory.storage, counter());
    for (const name of names) {
        const created = store.create(name, 'all-finite-research');
        if (!created.ok) throw new Error(`Could not prepare profile ${name}: ${created.reason}`);
        store.select(created.profile.id);
    }
    return memory;
}

function editNumber(field: HTMLElement, value: string) {
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
}

const field = (name: string) => screen.getByRole<HTMLInputElement>('spinbutton', { name });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const profileBox = () => screen.getByRole('combobox', { name: 'Profile' });

/** Makes a profile through the New dialog and leaves it selected */
async function makeProfile(user: ReturnType<typeof show>['user'], name: string, template = 'All research') {
    await user.click(button('New'));
    const dialog = screen.getByRole('dialog', { name: 'New research profile' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), name);
    await user.click(within(dialog).getByRole('radio', { name: template }));
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
}

describe('the dialog', () => {
    it('opens on the template the user chose, read-only, with both templates listed and nothing written, and remembers a new choice', async () => {
        const memory = memoryStorage();
        seedStore(memory, 'no-research');
        const { user } = openDialog(memory.storage);
        expect(memory.setItem).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog', { name: 'Research profiles' })).toBeDefined();
        expect(profileBox().textContent).toContain('No research');
        await user.click(profileBox());
        expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
            expect.stringContaining('No research'), expect.stringContaining('All research'),
        ]);
        await user.click(screen.getByRole('option', { name: /All research/ }));
        expect(field('Mining productivity').value).toBe('30000');
        expect(field('Mining productivity').readOnly).toBe(true);
        expect(field('Inserter capacity').value).toBe('3');
        expect(field('Bulk inserter capacity').value).toBe('11');
        expect(field('Belt stack size bonus').value).toBe('3');
        expect(button('Rename').disabled).toBe(true);
        expect(button('Copy').disabled).toBe(true);
        expect(button('Remove').disabled).toBe(true);
        expect(button('Revert to template').disabled).toBe(true);
        expect(button('New profile from this template')).toBeDefined();
        expect(screen.getAllByText('Set yours').length).toBeGreaterThan(0);
        expect(memory.items.has(PROFILES_KEY)).toBe(true); // choosing a profile is the user's act: it is remembered
        expect(memory.setItem).toHaveBeenCalledTimes(1);
    });

    it('leaves the dialog on All research after Remove, clears the old editor state, and chooses nothing', () => {
        const memory = profilesNamed('Kept', 'Gone');
        openDialog(memory.storage);
        editNumber(field('Inserter capacity'), '2.5');
        expect(screen.getByText('Inserter capacity must be a whole number, 0 or more.')).toBeDefined();
        fireEvent.click(button('Add a recipe'));
        expect(screen.getByRole('button', { name: 'Recipe to add' })).toBeDefined();
        memory.setItem.mockClear();
        fireEvent.click(button('Remove'));
        fireEvent.click(within(screen.getByRole('dialog', { name: 'Remove "Gone"?' })).getByRole('button', { name: 'Remove' }));
        expect(profileBox().textContent).toContain('All research');
        expect(field('Mining productivity').value).toBe('30000');
        expect(field('Inserter capacity').value).toBe('3');
        expect(field('Inserter capacity').readOnly).toBe(true);
        expect(screen.queryByText('Inserter capacity must be a whole number, 0 or more.')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Recipe to add' })).toBeNull();
        expect(memory.setItem).toHaveBeenCalledTimes(1);
        const stored = JSON.parse(memory.items.get(PROFILES_KEY)!);
        expect(stored.profiles.map((profile: { name: string }) => profile.name)).toEqual(['Kept']);
        expect(stored.lastUsed).toBeNull();
        // the next paste reads this
        expect(openProfileStore(memory.storage).startingId()).toBe('all-finite-research');
    });

    it('makes a profile from a template with New, and selects it', async () => {
        const memory = memoryStorage();
        const { user } = openDialog(memory.storage);
        await makeProfile(user, 'My megabase');
        expect(profileBox().textContent).toContain('My megabase');
        expect(field('Mining productivity').value).toBe('30000');
        expect(field('Mining productivity').readOnly).toBe(false);
        expect(screen.getByText('Started from the template: All research')).toBeDefined();
        expect(JSON.parse(memory.items.get(PROFILES_KEY)!).profiles).toHaveLength(1);
    });

    it('refuses an empty name, a name in use and a template\'s name in New, and says why', () => {
        openDialog(profilesNamed('Taken').storage);
        fireEvent.click(button('New'));
        const dialog = within(screen.getByRole('dialog', { name: 'New research profile' }));
        const create = dialog.getByRole('button', { name: 'Create' });
        const name = dialog.getByRole('textbox', { name: 'Name' });
        fireEvent.click(create);
        expect(dialog.getByText('Type a name.')).toBeDefined();
        fireEvent.change(name, { target: { value: 'taken' } });
        fireEvent.click(create);
        expect(dialog.getByText('A profile with that name exists.')).toBeDefined();
        fireEvent.change(name, { target: { value: 'No Research' } });
        fireEvent.click(create);
        expect(dialog.getByText('That is the name of a template.')).toBeDefined();
        fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog', { name: 'New research profile' })).toBeNull();
    });

    it('renames a profile, and refuses a name in use', () => {
        openDialog(profilesNamed('Old', 'Other').storage);
        fireEvent.click(button('Rename'));
        const dialog = within(screen.getByRole('dialog', { name: 'Rename research profile' }));
        const name = dialog.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
        expect(name.value).toBe('Other');
        const rename = dialog.getByRole('button', { name: 'Rename' });
        fireEvent.change(name, { target: { value: 'old' } });
        fireEvent.click(rename);
        expect(dialog.getByText('A profile with that name exists.')).toBeDefined();
        fireEvent.change(name, { target: { value: 'Renamed' } });
        fireEvent.click(rename);
        expect(profileBox().textContent).toContain('Renamed');
    });

    it('copies a profile in one click, with its numbers, and selects the copy', async () => {
        const { user } = openDialog();
        await makeProfile(user, 'Base');
        await user.click(button('Copy'));
        expect(profileBox().textContent).toContain('Base (copy)');
        expect(field('Bulk inserter capacity').value).toBe('11');
        await user.click(profileBox());
        await user.click(screen.getByRole('option', { name: /^Base$/ }));
        await user.click(button('Copy'));
        expect(profileBox().textContent).toContain('Base (copy 2)');
    });

    it('removes a profile only after asking, and Cancel keeps it', async () => {
        const memory = memoryStorage();
        const { user } = openDialog(memory.storage);
        await makeProfile(user, 'Gone');
        await user.click(button('Remove'));
        const ask = screen.getByRole('dialog', { name: 'Remove "Gone"?' });
        await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
        expect(JSON.parse(memory.items.get(PROFILES_KEY)!).profiles).toHaveLength(1);
        await user.click(button('Remove'));
        await user.click(within(screen.getByRole('dialog', { name: 'Remove "Gone"?' })).getByRole('button', { name: 'Remove' }));
        expect(JSON.parse(memory.items.get(PROFILES_KEY)!).profiles).toHaveLength(0);
        // a template is shown in its place
        expect(profileBox().textContent).not.toContain('Gone');
        expect(field('Mining productivity').readOnly).toBe(true);
    });

    it('reverts to the template after asking, and the button is off while the numbers are the template\'s', async () => {
        const { user } = openDialog();
        await makeProfile(user, 'Mine');
        expect(button('Revert to template').disabled).toBe(true);
        await user.clear(field('Inserter capacity'));
        await user.type(field('Inserter capacity'), '2');
        await user.tab();
        expect(button('Revert to template').disabled).toBe(false);
        await user.click(button('Revert to template'));
        const ask = screen.getByRole('dialog', { name: 'Revert "Mine" to "All research"?' });
        await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
        expect(field('Inserter capacity').value).toBe('2');
        await user.click(button('Revert to template'));
        await user.click(within(screen.getByRole('dialog', { name: 'Revert "Mine" to "All research"?' })).getByRole('button', { name: 'Revert' }));
        expect(field('Inserter capacity').value).toBe('3');
        expect(button('Revert to template').disabled).toBe(true);
    });

    it('keeps mining productivity in percent', async () => {
        const memory = memoryStorage();
        const { user } = openDialog(memory.storage);
        await makeProfile(user, 'Mine');
        await user.clear(field('Mining productivity'));
        await user.type(field('Mining productivity'), '79990');
        await user.tab();
        const stored = JSON.parse(memory.items.get(PROFILES_KEY)!);
        expect(stored.profiles[0].bonuses.mining_drill_productivity_bonus).toBe(79990);
    });

    it('does not keep a stack number that is not whole, and says so', async () => {
        const { user } = openDialog();
        await makeProfile(user, 'Mine');
        await user.clear(field('Inserter capacity'));
        await user.type(field('Inserter capacity'), '2.5');
        await user.tab();
        expect(screen.getByText('Inserter capacity must be a whole number, 0 or more.')).toBeDefined();
        expect(field('Inserter capacity').value).toBe('3');
    });

    it('adds a recipe row with the recipe picker, sets its productivity and removes it', async () => {
        const memory = memoryStorage();
        const { user } = openDialog(memory.storage);
        await makeProfile(user, 'Mine', 'No research');
        await user.click(button('Add a recipe'));
        await user.click(screen.getByRole('button', { name: 'Recipe to add' }));
        const picker = screen.getByRole('dialog', { name: 'Choose a recipe for Recipe to add' });
        expect(within(picker).queryByRole('radiogroup', { name: 'Quality' })).toBeNull();
        await user.click(within(picker).getByRole('button', { name: 'Plastic bar' }));
        await user.click(within(picker).getByRole('button', { name: 'Apply' }));
        expect(field('Plastic bar').value).toBe('0');
        await user.clear(field('Plastic bar'));
        await user.type(field('Plastic bar'), '300');
        await user.tab();
        expect(JSON.parse(memory.items.get(PROFILES_KEY)!).profiles[0].bonuses.recipes).toEqual({ 'plastic-bar': { productivity_bonus: 300 } });
        // a recipe in the list is not offered again
        await user.click(button('Add a recipe'));
        await user.click(screen.getByRole('button', { name: 'Recipe to add' }));
        const again = screen.getByRole('dialog', { name: 'Choose a recipe for Recipe to add' });
        expect(within(again).queryByRole('button', { name: 'Plastic bar' })).toBeNull();
        await user.click(within(again).getByRole('button', { name: 'Cancel recipe selection' }));
        await user.click(button('Remove Plastic bar'));
        expect(screen.queryByRole('spinbutton', { name: 'Plastic bar' })).toBeNull();
        expect(JSON.parse(memory.items.get(PROFILES_KEY)!).profiles[0].bonuses.recipes).toEqual({});
    });

    it('reads the list again when another tab writes, and when the storage is cleared', async () => {
        const memory = memoryStorage();
        const { user } = openDialog(memory.storage);
        const other = openProfileStore(memory.storage, () => 'from-other-tab');
        other.create('From another tab', 'no-research');
        await user.click(profileBox());
        expect(screen.queryByRole('option', { name: /From another tab/ })).toBeNull();
        await user.keyboard('{Escape}');
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key: PROFILES_KEY, newValue: memory.items.get(PROFILES_KEY) ?? null })); });
        await user.click(profileBox());
        expect(screen.getByRole('option', { name: /From another tab/ })).toBeDefined();
        await user.keyboard('{Escape}');
        memory.items.clear();
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key: null })); });
        await user.click(profileBox());
        expect(screen.queryByRole('option', { name: /From another tab/ })).toBeNull();
        expect(screen.getAllByRole('option')).toHaveLength(TEMPLATES.length);
    });

    it('says when the profiles are not saved', async () => {
        const blocked: StorageLike = {
            getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); },
            key: () => { throw new Error('blocked'); }, get length(): number { throw new Error('blocked'); },
        };
        const { user } = openDialog(blocked);
        expect(screen.getByText(/not saved/i)).toBeDefined();
        await makeProfile(user, 'In memory');
        expect(profileBox().textContent).toContain('In memory');
    });

    it('closes with Close', async () => {
        const { user, onClose } = openDialog();
        await user.click(button('Close'));
        expect(onClose).toHaveBeenCalled();
    });

});
