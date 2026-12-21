// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { EnableControlMode, itemRef, TargetType, ValueReferenceType } from 'clock-generator/light';
import { useState, type ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { show } from '@/test/fixtures';
import { SELECT_NAMES, windowFieldName } from '@/utils/a11yLabels';
import { wholeTicksOf } from '@/utils/enableControlDraft';
import { REPEAT_LABEL } from '@/utils/ruleProblems';
import { EnableControlFormContent } from './EnableControlModal';
import { QuickTemplateSelect } from '@/components/QuickTemplateSelect';
import { ValueReferenceSelector } from '@/components/ValueReferenceSelector';
import { createDefaultRuleSet } from '@/components/ruleSetUtils';

it('steps each rule tick and keeps whole-tick validation on a fractional draft (17)', async () => {
    const { user } = show(<EnableControlFormContent entity_type="inserter" entity_id={1}
        current_override={{ mode: EnableControlMode.CLOCKED, ranges: [{ start: 1, end: 6 }], window_cycle_ticks: 12 }}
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
        source_type={TargetType.MACHINE} sink_type={TargetType.CHEST} available_items={[]} onChange={onChange} />);
    const input = screen.getByLabelText(SELECT_NAMES.constantValue);
    await user.click(within(input.closest('.MuiFormControl-root')!).getByRole('button', { name: 'Increase' }));
    expect(onChange).toHaveBeenLastCalledWith({ type: ValueReferenceType.CONSTANT, value: -1.5 });
});

it('keeps a cleared rule constant empty while editing and uses zero when left blank (18)', async () => {
    const onChange = vi.fn();
    function RuleConstant() {
        const [value, setValue] = useState<ComponentProps<typeof ValueReferenceSelector>['value']>({ type: ValueReferenceType.CONSTANT, value: 2.5 });
        return <ValueReferenceSelector value={value} source_type={TargetType.MACHINE} sink_type={TargetType.CHEST} available_items={[]}
            onChange={next => { onChange(next); setValue(next); }} />;
    }
    const { user } = show(<RuleConstant />);
    const input = screen.getByLabelText<HTMLInputElement>(SELECT_NAMES.constantValue);
    await user.clear(input);
    expect(input.value).toBe('');
    expect(onChange).not.toHaveBeenCalled();
    await user.paste('-3.25');
    expect(onChange).toHaveBeenLastCalledWith({ type: ValueReferenceType.CONSTANT, value: -3.25 });
    await user.clear(input);
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith({ type: ValueReferenceType.CONSTANT, value: 0 });
    expect(input.value).toBe('0');
});

it('steps the template amount and lets Apply report a fractional draft (18)', async () => {
    const onApply = vi.fn();
    const { user } = show(<QuickTemplateSelect source_type={TargetType.MACHINE} sink_type={TargetType.CHEST} moved_items={[itemRef('iron-plate')]}
        available_items={[itemRef('iron-plate')]} id_prefix="rule" rule_set={createDefaultRuleSet()} latch_enabled={false} onApply={onApply} />);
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
