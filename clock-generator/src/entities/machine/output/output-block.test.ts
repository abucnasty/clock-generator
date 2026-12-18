import { askCorePart, inputLimitOf, type PartStep } from "../../../../tests/core/core-part";
import { describe, expect, it } from "vitest";
import { Machine } from "../machine";

/**
 * The cryogenic plant that makes plastic (1 s, 2 bars a craft, a stack of 100), at the two crafting speeds either side
 * of a block of a full stack. Seen in Factorio 2.1.21: at multiplier 50 the block is 100, a full stack, and the
 * plant takes no coal; at 51 the block is 102 and is never reached: the status says full output, and coal is taken up
 * to its insertion limit.
 */
for (const [speed, block, blocked] of [[42, 100, true], [42.5, 102, false]] as const) {
    it(`blocks at ${block} plastic bars at speed ${speed}`, () => {
        const machine = {id: 1, recipe: { name: "plastic-bar", quality: 'normal' as const }, crafting_speed: speed, productivity: 0};
        const config = {setpoint: {item: { name: "plastic-bar", quality: "normal" }, items_per_second: 1, copies: 1}, machines: [machine], belts: [], inserters: []};
        expect(Machine.fromConfig(machine).output.output_block?.ingredients_blocked_at).toBe(block);
        const steps: PartStep[] = [{set: {machine: "machine:1", item: { name: "plastic-bar", quality: "normal" }, quantity: 100}}, {blocked: {machine: "machine:1", item: { name: "coal", quality: "normal" }}}];
        const {build, answers} = askCorePart(config, steps);
        expect(answers.at(-1)).toBe(blocked);
        const limit = inputLimitOf(build, "machine:1", { name: "coal", quality: "normal" });
        expect(askCorePart(config, [...steps, {set: {machine: "machine:1", item: { name: "coal", quality: "normal" }, quantity: limit}},
            {blocked: {machine: "machine:1", item: { name: "coal", quality: "normal" }}}]).answers.at(-1)).toBe(true);
    });
}

// The rule follows the prototype's class (the RecipeSelection trait): a furnace prototype picks its recipe by what it is
// brought and blocks at the stack; a machine set to its recipe, or one without a prototype, at the overload multiplier
describe("the output block rule of a machine, by its prototype's class", () => {
    const blockOf = (prototype?: string, recipe = "stone-brick") => Machine.fromConfig({ id: 1, recipe: { name: recipe, quality: 'normal' as const }, crafting_speed: 10, productivity: 0,
        ...(prototype === undefined ? {} : { prototype }) }).output.output_block?.ingredients_blocked_at;

    it("is a full stack of 100 bricks for a furnace", () => {
        for (const prototype of ["stone-furnace", "steel-furnace", "electric-furnace"]) {
            expect(blockOf(prototype), prototype).toBe(100);
        }
    });

    // the recycler is a furnace-class prototype: its main result blocks at a stack of 50 iron ore, where the same recipe
    // on a machine set to it would block at the overload multiplier
    it("is a full stack of 50 iron ore for the recycler, the furnace class", () => {
        expect(blockOf("recycler", "iron-ore-recycling")).toBe(50);
        expect(blockOf(undefined, "iron-ore-recycling")).not.toBe(50);
    });

    // 3.2 s at speed 10: ceil(1.166 / (3.2 / 10)) + 1 = 5, one brick a craft
    it("is the overload multiplier times a craft for an assembling machine and a machine without a prototype", () => {
        expect(blockOf("assembling-machine-3")).toBe(5);
        expect(blockOf()).toBe(5);
    });
});
