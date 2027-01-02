// @vitest-environment happy-dom
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page_builds } from '@/app/pageBuilds';
import { cableLayout, seedLayoutBuild, seedLayoutBuilds } from '@/test/layoutBuild';
import { buildKey } from '@/utils/buildLibrary';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { useConfigForm, useUndoableActions } from '@/features/configuration';

const { ask, quiet } = vi.hoisted(() => ({ ask: vi.fn(), quiet: vi.fn() }));
vi.mock('@/worker/engineClient', () => ({ askEngine: ask }));
vi.mock('@/hooks/useMessages', () => ({ useNotify: () => quiet, useDismissMessage: () => quiet, useAnnounce: () => quiet, useAnnounceMessage: () => quiet }));

const { build: cableBuild, factorio_data } = cableLayout(engine);
const withCopies = (copies: number): LayoutBuild => {
    const base = cableBuild();
    return { ...base, setpoint: { ...base.setpoint, copies } };
};
const readOf = (build: LayoutBuild) => structuredClone(engine.readLayoutBuild(build, factorio_data));

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    ask.mockReset().mockImplementation(() => new Promise(() => {}));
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
        seedLayoutBuild(withCopies(7));
        ask.mockImplementation(() => new Promise(() => {}));
        const value = renderHook(() => useConfigForm(page_builds)).result.current;
        expect(value.is_loaded).toBe(false);
        expect(value.engine_config.setpoint.copies).toBe(1);
        expect(value.exportable_config?.setpoint.copies).toBe(7);
        expect(value.exportable_layout?.setpoint.copies).toBe(7);
        expect(value.exportable_config).not.toBe(value.engine_config);
    });

    it('completes parked startup when retireLoad supersedes an opening build so later edits save across reload', async () => {
        seedLayoutBuilds([
            { id: 'build-a', name: 'Build A', build: withCopies(2), created_at: 2, opened_at: 2 },
            { id: 'build-b', name: 'Build B', build: withCopies(9), created_at: 1, opened_at: 1 },
        ], 'build-a');

        const pending: { build: LayoutBuild; resolve: (value: unknown) => void }[] = [];
        ask.mockImplementation((query: { kind: string; build?: LayoutBuild }) => {
            if (query.kind !== 'layout-read' || !query.build) return Promise.resolve(null);
            const target = query.build;
            return new Promise(resolve => { pending.push({ build: target, resolve }); });
        });

        const first = renderHook(() => useConfigForm(page_builds));
        expect(first.result.current.is_loaded).toBe(false);
        expect(pending).toHaveLength(1);

        // Start opening Build B before startup finishes
        let open_promise!: Promise<boolean>;
        act(() => { open_promise = first.result.current.library.openBuild('build-b'); });
        expect(pending).toHaveLength(2);

        // Startup answer for Build A arrives while Build B is still reading -> parks in initial_completion_ref
        await act(async () => { pending[0].resolve(readOf(pending[0].build)); });
        expect(first.result.current.is_loaded).toBe(false);

        // A newer entry action retires Build B (then fails or cancels, leaving Build A open)
        act(() => { first.result.current.library.retireLoad(); });
        // Release Build B's now-stale layout-read answer
        await act(async () => {
            pending[1].resolve(readOf(pending[1].build));
            expect(await open_promise).toBe(false);
        });

        // Parked startup must have completed: Build A is loaded, and a later edit persists across reload
        expect(first.result.current.is_loaded).toBe(true);
        expect(first.result.current.config.setpoint.copies).toBe(2);
        act(() => { first.result.current.updateSetpoint('copies', 5); });
        expect(JSON.parse(localStorage.getItem(buildKey('build-a'))!).setpoint.copies).toBe(5);
        first.unmount();

        // Reload sees the saved edit (copies: 5)
        ask.mockImplementation(async (query: { kind: string; build?: LayoutBuild }) =>
            query.kind === 'layout-read' && query.build ? readOf(query.build) : null);
        const reloaded = renderHook(() => useConfigForm(page_builds));
        await act(async () => {});
        expect(reloaded.result.current.is_loaded).toBe(true);
        expect(reloaded.result.current.config.setpoint.copies).toBe(5);
    });

    it('discards parked startup cleanly when deleteBuild completes and opens the next build', async () => {
        seedLayoutBuilds([
            { id: 'build-a', name: 'Build A', build: withCopies(2), created_at: 2, opened_at: 2 },
            { id: 'build-b', name: 'Build B', build: withCopies(9), created_at: 1, opened_at: 1 },
        ], 'build-a');

        const pending: { build: LayoutBuild; resolve: (value: unknown) => void }[] = [];
        ask.mockImplementation((query: { kind: string; build?: LayoutBuild }) => {
            if (query.kind !== 'layout-read' || !query.build) return Promise.resolve(null);
            const target = query.build;
            return new Promise(resolve => { pending.push({ build: target, resolve }); });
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
        await act(async () => { pending[0].resolve(readOf(pending[0].build)); });
        expect(hook.result.current.is_loaded).toBe(false);

        // Build B finishes -> beforeApply runs and show() opens Build B without overwriting with Build A's parked startup
        await act(async () => {
            pending[1].resolve(readOf(pending[1].build));
            await delete_promise;
        });
        expect(before_apply_ran).toBe(true);
        expect(hook.result.current.is_loaded).toBe(true);
        expect(hook.result.current.library.current_id).toBe('build-b');
        expect(hook.result.current.config.setpoint.copies).toBe(9);
        expect(localStorage.getItem(buildKey('build-a'))).toBeNull();
    });
});
