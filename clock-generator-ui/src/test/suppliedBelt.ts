import type { Config } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';

/**
 * Two copies of a gear machine 9 tiles apart along their plate belt, whose lane 1 is per copy and whose lane 2 is empty. An
 * inserter from an infinity chest, outside the build, drops straight onto the belt; without it (`supplied` false) the belt
 * is only taken from.
 */
export function suppliedBeltConfig({ empty_sharing, supplied = true, copy_offset = { x: 9, y: 0 } }: {
    empty_sharing?: 'shared' | 'per_copy'; supplied?: boolean; copy_offset?: { x: number; y: number };
} = {}): Config {
    const hand = { prototype: 'stack-inserter', quality: 'normal', stack_size: 16 };
    return {
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 2, copies: 2, copy_offset },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, crafting_speed: 1.25, productivity: 0, position: { x: 1.5, y: -3.5 } }],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: itemRef('iron-plate'), stack_size: 4, sharing: 'per_copy' },
            { ingredient: null, stack_size: 4, ...(empty_sharing && { sharing: empty_sharing }) }] }],
        inserters: [
            { ...hand, id: 1, position: { x: 1.5, y: -1.5 }, direction: 8, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } },
            { ...hand, id: 2, position: { x: 3.5, y: -3.5 }, direction: 12, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 } },
            ...(supplied ? [{ ...hand, id: 3, position: { x: 1.5, y: 0.5 }, direction: 0, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 } }] : []),
        ],
        chests: [
            { id: 1, type: 'infinity-chest', position: { x: 1.5, y: 1.5 }, item_filter: [{ item_name: itemRef('iron-plate'), request_count: 100 }], remove_unfiltered_items: false },
            { id: 2, type: 'infinity-chest', position: { x: 4.5, y: -3.5 }, item_filter: [], remove_unfiltered_items: true },
        ],
    } as Config;
}
