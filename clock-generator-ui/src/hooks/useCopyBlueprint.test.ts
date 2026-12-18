// @vitest-environment happy-dom
import { act, renderHook, type RenderHookResult } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generatedForOf } from '../utils/resultsStaleness';
import { formDataToConfig } from '../utils/configForm/configMapping';
import { createDefaultConfig } from '../utils/configForm/formData';
import { useCopyBlueprint } from './useCopyBlueprint';

let options: Parameters<typeof useCopyBlueprint>[0];
let write: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
let hook: RenderHookResult<ReturnType<typeof useCopyBlueprint>, unknown>;
const update = (next: Partial<typeof options>) => { options = { ...options, ...next }; hook.rerender(); };
const request = () => act(() => hook.result.current.request());
const confirm = () => act(() => hook.result.current.confirm());
const cancel = () => act(() => hook.result.current.cancel());
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
function deferred() {
    let resolve!: () => void, reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
const old_build = generatedForOf(formDataToConfig(createDefaultConfig()), 123);
beforeEach(() => {
    vi.useFakeTimers();
    write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    options = { blueprint_string: 'attempted-blueprint', rate_warning: null, stale_for: null, running: false,
        copy_identity: {}, onCopied: vi.fn(), onPinned: vi.fn(), onCopyFailed: vi.fn(), onCopyAttempt: vi.fn() };
    hook = renderHook(() => useCopyBlueprint(options));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('shared blueprint copy lifecycle', () => {
    it.each(['throw', 'missing'] as const)('recovers from clipboard %s without claiming success or pinning', async kind => {
        if (kind === 'throw') write.mockImplementationOnce(() => { throw new Error('denied'); });
        if (kind === 'missing') vi.stubGlobal('navigator', {});
        update({ running: true, rate_warning: 'Below target' });
        request(); await flush();
        expect(options.onCopyFailed).toHaveBeenCalledWith({ blueprint_string: 'attempted-blueprint', rate_warning: 'Below target', stale_for: null, running: true });
        expect(hook.result.current.copied).toBe(false);
        expect(options.onCopied).not.toHaveBeenCalled(); expect(options.onPinned).not.toHaveBeenCalled();
        expect(options.onCopyAttempt).toHaveBeenCalledOnce();
    });
    it('keeps the exact failed snapshot after the selection, build or run changes', async () => {
        const pending = deferred(); write.mockReturnValueOnce(pending.promise);
        update({ rate_warning: 'Attempt warning', running: true });
        request();
        update({ blueprint_string: 'new-output', rate_warning: null, running: false, copy_identity: {} });
        pending.reject(new Error('denied')); await flush();
        expect(options.onCopyFailed).toHaveBeenCalledWith({ blueprint_string: 'attempted-blueprint', rate_warning: 'Attempt warning', stale_for: null, running: true });
        expect(write).toHaveBeenCalledWith('attempted-blueprint'); expect(hook.result.current.copied).toBe(false);
    });
    it('never reveals or writes stale output on Cancel and invokes attempt only once on Confirm', async () => {
        update({ stale_for: old_build });
        request(); expect(hook.result.current.confirming_stale).toBe(true); expect(write).not.toHaveBeenCalled();
        cancel(); expect(hook.result.current.confirming_stale).toBe(false); expect(options.onCopyFailed).not.toHaveBeenCalled();
        request(); confirm(); await flush();
        expect(write).toHaveBeenCalledExactlyOnceWith('attempted-blueprint'); expect(options.onCopyAttempt).toHaveBeenCalledTimes(2);
        expect(options.onCopied).toHaveBeenCalledOnce();
    });
    it('invalidates stale confirmation when its requested identity changes', async () => {
        update({ stale_for: old_build }); request(); const oldConfirm = hook.result.current.confirm;
        update({ copy_identity: {}, blueprint_string: 'replacement' });
        expect(hook.result.current.confirming_stale).toBe(false); act(oldConfirm); confirm(); await flush();
        expect(write).not.toHaveBeenCalled(); expect(options.onCopyFailed).not.toHaveBeenCalled();
    });
    it('cannot confirm a canceled question or write twice through a retained confirm callback', async () => {
        update({ stale_for: old_build }); request(); const retained = hook.result.current.confirm;
        cancel(); act(retained); await flush(); expect(write).not.toHaveBeenCalled();
        request(); const nextConfirm = hook.result.current.confirm; act(() => { nextConfirm(); nextConfirm(); }); await flush();
        expect(write).toHaveBeenCalledOnce(); expect(options.onCopied).toHaveBeenCalledOnce();
    });
    it('reports the stale snapshot only after confirmation', async () => {
        update({ stale_for: old_build }); write.mockRejectedValue(new Error('denied'));
        request(); expect(options.onCopyFailed).not.toHaveBeenCalled(); confirm(); await flush();
        expect(options.onCopyFailed).toHaveBeenCalledWith(expect.objectContaining({ stale_for: old_build, blueprint_string: 'attempted-blueprint' }));
    });
    it('pins only after resolution and reports the below-target warning once through latest callbacks', async () => {
        const pending = deferred(); write.mockReturnValueOnce(pending.promise);
        update({ running: true, rate_warning: 'Below target' }); request();
        expect(options.onPinned).not.toHaveBeenCalled();
        const previousPin = options.onPinned, previousCopy = options.onCopied;
        update({ onPinned: vi.fn(), onCopied: vi.fn() }); pending.resolve(); await flush();
        expect(previousPin).not.toHaveBeenCalled(); expect(previousCopy).not.toHaveBeenCalled();
        expect(options.onPinned).toHaveBeenCalledOnce(); expect(options.onCopied).toHaveBeenCalledExactlyOnceWith('Below target', true);
        expect(hook.result.current.copied).toBe(true);
    });
    it('ignores late success after output identity replacement', async () => {
        const pending = deferred(); write.mockReturnValueOnce(pending.promise); update({ running: true });
        request(); update({ copy_identity: {} }); pending.resolve(); await flush();
        expect(options.onPinned).not.toHaveBeenCalled(); expect(options.onCopied).not.toHaveBeenCalled(); expect(hook.result.current.copied).toBe(false);
    });
    it('ignores an older rejection after a newer attempt succeeds', async () => {
        const first = deferred(), second = deferred(); write.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        request(); request(); second.resolve(); await flush();
        first.reject(new Error('old rejection'));
        await flush(); expect(options.onCopied).toHaveBeenCalledOnce(); expect(options.onCopyFailed).not.toHaveBeenCalled(); expect(hook.result.current.copied).toBe(true);
    });
    it('retires a pending rejection on unmount', async () => {
        const pending = deferred(); write.mockReturnValueOnce(pending.promise); request(); hook.unmount();
        pending.reject(new Error('denied'));
        await flush(); expect(options.onCopied).not.toHaveBeenCalled(); expect(options.onCopyFailed).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
    });
    it('clears Copied and its timer for a new attempt, and cleans the final timer on unmount', async () => {
        request(); await flush(); expect(hook.result.current.copied).toBe(true); advance(1500);
        const pending = deferred(); write.mockReturnValueOnce(pending.promise); request();
        expect(hook.result.current.copied).toBe(false); expect(vi.getTimerCount()).toBe(0); pending.resolve(); await flush();
        advance(1999); expect(hook.result.current.copied).toBe(true); advance(1); expect(hook.result.current.copied).toBe(false);
        request(); await flush(); hook.unmount(); expect(vi.getTimerCount()).toBe(0);
    });
    it('ignores empty requests without retiring feedback', () => {
        update({ blueprint_string: null }); request(); expect(options.onCopyAttempt).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
    });
});
