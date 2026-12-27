import { parseConfigFromObject } from "../../src/config/config-browser";
import type { Config } from "../../src/config/schema";
import { itemRef } from "../../src/data/item-ref";

const endOf = (key: string) => {
    const [type, id] = key.split(":");
    return { type, id: Number(id) };
};

/**
 * Two gears a second from plates that inserters pass around a ring. Chests 1 and 11 stock plates, chests 2 to 5 are steel
 * chests, belt 1 has plates and machine 1 makes the gears. `arms`: each inserter's id with the ends it takes from and drops into.
 */
export function gearsThroughRing(arms: readonly (readonly [id: number, from: string, to: string])[]): Config {
    const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel");
    const all = [...arms, [90, "machine:1", "chest:9"] as const];
    const is_used = (id: number) => all.some(([, from, to]) => [from, to].includes(`chest:${id}`));
    return parseConfigFromObject({
        format: 2,
        setpoint: { item: gear, items_per_second: 2, copies: 1 },
        machines: [{ id: 1, recipe: gear, prototype: "assembling-machine-3", crafting_speed: 5, productivity: 0 }],
        belts: all.some(it => it.includes("belt:1"))
            ? [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: plate, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }] : [],
        chests: [
            ...[1, 11].map(id => ({ id, type: "infinity-chest", item_filter: [{ item_name: plate, request_count: 100 }] })),
            ...[2, 3, 4, 5].map(id => ({ id, type: "buffer-chest", storage_size: 48, item_filter: plate })),
            { id: 9, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ].filter(({ id }) => is_used(id)),
        inserters: all.map(([id, from, to]) => ({ id, source: endOf(from), sink: endOf(to), prototype: "stack-inserter", quality: "legendary", stack_size: 16 })),
    });
}
