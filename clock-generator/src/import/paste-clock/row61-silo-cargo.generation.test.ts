import { itemRef } from "../../data/item-ref";
import { expect, it } from "vitest";
import { ConfigSchema } from "../../config/schema";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { validateConfig } from "../../crafting/plan/validate-config";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { askCorePart, type PartHand, type PartStep } from "../../../tests/core/core-part";

const plate = itemRef("iron-plate");
const gears = itemRef("iron-gear-wheel");
const hand = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
const source = { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight" };
const chain = {
    setpoint: { item: gears, items_per_second: 4, copies: 1 },
    machines: [{ id: 1, prototype: "assembling-machine-3", quality: "legendary", recipe: { name: gears.name, quality: 'normal' as const }, crafting_speed: 3.125, productivity: 0 }],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: plate, stack_size: 4, lane_end: { kind: "dead_end" } }, { ingredient: null, stack_size: 4 }] }],
    inserters: [
        { ...hand, id: 1, source, sink: { type: "machine", id: 1 } },
        { ...hand, id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 } },
    ],
    chests: [{ id: 1, type: "buffer-chest", storage_size: 48, prototype: "steel-chest", item_filter: gears }],
};
const with_silo = ConfigSchema.parse({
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

it("checks and clocks the gear chain with cargo, and scores cargo separately from gears", () => {
    expect(() => validateConfig(with_silo, { logger: quiet })).not.toThrow();
    const clock = generateClockForConfig(with_silo, { logger: quiet, verify_as_built: true });
    expect(clock.stability_check.actual_output_items).toBeGreaterThan(0);
    expect(clock.clock_windows).toHaveProperty("inserter:7", expect.arrayContaining([expect.objectContaining({
        start: expect.any(Number), end: expect.any(Number),
    })]));
    const cycle = clock.simulation_duration.ticks;
    expect(clock.clock_windows["inserter:7"]).toEqual([{ start: 0, end: 7 }]);
    expect(cycle).toBeGreaterThan(8);
    const controlled = {
        ...with_silo,
        inserters: with_silo.inserters.map(arm => {
            const ranges = clock.clock_windows[`inserter:${arm.id}`];
            return ranges ? { ...arm, overrides: { enable_control: { mode: "CLOCKED", ranges, window_cycle_ticks: cycle } } } : arm;
        }),
    };
    const cargo = { container: "chest:3", item: plate };
    const steps: PartStep[] = [{ container: cargo }];
    for (let i = 0; i < Math.min(cycle * 2, 1200); i++) steps.push({ tick: {} });
    steps.push({ hand: { inserter: "inserter:7" } }, { container: cargo });
    const { answers } = askCorePart(controlled, steps, { configured_controls: true });
    const accepted = (answers.at(-2) as PartHand).dropped;
    const gain = Number(answers.at(-1)) - Number(answers[0]);
    expect(gain).toBeGreaterThan(0);
    expect(gain).toBe(accepted);
});
