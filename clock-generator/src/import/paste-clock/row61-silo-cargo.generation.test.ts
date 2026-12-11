import { expect, it } from "vitest";
import { ConfigSchema } from "../../config/schema";
import { generateClockForConfig, validateConfig } from "../../crafting/generate-blueprint";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";

const plate = "iron-plate";
const gears = "iron-gear-wheel";
const hand = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
const source = { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight" };
const chain = {
    setpoint: { item: gears, items_per_second: 4, copies: 1 },
    machines: [{ id: 1, prototype: "assembling-machine-3", quality: "legendary", recipe: gears, crafting_speed: 3.125, productivity: 0 }],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: plate, stack_size: 4, lane_end: { kind: "dead_end" } }] }],
    inserters: [
        { ...hand, id: 1, source, sink: { type: "machine", id: 1 } },
        { ...hand, id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 } },
    ],
    chests: [{ id: 1, type: "buffer-chest", storage_size: 48, prototype: "steel-chest", item_filter: gears }],
};
const withSilo = ConfigSchema.parse({
    ...chain,
    inserters: [...chain.inserters, { ...hand, id: 7, source, sink: { type: "chest", id: 3 } }],
    chests: [...chain.chests, { id: 3, type: "rocket-silo", recipe_quality: "normal" }],
});

it("checks and clocks the gear chain alone", () => {
    const config = ConfigSchema.parse(chain);
    expect(() => validateConfig(config, { logger: quiet })).not.toThrow();
    const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
    expect(clock.stability_check.actual_output_items).toBeGreaterThan(0);
});

it("checks and scores gears with a silo cargo branch on the same belt", () => {
    expect(() => validateConfig(withSilo, { logger: quiet })).not.toThrow();
    const clock = generateClockForConfig(withSilo, { logger: quiet, verify_as_built: true });
    expect(clock.stability_check.actual_output_items).toBeGreaterThan(0);
});
