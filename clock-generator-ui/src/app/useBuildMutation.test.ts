// @vitest-environment happy-dom
import * as engine from 'clock-generator/browser';
import type { LayoutBuild, LayoutBuildOutcome } from 'clock-generator/browser';
import { itemRef as fixtureItem } from 'clock-generator/light';
import { act, renderHook, type RenderHookResult } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfigForm, type BuildMutationSnapshot } from '@/features/configuration';
import { useUndo } from '@/hooks/useUndo';
import { cableLayout, layoutBuildOfEntities, seedLayoutBuild } from '@/test/layoutBuild';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import type { MessageInput } from '@/utils/messages';
import { backupKey, buildKey, LIBRARY_KEY } from '@/utils/buildLibrary';
import { page_builds } from './pageBuilds';

const { ask, notify, dismiss, quiet } = vi.hoisted(() => ({
    ask: vi.fn(), notify: vi.fn<(input: MessageInput) => number>(), dismiss: vi.fn(), quiet: vi.fn(),
}));
const lastMessage = () => notify.mock.lastCall![0];
vi.mock('@/worker/engineClient', () => ({ askEngine: ask }));
vi.mock('@/hooks/useMessages', () => ({ useNotify: () => notify, useDismissMessage: () => dismiss, useAnnounce: () => quiet, useAnnounceMessage: () => quiet }));

const { build: cableBuild, factorio_data, inputs: cable_inputs } = cableLayout(engine);
const gear_build = layoutBuildOfEntities(
    engine,
    factorio_data,
    cable_inputs.research,
    [
        { entity_number: 1, name: 'infinity-chest', position: { x: 0.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } },
        { entity_number: 2, name: 'bulk-inserter', position: { x: 1.5, y: 0.5 }, direction: 12 },
        { entity_number: 3, name: 'assembling-machine-3', position: { x: 3.5, y: 0.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 4, name: 'bulk-inserter', position: { x: 5.5, y: 0.5 }, direction: 12 },
        { entity_number: 5, name: 'infinity-chest', position: { x: 6.5, y: 0.5 }, infinity_settings: { filters: [], remove_unfiltered_items: true } },
    ],
    { item: fixtureItem('iron-gear-wheel'), items_per_second: 1, copies: 1 },
);
const readOf = (build: LayoutBuild): LayoutBuildOutcome => structuredClone(engine.readLayoutBuild(build, factorio_data));
const formOf = (build: LayoutBuild): ConfigFormData => {
    const read = readOf(build);
    if (read.kind !== 'read') throw new Error(`expected read, got ${read.kind}`);
    return layoutForm(build, read);
};
const withBuildCopies = (build: LayoutBuild, copies: number): LayoutBuild => ({ ...build, setpoint: { ...build.setpoint, copies } });
const withFormCopies = (form: ConfigFormData, copies: number): ConfigFormData => {
    if (!form._layout) return { ...form, setpoint: { ...form.setpoint, copies } };
    return formOf(withBuildCopies(form._layout.build, copies));
};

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

beforeEach(() => {
    localStorage.clear(); sessionStorage.clear(); ask.mockReset();
    ask.mockImplementation(async (query: { kind: string; build?: LayoutBuild }) =>
        query.kind === 'layout-read' && query.build ? readOf(query.build) : null);
    notify.mockReset().mockImplementation(() => notify.mock.calls.length);
    dismiss.mockClear();
});

function pendingRead() {
    let done!: (answer: LayoutBuildOutcome) => void;
    let reject!: (error: Error) => void;
    let checked!: LayoutBuild;
    const answer = new Promise<LayoutBuildOutcome>((resolve, fail) => { done = resolve; reject = fail; });
    ask.mockImplementationOnce((query: { kind: string; build: LayoutBuild }) => {
        checked = query.build;
        return answer;
    });
    return {
        resolve: (problem: string | null) => done(problem === null ? readOf(checked) : { kind: 'refused', reason: problem }),
        reject,
    };
}

/** A saved Layout build making a gear wheel a second */
const saved = gear_build;
const saved_form = formOf(saved);

async function savedBuilds() {
    seedLayoutBuild(saved);
    const initial = mount();
    await tick();
    const snapshot = initial.captureBuildMutation(), meta = initial.library.current_meta;
    const first = run(() => initial.library.addBuild(formOf(saved), 'First'));
    const second = run(() => initial.library.addBuild(formOf(cableBuild(2)), 'Second'));
    run(() => initial.library.restore({ meta, form: snapshot.form }));
    return { hook: latest(), first: first.id, second: second.id };
}

/** Another tab saves `build` over the open build */
const changedElsewhere = (build: LayoutBuild) => act(() => {
    const key = buildKey(latest().library.current_id), text = JSON.stringify(build);
    localStorage.setItem(key, text);
    window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: text }));
});

