import { expect, vi } from 'vitest';

/** Spies on `abort` listeners on a signal and checks that every added listener was removed. */
export function trackAbort(controller = new AbortController()) {
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const expectCleaned = () => {
        const added = add.mock.calls.filter(([type]) => type === 'abort');
        const removed = remove.mock.calls.filter(([type]) => type === 'abort');
        expect(added.length).toBeGreaterThan(0);
        expect(removed).toHaveLength(added.length);
        for (const [, listener] of added) expect(removed.some(([, item]) => item === listener)).toBe(true);
    };
    return { controller, signal: controller.signal, expectCleaned };
}
