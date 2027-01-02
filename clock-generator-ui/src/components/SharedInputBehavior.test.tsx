// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { ConfirmationChoiceField, LaneRateField } from './LaneFactFields';
import { ResearchProfileSelect } from './ResearchProfileSelect';
import { AppDialog } from '@/controls/AppDialog';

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
