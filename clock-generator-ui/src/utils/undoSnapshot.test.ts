import { itemRef as fixtureItem } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { readSavedConfig, serializeConfig } from '@/features/configuration/build/savedBuild';
import { build, inserter } from '../test/fixtures';
import { configToFormData, formDataToConfig } from './configForm/configMapping';
import { updateOverrides, updateSetpoint } from './configForm/edits';
import { createDefaultConfig, type ConfigFormData } from './configForm/formData';
import {
    createUndoEntry, exampleUndoMessage, undoMessageInput, undoOutcome, UNDO_IMPORT_MESSAGE, UNDO_KEY_HINT,
    UNDO_RESET_MESSAGE,
} from './undoSnapshot';

function form(): ConfigFormData {
    const base = build({
        inserters: [
            inserter(1, { source: { type: 'belt', id: 1, near_lane: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16,
                overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }], window_cycle_ticks: 60 } } }),
            inserter(2, { source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 16 }),
            inserter(3, { source: { type: 'machine', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16, overrides: { enable_control: { mode: 'ALWAYS' } } }),
        ],
    });
    return updateSetpoint(base, 'item', fixtureItem('electronic-circuit'));
}

type Edit = (config: ConfigFormData) => ConfigFormData;

function act(before: ConfigFormData, action: Edit) {
    const entry = createUndoEntry(1, 'x', before, true);
    return { after: action(before), entry };
}

const withoutUuids = (config: ConfigFormData) => JSON.parse(serializeConfig(config));

function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        Object.values(value).forEach(deepFreeze);
    }
    return value;
}

describe('Undo', () => {
    const other_config = build() as unknown as Config;

    it('restores the previous form for Reset and Import', () => {
        const cases: { action: string; edit: Edit }[] = [
            { action: 'Reset', edit: () => createDefaultConfig() },
            { action: 'Import', edit: () => configToFormData(other_config) },
        ];
        for (const { edit } of cases) {
            const original = form();
            const copy = structuredClone(original);
            const { after, entry } = act(original, edit);
            expect(after).not.toEqual(original);
            const outcome = undoOutcome(entry)!;
            expect(outcome.form).toBe(original);
            expect(outcome).toEqual({ form: copy, next: null });
        }
    });

    it('puts back a form that saves as the one from before did, and reloads with its rows, rules and forced flag', () => {
        const original = form();
        const { entry } = act(original, () => createDefaultConfig());
        const restored = undoOutcome(entry)!.form;
        expect(serializeConfig(restored)).toBe(serializeConfig(original));
        const reloaded = readSavedConfig(serializeConfig(restored))!;
        expect(withoutUuids(reloaded)).toEqual(withoutUuids(original));
        expect(reloaded.inserters[0].overrides?.enable_control).toEqual(original.inserters[0].overrides?.enable_control);
        expect(reloaded.inserters[2].overrides?.enable_control).toEqual({ mode: 'ALWAYS' });
    });

    it('keeps the form object itself as the snapshot, since no edit ever changes it', () => {
        const original = deepFreeze(form());
        const text = JSON.stringify(original);
        const all: ((config: ConfigFormData) => unknown)[] = [
            (c) => updateSetpoint(c, 'items_per_second', 3),
            (c) => updateOverrides(c, 'terminal_swing_count', 2),
            (c) => formDataToConfig(c),
        ];
        all.forEach((edit) => expect(() => edit(original)).not.toThrow());
        expect(JSON.stringify(original)).toBe(text);
    });

    it('has nothing to put back for an entry without Undo', () => {
        const entry = createUndoEntry(1, 'x', form(), false);
        expect(entry.snapshot).toBeNull();
        expect(undoOutcome(entry)).toBeNull();
    });
});

describe('the messages', () => {
    it('name a configuration file, a reset and an example in the words of the menu', () => {
        expect(UNDO_IMPORT_MESSAGE).toBe('Build file opened.');
        expect(UNDO_RESET_MESSAGE).toBe('Build reset.');
        expect(exampleUndoMessage({ item: fixtureItem('logistic-science-pack') }, item => item.name)).toBe('Example loaded: Logistic science pack.');
    });
});

describe('undoMessageInput', () => {
    const extras = { hint: UNDO_KEY_HINT.other, onUndo: () => {}, onClose: () => {}, returnFocus: () => null };

    it('sets toast timer, hint and action according to whether Undo is offered', () => {
        const cases = [
            { why: 'has no timer while it offers Undo: it stays until an edit, another action, Close or Escape', canUndo: true,
                durationMs: null, hint: extras.hint, action: { label: 'Undo', onClick: extras.onUndo, key_shortcuts: 'Control+Z Meta+Z' } },
            { why: 'is a notice for 8 seconds, without Undo or its key, when it does not offer Undo', canUndo: false, durationMs: 8000, hint: undefined, action: undefined },
        ];
        for (const { canUndo, durationMs, hint, action } of cases) {
            const input = undoMessageInput(createUndoEntry(1, UNDO_RESET_MESSAGE, form(), canUndo), extras);
            expect(input).toMatchObject({ severity: 'info', text: UNDO_RESET_MESSAGE, onClose: extras.onClose, returnFocus: extras.returnFocus });
            expect(input.duration_ms).toBe(durationMs);
            expect(input.hint).toBe(hint);
            expect(input.action).toEqual(action);
        }
    });
});
