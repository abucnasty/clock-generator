import { describe, expect, it } from 'vitest';
import { itemRef } from 'clock-generator/light';
import type { ImportSpeed } from 'clock-generator/browser';
import type { EditorEntity, EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { whySlowerThanPeers } from './whySlower';

const names = {
    iconLabel: (name: string) => ({
        'stone-furnace': 'Stone furnace',
        'electric-furnace': 'Electric furnace',
        'electric-mining-drill': 'Electric mining drill',
        'big-mining-drill': 'Big mining drill',
    }[name] ?? name),
};

function makeMachine(
    entity_number: number,
    id: number,
    opts: {
        prototype?: string;
        quality?: string;
        crafting_speed: number;
        productivity?: number;
        modules?: (ReturnType<typeof itemRef> | null)[];
    },
): EntityOf<'machine'> {
    return {
        kind: 'machine',
        key: `e:${entity_number}`,
        entity_number,
        id,
        label: `Machine ${id}`,
        prototype: opts.prototype ?? 'electric-furnace',
        quality: opts.quality ?? 'normal',
        placed: { entity_number, name: opts.prototype ?? 'electric-furnace', position: { x: entity_number * 4, y: 0 } },
        stated: { ...(opts.modules !== undefined && { modules: opts.modules }) },
        row: {
            id,
            _uuid: `m-${id}`,
            prototype: opts.prototype ?? 'electric-furnace',
            quality: (opts.quality ?? 'normal') as 'normal',
            recipe: itemRef('iron-plate'),
            crafting_speed: opts.crafting_speed,
            productivity: opts.productivity ?? 0,
        },
    };
}

function makeDrill(
    entity_number: number,
    id: number,
    opts: { prototype?: string; quality?: string; speed_bonus: number; productivity?: number },
): EntityOf<'drill'> {
    return {
        kind: 'drill',
        key: `e:${entity_number}`,
        entity_number,
        id,
        label: `Drill ${id}`,
        prototype: opts.prototype ?? 'big-mining-drill',
        quality: opts.quality ?? 'normal',
        placed: { entity_number, name: opts.prototype ?? 'big-mining-drill', position: { x: entity_number * 4, y: 0 } },
        stated: {},
        row: {
            id,
            _uuid: `d-${id}`,
            type: (opts.prototype ?? 'big-mining-drill') as 'big-mining-drill',
            mined_item_name: itemRef('iron-ore'),
            speed_bonus: opts.speed_bonus,
            productivity: opts.productivity ?? 0,
            target: { type: 'machine', id: 1 },
        },
    };
}

function makeFacts(
    reached_by: Record<number, number[]> = {},
    speed_parts: Record<number, Partial<Omit<ImportSpeed, 'list' | 'id'>>> = {},
): BuildFacts {
    return {
        reached_by: new Map(Object.entries(reached_by).map(([k, v]) => [Number(k), v])),
        speedPartsOf: (entity: EditorEntity) => (speed_parts[entity.entity_number] as Omit<ImportSpeed, 'list' | 'id'> | undefined) ?? null,
    } as unknown as BuildFacts;
}

describe('whySlowerThanPeers', () => {
    it('reports prototype, quality, modules, beacons, and falls back to crafting speed', () => {
        const fast = makeMachine(1, 1, { crafting_speed: 64 });
        const slow_speed = makeMachine(2, 2, { crafting_speed: 48 });
        expect(whySlowerThanPeers(slow_speed, [fast, slow_speed], makeFacts(), names)).toBe('crafting speed is 48× instead of 64×');

        const slow_type = makeMachine(3, 3, { prototype: 'stone-furnace', crafting_speed: 1 });
        expect(whySlowerThanPeers(slow_type, [fast, slow_type], makeFacts(), names)).toBe('uses Stone furnace instead of Electric furnace');

        const fast_leg = makeMachine(4, 4, { quality: 'legendary', crafting_speed: 5 });
        const slow_norm = makeMachine(5, 5, { quality: 'normal', crafting_speed: 2 });
        expect(whySlowerThanPeers(slow_norm, [fast_leg, slow_norm], makeFacts(), names)).toBe('Normal quality instead of Legendary');

        const fast_mods = makeMachine(6, 6, { crafting_speed: 4, modules: [itemRef('speed-module-3'), itemRef('speed-module-3')] });
        const slow_mods = makeMachine(7, 7, { crafting_speed: 3, modules: [itemRef('speed-module-3'), null] });
        expect(whySlowerThanPeers(slow_mods, [fast_mods, slow_mods], makeFacts(), names)).toBe('1 module instead of 2');

        const fast_b = makeMachine(8, 8, { crafting_speed: 66 });
        const slow_b = makeMachine(9, 9, { crafting_speed: 57.622 });
        const facts_b = makeFacts({ 8: [101, 102, 103, 104], 9: [101, 102, 103] });
        expect(whySlowerThanPeers(slow_b, [fast_b, slow_b], facts_b, names)).toBe('reached by 3 beacons instead of 4');
    });

    it('returns null when no faster peer with the same recipe exists', () => {
        const only = makeMachine(1, 1, { crafting_speed: 2 });
        expect(whySlowerThanPeers(only, [only], makeFacts(), names)).toBeNull();
    });

    it('compares mining drills against faster peers mining the same resource', () => {
        const fast = makeDrill(1, 1, { speed_bonus: 5 });
        const slow = makeDrill(2, 2, { speed_bonus: 3.8 });
        expect(whySlowerThanPeers(slow, [fast, slow], makeFacts(), names)).toBe('mining speed bonus is 380% instead of 500%');

        const slow_type = makeDrill(3, 3, { prototype: 'electric-mining-drill', speed_bonus: 0 });
        expect(whySlowerThanPeers(slow_type, [fast, slow_type], makeFacts(), names)).toBe('uses Electric mining drill instead of Big mining drill');
    });
});
