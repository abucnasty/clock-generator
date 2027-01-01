// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page_builds } from '@/app/pageBuilds';
import { buildKey, LIBRARY_KEY, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { useConfigForm, useUndoableActions } from '@/features/configuration';
import { serializeConfig } from '@/features/configuration/build/savedBuild';

const { ask, quiet } = vi.hoisted(() => ({ ask: vi.fn(), quiet: vi.fn() }));
vi.mock('@/worker/engineClient', () => ({ askEngine: ask }));
vi.mock('@/hooks/useMessages', () => ({ useNotify: () => quiet, useDismissMessage: () => quiet, useAnnounce: () => quiet, useAnnounceMessage: () => quiet }));

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    ask.mockReset();
});

it('moves and deletes the machine named in Undo, even after renumbering', () => {
    const form = createDefaultConfig();
    const first = form.machines[0];
    const second = { ...first, id: 2, _uuid: 'second' };
    form.machines.push(second);
    const notices: string[] = [];
    const { result } = renderHook(() => {
        const build = useConfigForm(page_builds);
        return {
            ...build,
            ...useUndoableActions({
                ...build,
                offerUndo: (message, options) => {
                    const current = build.captureBuildMutation().form;
                    notices.push(String(typeof message === 'function' ? message(current) : message));
                    if (options?.restoredLabel) notices.push(String(options.restoredLabel(current)));
                    return undefined;
                },
            }),
        };
    });
    act(() => result.current.replaceConfig(form));
    act(() => result.current.undoable.reorderMachines(1, 0));
    expect(result.current.config.machines[0]._uuid).toBe(second._uuid);
    act(() => result.current.undoable.removeMachine(0));
    expect(result.current.config.machines).toEqual([first]);
    expect(notices).toEqual(['Moved Machine 2 to 1. Machine 1 is now 2.', 'Deleted Machine 1. Machine 2 is now 1.', 'Delete Machine 1']);
});

