import { describe, expect, it } from 'vitest';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { readSavedConfig, serializeConfig } from '@/features/configuration/build/savedBuild';
import { contextKeyOf, defaultBuildViewContext, readBuildViewContext, removeBuildViewContext, restoreBuildViewContext, selectBuildEntity, writeBuildViewContext } from './buildViewContext';

describe('per-build working context', () => {
    it('isolates named builds with identical forms and removes only the deleted build', () => {
        const entries = new Map<string, string>();
        const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); }, removeItem: (key: string) => { entries.delete(key); } };
        const form = createDefaultConfig();
        writeBuildViewContext(storage, 'one', { ...defaultBuildViewContext(), entityConfigKey: serializeConfig(form), configView: 'diagram', resultDetail: 'timeline' });
        writeBuildViewContext(storage, 'two', { ...defaultBuildViewContext(), entityConfigKey: serializeConfig(form), view: 'results', wakeAsTable: true });
        expect(readBuildViewContext(storage, 'one')).toMatchObject({ configView: 'diagram', resultDetail: 'timeline', wakeAsTable: false });
        expect(readBuildViewContext(storage, 'two')).toMatchObject({ configView: 'list', view: 'results', wakeAsTable: true });
        removeBuildViewContext(storage, 'one');
        expect([...entries.keys()]).toEqual([contextKeyOf('two')]);
    });

    it('loads a saved view of the workspace\'s tab: one saved before Diagnostics as it did, a saved Diagnostics on Diagnostics', () => {
        const read = (value: unknown) => readBuildViewContext({ getItem: () => JSON.stringify(value) }, 'one').resultDetail;
        // saved before the tab: Overview, Timeline, the older Why, Wake and Install, and none
        expect(read({ version: 1, resultDetail: 'overview' })).toBe('overview');
        expect(read({ version: 1, resultDetail: 'timeline' })).toBe('timeline');
        expect(read({ version: 1, resultDetail: 'why' })).toBe('overview');
        expect(read({ version: 1, resultDetail: 'why', detailsTab: 'blueprint' })).toBe('timeline');
        expect(read({ version: 1, resultDetail: 'wake' })).toBe('timeline');
        expect(read({ version: 1 })).toBe('timeline');
        expect(read({ version: 1, resultDetail: 'diagnostics' })).toBe('diagnostics');
        const entries = new Map<string, string>();
        const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); } };
        writeBuildViewContext(storage, 'one', { ...defaultBuildViewContext(), resultDetail: 'diagnostics' });
        expect(readBuildViewContext(storage, 'one').resultDetail).toBe('diagnostics');
    });

    it('loads a view saved while the compare table had its "How clocks are chosen" fold, without the fold\'s state', () => {
        const read = (value: unknown) => readBuildViewContext({ getItem: () => JSON.stringify(value) }, 'one');
        expect(read({ version: 1, view: 'results', sections: { 'comparison-help': true, 'model-assumptions': true } }))
            .toMatchObject({ view: 'results', sections: { 'model-assumptions': true } });
        expect(read({ version: 1, sections: { 'comparison-help': true } }).sections).toEqual({});
    });

    it('loads a view saved while the compare table folded under the card, without its fold, its columns or its hidden clocks', () => {
        const read = (value: unknown) => readBuildViewContext({ getItem: () => JSON.stringify(value) }, 'one');
        const loaded = read({ version: 1, view: 'results', resultDetail: 'diagnostics', sections: { 'comparison-open': true, advanced: true },
            comparison: { allColumns: true, showUnstable: true }, position: { results: { anchor: 'comparison', offset: 120 } } });
        expect(loaded).toEqual({ ...defaultBuildViewContext(), view: 'results', resultDetail: 'diagnostics', sections: { advanced: true },
            position: { results: { anchor: 'comparison', offset: 120 } } });
        expect('comparison' in loaded).toBe(false);
        // and writes it back without them
        const entries = new Map<string, string>();
        writeBuildViewContext({ setItem: (key: string, value: string) => { entries.set(key, value); } }, 'one', loaded);
        expect(entries.get(contextKeyOf('one'))).not.toMatch(/comparison-open|allColumns|showUnstable/);
    });

    it('rejects unsafe storage values and keeps navigation usable with denied storage', () => {
        const read = (value: unknown) => readBuildViewContext({ getItem: () => JSON.stringify(value) }, 'one');
        expect(read({ version: 2, view: 'results' })).toEqual(defaultBuildViewContext());
        expect(readBuildViewContext({ getItem: () => '{broken' }, 'one')).toEqual(defaultBuildViewContext());
        const loaded = read({ version: 1, view: 'unknown', resultDetail: 'install', sections: { advanced: true, selector: true },
            comparison: { allColumns: 'true', showUnstable: true }, position: { configure: { anchor: 'build', offset: 90000 }, results: { anchor: '#arbitrary', offset: 100 } },
            timeline: { sortMode: 'invented', statuses: { machine: ['WORKING', 'arbitrary'] } } });
        expect(loaded).toMatchObject({ view: 'configure', resultDetail: 'timeline', sections: { advanced: true }, position: { configure: { anchor: 'build', offset: 4000 } }, timeline: { sortMode: 'byType', statuses: { machine: ['WORKING'] } } });
        expect(read({ version: 1, position: { configure: { anchor: 'build', offset: '100' } } }).position).toEqual({});
        const denied = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
        expect(readBuildViewContext(denied, 'one')).toEqual(defaultBuildViewContext());
        expect(() => { writeBuildViewContext(denied, 'one', loaded); removeBuildViewContext(denied, 'one'); }).not.toThrow();
    });

    it('restores UUID-regenerated identity, but clears changed/renumbered occupants and unavailable result routes', () => {
        const form = createDefaultConfig();
        form.machines[0].recipe = { name: 'iron-gear-wheel', quality: 'normal' as const };
        const saved = { ...defaultBuildViewContext(), view: 'results' as const, detailsTab: 'fuel' as const,
            entity: selectBuildEntity(form, { kind: 'machine', id: 1 }), entityConfigKey: serializeConfig(form),
            position: { results: { anchor: 'clock-context' as const, offset: 75 } }, sections: { 'machine-facts:1': true, 'machine-facts:99': true, 'insight:spare-time': true } };
        const reloaded = readSavedConfig(serializeConfig(form))!;
        expect(reloaded.machines[0]._uuid).not.toBe(form.machines[0]._uuid);
        expect(restoreBuildViewContext(saved, reloaded, true, true, ['spare-time'])).toMatchObject({ entity: saved.entity, position: saved.position, sections: { 'machine-facts:1': true, 'insight:spare-time': true } });
        const changed = { ...reloaded, machines: [{ ...reloaded.machines[0], recipe: { name: 'copper-cable', quality: 'normal' as const } }] };
        expect(restoreBuildViewContext(saved, changed, false, false)).toMatchObject({ view: 'configure', detailsTab: 'insights', entity: null, position: {}, sections: {} });
        // Even an identical new occupant with the same numeric ID cannot borrow the old selection after a structural edit.
        const renumbered = { ...reloaded, machines: [reloaded.machines[0], { ...reloaded.machines[0], id: 2 }] };
        expect(restoreBuildViewContext(saved, renumbered, true, true).entity).toBeNull();
    });

    it('fixes the stored entity signature byte for byte, excluding _uuid at every depth and dropping undefined properties', () => {
        const form = createDefaultConfig();
        const machine = {
            ...form.machines[0],
            id: 7,
            _uuid: 'top-uuid',
            recipe: { name: 'iron-gear-wheel', quality: 'normal' as const },
            productivity: 50,
            crafting_speed: 1.25,
            prototype: 'assembling-machine-3',
            energy_consumption_bonus: undefined,
            position: { x: 2, y: 1, _uuid: 'nested-uuid' },
            extra: [{ _uuid: 'array-uuid', z: 1, a: 2, missing: undefined }, undefined, 'kept'],
        };
        const with_machine = { ...form, machines: [machine as typeof form.machines[number]] };
        expect(selectBuildEntity(with_machine, { kind: 'machine', id: 7 })?.signature).toBe(
            '{"crafting_speed":1.25,"extra":[{"a":2,"z":1},null,"kept"],"id":7,"position":{"x":2,"y":1},"productivity":50,"prototype":"assembling-machine-3","quality":"normal","recipe":{"name":"iron-gear-wheel","quality":"normal"}}',
        );
    });
});
