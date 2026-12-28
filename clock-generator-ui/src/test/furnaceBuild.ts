import type { Config } from 'clock-generator/browser';
import { ChestType, itemRef as fixtureItem, type ItemRef } from 'clock-generator/light';

/** A stone furnace supplied from one infinity chest, with plates taken to another. */
export function furnaceBuild(stock: (string | ItemRef)[], fuel?: string): Config {
    return {
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 0.1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' }, crafting_speed: 1, productivity: 0, prototype: 'stone-furnace', ...(fuel !== undefined && { fuel: fixtureItem(fuel) }) }],
        chests: [
            { type: ChestType.INFINITY_CHEST, id: 1, item_filter: stock.map(item => ({ item_name: typeof item === 'string' ? fixtureItem(item) : item, request_count: 50 })) },
            { type: ChestType.INFINITY_CHEST, id: 2, item_filter: [], remove_unfiltered_items: true },
        ],
        belts: [],
        inserters: [
            { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, prototype: 'fast-inserter' },
            { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, prototype: 'fast-inserter' },
        ],
    };
}
