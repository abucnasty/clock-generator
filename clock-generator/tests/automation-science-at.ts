import { parseConfigFromObject } from "../src/config/config-browser";
import type { Config } from "../src/config/schema";
import type { SetpointRate } from "../src/config/setpoint-rate";

/** Automation science (5 s) from one machine, with hands and lanes that carry more than it makes */
export function automationScienceAt(crafting_speed: number, items_per_second: SetpointRate): Config {
    const item = (name: string) => ({ name, quality: "normal" });
    const lane = (name: string) => ({ ingredient: item(name), stack_size: 4, sharing: "per_copy", lane_end: { kind: "infinite" } });
    return parseConfigFromObject({
        setpoint: { item: item("automation-science-pack"), copies: 1, items_per_second },
        machines: [{ id: 1, prototype: "assembling-machine-3", quality: "normal", recipe: item("automation-science-pack"), productivity: 0, crafting_speed }],
        inserters: [
            { source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 12, filters: [item("copper-plate")] },
            { source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 12, filters: [item("iron-gear-wheel")] },
            { source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 12, filters: [item("automation-science-pack")] },
        ],
        belts: [
            { id: 1, type: "turbo-transport-belt", lanes: [lane("copper-plate"), lane("iron-gear-wheel")] },
            { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: item("automation-science-pack"), stack_size: 4 }, { ingredient: item("automation-science-pack"), stack_size: 4 }] },
        ],
    });
}
