// @vitest-environment happy-dom
import { itemRef as fixtureItem } from "clock-generator/light";
import { act, renderHook, type RenderHookResult } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfigForm, type BuildMutationSnapshot } from '@/features/configuration';
import { useUndo } from '@/hooks/useUndo';
import { createDefaultConfig, type ConfigFormData } from '@/utils/configForm/formData';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import type { MessageInput } from '@/utils/messages';
import { backupKey, buildKey, LIBRARY_KEY } from '@/utils/buildLibrary';
import { page_builds } from './pageBuilds';

const { ask, notify, dismiss, quiet } = vi.hoisted(() => ({
    ask: vi.fn(), notify: vi.fn<(input: MessageInput) => number>(), dismiss: vi.fn(), quiet: vi.fn(),
}));
const lastMessage = () => notify.mock.lastCall![0];
vi.mock('@/worker/engineClient', () => ({ askEngine: ask }));
vi.mock('@/hooks/useMessages', () => ({ useNotify: () => notify, useDismissMessage: () => dismiss, useAnnounce: () => quiet, useAnnounceMessage: () => quiet }));

function useBuild() {
    const owner = useConfigForm(page_builds);
    return { ...owner, ...useUndo(owner.config, owner.replaceConfig, owner.is_loaded, owner.library.current_id) };
}
type Build = ReturnType<typeof useBuild>;
let rendered: RenderHookResult<Build, unknown>;
const mount = (options?: Parameters<typeof renderHook>[1]) => (rendered = renderHook(useBuild, options)).result.current;
const latest = () => rendered.result.current;
/** A synchronous action in one React update, giving back what it returns */
const run = <T>(action: () => T): T => { let value!: T; act(() => { value = action(); }); return value; };
/** Awaits an async action in React's scope, so the updates it makes when it settles are committed */
const settle = <T>(promise: Promise<T>) => act(() => promise);
const tick = () => act(() => Promise.resolve());
/** The form the worker loads: without the format of its saved text */
const unmarked = (config: unknown) => { const { format: _format, ...form } = config as Record<string, unknown>; void _format; return form; };
beforeEach(() => {
    localStorage.clear(); sessionStorage.clear(); ask.mockReset();
    // the saved build's check gives back the build as it loads it, its machines' former types read
    ask.mockImplementation(async (query: { kind: string; config?: unknown }) => query.kind === 'saved-config' ? { problem: null, form: unmarked(query.config) } : null);
    notify.mockReset().mockImplementation(() => notify.mock.calls.length);
    dismiss.mockClear();
});

function pendingCheck() {
    let done!: (answer: { problem: string | null; form: unknown }) => void;
    let reject!: (error: Error) => void;
    let checked: unknown;
    const answer = new Promise<{ problem: string | null; form: unknown }>((resolve, fail) => { done = resolve; reject = fail; });
    // the check gives back the build it checked, with its problem
    ask.mockImplementationOnce((query: { config: unknown }) => { checked = query.config; return answer; });
    return { resolve: (problem: string | null) => done({ problem, form: checked }), reject };
}

/** A saved build making a gear wheel a second */
const saved: ConfigFormData = { ...createDefaultConfig(), setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 } };
const withCopies = (form: ConfigFormData, copies: number) => ({ ...form, setpoint: { ...form.setpoint, copies } });

function savedBuilds() {
    const initial = mount(), snapshot = initial.captureBuildMutation(), meta = initial.library.current_meta;
    const first = run(() => initial.library.addBuild(saved, 'First'));
    const second = run(() => initial.library.addBuild({ ...createDefaultConfig(), setpoint: { item: fixtureItem("copper-cable"), items_per_second: 2, copies: 1 } }, 'Second'));
    run(() => initial.library.restore({ meta, form: snapshot.form }));
    return { hook: latest(), first: first.id, second: second.id };
}

/** Another tab saves `form` over the open build */
const changedElsewhere = (form: ConfigFormData) => act(() => {
    const key = buildKey(latest().library.current_id), text = JSON.stringify({ format: 2, ...form });
    localStorage.setItem(key, text);
    window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: text }));
});

