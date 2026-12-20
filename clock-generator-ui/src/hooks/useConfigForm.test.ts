// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '../utils/configForm/formData';
import { useAppUndoableActions } from '@/app/useAppUndoableActions';
import { useConfigForm } from './useConfigForm';

const persistence = vi.hoisted(() => vi.fn());
vi.mock('./usePersistedConfigForm', () => ({ usePersistedConfigForm: persistence }));
beforeEach(() => { vi.clearAllMocks(); });

it('moves and deletes the machine named in Undo, even after renumbering', () => {
    let form = createDefaultConfig();
    const first = form.machines[0];
    const second = { ...first, id: 2, _uuid: 'second' };
    form.machines.push(second);
    const notices: string[] = [];
    persistence.mockReturnValue({ config: form, unchecked: null, setConfig: (edit: (prev: typeof form) => typeof form) => { form = edit(form); } });
    const { undoable } = renderHook(() => useAppUndoableActions({
        ...useConfigForm(),
        offerUndo: (message, options) => {
            notices.push(String(typeof message === 'function' ? message(form) : message));
            if (options?.restoredLabel) notices.push(String(options.restoredLabel(form)));
            return undefined;
        },
    })).result.current;
    undoable.reorderMachines(1, 0);
    expect(form.machines[0]._uuid).toBe(second._uuid);
    undoable.removeMachine(0);
    expect(form.machines).toEqual([first]);
    expect(notices).toEqual(['Moved Machine 2 to 1. Machine 1 is now 2.', 'Deleted Machine 1. Machine 2 is now 1.', 'Delete Machine 1']);
});

describe('shared engine config', () => {
    it('keeps an unchecked saved build exportable without using it as the active engine config', () => {
        const form = createDefaultConfig(), unchecked = { ...form, setpoint: { ...form.setpoint, copies: 7 } };
        persistence.mockReturnValue({ config: form, unchecked, setConfig: vi.fn() });
        const value = renderHook(() => useConfigForm()).result.current;
        expect(value.engine_config.setpoint.copies).toBe(form.setpoint.copies);
        expect(value.exportable_config?.setpoint.copies).toBe(7);
        expect(value.exportable_config).not.toBe(value.engine_config);
    });
});
