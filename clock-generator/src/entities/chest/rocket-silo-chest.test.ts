import { itemRef, type ItemRef } from "../../data/item-ref";
import { describe, expect, it } from "vitest";
import "../../data/factorio-data-file";
import { RocketSiloChest } from "./rocket-silo-chest";
import { askCorePart } from "../../../tests/core/core-part";

const silo = (config: Partial<Parameters<typeof RocketSiloChest.fromConfig>[0]> = {}, put_in: ItemRef[] = []) =>
    RocketSiloChest.fromConfig({ type: "rocket-silo", id: 1, ...config }, put_in);

describe("a rocket silo with no rocket built or craft run", () => {
    it("limits input ingredients at its crafting speed", () => {
        expect(silo().input_limits.get({ name: "processing-unit", quality: "normal" })?.quantity).toBe(2);
        expect(silo({crafting_speed: 10}).input_limits.get({ name: "rocket-fuel", quality: "normal" })?.quantity).toBe(5);
        expect(silo({recipe_quality: "rare"}).toInput({ name: "processing-unit", quality: "normal" })).toBe(false);
    });

    it("matches the full recipe ingredient key and uses base item weight for cargo", () => {
        const chest = silo({ recipe_quality: "uncommon" }, [itemRef("low-density-structure"), itemRef("low-density-structure", "uncommon"), itemRef("iron-gear-wheel", "uncommon")]);
        expect(chest.toInput({ name: "low-density-structure", quality: "normal" })).toBe(false);
        expect(chest.toInput({ name: "low-density-structure", quality: "uncommon" })).toBe(true);
        expect(chest.input_limits.get({ name: "low-density-structure", quality: "uncommon" })?.item).toEqual({ name: "low-density-structure", quality: "uncommon" });
        expect(chest.getItemFilters()).toEqual([{ name: "low-density-structure", quality: "normal" }, { name: "iron-gear-wheel", quality: "uncommon" }]);
        expect(chest.getCapacity({ name: "iron-gear-wheel", quality: "uncommon" })).toBe(silo().getCapacity({ name: "iron-gear-wheel", quality: "normal" }));
    });

    it("lists only the items its rocket inventory gives", () => {
        expect(silo({}, [itemRef("iron-plate")]).getItemFilters()).toEqual([{ name: "iron-plate", quality: "normal" }]);
        const contents = [
            {item: itemRef("iron-plate"), count: 100}, {item: itemRef("copper-plate"), count: 40}, {item: itemRef("iron-gear-wheel"), count: 20},
            {item: itemRef("processing-unit"), count: 10}, {item: itemRef("low-density-structure"), count: 10}, {item: itemRef("rocket-fuel"), count: 10},
        ];
        expect(silo({contents}).getItemFilters()).toEqual([{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }, { name: "iron-gear-wheel", quality: "normal" }]);
        const config = {setpoint: {item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1},
            machines: [{id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0}],
            belts: [], inserters: [], chests: [{type: "rocket-silo", id: 1, contents}]};
        expect(() => askCorePart(config, [])).toThrow("a rocket silo's contents");
    });
});