/** Starts up on the saved build, its check waiting, while another tab saves it with 4 copies, which starts loading */
function startupOvertaken(before: () => void) {
    localStorage.setItem(buildKey('default'), JSON.stringify({ format: 2, ...saved }));
    const initial = pendingCheck(), hook = mount();
    changedElsewhere(withCopies(saved, 4));
    const newer = pendingCheck();
    return { initial, newer, loading: hook.library.loadOtherTabVersion(before) };
}

describe('async build loading ownership', () => {
    it.each(['valid', 'failed'] as const)('never saves the startup placeholder when a cross-tab load overtakes a %s initial answer', async outcome => {
        const before = vi.fn(), { initial, newer, loading } = startupOvertaken(before);
        if (outcome === 'valid') initial.resolve(null);
        if (outcome === 'failed') initial.reject(new Error('Old worker failure'));
        await tick();
        expect(latest().is_loaded).toBe(false);
        expect(localStorage.getItem(buildKey('default'))).toBe(JSON.stringify({ format: 2, ...withCopies(saved, 4) }));
        expect(latest().load_error).toBeNull();
        expect(latest().load_notice).toBeNull();
        newer.resolve(null);
        expect(await settle(loading)).toBe(true);
        expect(before).toHaveBeenCalledOnce();
        expect(latest().is_loaded).toBe(true);
        expect(latest().config.setpoint.copies).toBe(4);
    });

    it.each([true, false])('finishes startup if the newer load fails (initial answer first: %s)', async initial_first => {
        const { initial, newer, loading } = startupOvertaken(vi.fn());
        if (initial_first) { initial.resolve(null); await tick(); }
        newer.resolve('Invalid newer config');
        expect(await settle(loading)).toBe(false);
        if (!initial_first) { initial.resolve(null); await tick(); }
        expect(latest().is_loaded).toBe(true);
        expect(latest().config.setpoint).toEqual(saved.setpoint);
    });

    it('keeps the replayed startup validation current after effect cleanup', async () => {
        localStorage.setItem(buildKey('default'), JSON.stringify({ format: 2, ...saved }));
        // StrictMode starts the check, cleans it up, and starts it again
        const older = pendingCheck(), newer = pendingCheck();
        mount({ reactStrictMode: true });
        older.resolve(null); await tick();
        expect(latest().is_loaded).toBe(false);
        newer.resolve(null); await tick();
        expect(latest().is_loaded).toBe(true);
        expect(latest().config.setpoint).toEqual(saved.setpoint);
    });

    it('opens the latest requested build and discards the older refusal without a backup', async () => {
        const { hook, first, second } = savedBuilds();
        const older = pendingCheck(), open_first = hook.library.openBuild(first);
        const newer = pendingCheck(), open_second = hook.library.openBuild(second);
        newer.resolve(null);
        expect(await settle(open_second)).toBe(true);
        older.resolve('Old validation problem');
        expect(await settle(open_first)).toBe(false);
        expect(latest().library.current_id).toBe(second);
        expect(latest().config.setpoint.item).toEqual(fixtureItem("copper-cable"));
        expect(latest().load_notice).toBeNull();
        expect(localStorage.getItem(backupKey(first))).toBeNull();
    });

    it('cancels deletion without deleting storage, clearing results, or offering Undo after a newer open', async () => {
        const { hook, second } = savedBuilds();
        const original_text = localStorage.getItem(buildKey(hook.library.current_id));
        const before = vi.fn(), check = pendingCheck(), deleting = hook.library.deleteBuild(before);
        expect(await settle(hook.library.openBuild(second))).toBe(true);
        const index = localStorage.getItem(LIBRARY_KEY);
        check.resolve(null);
        expect(await settle(deleting)).toBeNull();
        expect(before).not.toHaveBeenCalled();
        expect(localStorage.getItem(buildKey(hook.library.current_id))).toBe(original_text);
        expect(localStorage.getItem(LIBRARY_KEY)).toBe(index);
        expect(latest().library.current_id).toBe(second);
    });

    it('rejects deletion after a same-build edit and commits a current deletion once', async () => {
        const { hook } = savedBuilds();
        const before = vi.fn(), check = pendingCheck(), deleting = hook.library.deleteBuild(before);
        run(() => hook.replaceConfig(form => withCopies(form, 3)));
        check.resolve(null);
        expect(await settle(deleting)).toBeNull();
        expect(before).not.toHaveBeenCalled();
        const result = await settle(hook.library.deleteBuild(before));
        expect(result?.deleted.id).toBe(hook.library.current_id);
        expect(before).toHaveBeenCalledOnce();
        expect(localStorage.getItem(buildKey(hook.library.current_id))).toBeNull();
    });

    // a change made synchronously while the check runs, before React commits, owns the build from then on
    it.each<{ pending: 'open' | 'cross-tab load'; newer: string; change: (hook: Build) => void; then_loads?: number }>([
        { pending: 'open', newer: 'new build', change: hook => hook.library.addSavedBuild(createDefaultConfig(), null) },
        { pending: 'open', newer: 'edit', change: hook => hook.replaceConfig(form => withCopies(form, 5)) },
        { pending: 'open', newer: 'restore', change: hook => hook.library.restore({ meta: hook.library.current_meta, form: hook.config }) },
        // which a later load then loads
        { pending: 'cross-tab load', newer: 'cross-tab save', change: hook => changedElsewhere(withCopies(hook.config, 7)), then_loads: 7 },
        { pending: 'cross-tab load', newer: 'cross-tab save after its notice closed', change: hook => { hook.library.closeConflict(); changedElsewhere(withCopies(hook.config, 7)); }, then_loads: 7 },
    ])('drops the $pending whose check finishes after a newer $newer', async ({ pending, change, then_loads }) => {
        const { hook, first } = savedBuilds();
        if (pending === 'cross-tab load') changedElsewhere(withCopies(hook.config, 4));
        const check = pendingCheck(), before = vi.fn();
        const answer = pending === 'open' ? hook.library.openBuild(first) : hook.library.loadOtherTabVersion(before);
        let expected!: BuildMutationSnapshot;
        await act(async () => {
            change(hook);
            expected = hook.captureBuildMutation();
            check.resolve(null);
            expect(await answer).toBe(false);
        });
        expect(before).not.toHaveBeenCalled();
        expect(hook.captureBuildMutation()).toEqual(expected);
        if (then_loads !== undefined) {
            expect(await settle(hook.library.loadOtherTabVersion(before))).toBe(true);
            expect(hook.captureBuildMutation().form.setpoint.copies).toBe(then_loads);
            expect(before).toHaveBeenCalledOnce();
        }
    });

    it('ignores requests that finish after unmount', async () => {
        const { hook, first } = savedBuilds();
        const check = pendingCheck(), opening = hook.library.openBuild(first), expected = hook.captureBuildMutation();
        rendered.unmount();
        check.resolve(null);
        expect(await settle(opening)).toBe(false);
        expect(hook.captureBuildMutation()).toEqual(expected);
    });
});

