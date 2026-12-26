import { expect, test,describe } from 'vitest'
import { Machine } from './machine'
import { RecipeMetadata } from './recipe'
import { MachineSpec } from './machine';
import { Ingredient } from '../../data/factorio-data-types';
import { itemRef, type ItemRef } from '../../data/item-ref';
import { fraction } from "../../data-types/fraction";
import { TICKS_PER_SECOND } from '../../data-types';
import { machineFactsOfEntity } from '../traits/machine-facts-of';


const createMachine = (recipe_name: string, metadata: Partial<MachineSpec> = {}): Machine => {
    const id = -1;
    return Machine.createMachine(id, {
        crafting_speed: 1,
        productivity: 0,
        recipe: RecipeMetadata.fromRecipeName(recipe_name),
        ...metadata,
    })
}

describe("Machine Entity", () => {
    test("serializes the exact output capacity without changing the numeric facts", () => {
        const machine = createMachine("iron-gear-wheel", { crafting_speed: 1.123456789, productivity: 50 });
        const rate = machine.output.production_rate.amount_per_second;
        const facts = JSON.parse(JSON.stringify(machineFactsOfEntity(machine)));
        expect(facts.output_rate_per_second).toBe(rate.toDecimal());
        expect(facts.output_rate_ratio).toEqual({ numerator: rate.get_numerator, denominator: rate.get_denominator });
    });

    test("creates a machine with the correct recipe metadata", () => {
        const machine = createMachine("iron-gear-wheel")
        expect(machine.metadata.recipe.name).toBe("iron-gear-wheel")
        
        const ingredients = [...machine.inputs.values()].map(input => input.ingredient)

        const expected_ingredients: Ingredient<ItemRef>[] = [
            { type: "item", name: itemRef("iron-plate"), amount: 2 }
        ]
        expect(ingredients.map(it => it.name)).toEqual(expected_ingredients.map(it => it.name))
        expect(ingredients.map(it => it.amount)).toEqual(expected_ingredients.map(it => it.amount))
    })

    test("throws an error for unknown recipe", () => {
        expect(() => createMachine("unknown-recipe")).toThrowError("Recipe \"unknown-recipe\" (normal quality) is not in the game data")
    })

    test("set crafting speed and productivity", () => {
        const machine = createMachine("iron-gear-wheel", {
            crafting_speed: 1,
            productivity: 100,
        })
        expect(machine.metadata.crafting_speed).toBe(1)
        expect(machine.metadata.productivity).toBe(100)
    })

    test("minimum overload multiplier is 2", () => {
        const machine = createMachine("iron-gear-wheel", {
            crafting_speed: 0.0001,
        })
        expect(machine.overload_multiplier.overload_multiplier).toBe(2)
    })

    test("sets overload multiplier based on crafting speed", () => {
        const machine = createMachine("iron-gear-wheel", {
            crafting_speed: 2,
        })
        expect(machine.overload_multiplier.overload_multiplier).toBe(6)
    })

    test("throws an error if crafting speed is 0 or negative", () => {
        expect(() => createMachine("iron-gear-wheel", { crafting_speed: 0 })).toThrow()
        expect(() => createMachine("iron-gear-wheel", { crafting_speed: -1 })).toThrow()
    })
})

