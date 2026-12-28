import { describe, expect, it } from "vitest";
import { at, belt, bioflux, buildOf, chest, jellynut, machine, on, supply, type Arm, type Rates } from "../../tests/crafting/by-product-builds";
import { configForSimulator } from "../crafting/plan/core-config";
import { validateConfig } from "../crafting/plan/validate-config";
import { targetRateMaxOf } from "../crafting/plan/max-rate";
import { itemRef, recipeRef } from "../data/item-ref";
import { withByProductLanes } from "./by-product-lanes";
import { withoutOutsideSupply } from "./outside-supply";
import { buildKeyOf } from "./pasted-build";
import { planRepeatedUnitConversion } from "./repeated-unit-conversion";
import type { PlanningConfig } from "./planning-period";
import type { Config } from "./schema";

const allRemoved = (id: number) => ({ id, type: "infinity-chest", remove_unfiltered_items: true, item_filter: [] });
const gives = (id: number, name: string) => ({ id, type: "infinity-chest", item_filter: [{ item_name: itemRef(name), request_count: 100 }] });

/** On one part of the period: the period of its own is over the limit, with any count of output swings */
const uranium = (rates: Rates): Config => ({ ...buildOf("uranium-238", 0.5, {
    machines: [machine(1, "uranium-processing", "centrifuge", 10)],
    belts: [supply(1, "uranium-ore"), belt(2, "uranium-238"), belt(3, "uranium-235", null, rates)],
    arms: [[on(1), at(1)], [at(1), on(2), "uranium-238"], [at(1), on(3), "uranium-235"]],
}), overrides: { lcm: 1 } as PlanningConfig["overrides"] });
const scrap = (rates: Rates, more: { machines?: object[]; belts?: object[]; arms?: Arm[] } = {}) => buildOf("iron-gear-wheel", 0.5, {
    machines: [machine(1, "scrap-recycling", "recycler", 2), ...more.machines ?? []],
    belts: [supply(1, "scrap"), belt(2, "iron-gear-wheel"), belt(3, "stone", "ice", rates), ...more.belts ?? []], chests: [allRemoved(9)],
    arms: [[on(1), at(1)], [at(1), on(2), "iron-gear-wheel"], [at(1), on(3), "stone", "ice"], [at(1), chest(9), "solid-fuel", "concrete", "battery", "steel-plate", "advanced-circuit"],
        [at(1), chest(9), "processing-unit", "copper-cable", "low-density-structure", "holmium-ore"], ...more.arms ?? []],
});
const circuits = (rates: Rates) => buildOf("processing-unit", 0.1, {
    machines: [machine(1, "electronic-circuit", "assembling-machine-3", 1.25), machine(2, "processing-unit", "assembling-machine-3", 1.25)],
    belts: [supply(1, "iron-plate"), supply(2, "copper-cable"), belt(3, "electronic-circuit", null, rates), supply(4, "advanced-circuit"), belt(5, "processing-unit")],
    arms: [[on(1), at(1)], [on(2), at(1)], [at(1), on(3)], [at(1), at(2)], [on(4), at(2)], [at(2), on(5)]],
});
/** Gears are the setpoint, and a jellynut machine beside them exports its seeds and its jelly */
const beside = (rates: Rates) => buildOf("iron-gear-wheel", 1, {
    machines: [machine(1, "jellynut-processing", "biochamber", 2), machine(2, "iron-gear-wheel", "assembling-machine-3", 1.25)],
    belts: [supply(1, "jellynut"), supply(2, "nutrients"), belt(3, "jelly", "jellynut-seed", rates), supply(4, "iron-plate"), belt(5, "iron-gear-wheel")],
    arms: [[on(1), at(1)], [on(2), at(1)], [at(1), on(3), "jelly"], [at(1), on(3), "jellynut-seed"], [on(4), at(2)], [at(2), on(5)]],
});
const twoMakers = (rates: Rates) => scrap(rates, {
    machines: [machine(2, "stone-furnace-recycling", "recycler", 2)], belts: [supply(4, "stone-furnace")], arms: [[on(4), at(2)], [at(2), on(3), "stone"]],
});

