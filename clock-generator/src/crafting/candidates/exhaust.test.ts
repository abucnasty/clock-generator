import { describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema, type Config } from "../../config/schema";
import { ItemSet, itemRef } from "../../data/item-ref";
import { config_paths } from "../../config/config-paths";
import { fraction } from "../../data-types/fraction";
import { Entity } from "../../entities";
import { RecipeMetadata } from "../../entities/machine/recipe/recipe-metadata";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { TargetProductionRate } from "../generate/target-production-rate";
import { SIMULATION_BUDGET_TICKS } from "../plan/clock-window-cycle-limit";
import { EXHAUST_CHECK_WINDOW_CYCLES, EXHAUST_WINDOW_CYCLE_BUDGET_TICKS, sharedHandRefusal } from "./exhaust";
import { exhaustDecisionOf } from "../plan/allocation/exhaust";

describe("a destroyed target whose takers' hands come out whole in a period its container holds", () => {
    it("keeps the plan that simulates its period at a rate whose feed hands last no whole ticks (the overbeaconed ore voider at 639.22)", async () => {
        const voider = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_OVERBEACONED);
        const odd: Config = { ...voider, setpoint: { ...voider.setpoint, items_per_second: 639.22 } };
        const plan = OutputCyclePlan.create(TargetProductionRate.fromConfig(odd.setpoint), createEntityRegistryFromConfig(odd), odd, fraction(1), {});
        expect(plan.exhaust).toBeUndefined();
    });

    it("keeps the plan that simulates its period (the ore voider)", async () => {
        const voider = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED);
        const registry = createEntityRegistryFromConfig(voider);
        const plan = OutputCyclePlan.create(TargetProductionRate.fromConfig(voider.setpoint), registry, voider, fraction(1), voider.overrides ?? {});
        expect(plan.exhaust).toBeUndefined();
        expect(plan.total_duration_ticks.toDecimal()).toBe(12);
    });
});

describe("the simulator budgets", () => {
    it("fit the check periods of the longest result windows period in one simulated run", () => {
        // 20 check window cycles x 24,000 ticks = 480,000 < 500,000
        expect(EXHAUST_CHECK_WINDOW_CYCLES * EXHAUST_WINDOW_CYCLE_BUDGET_TICKS).toBe(480_000);
        expect(EXHAUST_CHECK_WINDOW_CYCLES * EXHAUST_WINDOW_CYCLE_BUDGET_TICKS).toBeLessThan(SIMULATION_BUDGET_TICKS);
    });
});

