import { expect, it } from 'vitest';
import { itemRef } from 'clock-generator/light';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { cableLayout } from '../test/layoutBuild';
import { entitySceneInputOf } from './layoutEntityDetails';
import { entityKey, entitySceneOf } from './layoutEntityScene';

const { build: cableBuild, factorio_data } = cableLayout(engine);
/** The cable build with two modules in its machine and a beacon that reaches it */
const withModules = (more: Partial<LayoutBuild> = {}): LayoutBuild => {
    const build = structuredClone(cableBuild());
    const entities = build.blueprint.entities as Record<string, unknown>[];
    const at = (inventory: number, stack: number) => ({ in_inventory: [{ inventory, stack }] });
    entities[0].items = [{ id: { name: 'speed-module-3', quality: 'rare' }, items: at(4, 2) }, { id: { name: 'productivity-module' }, items: at(4, 0) }];
    entities.push({ entity_number: 50, name: 'beacon', position: { x: -2.5, y: 1.5 }, quality: 'epic', items: [{ id: { name: 'speed-module' }, items: at(1, 1) }] });
    return { ...build, ...more };
};
const readOf = (build: LayoutBuild) => {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    return read;
};

it('shows the recipe, the filters and the modules in their slots before the build was read', () => {
    const { details, pieces, lines } = entitySceneInputOf({ build: withModules(), read: null });
    expect(details.get(1)).toMatchObject({ corner: { name: 'copper-cable', recipe: true }, modules: [itemRef('productivity-module'), null, itemRef('speed-module-3', 'rare'), null] });
    expect(details.get(50)).toEqual({ quality: 'epic', modules: [null, itemRef('speed-module')] });
    expect(details.get(2)).toMatchObject({ filters: { items: [itemRef('copper-plate')] } });
    expect(details.get(18)).toMatchObject({ corner: { name: 'copper-plate', recipe: false } });
    expect([pieces.size, lines.length]).toEqual([0, 0]);
});

it('puts the items that stand for a circuit in the place of the own ones, and keeps out what the blueprint keeps out', () => {
    const filtersOf = (own: object, filters?: ReturnType<typeof itemRef>[]) => {
        const build = withModules(filters && { additions: { entities: { 2: { filters } } } });
        Object.assign((build.blueprint.entities as { entity_number: number }[]).find(entity => entity.entity_number === 2)!, own);
        return entitySceneInputOf({ build, read: null }).details.get(2)?.filters;
    };
    const stone = { use_filters: true, filter_mode: 'blacklist', filters: [{ index: 1, name: 'stone', quality: 'normal' }] };
    expect(filtersOf(stone)).toEqual({ items: [itemRef('stone')], excludes: true });
    expect(filtersOf(stone, [itemRef('copper-plate')])).toEqual({ items: [itemRef('copper-plate')], excludes: true });
    expect(filtersOf({ ...stone, filters: [] }, [itemRef('copper-plate')])).toEqual({ items: [itemRef('copper-plate')], excludes: true });
    expect(filtersOf(stone, [])).toBeUndefined();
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
    const build = withModules({ additions: { entities: { 1: { crafting_speed: 7 } } } });
    const { details } = entitySceneInputOf({ build, read: readOf(build) });
    expect(details.get(1)).toMatchObject({ speed: 7, overridden: ['speed'] });
    expect(details.get(2)?.overridden).toBeUndefined();
});
