import { expect, it } from "vitest";
import { pastedOneItem, TAKER } from "../../../tests/import/paste-clock/one-item";
import { ConfigSchema } from "../../config/schema";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { itemRef } from "../../data/item-ref";

it.each([
    ["legendary", "entrance", "near"], ["legendary", "entrance", "far"], ["legendary", "exit", "near"], ["legendary", "exit", "far"],
    ["rare", "straight", "near"], ["rare", "straight", "far"], ["rare", "entrance", "both"], ["rare", "exit", "both"],
    ["rare", "front-entrance", "both"], ["rare", "front-exit", "both", true], ["rare", "over-hood-exit", "far", true],
] as const)("clocks a pasted %s bulk inserter that takes plates: %s, %s", (quality, place, lanes, mirrored?: true) => {
    const build = pastedOneItem({ prototype: "bulk-inserter", quality, place, lanes, mirrored });
    const id = build.entities.find(entity => entity.entity_number === TAKER)?.row?.id;
    const items_per_second = 2;
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second, copies: 1 },
        machines: build.machines, belts: build.belts, inserters: build.inserters, chests: build.chests,
    });
    const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
    expect(clock.stability_check).toMatchObject({ holds: true, as_built: { holds: true } });
    expect(clock.stability_check.actual_output_items).toBe(items_per_second * clock.simulation_duration.seconds);
    expect(clock.clock_windows[`inserter:${id}`]?.length).toBeGreaterThan(0);
});
