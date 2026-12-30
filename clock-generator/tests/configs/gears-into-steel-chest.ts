import { parseConfigFromObject } from "../../src/config/config-browser";
import type { Config } from "../../src/config/schema";
import { itemRef } from "../../src/data/item-ref";

/**
 * 5/4 gears a second from a chest of plates into a steel chest that nothing empties, on an assembling machine 3 with no modules. Both
 * stack inserters have a hand of 16. A hand of plates makes 8 gears, over the 4 at which the machine takes no more
 * plates, so a hand of gears needs two hands of plates with the gears taken out between them
 */
export function gearsIntoSteelChest(): Config {
    const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel");
    const arm = { prototype: "stack-inserter", quality: "normal", stack_size: 16 };
    return parseConfigFromObject({
        format: 2,
        setpoint: { item: gear, items_per_second: { numerator: 5, denominator: 4 }, copies: 1 },
        machines: [{ id: 1, recipe: gear, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
        belts: [],
        chests: [
            { id: 1, type: "infinity-chest", item_filter: [{ item_name: plate, request_count: 100 }] },
            { id: 2, type: "buffer-chest", prototype: "steel-chest", storage_size: 48, item_filter: gear },
        ],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: [plate], ...arm },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, ...arm },
        ],
    });
}