/** Starts up on the saved Layout build, its read waiting, while another tab saves it with 4 copies, which starts loading */
function startupOvertaken(before: () => void) {
    seedLayoutBuild(saved);
    const initial = pendingRead(), hook = mount();
    changedElsewhere(withBuildCopies(saved, 4));
    const newer = pendingRead();
    return { initial, newer, loading: hook.library.loadOtherTabVersion(before) };
}

describe('async build loading ownership', () => {
    it.each(['valid', 'failed'] as const)('never saves the startup placeholder when a cross-tab load overtakes a %s initial answer', async outcome => {
        const before = vi.fn(), { initial, newer, loading } = startupOvertaken(before);
        if (outcome === 'valid') initial.resolve(null);
        if (outcome === 'failed') initial.reject(new Error('Old worker failure'));
        await tick();
        expect(latest().is_loaded).toBe(false);
        expect(localStorage.getItem(buildKey('default'))).toBe(JSON.stringify(withBuildCopies(saved, 4)));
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
        seedLayoutBuild(saved);
        // StrictMode starts the read, cleans it up, and starts it again
        const older = pendingRead(), newer = pendingRead();
        mount({ reactStrictMode: true });
        older.resolve(null); await tick();
        expect(latest().is_loaded).toBe(false);
        newer.resolve(null); await tick();
        expect(latest().is_loaded).toBe(true);
        expect(latest().config.setpoint).toEqual(saved.setpoint);
    });

    it('opens the latest requested build and discards the older refusal without a backup', async () => {
        const { hook, first, second } = await savedBuilds();
        const older = pendingRead(), open_first = hook.library.openBuild(first);
        const newer = pendingRead(), open_second = hook.library.openBuild(second);
        newer.resolve(null);
        expect(await settle(open_second)).toBe(true);
        older.resolve('Old validation problem');
        expect(await settle(open_first)).toBe(false);
        expect(latest().library.current_id).toBe(second);
        expect(latest().config.setpoint.item).toEqual(fixtureItem('copper-cable'));
        expect(latest().load_notice).toBeNull();
        expect(localStorage.getItem(backupKey(first))).toBeNull();
    });

    it('cancels deletion without deleting storage, clearing results, or offering Undo after a newer open', async () => {
        const { hook, second } = await savedBuilds();
        const original_text = localStorage.getItem(buildKey(hook.library.current_id));
        const before = vi.fn(), check = pendingRead(), deleting = hook.library.deleteBuild(before);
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
        const { hook } = await savedBuilds();
        const before = vi.fn(), check = pendingRead(), deleting = hook.library.deleteBuild(before);
        run(() => hook.updateSetpoint('copies', 3));
        check.resolve(null);
        expect(await settle(deleting)).toBeNull();
        expect(before).not.toHaveBeenCalled();
        const result = await settle(hook.library.deleteBuild(before));
        expect(result?.deleted.id).toBe(hook.library.current_id);
        expect(before).toHaveBeenCalledOnce();
        expect(localStorage.getItem(buildKey(hook.library.current_id))).toBeNull();
    });

    // a change made synchronously while the read runs, before React commits, owns the build from then on
    it.each<{ pending: 'open' | 'cross-tab load'; newer: string; change: (hook: Build) => void; then_loads?: number }>([
        { pending: 'open', newer: 'new build', change: hook => hook.library.addSavedBuild(emptyLayoutForm(saved.research), null) },
        { pending: 'open', newer: 'edit', change: hook => hook.updateSetpoint('copies', 5) },
        { pending: 'open', newer: 'restore', change: hook => hook.library.restore({ meta: hook.library.current_meta, form: hook.config }) },
        // which a later load then loads
        { pending: 'cross-tab load', newer: 'cross-tab save', change: hook => changedElsewhere(withBuildCopies(hook.layout!.build, 7)), then_loads: 7 },
        { pending: 'cross-tab load', newer: 'cross-tab save after its notice closed', change: hook => { hook.library.closeConflict(); changedElsewhere(withBuildCopies(hook.layout!.build, 7)); }, then_loads: 7 },
    ])('drops the $pending whose check finishes after a newer $newer', async ({ pending, change, then_loads }) => {
        const { hook, first } = await savedBuilds();
        if (pending === 'cross-tab load') changedElsewhere(withBuildCopies(hook.layout!.build, 4));
        const check = pendingRead(), before = vi.fn();
        const answer = pending === 'open' ? hook.library.openBuild(first) : hook.library.loadOtherTabVersion(before);
        let expected!: BuildMutationSnapshot;
        await act(async () => {
            change(hook);
            expected = hook.captureBuildMutation();
            check.resolve(null);
            expect(await answer).toBe(false);
        });
        expect(before).not.toHaveBeenCalled();
        const after = hook.captureBuildMutation();
        expect({ build_id: after.build_id, revision: after.revision, name: after.name, build: after.form._layout?.build })
            .toEqual({ build_id: expected.build_id, revision: expected.revision, name: expected.name, build: expected.form._layout?.build });
        if (then_loads !== undefined) {
            expect(await settle(hook.library.loadOtherTabVersion(before))).toBe(true);
            expect(hook.captureBuildMutation().form.setpoint.copies).toBe(then_loads);
            expect(before).toHaveBeenCalledOnce();
        }
    });

    it('ignores requests that finish after unmount', async () => {
        const { hook, first } = await savedBuilds();
        const check = pendingRead(), opening = hook.library.openBuild(first), expected = hook.captureBuildMutation();
        rendered.unmount();
        check.resolve(null);
        expect(await settle(opening)).toBe(false);
        expect(hook.captureBuildMutation()).toEqual(expected);
    });
});

