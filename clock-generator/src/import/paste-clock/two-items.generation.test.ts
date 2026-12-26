import { expect, it } from "vitest";
import { pastedTwoItems, TAKER } from "../../../tests/import/paste-clock/two-items";
import { IN_LINE_PLACES } from "../../../tests/import/paste-clock/in-line";
import { ConfigSchema } from "../../config/schema";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { itemRef } from "../../data/item-ref";

it.each((["straight", "entrance", "exit", ...IN_LINE_PLACES] as const).flatMap(place => (["nutrients", "bioflux"] as const).map(near => [place, near] as const)))(
    "clocks a pasted legendary bulk inserter that takes nutrients and bioflux off the two lanes: %s, %s near", (place, near) => {
        const build = pastedTwoItems({ prototype: "bulk-inserter", quality: "legendary", place, near });
        const id = build.entities.find(entity => entity.entity_number === TAKER)?.row?.id;
        const items_per_second = 3;
        const config = ConfigSchema.parse({
            setpoint: { item: itemRef("plastic-bar"), items_per_second, copies: 1 },
            machines: build.machines, belts: build.belts, inserters: build.inserters, chests: build.chests,
        });
        const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        expect(clock.stability_check).toMatchObject({ holds: true, as_built: { holds: true } });
        expect(clock.stability_check.actual_output_items).toBe(items_per_second * clock.simulation_duration.seconds);
        expect(clock.clock_windows[`inserter:${id}`]?.length).toBeGreaterThan(0);
    });
