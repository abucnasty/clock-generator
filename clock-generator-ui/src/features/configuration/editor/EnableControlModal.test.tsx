// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '@/test/fixtures';
import type { EnableControlOverride } from '@/utils/configForm/formData';
import { PROBLEM_TEXT } from '@/utils/ruleProblems';
import { EnableControlModal } from './EnableControlModal';

const conditional: EnableControlOverride = { mode: 'CONDITIONAL', rule_set: { operator: 'AND', rules: [
    { left: { type: 'CONSTANT', value: 1 }, operator: '>', right: { type: 'CONSTANT', value: 0 } }] } };
const clocked: EnableControlOverride = { mode: 'CLOCKED', ranges: [{ start: 3, end: 9 }] };

function open(entity_type: 'inserter' | 'drill', props: Partial<Parameters<typeof EnableControlModal>[0]> = {}) {
    const onSave = vi.fn();
    const { user } = show(<EnableControlModal open entity_type={entity_type} entity_id={1} entity_label="Entity 1" onClose={vi.fn()} onSave={onSave} {...props} />);
    return { onSave, pick: (name: RegExp) => user.click(screen.getByRole('radio', { name })), press: (name: string) => user.click(screen.getByRole('button', { name })), user };
}
const modes = () => screen.getAllByRole<HTMLInputElement>('radio').map(radio => radio.value);
const conditions = () => screen.queryByRole('heading', { name: 'Conditions' });

describe.each(['inserter', 'drill'] as const)('the enable modes: %s', entity_type => {
    it.each([undefined, clocked])('are Auto, Always on and Clocked without a stored Conditional rule', current_override => {
        open(entity_type, { current_override });
        expect(modes()).toEqual(['AUTO', 'ALWAYS', 'CLOCKED']);
    });

    it('keep a stored Conditional rule with its conditions, also after another mode was picked', async () => {
        const { pick } = open(entity_type, { current_override: conditional });
        expect(modes()).toEqual(['AUTO', 'ALWAYS', 'CLOCKED', 'CONDITIONAL']);
        expect(conditions()).not.toBeNull();
        await pick(/^Always on/);
        expect(conditions()).toBeNull();
        await pick(/^Conditional/);
        expect(conditions()).not.toBeNull();
        expect(screen.getByText('On while 1 > 0.')).toBeDefined();
    });

    it('list no Conditional rule to copy', async () => {
        const { user } = open(entity_type, { copy_from_options: [{ label: 'First', override: conditional }, { label: 'Second', override: clocked }] });
        await user.click(screen.getByRole('combobox', { name: `Copy from another ${entity_type}` }));
        expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([expect.stringContaining('Second')]);
        await user.click(screen.getByRole('option'));
        expect(screen.getByLabelText<HTMLInputElement>('Start tick, enable window 1').value).toBe('3');
    });

    it('show no copy list when every other rule is Conditional', () => {
        open(entity_type, { copy_from_options: [{ label: 'First', override: conditional }] });
        expect(screen.queryByRole('combobox', { name: /^Copy from/ })).toBeNull();
    });
});

it('saves the changed conditions of an inserter', async () => {
    const { onSave, press, user } = open('inserter', { current_override: conditional });
    await user.click(screen.getAllByRole('button', { name: 'Increase' })[0]);
    await press('Save');
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ mode: 'CONDITIONAL', rule_set: { operator: 'AND', rules: [
        { left: { type: 'CONSTANT', value: 2 }, operator: '>', right: { type: 'CONSTANT', value: 0 } }] } });
});

it('saves the rule of a drill only once another mode than Conditional is picked', async () => {
    const { onSave, pick, press } = open('drill', { current_override: conditional });
    expect(screen.getByText(PROBLEM_TEXT.drillConditional)).toBeDefined();
    await press('Save');
    expect(onSave).not.toHaveBeenCalled();
    await pick(/^Always on/);
    await press('Save');
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ mode: 'ALWAYS' });
});