describe("an inserter taking several of a placed machine's results", () => {
    const shared = new ItemSet([itemRef("processing-unit"), itemRef("low-density-structure")]);
    const scrap_results = RecipeMetadata.fromRecipeName("scrap-recycling").outputs.map(output => output.name);
    const says = (where: string) => `Inserter 7 takes processing unit and low density structure out of ${where}. `
        + "An inserter that holds part of a hand of one of them takes only more of that one, so the others pile up in "
        + `${where}, and once it is full the one it waits for cannot come in: the build stops for good. Give each result an `
        + "inserter of its own. An inserter whose filters the clock sets by signal would not wait; such a clock is not planned yet.";

    function recycler(type: "rocket-silo" | "cargo-wagon" | "car" | "tank", peer = false, combined = true) {
        const supply = { type: "infinity-chest", id: 11, item_filter: [{ item_name: { name: "scrap", quality: "normal" }, request_count: 100 }] };
        const target = { type, id: 14, ...(type === "rocket-silo" && { recipe_quality: "uncommon" }) };
        const sink = { type: "infinity-chest", id: 15, item_filter: [], remove_unfiltered_items: true };
        const separate = (combined ? scrap_results.filter(item => !shared.has(item)) : scrap_results)
            .map((item, index) => ({ id: 20 + index, source: { type: "chest", id: 14 }, sink: { type: "chest", id: 15 }, filters: [item] }));
        return ConfigSchema.parse({
            setpoint: { item: { name: "scrap", quality: "normal" }, items_per_second: 2, copies: 1, counts: "destroyed" },
            machines: [{ id: 1, recipe: { name: "scrap-recycling", quality: 'normal' as const }, productivity: 0, crafting_speed: 0.5, prototype: "recycler",
                result_target: { type: "chest", id: 14 } }],
            belts: [],
            chests: [supply, target, sink, ...(peer ? [{ ...target, id: 16 }] : [])],
            inserters: [
                { id: 2, source: { type: "chest", id: 11 }, sink: { type: "machine", id: 1 }, filters: [{ name: "scrap", quality: "normal" }] },
                ...separate,
                ...(combined ? [{ id: 7, source: { type: "chest", id: 14 }, sink: { type: "chest", id: 15 }, filters: [...shared] }] : []),
            ],
        });
    }

    it.each([
        ["rocket-silo", false, "the rocket silo"],
        ["cargo-wagon", false, "the cargo wagon"],
        ["cargo-wagon", true, "the cargo wagon (cargo wagon 14)"],
        ["car", true, "the car (car 14)"],
        ["tank", false, "the tank"],
    ] as const)("names the planner's %s target (alike peer: %s)", (type, peer, where) => {
        const config = recycler(type, peer);
        const registry = createEntityRegistryFromConfig(config);
        expect(() => exhaustDecisionOf(TargetProductionRate.fromConfig(config.setpoint), registry, config, {}))
            .toThrow(new Error(says(where)));
    });

    it("keeps the numbered fallback without a target entity and gives no refusal for separate takers", () => {
        const registry = createEntityRegistryFromConfig(recycler("cargo-wagon"));
        const entities = registry.getAll().filter(entity => entity.entity_id.id !== "chest:14");
        expect(sharedHandRefusal(entities.filter(Entity.isMachine)[0], { getAll: () => entities })).toBe(says("chest 14"));
        const separate = createEntityRegistryFromConfig(recycler("rocket-silo", false, false));
        expect(sharedHandRefusal(separate.getAll().filter(Entity.isMachine)[0], separate)).toBeNull();
    });
});

describe("the window of an inserter that takes several results out of the container", () => {
    // a recycler destroys circuits at 0.05 a second and places both results into a car; hands of 12
    function windowsOf(takers: string[][]) {
        const item = itemRef("electronic-circuit");
        const config = ConfigSchema.parse({
            setpoint: { item, items_per_second: 0.05, copies: 1, counts: "destroyed" },
            machines: [{ id: 1, recipe: { name: "electronic-circuit-recycling", quality: "normal" }, productivity: 0, crafting_speed: 0.5, prototype: "recycler",
                result_target: { type: "chest", id: 14 } }],
            belts: [],
            chests: [{ type: "infinity-chest", id: 11, item_filter: [{ item_name: item, request_count: 100 }] }, { type: "car", id: 14 },
                { type: "infinity-chest", id: 15, item_filter: [], remove_unfiltered_items: true }],
            inserters: [{ id: 2, source: { type: "chest", id: 11 }, sink: { type: "machine", id: 1 } },
                ...takers.map((names, index) => ({ id: 7 + index, prototype: "bulk-inserter", source: { type: "chest", id: 14 }, sink: { type: "chest", id: 15 },
                    filters: names.map(name => itemRef(name)) }))],
        });
        const decision = exhaustDecisionOf(TargetProductionRate.fromConfig(config.setpoint), createEntityRegistryFromConfig(config), config, {});
        if (decision.kind !== "result-windows") throw new Error("The results come in whole hands");
        return decision.plans[0].windows;
    }

    it("is made for the count of all of them, not of the first alone", () => {
        const [cable, plate] = windowsOf([["copper-cable"], ["iron-plate"]]);
        const [both] = windowsOf([["copper-cable", "iron-plate"]]);
        // 16 crafts: 12 cables and 4 plates on average
        expect([cable.expected_items, plate.expected_items, both.expected_items]).toEqual([12, 4, 16]);
        // at most 16 cables and 10 plates in all but 1 in 740 window cycles; both together less than the sum, as their spreads are independent
        expect([cable.items_at_level, plate.items_at_level]).toEqual([16, 10]);
        expect(both.items_at_level).toBeGreaterThan(cable.items_at_level);
        expect(both.items_at_level).toBeLessThan(16 + 10);
        // a part hand more for the second result
        expect(both.hands * both.hand - both.room_items).toBe(2 * (both.hand - 1));
        expect(cable.hands * cable.hand - cable.room_items).toBe(cable.hand - 1);
    });
});
