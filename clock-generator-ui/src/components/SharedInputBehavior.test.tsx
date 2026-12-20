// @vitest-environment happy-dom
import { fireEvent, screen, within } from '@testing-library/react';
import { itemRef } from 'clock-generator/light';
import { describe, expect, it, vi } from 'vitest';
import { belt, show, names } from '../test/fixtures';
import { ChestFilterSlotSelector } from './ChestFilterSlotSelector';
import { NearLaneSelect } from './NearLaneSelect';
import { ConfirmationChoiceField, LaneRateField } from './LaneFactFields';
import { EntitySelector } from './EntitySelector';
import { ResearchProfileSelect } from './ResearchProfileSelect';
import { AppDialog } from '@/controls/AppDialog';
import type { EntitySelectorOption } from '../utils/entitySelector';

it('shows the quality pip on the selected Near lane and in its menu', async () => {
    const iron = itemRef('iron-plate', 'rare');
    const source = { type: 'belt', id: 1, near_lane: 1 } as const;
    const belts = [belt(1, { lanes: [{ ingredient: iron, stack_size: 1 }, { ingredient: itemRef('copper-plate'), stack_size: 1 }] })];
    const { user } = show(<NearLaneSelect source={source} belts={belts} onChange={vi.fn()} />, {
        names: names({ 'iron-plate': 'Iron plate', 'copper-plate': 'Copper plate' }),
    });
    const field = screen.getByRole('combobox', { name: 'Nearest lane of the belt' });
    const pip = 'img[src$="/badge-rare.png"]';
    expect(field.querySelector(pip)).not.toBeNull();
    await user.click(field);
    const list = screen.getByRole('listbox');
    expect(within(list).getByRole('option', { name: /Lane 1: Rare iron plate/i }).querySelector(pip)).not.toBeNull();
    expect(within(list).getByRole('option', { name: /Lane 2: Copper plate/i }).querySelector('img[src*="/badge-"]')).toBeNull();
});

it('announces the Delete shortcut on filled chest filter slots', async () => {
    const onRemoveFilter = vi.fn();
    const { user } = show(<ChestFilterSlotSelector filters={[{ item_name: itemRef('iron-plate'), quantity: 5 }]}
        item_names={['iron-plate']} onFilterChange={vi.fn()} onRemoveFilter={onRemoveFilter} />);
    const filled = screen.getByRole('button', { name: /^Filter 1:/ });
    const empty = screen.getByRole('button', { name: 'Configure filter 2' });
    expect(filled.getAttribute('aria-keyshortcuts')).toBe('Delete');
    expect(empty.hasAttribute('aria-keyshortcuts')).toBe(false);
    await user.tab();
    expect(document.activeElement).toBe(filled);
    await user.keyboard('{Delete}');
    expect(onRemoveFilter).toHaveBeenCalledWith(0);
});

describe('the rate field with a draft its owner keeps', () => {
    it('shows a kept draft and its problem, and reports each change and the problem on leaving', async () => {
        const onDraftChange = vi.fn(), onChange = vi.fn();
        const view = show(<LaneRateField value={4} input_aria_label="Export rate, Belt 1, lane 2" mode="positive" draft={{ text: '1/0', error: 'Denominator must be more than 0.' }}
            onDraftChange={onDraftChange} onChange={onChange} />);
        const field = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Export rate, Belt 1, lane 2' });
        expect(field.value).toBe('1/0');
        expect(screen.getByText('Denominator must be more than 0.')).toBeDefined();
        // mounted again, as after Back or a jump, the draft is still there
        view.unmount();
        show(<LaneRateField value={4} input_aria_label="Export rate, Belt 1, lane 2" mode="positive" draft={{ text: 'x', error: null }}
            onDraftChange={onDraftChange} onChange={onChange} />);
        const again = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Export rate, Belt 1, lane 2' });
        expect(again.value).toBe('x');
        await view.user.click(again);
        await view.user.tab();
        expect(onDraftChange).toHaveBeenLastCalledWith({ text: 'x', error: 'Enter a whole number, decimal or fraction.' });
        expect(onChange).not.toHaveBeenCalled();
    });

    it('commits a valid draft once and clears it', async () => {
        const onDraftChange = vi.fn(), onChange = vi.fn();
        const { user } = show(<LaneRateField value={undefined} input_aria_label="Export rate" mode="positive" draft={{ text: '16/7', error: null }}
            onDraftChange={onDraftChange} onChange={onChange} />);
        await user.click(screen.getByRole('spinbutton', { name: 'Export rate' }));
        await user.tab();
        expect(onChange).toHaveBeenCalledExactlyOnceWith(16 / 7);
        expect(onDraftChange).toHaveBeenLastCalledWith(null);
    });

    it('reports typing as a draft with no problem yet', async () => {
        const onDraftChange = vi.fn();
        const { user } = show(<LaneRateField value={undefined} input_aria_label="Export rate" mode="positive" draft={null} onDraftChange={onDraftChange} onChange={vi.fn()} />);
        await user.type(screen.getByRole('spinbutton', { name: 'Export rate' }), '7');
        expect(onDraftChange).toHaveBeenLastCalledWith({ text: '7', error: null });
    });
});