describe('authoritative build mutation with whole-build Undo', () => {
    it.each([false, true])('Undo on an identical shared build belongs to the latest action (edited: %s)', edited => {
        const hook = mount(), revert = vi.fn();
        const shared = run(() => {
            hook.offerUndo('Opened shared build.', { revert });
            return hook.library.addBuild(structuredClone(hook.config), 'Shared');
        });
        const opened = latest().config;
        run(() => latest().replaceConfig(edited ? withCopies(opened, 8) : structuredClone(opened)));
        const message = lastMessage();
        run(() => message.action!.onClick());
        if (!edited) {
            expect(revert).toHaveBeenCalledWith(hook.config);
            return;
        }
        expect(revert).not.toHaveBeenCalled();
        expect(latest().library.current_id).toBe(shared.id);
        expect(latest().config).toBe(opened);
    });

    it('dismisses an offer withdrawn in the same React update', () => {
        const hook = mount();
        run(() => {
            hook.offerUndo('Build reset.');
            hook.withdrawUndo();
        });
        expect(dismiss).toHaveBeenCalledWith(1);
    });

    it('withdraws a notice without Undo on the next edit before loading finishes', () => {
        const view = renderHook((form: ConfigFormData) => useUndo(form, vi.fn(), false), { initialProps: saved });
        run(() => view.result.current.offerUndo('Build reset.'));
        view.rerender(withCopies(saved, 2));
        expect(dismiss).not.toHaveBeenCalled();
        view.rerender(withCopies(saved, 3));
        expect(dismiss).toHaveBeenCalledWith(1);
    });

    it('rejects changed-then-restored ownership and keeps beforeCommit once outside React updates with exact synchronous Undo snapshot', () => {
        const hook = mount(), captured = hook.captureBuildMutation();
        const metadata_edit = { ...captured.form, machines: captured.form.machines.map(row => ({ ...row, _uuid: 'new-ui-identity' })) };
        let expected!: BuildMutationSnapshot;
        const commit = vi.fn(() => hook.offerUndo('Converted complete unit.', { snapshot: expected.form, defer_announcement: true }));
        act(() => {
            hook.replaceConfig(metadata_edit);
            expect(formDataToConfig(metadata_edit)).toEqual(formDataToConfig(captured.form));
            hook.replaceConfig(captured.form);
            const before = vi.fn();
            expect(hook.commitBuildReplacement(captured, createDefaultConfig(), before)).toBe(false);
            expect(before).not.toHaveBeenCalled();

            // No render/effect between this edit, capture and commit: useUndo's default effect-ref is still older.
            hook.replaceConfig(metadata_edit);
            const current = hook.captureBuildMutation(), next = { ...current.form, setpoint: { ...current.form.setpoint, copies: 8 } };
            const transform = vi.fn((form: typeof current.form) => ({ ...form, overrides: { kick_start_items: 0 } }));
            hook.replaceConfig(transform);
            expect(transform).toHaveBeenCalledOnce();
            expected = hook.captureBuildMutation();
            expect(hook.commitBuildReplacement(expected, next, commit)).toBe(true);
            expect(commit).toHaveBeenCalledOnce();
            expect(hook.captureBuildMutation().form).toBe(next);
        });
        expect(commit).toHaveBeenCalledOnce();
        const message = lastMessage();
        act(() => message.action!.onClick());
        expect(hook.captureBuildMutation().form).toBe(expected.form);
        expect(hook.captureBuildMutation().form.machines[0]._uuid).toBe('new-ui-identity');
        expect(hook.captureBuildMutation().form.overrides).toEqual({ kick_start_items: 0 });
    });

    it('does not accept delayed initial saved data after a build switch away and back', async () => {
        localStorage.setItem(buildKey('default'), JSON.stringify({ format: 2, ...saved }));
        const check = pendingCheck(), hook = mount(), initial = hook.captureBuildMutation();
        const meta = hook.library.current_meta;
        act(() => { hook.library.addSavedBuild(createDefaultConfig(), null); hook.library.restore({ meta, form: initial.form }); });
        const returned = hook.captureBuildMutation();
        expect(returned.build_id).toBe(initial.build_id);
        expect(returned.form).toBe(initial.form);
        expect(returned.revision).toBeGreaterThan(initial.revision);
        check.resolve(null); await tick();
        expect(hook.captureBuildMutation().form).toBe(initial.form);
        expect(latest().is_loaded).toBe(true);
        expect(hook.commitBuildReplacement(initial, saved, vi.fn())).toBe(false);
    });
});

it('releases only expired Undo clocks, keeping accepted Undo through its delayed close', () => {
    const hook = mount();
    const expired = vi.fn(), accepted = vi.fn(), dismissed = vi.fn();
    run(() => hook.offerUndo('First import.', { onExpire: expired }));
    const first = lastMessage();
    run(() => hook.offerUndo('Second import.', { onExpire: accepted }));
    const second = lastMessage();
    expect(expired).toHaveBeenCalledOnce();
    run(() => first.onClose!());
    expect(accepted).not.toHaveBeenCalled();
    run(() => second.action!.onClick());
    expect(dismiss).toHaveBeenCalledWith(2);
    run(() => second.onClose!());
    expect(accepted).not.toHaveBeenCalled();
    expect(expired).toHaveBeenCalledOnce();

    run(() => hook.offerUndo('Third import.', { onExpire: dismissed }));
    const third = lastMessage();
    run(() => third.onClose!());
    run(() => hook.withdrawUndo());
    expect(dismissed).toHaveBeenCalledOnce();
});