describe('authoritative build mutation with whole-build Undo', () => {
    it.each([false, true])('Undo on an identical shared build belongs to the latest action (edited: %s)', async edited => {
        seedLayoutBuild(saved);
        const hook = mount();
        await tick();
        const revert = vi.fn();
        const shared = run(() => {
            hook.offerUndo('Opened shared build.', { revert });
            return hook.library.addBuild(structuredClone(latest().config), 'Shared');
        });
        const opened = latest().config;
        if (edited) {
            run(() => latest().updateSetpoint('copies', 8));
            await tick();
            expect(dismiss).toHaveBeenCalled();
            expect(revert).not.toHaveBeenCalled();
            run(() => latest().layout!.undo());
            await tick();
            expect(latest().library.current_id).toBe(shared.id);
            expect(latest().config.setpoint.copies).toBe(opened.setpoint.copies);
            return;
        }
        run(() => latest().replaceConfig(structuredClone(opened)));
        const message = lastMessage();
        run(() => message.action!.onClick());
        expect(revert).toHaveBeenCalledWith(latest().config);
    });

    it('dismisses an offer withdrawn in the same React update', async () => {
        seedLayoutBuild(saved);
        const hook = mount();
        await tick();
        run(() => {
            hook.offerUndo('Build reset.');
            hook.withdrawUndo();
        });
        expect(dismiss).toHaveBeenCalledWith(1);
    });

    it('withdraws a notice without Undo on the next edit before loading finishes', () => {
        const view = renderHook((form: ConfigFormData) => useUndo(form, vi.fn(), false), { initialProps: saved_form });
        run(() => view.result.current.offerUndo('Build reset.'));
        view.rerender(withFormCopies(saved_form, 2));
        expect(dismiss).not.toHaveBeenCalled();
        view.rerender(withFormCopies(saved_form, 3));
        expect(dismiss).toHaveBeenCalledWith(1);
    });

    it('rejects changed-then-restored ownership and keeps beforeCommit once outside React updates with exact synchronous Undo snapshot', async () => {
        seedLayoutBuild(saved);
        const hook = mount();
        await tick();
        const captured = hook.captureBuildMutation();
        const metadata_edit = {
            ...captured.form,
            _layout: { ...captured.form._layout! },
            machines: captured.form.machines.map(row => ({ ...row, _uuid: 'new-ui-identity' })),
        };
        let expected!: BuildMutationSnapshot;
        const commit = vi.fn(() => hook.offerUndo('Converted complete unit.', { snapshot: expected.form, defer_announcement: true }));
        act(() => {
            hook.replaceConfig(metadata_edit);
            expect(formDataToConfig(metadata_edit)).toEqual(formDataToConfig(captured.form));
            hook.replaceConfig(captured.form);
            const before = vi.fn();
            expect(hook.commitBuildReplacement(captured, emptyLayoutForm(saved.research), before)).toBe(false);
            expect(before).not.toHaveBeenCalled();

            // No render/effect between this edit, capture and commit: useUndo's default effect-ref is still older.
            hook.replaceConfig(metadata_edit);
            const current = hook.captureBuildMutation(), next = withFormCopies(current.form, 8);
            const transform = vi.fn((form: typeof current.form) => ({ ...form, _layout: { ...form._layout! }, overrides: { kick_start_items: 0 } }));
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
        seedLayoutBuild(saved);
        const check = pendingRead(), hook = mount(), initial = hook.captureBuildMutation();
        const meta = hook.library.current_meta;
        act(() => { hook.library.addSavedBuild(emptyLayoutForm(saved.research), null); hook.library.restore({ meta, form: initial.form }); });
        const returned = hook.captureBuildMutation();
        expect(returned.build_id).toBe(initial.build_id);
        expect(returned.form).toBe(initial.form);
        expect(returned.revision).toBeGreaterThan(initial.revision);
        check.resolve(null); await tick();
        expect(hook.captureBuildMutation().form._layout?.build).toEqual(initial.form._layout?.build);
        expect(latest().is_loaded).toBe(true);
        expect(hook.commitBuildReplacement(initial, saved_form, vi.fn())).toBe(false);
    });
});

it('releases only expired Undo clocks, keeping accepted Undo through its delayed close', async () => {
    seedLayoutBuild(saved);
    const hook = mount();
    await tick();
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