describe('the confirmation choice with a default', () => {
    const options = [{ value: 'drain', label: 'Drains' }, { value: 'shut', label: 'Stops here' }] as const;

    it('marks the default in words and offers no reset while it applies', () => {
        show(<ConfirmationChoiceField value={'drain' as string} options={options} owner_name="End of Belt 3" description="Drains: the belt goes on past the blueprint."
            default_state={{ value: 'drain', active: true }} onReset={vi.fn()} onChange={vi.fn()} />);
        const group = screen.getByRole('radiogroup', { name: 'End of Belt 3' });
        const described = (group.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent).join(' ');
        expect(described).toContain('Drains: the belt goes on past the blueprint.');
        expect(within(group).getByText('Default')).toBeDefined();
        expect(screen.queryByRole('button', { name: 'Use default' })).toBeNull();
    });

    it('offers Use default once another answer is chosen', async () => {
        const onReset = vi.fn();
        const { user } = show(<ConfirmationChoiceField value={'shut' as string} options={options} owner_name="End of Belt 3"
            default_state={{ value: 'drain', active: false }} onReset={onReset} onChange={vi.fn()} />);
        expect(screen.queryByText('Default')).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Use default' }));
        expect(onReset).toHaveBeenCalledOnce();
    });

    it('stays as it was without the new props', () => {
        show(<ConfirmationChoiceField value={undefined} options={options} owner_name="Sharing" onChange={vi.fn()} />);
        expect(screen.getAllByRole('radio')).toHaveLength(2);
        expect(screen.queryByRole('button')).toBeNull();
    });
});

describe('the inline list of entities', () => {
    const belt_options: EntitySelectorOption[] = Array.from({ length: 640 }, (_, at) => ({
        type: 'belt', id: at + 1, label: `Belt ${at + 1}`, icon: 'transport-belt', sublabel: at % 2 === 0 ? 'Iron plate' : 'Copper plate',
    }));
    const statusOf = (option: EntitySelectorOption) => option.id % 3 === 0 ? 'open' as const : 'answered' as const;

    it('mounts only the rows in view, with a count and Open and All filters', async () => {
        const onChange = vi.fn();
        const { user } = show(<EntitySelector label="Find a belt" options={belt_options} value={null} onChange={onChange}
            list={{ status: statusOf, status_text: { open: 'Open', answered: 'Answered' }, height: 320, row_height: 40 }} />);
        const list = screen.getByRole('listbox', { name: 'Find a belt' });
        expect(within(list).getAllByRole('option').length).toBeLessThanOrEqual(20);
        expect(within(list).getAllByRole('option')[0].textContent).toContain('Belt 1');
        expect(screen.getByRole('button', { name: 'Open 213' }).getAttribute('aria-pressed')).toBe('false');
        expect(screen.getByRole('button', { name: 'All 640' }).getAttribute('aria-pressed')).toBe('true');
        await user.click(screen.getByRole('button', { name: 'Open 213' }));
        expect(within(list).getAllByRole('option')[0].textContent).toContain('Belt 3');
        expect(within(list).getAllByRole('option')[0].textContent).toContain('Open');
        await user.type(screen.getByRole('searchbox', { name: 'Search Find a belt' }), 'Belt 639');
        expect(within(list).getAllByRole('option').map(option => option.textContent)).toEqual([expect.stringContaining('Belt 639')]);
        await user.click(within(list).getByRole('option'));
        expect(onChange).toHaveBeenCalledExactlyOnceWith(belt_options[638]);
    });

    it('moves the window as the list scrolls', () => {
        show(<EntitySelector label="Find a belt" options={belt_options} value={null} onChange={vi.fn()}
            list={{ status: statusOf, status_text: { open: 'Open', answered: 'Answered' }, height: 320, row_height: 40 }} />);
        const list = screen.getByRole('listbox', { name: 'Find a belt' });
        list.scrollTop = 4000;
        fireEvent.scroll(list);
        expect(within(list).getAllByRole('option').some(option => option.textContent?.includes('Belt 101'))).toBe(true);
        expect(within(list).queryAllByRole('option').some(option => option.textContent?.includes('Belt 1 '))).toBe(false);
    });

    it('keeps the current row under Open after it settles', async () => {
        const { user } = show(<EntitySelector label="Find a belt" options={belt_options} value={belt_options[0]} onChange={vi.fn()}
            list={{ status: statusOf, status_text: { open: 'Open', answered: 'Answered' }, height: 320, row_height: 40 }} />);
        await user.click(screen.getByRole('button', { name: 'Open 213' }));
        const first = within(screen.getByRole('listbox', { name: 'Find a belt' })).getAllByRole('option')[0];
        expect(first.textContent).toContain('Belt 1');
        expect(first.getAttribute('aria-selected')).toBe('true');
    });
});

