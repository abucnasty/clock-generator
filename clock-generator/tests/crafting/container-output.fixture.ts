import { Config, ConfigSchema } from '../../src/config/schema';
import { itemRef } from '../../src/data/item-ref';

export const stack = (source: object, sink: object, filters?: string[]) =>
    ({ source, sink, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, ...(filters ? { filters: filters.map(name => itemRef(name)) } : {}) });

/**
 * The steel build in small: a drill fills a wagon with ore, one furnace makes plates from it and puts them back
 * into the wagon, the other makes steel from the plates and puts it back too, and the steel is taken out of the wagon
 * onto a belt. The wagon is a hub: source and sink of every item of the chain.
 */
export function steelHub(items_per_second = 26): Config {
    return ConfigSchema.parse({
        setpoint: { item: itemRef('steel-plate'), items_per_second, copies: 1 },
        machines: [
            { id: 1, recipe: { name: 'steel-plate', quality: 'normal' as const }, crafting_speed: 105.875, productivity: 300, prototype: 'electric-furnace' },
            { id: 2, recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: 80.0375, productivity: 50, prototype: 'electric-furnace' },
        ],
        drills: { configs: [
            { id: 1, type: 'big-mining-drill', mined_item_name: itemRef('iron-ore'), speed_bonus: 15.8244, productivity: 79990, target: { type: 'chest', id: 2 } }] },
        inserters: [
            stack({ type: 'chest', id: 2 }, { type: 'machine', id: 1 }, ['iron-plate']),
            stack({ type: 'machine', id: 1 }, { type: 'chest', id: 2 }, ['steel-plate']),
            stack({ type: 'chest', id: 2 }, { type: 'belt', id: 1 }, ['steel-plate']),
            stack({ type: 'machine', id: 2 }, { type: 'chest', id: 2 }, ['iron-plate']),
            stack({ type: 'chest', id: 2 }, { type: 'machine', id: 2 }, ['iron-ore']),
        ],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: itemRef('steel-plate'), stack_size: 4 }, { ingredient: itemRef('steel-plate'), stack_size: 4 }] }],
        chests: [
            { type: 'infinity-chest', id: 1, item_filter: [], remove_unfiltered_items: true },
            { type: 'cargo-wagon', id: 2, slot_filters: [
                ...Array.from({ length: 20 }, (_, i) => ({ slot: i + 1, item: itemRef('iron-ore') })),
                ...Array.from({ length: 5 }, (_, i) => ({ slot: i + 21, item: itemRef('iron-plate') })),
                ...Array.from({ length: 5 }, (_, i) => ({ slot: i + 26, item: itemRef('steel-plate') })),
                ...Array.from({ length: 10 }, (_, i) => ({ slot: i + 31, blocked: true })),
            ] },
        ],
    });
}


/**
 * One plant that makes quantum processors and puts them into two cars, each emptied by two inserters into rocket silos of
 * their own. The plant makes about 10.08 a second at most.
 */
export function plantIntoCars(items_per_second: number, silo: object = { remove_cargo: true }): Config {
    const made = ['quantum-processor'];
    const belt = (id: number, ...items: string[]) => ({ id, type: 'turbo-transport-belt',
        lanes: items.map(item => ({ ingredient: itemRef(item), stack_size: 4, lane_end: { kind: 'dead_end' } })) });
    return ConfigSchema.parse({
        setpoint: { item: itemRef('quantum-processor'), items_per_second, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'quantum-processor', quality: 'normal' }, crafting_speed: 110, productivity: 175, prototype: 'electromagnetic-plant' }],
        inserters: [
            ...[1, 2, 3].map(id => stack({ type: 'belt', id }, { type: 'machine', id: 1 })),
            ...[1, 2].map(id => stack({ type: 'machine', id: 1 }, { type: 'chest', id }, made)),
            ...[[1, 3], [1, 4], [2, 5], [2, 6]].map(([car, id]) => stack({ type: 'chest', id: car }, { type: 'chest', id }, made)),
        ],
        belts: [belt(1, 'processing-unit', 'carbon-fiber'), belt(2, 'tungsten-carbide', 'superconductor'), belt(3, 'lithium-plate', 'lithium-plate')],
        chests: [{ type: 'car', id: 1 }, { type: 'car', id: 2 }, ...[3, 4, 5, 6].map(id => ({ type: 'rocket-silo', id, ...silo }))],
    });
}
