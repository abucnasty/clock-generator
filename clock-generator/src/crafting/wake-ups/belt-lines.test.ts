import { describe, expect, it } from "vitest";
import type { BeltPickupLayout } from "../../common/belt-pickup-layout";
import { ConfigSchema } from "../../config/schema";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { beltLinesOf } from "./belt-lines";

/** One or two inserters that take from a belt of iron plates and another lane into an assembling machine */
function linesOf(far: string | null, { layout, flows = false, filters = [] }: { layout?: BeltPickupLayout; flows?: boolean; filters?: string[] } = {}) {
    const item = (name: string) => ({ name, quality: "normal" });
    const lane = (name: string | null) => ({ ingredient: name === null ? null : item(name), stack_size: 4 });
    const lines = beltLinesOf(createEntityRegistryFromConfig(ConfigSchema.parse({
        setpoint: { item: item("electronic-circuit"), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: item("electronic-circuit"), crafting_speed: 1, productivity: 0 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ...lane("iron-plate"), ...(flows && { lane_end: { kind: "infinite" } }) }, lane(far)] }],
        inserters: [
            { id: 1, source: { type: "belt", id: 1, near_lane: 1, pickup_layout: layout }, sink: { type: "machine", id: 1 }, stack_size: 8, ...(filters.length > 0 && { filters: filters.map(item) }) },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 8 },
        ],
    })));
    return lines.get("inserter:1");
}

describe("the belt lines of an inserter", () => {
    it.each<BeltPickupLayout | undefined>([undefined, "front-entrance"])("are the two lanes of its belt, whatever its pickup: %s", layout => {
        expect(linesOf("copper-cable", { layout })?.map(({ line_id, speed, stack_size, flows }) => ({ line_id, speed, stack_size, flows }))).toEqual(
            [0, 1].map(index => ({ line_id: `belt:1:${index}`, speed: 32, stack_size: 4, flows: false })));
    });

    it("say of each lane whether it flows without a stop, which one without an item never does", () => {
        expect(linesOf("copper-cable", { flows: true })?.map(line => line.flows)).toEqual([true, false]);
        expect(linesOf(null)?.map(line => line.flows)).toEqual([false, false]);
    });

    it("have it as a taker on every lane with an item of its own, and of two with the same item on the nearer one", () => {
        const taken = (...of: Parameters<typeof linesOf>) => linesOf(...of)?.map(line => line.takers);
        expect(taken("copper-cable")).toEqual([["inserter:1"], ["inserter:1"]]);
        expect(taken("iron-plate")).toEqual([["inserter:1"], []]);
        expect(taken("copper-cable", { filters: ["copper-cable"] })).toEqual([[], ["inserter:1"]]);
    });
});
