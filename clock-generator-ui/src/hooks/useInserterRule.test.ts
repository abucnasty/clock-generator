// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { createDefaultStatusCondition } from '../components/ruleSetUtils';
import { enableControlDraftOf } from '../utils/enableControlDraft';
import type { EnableControlOverride } from '../utils/configForm/formData';
import { useInserterRule } from './useInserterRule';

afterEach(cleanup);

const openRule = (saved?: EnableControlOverride) => renderHook(useInserterRule, { initialProps: saved });
const clocked: EnableControlOverride = { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }] };

it('keeps the focused form mounted when a refresh only reorders fields', () => {
    const { result, rerender } = openRule(clocked);
    rerender({ ranges: [{ end: 10, start: 0 }], mode: 'CLOCKED' });
    expect(result.current.revision).toBe(0);
});

it('retires a pending condition only when its nested values match, regardless of key order', () => {
    const { result, rerender } = openRule(clocked);
    const { left, operator, right } = createDefaultStatusCondition();
    const override: EnableControlOverride = { mode: 'CONDITIONAL', rule_set: { operator: 'AND', rules: [{ left, operator, right }] } };
    act(() => result.current.setRule({ override, draft: enableControlDraftOf(override), changed: true, problems: [] }));
    rerender({ mode: 'CONDITIONAL', rule_set: { operator: 'AND', rules: [{ right: { type: 'CONSTANT', value: 0 }, operator, left }] } });
    expect(result.current.dirty).toBe(true);
    rerender({ mode: 'CONDITIONAL', rule_set: { operator: 'AND', rules: [{ right, operator, left }] } });
    expect(result.current.dirty).toBe(false);
    rerender(clocked);
    expect(result.current.rule.override).toEqual(clocked);
});

it('tracks raw window text again after List saves a changed rule', () => {
    const { result, rerender } = openRule();
    rerender({ mode: 'AUTO' });
    expect(result.current.revision).toBe(0);
    const draft = { override: clocked, draft: enableControlDraftOf(clocked), changed: true, problems: [] };
    act(() => result.current.setRule(draft));
    expect(result.current.dirty).toBe(true);
    act(() => {
        result.current.reset(clocked);
        rerender(clocked);
    });
    expect(result.current.revision).toBe(1);
    expect(result.current.dirty).toBe(false);
    act(() => result.current.setRule({ ...draft, draft: { ...draft.draft, ranges: [{ start: '00', end: '10' }] } }));
    expect(result.current.dirty).toBe(true);
});

it('refreshes the displayed window even when both inverted ranges would be refused on Save', () => {
    const inverted = (start: number): EnableControlOverride => ({ mode: 'CLOCKED', ranges: [{ start, end: 1 }] });
    const { result, rerender } = openRule(inverted(3));
    rerender(inverted(2));
    expect(result.current.rule.override).toEqual(inverted(2));
});
