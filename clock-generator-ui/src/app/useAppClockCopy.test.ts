// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { selectionClock } from '@/test/simulationWorkerHarness';
import { useAppClockCopy } from './useAppClockCopy';

vi.mock('@/hooks/useMessages', () => ({ useAnnounce: vi.fn, useNotify: vi.fn, useDismissMessage: vi.fn }));
afterEach(() => vi.unstubAllGlobals());

it.each(['occurrence', 'output_binding'])('does not pin a replacement with the same bytes after a change to %s', async field => {
    const select = vi.fn();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const write = vi.fn(() => pending);
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    const row = { ...selectionClock('same', 1), blueprintString: 'plain', occurrence: 'first', output_binding: 'wiring' };
    const hook = renderHook(clock => useAppClockCopy({
        build_id: 'build', alternatives: [clock], selected_alternative_index: 0, recommended_index: 0,
        is_running: true, blueprint_string: 'plain', generated_for: null, results_are_stale: false,
        stale_for: null, validation: { status: 'none' }, check_status: 'none', selectAlternative: select,
    }), { initialProps: row });
    act(() => hook.result.current.copy.request());
    expect(write).toHaveBeenCalledWith('plain');
    hook.rerender({ ...row, [field]: 'replacement' });
    await act(async () => { finish(); await pending; });
    expect(select).not.toHaveBeenCalled();
    expect(hook.result.current.copy.copied).toBe(false);
    hook.unmount();
});
