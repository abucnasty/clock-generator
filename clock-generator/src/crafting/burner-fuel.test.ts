import { describe, expect, it } from "vitest";
import { itemRef } from "../data/item-ref";
import { ConfigSchema } from "../config";
import { generateClockForConfig } from "./generate/generate-clock";
import { quiet } from "./generate-blueprint-test-helpers";

/** A steel furnace on iron plates: ore from one belt, coal from another, the plates out on a third; `fuel` its fuel member */
const furnaceBuild = (prototype: string, fuel: string | undefined, copies = 1) => ConfigSchema.parse({
    setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 0.3 * copies, copies },
    machines: [{ id: 1, recipe: { name: "iron-plate", quality: 'normal' as const }, productivity: 0, crafting_speed: 2, prototype, ...(fuel && { fuel: itemRef(fuel) }) }],
    inserters: [
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 1 },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 1 },
        { id: 3, source: { type: "belt", id: 3 }, sink: { type: "machine", id: 1 }, stack_size: 1 },
    ],
    belts: [
        { id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "iron-ore", quality: "normal" }, stack_size: 1, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 1 }] },
        { id: 2, type: "transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }] },
        { id: 3, type: "transport-belt", lanes: [{ ingredient: { name: "coal", quality: "normal" }, stack_size: 1, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 1 }] },
    ],
});

/** A stone furnace fed iron ore and coal from one infinity chest by an unfiltered inserter; `fuel` its fuel member */
const chestFedFurnace = (fuel?: string) => ConfigSchema.parse({
    setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 0.1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-plate", quality: 'normal' as const }, crafting_speed: 1, productivity: 0, prototype: "stone-furnace", ...(fuel && { fuel: itemRef(fuel) }) }],
    belts: [],
    chests: [
        { type: "infinity-chest", id: 1, item_filter: [{ item_name: { name: "iron-ore", quality: "normal" }, request_count: 100 }, { item_name: { name: "coal", quality: "normal" }, request_count: 50 }] },
        { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
    ],
    inserters: [
        { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter" },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter" },
    ],
});

// Every burner is fuelled from its energy source, so a build with a furnace on coal needs the fuel inserter its clock times
describe("a build with a burner furnace", () => {
    it("is clocked with the fuel inserter timed as a biochamber's is: the furnace burns the coal it is brought", () => {
        const result = generateClockForConfig(furnaceBuild("steel-furnace", "coal"), { logger: quiet, verify_as_built: true });
        expect(result.schedule).toBeDefined();
        expect(Object.keys(result.unplanned_inserter_clocks ?? {})).toEqual(["inserter:3"]);
    });

    it.each([1, 2, 2.5])("makes the same clock with coal omitted or named for %s copies", copies => {
        const omitted = furnaceBuild("steel-furnace", undefined, copies);
        const explicit = furnaceBuild("steel-furnace", "coal", copies);
        expect(omitted.machines[0]).not.toHaveProperty("fuel");
        expect(explicit.machines[0].fuel).toEqual({ name: "coal", quality: "normal" });
        const supplied = generateClockForConfig(omitted, { logger: quiet });
        const named = generateClockForConfig(explicit, { logger: quiet });
        expect(supplied.schedule).toBeDefined();
        expect(supplied.schedule).toEqual(named.schedule);
        expect(supplied.clock_windows).toEqual(named.clock_windows);
        expect(supplied.blueprint).toEqual(named.blueprint);
    });

    it("refuses direct coal placement into an iron-plate furnace even with inserted solid fuel", () => {
        const config = furnaceBuild("steel-furnace", undefined);
        config.belts[2].lanes[0].ingredient = { name: "solid-fuel", quality: "normal" };
        config.drills = { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, speed_bonus: 0, productivity: 0, target: { type: "machine", id: 1 } }] };
        const run = () => generateClockForConfig(config, { logger: quiet });
        const no_coal_ingredient = "Machine(machine:1, recipe=iron-plate) has no input for coal";
        expect(run).toThrow(no_coal_ingredient);
        config.machines[0].fuel = { name: "solid-fuel", quality: "normal" };
        expect(run).toThrow(no_coal_ingredient);
    });

    it("that names no fuel burns the coal its chest supplies: the clock is the one made with coal named", () => {
        const supplied = generateClockForConfig(chestFedFurnace(), { logger: quiet, verify_as_built: true });
        const named = generateClockForConfig(chestFedFurnace("coal"), { logger: quiet, verify_as_built: true });
        expect(supplied.schedule).toEqual(named.schedule);
        expect(supplied.clock_windows).toEqual(named.clock_windows);
        expect(supplied.blueprint).toEqual(named.blueprint);
    });
});