describe("Machine Entity - Input Consumption Rates", () => {
    test("amount per craft is based on recipe ingredient amount", () => {
        const machine = createMachine("iron-gear-wheel", {
            crafting_speed: 1,
        })
        const iron_plate_input = machine.inputs.get({ name: "iron-plate", quality: "normal" })
        expect(iron_plate_input).toBeDefined()
        expect(iron_plate_input!.consumption_rate.amount_per_craft).toBe(machine.metadata.recipe.inputs_per_craft.get({ name: "iron-plate", quality: "normal" })!.amount)
    })

    test("calculates consumption rates per ingredient", () => {
        const machine = createMachine("iron-gear-wheel", {
            crafting_speed: 1,
        })
        const iron_plate_input = machine.inputs.get({ name: "iron-plate", quality: "normal" })
        expect(iron_plate_input).toBeDefined()
        const expected_rate_per_second = iron_plate_input!.ingredient.amount / machine.metadata.recipe.energy_required
        expect(iron_plate_input!.consumption_rate.rate_per_second).toStrictEqual(expected_rate_per_second)
        const expected_rate_per_tick = expected_rate_per_second / TICKS_PER_SECOND.toDecimal()
        expect(iron_plate_input!.consumption_rate.rate_per_tick).toStrictEqual(expected_rate_per_tick)
    })

    test("calculates consumption rates per ingredient based on crafting speed", () => {
        const crafting_speed = 30;
        const machine = createMachine("iron-gear-wheel", {
            crafting_speed,
        })
        const iron_plate_input = machine.inputs.get({ name: "iron-plate", quality: "normal" })
        expect(iron_plate_input).toBeDefined()
        const expected_rate_per_second = (iron_plate_input!.ingredient.amount / machine.metadata.recipe.energy_required) * crafting_speed
        expect(iron_plate_input!.consumption_rate.rate_per_second).toStrictEqual(expected_rate_per_second)
        const expected_rate_per_tick = expected_rate_per_second / TICKS_PER_SECOND.toDecimal()
        expect(iron_plate_input!.consumption_rate.rate_per_tick).toStrictEqual(expected_rate_per_tick)
    })

    test("handles recipes with multiple ingredients", () => {
        const machine = createMachine("advanced-circuit", {
            crafting_speed: 1,
        })
        const ingredients = Array.from(machine.inputs.values()).map(input => input.ingredient.name)
        expect(ingredients).toContainEqual({ name: "electronic-circuit", quality: "normal" })
        expect(ingredients).toContainEqual({ name: "plastic-bar", quality: "normal" })
        expect(ingredients).toContainEqual({ name: "copper-cable", quality: "normal" })

        const electronic_circuit_input = machine.inputs.get({ name: "electronic-circuit", quality: "normal" })
        expect(electronic_circuit_input).toBeDefined()
        const expected_electronic_circuit_rate_per_second = electronic_circuit_input!.ingredient.amount / machine.metadata.recipe.energy_required
        expect(electronic_circuit_input!.consumption_rate.rate_per_second).toStrictEqual(expected_electronic_circuit_rate_per_second)

        const plastic_bar_input = machine.inputs.get({ name: "plastic-bar", quality: "normal" })
        expect(plastic_bar_input).toBeDefined()
        const expected_plastic_bar_rate_per_second = plastic_bar_input!.ingredient.amount / machine.metadata.recipe.energy_required
        expect(plastic_bar_input!.consumption_rate.rate_per_second).toStrictEqual(expected_plastic_bar_rate_per_second)

        const copper_cable_input = machine.inputs.get({ name: "copper-cable", quality: "normal" })
        expect(copper_cable_input).toBeDefined()
        const expected_copper_cable_rate_per_second = copper_cable_input!.ingredient.amount / machine.metadata.recipe.energy_required
        expect(copper_cable_input!.consumption_rate.rate_per_second).toStrictEqual(expected_copper_cable_rate_per_second)
    })

    test("productivity does not affect input consumption rates", () => {
        const machine = createMachine("iron-gear-wheel", {
            crafting_speed: 1,
            productivity: 50,
        })
        const iron_plate_input = machine.inputs.get({ name: "iron-plate", quality: "normal" })
        expect(iron_plate_input).toBeDefined()
        const expected_rate_per_second = iron_plate_input!.ingredient.amount / machine.metadata.recipe.energy_required
        expect(iron_plate_input!.consumption_rate.rate_per_second).toStrictEqual(expected_rate_per_second)
    })
})

describe("Machine Entity - Output Production Rates", () => {
    test("amount per craft is based on recipe output amount and productivity", () => {
        const productivity = 50;
        const machine = createMachine("iron-gear-wheel", {
            crafting_speed: 1,
            productivity,
        })
        const output = machine.output;
        const base_amount = machine.metadata.recipe.output.amount;
        const expected_amount_per_craft = fraction(base_amount).multiply(1 + productivity / 100);
        expect(output.amount_per_craft).toStrictEqual(expected_amount_per_craft);
    })

    test.each([
        { recipe: "utility-science-pack", crafting_speed: 2, main: "2/7" },
        // a speed whose decimal is rounded up: the rate keeps its exact fraction, 3 packs times the speed over 21 seconds
        { recipe: "utility-science-pack", crafting_speed: 63.00781250000001, main: "6300781250000001/700000000000000" },
        // productivity ignores 40 of the 41 uranium-235, its main product
        { recipe: "kovarex-enrichment-process", crafting_speed: 40.3125, productivity: 50, main: "3569/128", by_product: "43/32" },
        // the seed is a by-product, by chance
        { recipe: "yumako-processing", crafting_speed: 109.475, main: "4379/20", by_product: "4379/2000" },
    ])("makes $recipe at the exact fraction of its speed and time", ({ main, by_product, recipe, ...metadata }) => {
        const [first, second] = createMachine(recipe, metadata).outputs.map(output => output.production_rate.amount_per_second.toString());
        expect([first, second]).toEqual([main, by_product]);
    })

    test("calculates production rates", () => {
        const productivity = 100;
        const machine = createMachine("iron-gear-wheel", {
            crafting_speed: 1,
            productivity,
        })
        const output = machine.output;
        const base_amount = machine.metadata.recipe.output.amount;
        const expected_amount_per_craft = Math.floor(base_amount * (1 + productivity / 100));
        const expected_rate_per_second = fraction(expected_amount_per_craft).divide(machine.metadata.recipe.energy_required)
        expect(output.production_rate.amount_per_second).toStrictEqual(expected_rate_per_second)
        const expected_rate_per_tick = expected_rate_per_second.divide(60)
        expect(output.production_rate.amount_per_tick).toStrictEqual(expected_rate_per_tick)
    })
})
describe("Biochamber", () => {
    test("reports fuel consumption and output blocking like a machine", () => {
        const biochamber = createMachine("nutrients-from-yumako-mash", { prototype: "biochamber", crafting_speed: 2, energy_consumption_bonus: 50 })
        expect(biochamber.fuel_consumption?.rate_per_second).toBeCloseTo(0.375)
        // 4s recipe at speed 2 = 2s per craft
        expect(biochamber.fuel_consumption?.amount_per_craft).toBeCloseTo(0.75)
        expect(machineFactsOfEntity(biochamber).fuel).toMatchObject({ item_name: { name: "nutrients", quality: "normal" }, energy_consumption_bonus: 50 })
        expect(biochamber.output.output_block?.held_limit).toBeGreaterThan(0)
    })

    test("machines without a burner have no fuel consumption", () => {
        expect(createMachine("iron-gear-wheel").fuel_consumption).toBeUndefined()
    })
})
