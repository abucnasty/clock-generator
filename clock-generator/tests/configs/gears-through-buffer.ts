import { parseConfigFromObject } from "../../src/config/config-browser";
import type { Config } from "../../src/config/schema";
import { itemRef } from "../../src/data/item-ref";

/**
 * A gear a second from plates that go through a car or a buffer chest: an inserter of each of `filler_hands` fills it, each from a
 * supply chest of its own, and a stack inserter with a hand of 16 empties it into the machine
 */
export function gearsThroughBuffer(buffer: "car" | "buffer-chest", filler_hands: readonly number[], productivity = 0): Config {
    const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel");
    const taker = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
    return parseConfigFromObject({
        format: 2,
        setpoint: { item: gear, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: gear, prototype: "assembling-machine-3", crafting_speed: 2, productivity }],
        belts: [],
        chests: [
            ...filler_hands.map((_, at) => ({ id: 10 + at, type: "infinity-chest", item_filter: [{ item_name: plate, request_count: 200 }] })),
            buffer === "car" ? { id: 2, type: buffer } : { id: 2, type: buffer, storage_size: 48, item_filter: plate },
            { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            ...filler_hands.map((hand, at) => ({ id: 10 + at, source: { type: "chest", id: 10 + at }, sink: { type: "chest", id: 2 },
                prototype: hand > 12 ? "stack-inserter" : "bulk-inserter", quality: "legendary", stack_size: hand })),
            { id: 2, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, ...taker },
            { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 }, ...taker },
        ],
    });
}
