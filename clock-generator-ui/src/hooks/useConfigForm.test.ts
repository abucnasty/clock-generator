// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '../utils/configForm/formData';
import { useConfigForm } from './useConfigForm';

const persistence = vi.hoisted(() => vi.fn());
vi.mock('./usePersistedConfigForm', () => ({ usePersistedConfigForm: persistence }));
beforeEach(() => { vi.clearAllMocks(); });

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
