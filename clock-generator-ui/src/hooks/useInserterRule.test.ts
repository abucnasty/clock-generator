// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { EnableControlOverride } from '../utils/configForm/formData';
import { useInserterRule } from './useInserterRule';

afterEach(cleanup);

const clocked: EnableControlOverride = { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }] };

it('keeps the focused form mounted when a refresh only reorders fields', () => {
    const { result, rerender } = renderHook(useInserterRule, { initialProps: clocked });
    rerender({ ranges: [{ end: 10, start: 0 }], mode: 'CLOCKED' });
    expect(result.current.revision).toBe(0);
});

it('tracks raw window text again after List saves a changed rule', () => {
    const { result, rerender } = renderHook(useInserterRule, { initialProps: undefined as EnableControlOverride | undefined });
    rerender({ mode: 'AUTO' });
    expect(result.current.revision).toBe(0);
    const draft = { override: clocked, changed: true, problems: [] };
    act(() => result.current.setRule(draft));
    act(() => {
        result.current.reset(clocked);
        rerender(clocked);
    });
    // The remounted form publishes its opening value, then the user types 00 for 0.
    act(() => result.current.setRule({ ...draft, changed: false }));
    expect(result.current.dirty).toBe(false);
    act(() => result.current.setRule(draft));
    expect(result.current.dirty).toBe(true);
});
