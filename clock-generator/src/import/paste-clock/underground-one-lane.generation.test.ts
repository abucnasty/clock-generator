import { expect, it } from "vitest";
import { pastedUndergroundOneLane, TAKER } from "../../../tests/import/paste-clock/underground-one-lane";
import { ConfigSchema } from "../../config/schema";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { itemRef } from "../../data/item-ref";

it.each([["entrance", "near"], ["entrance", "far"], ["exit", "near"], ["exit", "far"]] as const)("clocks a pasted legendary bulk inserter beside an underground %s, its plates on the %s lane", (end, lane) => {
    const build = pastedUndergroundOneLane({ prototype: "bulk-inserter", quality: "legendary", end, lane });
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