describe('shared engine config', () => {
    it('keeps an unchecked saved build exportable without using it as the active engine config', () => {
        const form = createDefaultConfig();
        localStorage.setItem(buildKey('default'), serializeConfig({ ...form, setpoint: { ...form.setpoint, copies: 7 } }));
        ask.mockImplementation(() => new Promise(() => {}));
        const value = renderHook(() => useConfigForm(page_builds)).result.current;
        expect(value.is_loaded).toBe(false);
        expect(value.engine_config.setpoint.copies).toBe(form.setpoint.copies);
        expect(value.exportable_config?.setpoint.copies).toBe(7);
        expect(value.exportable_config).not.toBe(value.engine_config);
    });

    it('completes parked startup when retireLoad supersedes an opening build so later edits save across reload', async () => {
        const form_a = { ...createDefaultConfig(), setpoint: { ...createDefaultConfig().setpoint, copies: 2 } };
        const form_b = { ...createDefaultConfig(), setpoint: { ...createDefaultConfig().setpoint, copies: 9 } };
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [
                { id: 'build-a', name: 'Build A', item: null, createdAt: 2, openedAt: 2 },
                { id: 'build-b', name: 'Build B', item: null, createdAt: 1, openedAt: 1 },
            ],
        }));
        localStorage.setItem(buildKey('build-a'), serializeConfig(form_a));
        localStorage.setItem(buildKey('build-b'), serializeConfig(form_b));
        sessionStorage.setItem(TAB_BUILD_KEY, 'build-a');

        const pending: { form: unknown; resolve: (value: unknown) => void }[] = [];
        ask.mockImplementation((query: { kind: string; config?: Record<string, unknown> }) => {
            if (query.kind !== 'saved-config') return Promise.resolve(null);
            const { format: _f, ...rest } = query.config ?? {};
            void _f;
            return new Promise(resolve => { pending.push({ form: rest, resolve }); });
        });

        const first = renderHook(() => useConfigForm(page_builds));
        expect(first.result.current.is_loaded).toBe(false);
        expect(pending).toHaveLength(1);

        // Start opening Build B before startup finishes
        let open_promise!: Promise<boolean>;
        act(() => { open_promise = first.result.current.library.openBuild('build-b'); });
        expect(pending).toHaveLength(2);

        // Startup answer for Build A arrives while Build B is still reading -> parks in initial_completion_ref
        await act(async () => { pending[0].resolve({ problem: null, form: pending[0].form }); });
        expect(first.result.current.is_loaded).toBe(false);

        // A newer entry action retires Build B (then fails or cancels, leaving Build A open)
        act(() => { first.result.current.library.retireLoad(); });
        // Release Build B's now-stale saved-config answer
        await act(async () => {
            pending[1].resolve({ problem: null, form: pending[1].form });
            expect(await open_promise).toBe(false);
        });

        // Parked startup must have completed: Build A is loaded, and a later edit persists across reload
        expect(first.result.current.is_loaded).toBe(true);
        expect(first.result.current.config.setpoint.copies).toBe(2);
        act(() => { first.result.current.updateSetpoint('copies', 5); });
        expect(JSON.parse(localStorage.getItem(buildKey('build-a'))!).setpoint.copies).toBe(5);
        first.unmount();

        // Reload sees the saved edit (copies: 5)
        ask.mockImplementation(async (query: { kind: string; config?: Record<string, unknown> }) => {
            const { format: _f, ...rest } = query.config ?? {};
            void _f;
            return { problem: null, form: rest };
        });
        const reloaded = renderHook(() => useConfigForm(page_builds));
        await act(async () => {});
        expect(reloaded.result.current.is_loaded).toBe(true);
        expect(reloaded.result.current.config.setpoint.copies).toBe(5);
    });

    it('discards parked startup cleanly when deleteBuild completes and opens the next build', async () => {
        const form_a = { ...createDefaultConfig(), setpoint: { ...createDefaultConfig().setpoint, copies: 2 } };
        const form_b = { ...createDefaultConfig(), setpoint: { ...createDefaultConfig().setpoint, copies: 9 } };
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [
                { id: 'build-a', name: 'Build A', item: null, createdAt: 2, openedAt: 2 },
                { id: 'build-b', name: 'Build B', item: null, createdAt: 1, openedAt: 1 },
            ],
        }));
        localStorage.setItem(buildKey('build-a'), serializeConfig(form_a));
        localStorage.setItem(buildKey('build-b'), serializeConfig(form_b));
        sessionStorage.setItem(TAB_BUILD_KEY, 'build-a');

        const pending: { form: unknown; resolve: (value: unknown) => void }[] = [];
        ask.mockImplementation((query: { kind: string; config?: Record<string, unknown> }) => {
            if (query.kind !== 'saved-config') return Promise.resolve(null);
            const { format: _f, ...rest } = query.config ?? {};
            void _f;
            return new Promise(resolve => { pending.push({ form: rest, resolve }); });
        });

        const hook = renderHook(() => useConfigForm(page_builds));
        expect(pending).toHaveLength(1);

        let before_apply_ran = false;
        let delete_promise!: Promise<unknown>;
        act(() => {
            delete_promise = hook.result.current.library.deleteBuild(() => {
                before_apply_ran = true;
            });
        });
        expect(pending).toHaveLength(2);

        // Startup for Build A arrives while deleteBuild is reading Build B -> parks in initial_completion_ref
        await act(async () => { pending[0].resolve({ problem: null, form: pending[0].form }); });
        expect(hook.result.current.is_loaded).toBe(false);

        // Build B finishes -> beforeApply runs and show() opens Build B without overwriting with Build A's parked startup
        await act(async () => {
            pending[1].resolve({ problem: null, form: pending[1].form });
            await delete_promise;
        });
        expect(before_apply_ran).toBe(true);
        expect(hook.result.current.is_loaded).toBe(true);
        expect(hook.result.current.library.current_id).toBe('build-b');
        expect(hook.result.current.config.setpoint.copies).toBe(9);
        expect(localStorage.getItem(buildKey('build-a'))).toBeNull();
    });
});