describe('the compact research profile choice', () => {
    it('keeps its name on the field and does not take the full width', () => {
        const entries = [{ id: 'a', name: 'All research', is_template: true }, { id: 'b', name: 'My base', is_template: false }];
        show(<ResearchProfileSelect entries={entries} value="b" onChange={vi.fn()} label="Research profile" compact />);
        const field = screen.getByRole('combobox', { name: /Research profile/ });
        expect(field.textContent).toContain('My base');
        expect(field.closest('[data-compact]')).not.toBeNull();
        expect(field.closest('.MuiFormControl-fullWidth')).toBeNull();
    });
});

describe('the bounded dialog', () => {
    it('keeps its title, content and actions in one bounded column', () => {
        show(<AppDialog onClose={vi.fn()} title="Confirm import" cancel="Cancel" bounded><div data-testid="picture" /></AppDialog>);
        const dialog = screen.getByRole('dialog', { name: 'Confirm import' });
        expect(dialog.getAttribute('data-bounded')).toBe('');
        expect(within(dialog).getByTestId('picture').closest('[data-bounded-content]')).not.toBeNull();
        expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDefined();
    });

    it('stays as it was without the variant', () => {
        show(<AppDialog onClose={vi.fn()} title="Plain" />);
        expect(screen.getByRole('dialog', { name: 'Plain' }).hasAttribute('data-bounded')).toBe(false);
    });
});

describe('the inline list of entities from the keyboard and after a filter', () => {
    const belt_options: EntitySelectorOption[] = Array.from({ length: 640 }, (_, at) => ({ type: 'belt', id: at + 1, label: `Belt ${at + 1}`, icon: 'transport-belt' }));
    const list = { status: (option: EntitySelectorOption) => option.id % 3 === 0 ? 'open' as const : 'answered' as const, status_text: { open: 'Open', answered: 'Answered' }, height: 320, row_height: 40 };

    it('moves the active row with the arrows, Home and End, and chooses it with Enter', async () => {
        const onChange = vi.fn();
        const { user } = show(<EntitySelector label="Find a belt" options={belt_options} value={null} onChange={onChange} list={list} />);
        const listbox = screen.getByRole('listbox', { name: 'Find a belt' });
        listbox.focus();
        await user.keyboard('{ArrowDown}{ArrowDown}');
        const active = () => document.getElementById(listbox.getAttribute('aria-activedescendant') ?? '');
        expect(active()?.textContent).toContain('Belt 2 ');
        await user.keyboard('{End}');
        expect(active()?.textContent).toContain('Belt 640');
        expect(listbox.scrollTop).toBeGreaterThan(0);
        await user.keyboard('{Home}{Enter}');
        expect(onChange).toHaveBeenCalledExactlyOnceWith(belt_options[0]);
    });

    it('scrolls back to the top when the filter changes', async () => {
        const { user } = show(<EntitySelector label="Find a belt" options={belt_options} value={null} onChange={vi.fn()} list={list} />);
        const listbox = screen.getByRole('listbox', { name: 'Find a belt' });
        listbox.scrollTop = 4000;
        fireEvent.scroll(listbox);
        await user.click(screen.getByRole('button', { name: 'Open 213' }));
        expect(listbox.scrollTop).toBe(0);
        expect(within(listbox).getAllByRole('option')[0].textContent).toContain('Belt 3');
    });
});
