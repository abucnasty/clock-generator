// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { selectionClock } from '@/test/simulationWorkerHarness';
import type { GeneratedFor } from '@/utils/resultsStaleness';
import { useClockCopy } from './useClockCopy';

vi.mock('@/hooks/useMessages', () => ({ useAnnounce: vi.fn, useNotify: vi.fn, useDismissMessage: vi.fn }));
afterEach(() => vi.unstubAllGlobals());

it.each(['occurrence', 'output_binding'])('does not pin a replacement with the same bytes after a change to %s', async field => {
    const select = vi.fn();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const write = vi.fn(() => pending);
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    const row = { ...selectionClock('same', 1), blueprintString: 'plain', occurrence: 'first', output_binding: 'wiring' };
    const hook = renderHook(clock => useClockCopy({
        build_id: 'build', alternatives: [clock], selected_alternative_index: 0, recommended_index: 0,
        is_running: true, blueprint_string: 'plain', generated_for: null, stale_for: null,
        validation: { status: 'none' }, check_status: 'none', selectAlternative: select,
    }), { initialProps: row });
    act(() => hook.result.current.copy.request());
    expect(write).toHaveBeenCalledWith('plain');
    hook.rerender({ ...row, [field]: 'replacement' });
    await act(async () => { finish(); await pending; });
    expect(select).not.toHaveBeenCalled();
    expect(hook.result.current.copy.copied).toBe(false);
    hook.unmount();
});

it('gives the rule editor the window cycle that the blueprint of a rounded clock counts', () => {
    const row = { ...selectionClock('rounded', 1), cycleTicks: 76.7693, simulationDurationTicks: 76.7693, roundedWindowCycleTicks: 76 };
    const { result, unmount } = renderHook(() => useClockCopy({
        build_id: 'build', alternatives: [row], selected_alternative_index: 0, recommended_index: 0,
        is_running: false, blueprint_string: 'plain', generated_for: {} as GeneratedFor, stale_for: null,
        validation: { status: 'none' }, check_status: 'none', selectAlternative: vi.fn(),
    }));
    expect(result.current.rule_timing).toMatchObject({ from: 'results', window_cycle_ticks: 76 });
    unmount();
});

it('keeps copying the selected clock during generation when the displayed model has no recommendation yet', () => {
    const row = { ...selectionClock('prism-first', 12), blueprintString: 'prism-bp', occurrence: 'occ-1', output_binding: 'bind-1' };
    const { result, unmount } = renderHook(() => useClockCopy({
        build_id: 'build', alternatives: [row], selected_alternative_index: 0, recommended_index: null,
        is_running: true, blueprint_string: 'prism-bp', generated_for: null, stale_for: null,
        validation: { status: 'none' }, check_status: 'none', selectAlternative: vi.fn(),
    }));
    expect(result.current.workflow_blueprint).toBe('prism-bp');
    expect(result.current.workflow_label).toBe('Copy blueprint');
    unmount();
});

it('keeps workflow Copy aligned with an explicitly chosen non-recommended clock while running', async () => {
    const select = vi.fn();
    const write = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    const best = { ...selectionClock('best', 1), blueprintString: 'best-bp', occurrence: 'occ-best', output_binding: 'bind-best' };
    const chosen = { ...selectionClock('chosen', 5), blueprintString: 'chosen-bp', occurrence: 'occ-chosen', output_binding: 'bind-chosen' };
    const { result, unmount } = renderHook(() => useClockCopy({
        build_id: 'build', alternatives: [best, chosen], selected_alternative_index: 1, recommended_index: 0,
        is_running: true, blueprint_string: 'chosen-bp', generated_for: null, stale_for: null,
        validation: { status: 'none' }, check_status: 'none', selectAlternative: select,
    }));
    expect(result.current.workflow_blueprint).toBe('chosen-bp');
    expect(result.current.workflow_label).toBe('Copy blueprint');
    await act(async () => { result.current.workflow_copy.request(); await Promise.resolve(); });
    expect(write).toHaveBeenCalledWith('chosen-bp');
    expect(select).not.toHaveBeenCalled();
    unmount();
});
