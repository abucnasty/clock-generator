import { parseConfigFromObject } from "../../src/config/config-browser";
import type { Config } from "../../src/config/schema";
import { itemRef } from "../../src/data/item-ref";

export const gear = itemRef("iron-gear-wheel"), rare_gear = itemRef("iron-gear-wheel", "rare"), stick = itemRef("iron-stick");

/** An inserter with a hand of 16 between two ends, each written "chest 1" */
export function arm(id: number, source: string, sink: string) {
    const [from, to] = [source, sink].map(end => ({ type: end.split(" ")[0], id: Number(end.split(" ")[1]) }));
    return { id, source: from, sink: to, prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
}

export const gearMaker = (id: number, recipe = gear) => ({ id, recipe, prototype: "assembling-machine-3", crafting_speed: 4, productivity: 0 });

const supply = (id: number, ...items: typeof gear[]) =>
    ({ id, type: "infinity-chest", item_filter: items.map(item_name => ({ item_name, request_count: 200 })) });

const VIAS = {
    car: { id: 2, type: "car" },
    "buffer-chest": { id: 2, type: "buffer-chest", storage_size: 48, item_filter: gear },
    // the machine puts its gears into a chest that never fills and gives gears itself
    "infinity-chest": supply(2, gear),
};

/**
 * Two gears a second out of machine 1 (inserter 2) onto export belt 1, straight or by way of chest 2 (inserter 3), from
 * whose first lane consumers take `consumed` gears a second and from the second two items of `beside`. Without a rate the
 * gears go into chest 3, which removes them. Chest 4 gives gears, for an inserter of `more`. With `own_belt`, `beside` is on
 * the first lane of belt 2 and not on belt 1.
 */
export function gearsOntoExportBelt(via: keyof typeof VIAS | null, consumed: number | null, more: {
    beside?: typeof gear; own_belt?: true; machines?: ReturnType<typeof gearMaker>[]; inserters?: ReturnType<typeof arm>[];
} = {}): Config {
    const out = consumed === null ? "chest 3" : "belt 1";
    const beside = { ingredient: more.beside ?? null, stack_size: 4, ...(more.beside && { consumption_per_second: 2 }) };
    const none = { ingredient: null, stack_size: 4 };
    const exportBelt = (id: number, ...lanes: object[]) => ({ id, type: "turbo-transport-belt", strategy: "export", lanes });
    return parseConfigFromObject({
        format: 2,
        setpoint: { item: gear, items_per_second: 2, copies: 1 },
        machines: [gearMaker(1), ...more.machines ?? []],
        belts: consumed === null ? [] : [
            exportBelt(1, { ingredient: gear, stack_size: 4, consumption_per_second: consumed }, more.own_belt ? none : beside),
            ...(more.own_belt ? [exportBelt(2, beside, none)] : []),
        ],
        chests: [
            supply(1, itemRef("iron-plate"), itemRef("iron-plate", "rare")),
            ...(via === null ? [] : [VIAS[via]]),
            { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            supply(4, gear),
        ],
        inserters: [
            arm(1, "chest 1", "machine 1"),
            ...(via === null ? [arm(2, "machine 1", out)] : [arm(2, "machine 1", "chest 2"), arm(3, "chest 2", out)]),
            ...more.inserters ?? [],
        ],
    });
}
