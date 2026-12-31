// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useClockCopy } from './useClockCopy';

vi.mock('@/hooks/useMessages', () => ({ useAnnounce: () => vi.fn(), useNotify: () => vi.fn(), useDismissMessage: () => vi.fn() }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup() {
    let finish!: () => void;
    const write = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    const clock = { id: 'x', label: 'X', blueprintString: 'bytes', ranking: { rate_off_target: 0 },
        assessment: { items_per_second: 1 }, install: { book: false }, clockWindows: {}, occurrence: 'first' };
    const select = vi.fn();
    const args = { build_id: 'b', alternatives: [clock, { ...clock, occurrence: 'second' }],
        selected_alternative_index: 0, recommended_index: 0, is_running: true, blueprint_string: 'bytes',
        generated_for: { key: 'input' }, stale_for: null,
        validation: { status: 'idle' }, check_status: 'idle', selectAlternative: select };
    const hook = renderHook(() => useClockCopy(args as unknown as Parameters<typeof useClockCopy>[0]));
    return { ...hook, args, write, select, finish: () => act(async () => { finish(); await Promise.resolve(); }) };
}

it.each([0, 1])('does not pin a replacement with identical bytes for pending best %i', async index => {
    const h = setup();
    Object.assign(h.args, { selected_alternative_index: index === 1 ? -1 : 0, recommended_index: index });
    h.rerender();
    act(() => h.result.current.workflow_copy.request());
    expect(h.write).toHaveBeenCalledWith('bytes');
    h.args.alternatives = h.args.alternatives.map((row, i) => i === index ? { ...row, occurrence: 'replacement' } : row);
    h.rerender();
    await h.finish();
    expect(h.select).not.toHaveBeenCalled();
    expect(h.result.current.workflow_copy.copied).toBe(false);
});

it('rejects bytes from another variant and confirmation after an input change', () => {
    const h = setup();
    h.args.blueprint_string = 'other';
    h.rerender();
    act(() => h.result.current.copy.request());
    expect(h.write).not.toHaveBeenCalled();
    Object.assign(h.args, { blueprint_string: 'bytes', stale_for: h.args.generated_for, input_key: 'edit' });
    h.rerender();
    act(() => h.result.current.copy.request());
    expect(h.result.current.copy.confirming_stale).toBe(true);
    Object.assign(h.args, { input_key: 'next' });
    h.rerender();
    act(() => h.result.current.copy.confirm());
    expect(h.write).not.toHaveBeenCalled();
});

it('pins the same selection after completion with immutable view replacements', async () => {
    const h = setup();
    act(() => h.result.current.copy.request());
    h.args.is_running = false;
    h.args.alternatives = structuredClone(h.args.alternatives);
    h.rerender();
    await h.finish();
    expect(h.select).toHaveBeenCalledWith(0);
    expect(h.result.current.copy.copied).toBe(true);
});

it.each([0, 1])('invalidates a pending owner when its input changes at index %i', async index => {
    const h = setup();
    Object.assign(h.args, { input_key: 'one', selected_alternative_index: index === 1 ? -1 : 0, recommended_index: index });
    h.rerender();
    act(() => h.result.current.workflow_copy.request());
    Object.assign(h.args, { input_key: 'two' });
    h.rerender();
    await h.finish();
    expect(h.select).not.toHaveBeenCalled();
    expect(h.result.current.workflow_copy.copied).toBe(false);
});

it.each([0, 1])('does not settle a pending copy for a retired planner at index %i', async index => {
    const h = setup();
    Object.assign(h.args, { selected_alternative_index: index === 1 ? -1 : 0, recommended_index: index });
    h.rerender();
    act(() => h.result.current.workflow_copy.request());
    h.args.alternatives = h.args.alternatives.map(row => ({ ...row, planner: 'experimental' }));
    h.rerender();
    await h.finish();
    expect(h.select).not.toHaveBeenCalled();
    expect(h.result.current.workflow_copy.copied).toBe(false);
    act(() => h.result.current.workflow_copy.request());
    expect(h.write).toHaveBeenCalledTimes(1);
});

it('uses the best file when no clock is selected and checks its own variant independently', async () => {
    const h = setup();
    const [selected, best] = h.args.alternatives;
    h.args.alternatives = [selected, { ...best, blueprintString: 'book bytes', install: { book: true } }];
    Object.assign(h.args, { selected_alternative_index: -1, recommended_index: 1, variant: 'plain' });
    h.rerender();
    act(() => h.result.current.workflow_copy.request());
    expect(h.write).toHaveBeenCalledWith('book bytes');
    await h.finish();
    expect(h.select).toHaveBeenCalledWith(1);
    Object.assign(h.args, { best_variant: 'plain' });
    h.rerender();
    act(() => h.result.current.workflow_copy.request());
    expect(h.write).toHaveBeenCalledTimes(1);
    Object.assign(h.args, { selected_alternative_index: 0 });
    h.rerender();
    act(() => h.result.current.copy.request());
    expect(h.write).toHaveBeenLastCalledWith('bytes');
    await h.finish();
});

it('retires a pending best copy when its requested variant changes', async () => {
    const h = setup();
    Object.assign(h.args, { selected_alternative_index: -1, recommended_index: 1, best_variant: 'plain' });
    h.rerender();
    act(() => h.result.current.workflow_copy.request());
    Object.assign(h.args, { best_variant: 'book' });
    h.rerender();
    await h.finish();
    expect(h.select).not.toHaveBeenCalled();
});

it('accepts the offered book only as a book', async () => {
    const h = setup();
    h.args.alternatives = h.args.alternatives.map(row => ({ ...row, install: { book: true } }));
    Object.assign(h.args, { variant: 'modulo' });
    h.rerender();
    act(() => h.result.current.copy.request());
    expect(h.write).not.toHaveBeenCalled();
    Object.assign(h.args, { variant: 'book' });
    h.rerender();
    act(() => h.result.current.copy.request());
    await h.finish();
    expect(h.select).toHaveBeenCalledWith(0);
});
