import { expect, it } from 'vitest';
import { itemRef } from 'clock-generator/light';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { cableLayout, withRecord } from '../test/layoutBuild';
import { entitySceneInputOf } from './layoutEntityDetails';
import { entityKey, entitySceneOf } from './layoutEntityScene';

const { build: cableBuild, factorio_data } = cableLayout(engine);
/** The cable build with two modules in its machine and a beacon that reaches it */
const withModules = (): LayoutBuild => {
    const build = withRecord(cableBuild(), 1, { modules: [{ name: 'productivity-module' }, null, { name: 'speed-module-3', quality: 'rare' }] });
    return { ...build, entities: [...build.entities, { kind: 'beacon', entity_number: 50, prototype: 'beacon', position: { x: -2.5, y: 1.5 }, quality: 'epic', modules: [null, { name: 'speed-module' }] }] };
};
const readOf = (build: LayoutBuild) => {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    return read;
};

it('shows the recipe, the filters and the modules in their slots before the build was read', () => {
    const { details, pieces, lines } = entitySceneInputOf({ build: withModules(), read: null });
    expect(details.get(1)).toMatchObject({ corner: { name: 'copper-cable', recipe: true }, modules: [itemRef('productivity-module'), null, itemRef('speed-module-3', 'rare'), null] });
    expect(details.get(1)?.number).toBe(1);
    expect(details.get(50)).toEqual({ quality: 'epic', modules: [null, itemRef('speed-module')] });
    expect(details.get(2)).toMatchObject({ filters: { items: [itemRef('copper-plate')] } });
    expect(details.get(18)).toMatchObject({ corner: { name: 'copper-plate', recipe: false } });
    expect([pieces.size, lines.length]).toEqual([0, 0]);
});

it('puts the items that stand for a circuit in the place of the own ones, and keeps out what the blueprint keeps out', () => {
    const filtersOf = (own: object, filters?: ReturnType<typeof itemRef>[]) => {
        const build = withRecord(withModules(), 2, { ...own, ...(filters && { circuit_set: { filters } }) });
        return entitySceneInputOf({ build, read: null }).details.get(2)?.filters;
    };
    const stone = { use_filters: true, filter_mode: 'blacklist', filters: [{ index: 1, name: 'stone', quality: 'normal' }] };
    expect(filtersOf(stone)).toEqual({ items: [itemRef('stone')], excludes: true });
    expect(filtersOf(stone, [itemRef('copper-plate')])).toEqual({ items: [itemRef('copper-plate')], excludes: true });
    expect(filtersOf({ ...stone, filters: [] }, [itemRef('copper-plate')])).toEqual({ items: [itemRef('copper-plate')], excludes: true });
    expect(filtersOf(stone, [])).toBeUndefined();

    const unanswered = withRecord(withModules(), 1, { circuit_set: { recipe: null } });
    expect(entitySceneInputOf({ build: unanswered, read: null }).details.get(1)?.corner).toBeUndefined();
    const answered = withRecord(withModules(), 1, { circuit_set: { recipe: itemRef('iron-gear-wheel') } });
    expect(entitySceneInputOf({ build: answered, read: null }).details.get(1)?.corner).toEqual({ name: 'iron-gear-wheel', quality: 'normal', recipe: true });
});

it('shows only counting blueprint inserter filters in index order, matching the engine rule', () => {
    const build = withRecord(withModules(), 2, {
        use_filters: true,
        filter_mode: 'whitelist',
        filters: [
            { index: 5, name: 'copper-plate', quality: 'normal', comparator: '=' },
            { index: 2, name: 'iron-plate', quality: 'rare', comparator: '>=' },
            { index: 3, name: 'coal', quality: 'quality-unknown', comparator: '=' },
            { index: 4, comparator: '=' },
            { index: 1, name: 'iron-gear-wheel', quality: 'uncommon', comparator: '=' },
        ],
    });
    expect(entitySceneInputOf({ build, read: null }).details.get(2)?.filters).toEqual({
        items: [itemRef('iron-gear-wheel', 'uncommon'), itemRef('copper-plate')],
        not_known: true,
    });
    const with_empty_row = withRecord(withModules(), 2, { use_filters: true, filters: [{ index: 1, comparator: '=' }, { index: 2, name: 'copper-plate', quality: 'normal', comparator: '=' }] });
    expect(entitySceneInputOf({ build: with_empty_row, read: null }).details.get(2)?.filters).toEqual({ items: [itemRef('copper-plate')] });
    const only_ignored = withRecord(withModules(), 2, {
        use_filters: true,
        filter_mode: 'blacklist',
        filters: [{ index: 1, name: 'iron-plate', quality: 'rare', comparator: '>=' }],
    });
    expect(entitySceneInputOf({ build: only_ignored, read: null }).details.get(2)?.filters).toEqual({ items: [], excludes: true, not_known: true });
});

it('adds the numbers, the speeds, the hands, the reach of a beacon and what is on each lane from the read', () => {
    const build = withModules();
    const read = readOf(build);
    const input = entitySceneInputOf({ build, read, rates: new Map([[1, { value: 4 }]]) });
    const scene = entitySceneOf(input);
    const machine = scene.by_key.get(entityKey(1));
    const row = read.build.machines[0];
    expect(machine).toMatchObject({ box: { id: 1, speed: row.crafting_speed, productivity: row.productivity, rate: { value: 4 } } });
    expect(row.crafting_speed).not.toBe(1.25);
    expect(scene.by_key.get(entityKey(50))).toMatchObject({ box: { reaches: expect.arrayContaining([entityKey(1)]) } });
    expect(scene.by_key.get(entityKey(19))).toMatchObject({ inserter: { number: 3, name: 'stack-inserter', hand: 16 } });
    // lane 1 of the output belt stays empty: its inserter drops on the far lane
    expect(scene.by_entity.get(28)?.lanes).toEqual([{ items: [] }, { items: [itemRef('copper-cable')] }]);
    expect(scene.lines.get(22)).toEqual({ first: 22, place: read.numbers.belts[22], stacks: [4, 1] });
});

it('marks the values that the user set, and shows them', () => {
    const build = withRecord(withModules(), 1, { overrides: { crafting_speed: 7 } });
    const { details } = entitySceneInputOf({ build, read: readOf(build) });
    expect(details.get(1)).toMatchObject({ speed: 7, overridden: ['speed'] });
    expect(details.get(2)?.overridden).toBeUndefined();
});