const BY_PRODUCTS: [string, (rates: Rates) => Config, number[]][] = [
    ["jellynut seeds beside jelly", jellynut, [7.5]],
    ["jellynut seeds, bioflux from the jelly", bioflux, [7.5]],
    ["uranium-235 beside uranium-238", uranium, [7.5]],
    ["stone and ice from scrap, for gears", scrap, [75, 75]],
];
const DEMANDS: [string, (rates: Rates) => Config, number[]][] = [
    ["circuits of a processing unit build", circuits, [75]],
    ["seeds and jelly, the setpoint needs neither", beside, [75, 75]],
    ["stone of scrap and of a machine that makes only stone too", twoMakers, [1000]],
];
const read = (config: Config) => withByProductLanes(config).belts.map(it => [it.strategy, ...it.lanes.map(lane => "consumption_per_second" in lane ? lane.consumption_per_second : lane.lane_end?.kind)]);
const isDemand = (config: Config) => expect(withByProductLanes(config)).toBe(config);

describe("a by-product's lane, through Build check and the highest setpoint", () => {
    it.each(BY_PRODUCTS)("%s: a rate that is much too high changes nothing", (_, build, rates) => {
        const rated = build(rates);
        const given = structuredClone(rated);
        expect(() => validateConfig(rated)).not.toThrow();
        expect(targetRateMaxOf(rated)).toEqual(targetRateMaxOf(build([])));
        expect(targetRateMaxOf(rated)?.per_copy_per_second).toBeGreaterThan(0);
        expect(rated).toEqual(given);
    });

    it.each(DEMANDS)("%s: a small rate passes, one that is too high is refused", (_, build, rates) => {
        isDemand(build(rates));
        expect(() => validateConfig(build(rates.map(() => 0.01)))).not.toThrow();
        expect(() => validateConfig(build(rates))).toThrow(/No clock can hold this build's setpoint/);
    });
});

describe("which lanes are read as a by-product's", () => {
    it.each(BY_PRODUCTS)("%s", (_, build, rates) => {
        const lanes = withByProductLanes(build(rates)).belts.find((_belt, index) => build(rates).belts[index].strategy === "export")!;
        expect(lanes.strategy).toBe("normal");
        expect(lanes.lanes.slice(0, rates.length)).toEqual(rates.map((_rate, index) => ({ ingredient: build([]).belts.find(it => it.id === lanes.id)!.lanes[index].ingredient, stack_size: 4, lane_end: { kind: "infinite" } })));
    });

    it("takes the rate off the by-product's lane only, and leaves a lane without a rate as it is", () => {
        const both = (rates: Rates) => jellynut([], { belts: [belt(5, "jellynut-seed", "jelly", rates)], arms: [[at(1), on(5), "jellynut-seed"], [at(1), on(5), "jelly"]] });
        expect(read(both([7.5, 2]))[4]).toEqual(["export", "infinite", 2]);
        const dead_end = jellynut();
        dead_end.belts[3].lanes[0].lane_end = { kind: "dead_end" };
        isDemand(dead_end);
    });

    it("follows a loop of machines, what a machine burns, and the quality of the items", () => {
        const mash = (setpoint: string) => buildOf(setpoint, 0.1, {
            machines: [machine(1, "yumako-processing", "biochamber", 2), machine(2, "nutrients-from-yumako-mash", "biochamber", 2), machine(3, "jellynut-processing", "biochamber", 2)],
            belts: [supply(1, "yumako"), supply(2, "jellynut"), belt(3, "nutrients"), belt(4, "jelly"), belt(5, "yumako-seed", "jellynut-seed", [7.5, 7.5])],
            arms: [[on(1), at(1)], [at(1), at(2), "yumako-mash"], [at(2), on(3)], [on(3), at(1), "nutrients"], [on(3), at(2), "nutrients"], [on(3), at(3), "nutrients"], [on(2), at(3), "jellynut"],
                [at(3), on(4), "jelly"], [at(1), on(5), "yumako-seed"], [at(3), on(5), "jellynut-seed"]],
        });
        expect(read(mash("jelly"))[4]).toEqual(["normal", "infinite", "infinite"]);
        expect(read(mash("nutrients"))[4]).toEqual(["export", "infinite", 7.5]);

        const uncommon = (seed: "normal" | "uncommon") => {
            const config = jellynut([7.5], { setpoint: itemRef("jelly", "uncommon"), seed_filters: [itemRef("jellynut-seed", seed)] });
            config.machines[0].recipe = recipeRef("jellynut-processing", "uncommon");
            config.belts[3].lanes[0].ingredient = itemRef("jellynut-seed", seed);
            return config;
        };
        expect(read(uncommon("uncommon"))[3][0]).toBe("normal");
        isDemand(uncommon("normal"));
    });

    const drilled = { ...scrap([7.5]), drills: { configs: [{ id: 1, type: "big-mining-drill", mined_item_name: itemRef("stone"), target: { type: "belt", id: 3 } }] } } as unknown as Config;
    const destroyed = buildOf("scrap", 1, {
        machines: [machine(1, "scrap-recycling", "recycler", 2, { result_target: { type: "chest", id: 1 } })], chests: [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: itemRef("stone") }],
        belts: [supply(1, "scrap"), belt(2, "stone", null, [7.5])], arms: [[on(1), at(1)], [chest(1), on(2), "stone"]],
    });
    destroyed.setpoint.counts = "destroyed";
    it.each<[string, Config]>([
        ["goes through a chest", jellynut([7.5], { seed_filters: ["jelly"], chests: [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: itemRef("jellynut-seed") }], arms: [[at(1), chest(1), "jellynut-seed"], [chest(1), on(4)]] })],
        ["is taken in by a machine of the build", jellynut([7.5], { machines: [machine(2, "jellynut-seed-recycling", "recycler", 2)], arms: [[at(1), at(2), "jellynut-seed"]] })],
        ["is the main result of its recipe", jellynut([], { setpoint: "artificial-jellynut-soil", machines: [machine(2, "artificial-jellynut-soil", "assembling-machine-3", 1)], belts: [belt(5, "jelly", null, [7.5])],
            arms: [[at(1), on(5), "jelly"], [at(1), at(2), "jellynut-seed"]] })],
        ["comes with the main result, by a filter", jellynut([7.5], { seed_filters: ["jellynut-seed", "jelly"] })],
        ["comes with the main result, without filters", jellynut([7.5], { seed_filters: [] })],
        ["comes with an item that its machine does not make", jellynut([7.5], { seed_filters: ["jellynut-seed", "stone"] })],
        ["comes from a chest too", jellynut([7.5], { chests: [gives(1, "jellynut-seed")], arms: [[chest(1), on(4)]] })],
        ["comes from a drill too", drilled],
        ["is put there by no inserter", jellynut([7.5], { seed_filters: ["jelly"] })],
        ["is what a destroyed setpoint gives, through a chest", destroyed],
    ])("a demand stays one: the item %s", (_, config) => isDemand(config));

    it("a rate that the chest beside the machine makes a demand stays one where the build is read without that chest", () => {
        const config = jellynut([7.5], { chests: [gives(1, "jellynut-seed")], arms: [[chest(1), on(4)]] });
        const clocked = withoutOutsideSupply(config);
        expect(clocked.inserters).toHaveLength(4);
        isDemand(clocked);
        isDemand(withoutOutsideSupply(structuredClone(clocked)));
        // the rate reaches the core, which knows no mark
        expect(configForSimulator(clocked)).not.toHaveProperty("rates_are_demands");
        expect(configForSimulator(clocked).belts[3]).toMatchObject({ strategy: "export", lanes: [{ consumption_per_second: 7.5 }, {}] });
    });
});

describe("copies of a build with a by-product's lane", () => {
    it("passes Build check as two copies", () => {
        expect(() => validateConfig(jellynut([7.5], { copies: 2 }))).not.toThrow();
    });

    it("converts two units into copies, with the key and the rate of the build as it was given", () => {
        const written = jellynut([7.5], { units: 2 });
        const plan = planRepeatedUnitConversion(written);
        expect(plan).toMatchObject({ kind: "available", multiplicity: 2, sourceConfigKey: buildKeyOf(written) });
        if (plan.kind === "available") expect(plan.candidate.belts[3]).toEqual(written.belts[3]);
    });
});
