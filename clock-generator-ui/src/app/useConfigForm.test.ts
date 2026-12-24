// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page_builds } from '@/app/pageBuilds';
import { buildKey } from '@/utils/buildLibrary';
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
});
