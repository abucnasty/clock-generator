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
 * `joined`: inserter 5 drops onto belt 2, which a splitter joins to belt 1 before inserter 1, from chest 11 with these items or from another chest.
 * `idle`: chest 11 gives nothing.
 */
export function gearsThroughRing(arms: readonly (readonly [id: number, from: string, to: string])[], joined?: { item: string; request_count: number; from?: string }, idle = false): Config {
    const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel");
    const all = [...arms, ...(joined ? [[5, joined.from ?? "chest:11", "belt:2"] as const] : []), [90, "machine:1", "chest:9"] as const];
    const isUsed = (id: number) => all.some(([, from, to]) => [from, to].includes(`chest:${id}`));
    return parseConfigFromObject({
        format: 2,
        setpoint: { item: gear, items_per_second: 2, copies: 1 },
        machines: [{ id: 1, recipe: gear, prototype: "assembling-machine-3", crafting_speed: 5, productivity: 0 }],
        belts: all.some(it => it.includes("belt:1"))
            ? (joined ? [1, 2] : [1]).map(id => ({ id, type: "turbo-transport-belt", lanes: [{ ingredient: plate, stack_size: 4 }, { ingredient: null, stack_size: 4 }] })) : [],
        chests: [
            ...[1, 11].map(id => ({ id, type: "infinity-chest", item_filter: [id === 11 && joined ? { item_name: itemRef(joined.item), request_count: joined.request_count } : { item_name: plate, request_count: id === 11 && idle ? 0 : 100 }] })),
            ...[2, 3, 4, 5].map(id => ({ id, type: "buffer-chest", storage_size: 48, item_filter: plate })),
            { id: 9, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ].filter(({ id }) => isUsed(id)),
        inserters: all.map(([id, from, to]) => ({ id, source: { ...endOf(from), ...(joined && id === 1 && { splitter_feeds: [{ inserter: 5, belt: 2, lane: 1, item: plate }] }) }, sink: endOf(to), prototype: "stack-inserter", quality: "legendary", stack_size: 16 })),
    });
}
