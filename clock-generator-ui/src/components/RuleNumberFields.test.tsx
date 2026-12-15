// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { EnableControlMode, TargetType, ValueReferenceType } from 'clock-generator/light';
import { expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { SELECT_NAMES, windowFieldName } from '../utils/a11yLabels';
import { wholeTicksOf } from '../utils/enableControlDraft';
import { REPEAT_LABEL } from '../utils/ruleProblems';
import { EnableControlFormContent } from './EnableControlModal';
import { QuickTemplateSelect } from './QuickTemplateSelect';
import { ValueReferenceSelector } from './ValueReferenceSelector';
import { createDefaultRuleSet } from './ruleSetUtils';

it('steps each rule tick and keeps whole-tick validation on a fractional draft (17)', async () => {
    const { user } = show(<EnableControlFormContent entityType="inserter" entityId={1}
        currentOverride={{ mode: EnableControlMode.CLOCKED, ranges: [{ start: 1, end: 6 }], window_cycle_ticks: 12 }}
        onSave={vi.fn()} onCancel={vi.fn()} />);
    for (const [name, next] of [[windowFieldName('start', 1), '2'], [windowFieldName('end', 1), '7'], [REPEAT_LABEL, '13']]) {
        const input = screen.getByLabelText<HTMLInputElement>(name);
        await user.click(within(input.closest('.MuiFormControl-root')!).getByRole('button', { name: 'Increase' }));
        expect(input.value).toBe(next);
    }
    const input = screen.getByLabelText<HTMLInputElement>(windowFieldName('start', 1));
    await user.clear(input);
    await user.type(input, '2.5');
    await user.tab();
    expect(input.value).toBe('2.5');
    expect(input.getAttribute('aria-invalid')).toBe('true');
});

it('steps a signed decimal rule constant without truncating it (18)', async () => {
    const onChange = vi.fn();
    const { user } = show(<ValueReferenceSelector value={{ type: ValueReferenceType.CONSTANT, value: -2.5 }}
        sourceType={TargetType.MACHINE} sinkType={TargetType.CHEST} availableItems={[]} onChange={onChange} />);
    const input = screen.getByLabelText(SELECT_NAMES.constantValue);
    await user.click(within(input.closest('.MuiFormControl-root')!).getByRole('button', { name: 'Increase' }));
    expect(onChange).toHaveBeenLastCalledWith({ type: ValueReferenceType.CONSTANT, value: -1.5 });
});

it('steps the template amount and lets Apply report a fractional draft (18)', async () => {
    const onApply = vi.fn();
    const { user } = show(<QuickTemplateSelect sourceType={TargetType.MACHINE} sinkType={TargetType.CHEST} movedItems={['iron-plate']}
        availableItems={['iron-plate']} idPrefix="rule" ruleSet={createDefaultRuleSet()} latchEnabled={false} onApply={onApply} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: /^Latched output drain/ }));
    const input = screen.getByLabelText<HTMLInputElement>('Switch on at (items)');
    await user.click(within(input.closest('.MuiFormControl-root')!).getByRole('button', { name: 'Increase' }));
    expect(input.value).toBe('33');
    await user.clear(input);
    await user.type(input, '2.5');
    await user.click(screen.getByRole('button', { name: 'Use template' }));
    expect(onApply).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
});

it('reads whole rule and template drafts with the numeric field’s localized digits (17, 18)', () => {
    expect(wholeTicksOf('１２')).toBe(12);
    expect(wholeTicksOf('١٢')).toBe(12);
    expect(wholeTicksOf('١٢٫٥')).toBeNull();
    expect(wholeTicksOf('9007199254740992')).toBeNull();
});
