import { describe, test, expect } from "vitest"
import { RecipeMetadata, amountIgnoredByProductivity, expectedAmount } from "./recipe-metadata"
import { Ingredient } from "../../../data/factorio-data-types"
import { itemRef, sameItem, type ItemRef } from "../../../data/item-ref"

describe("Recipe Metadata", () => {

    const filterToOnlyIngredientProps = (ingredient: Ingredient<ItemRef>) => {
        return {
            type: ingredient.type,
            name: ingredient.name,
            amount: ingredient.amount
        }
    }

    test("creates recipe metadata from recipe name", () => {
        const recipe_metadata = RecipeMetadata.fromRecipeName("iron-gear-wheel")
        expect(recipe_metadata.name).toBe("iron-gear-wheel")
    })

    test("reads the fixed fluid output of iron ore melting", () => {
        let output: ItemRef | string
        try { output = RecipeMetadata.fromRecipeName("iron-ore-melting").output.name }
        catch (error) { output = String(error) }
        expect(output).toEqual(itemRef("molten-iron"))
    })

    test("throws an error for unknown recipe", () => {
        expect(() => RecipeMetadata.fromRecipeName("unknown-recipe")).toThrowError("Recipe \"unknown-recipe\" (normal quality) is not in the game data")
    })

    test("retrieves ingredients correctly", () => {
        const recipe_metadata = RecipeMetadata.fromRecipeName("iron-gear-wheel")
        const ingredients = [...recipe_metadata.inputs_per_craft.values()]
        
        expect(ingredients.map(filterToOnlyIngredientProps)).toEqual([
            { type: "item", name: itemRef("iron-plate"), amount: 2 }
        ])
    })

    test("filters out fluid ingredients", () => {
        const recipe_metadata = RecipeMetadata.fromRecipeName("plastic-bar")
        const ingredients = [...recipe_metadata.inputs_per_craft.values()]
        expect(ingredients.map(filterToOnlyIngredientProps)).toEqual([
            { type: "item", name: itemRef("coal"), amount: 1 }
        ])
        expect(ingredients.map(it => it.name)).not.toContainEqual(itemRef("petroleum-gas"))
    })

    test("uses default energy required if not specified", () => {
        const recipe_metadata = RecipeMetadata.fromRecipeName("iron-gear-wheel")
        expect(recipe_metadata.energy_required).toBe(0.5)
    })

    describe("amount ignored by productivity", () => {
        const result = (extras: object): Ingredient => ({ type: "item", name: "test-item", amount: 1, ...extras } as Ingredient)

        test("is 0 for a result that sets neither field", () => {
            expect(amountIgnoredByProductivity(result({}))).toBe(0)
        })

        test("defaults to ignored_by_stats when ignored_by_productivity is missing", () => {
            expect(amountIgnoredByProductivity(result({ amount: 3, ignored_by_stats: 2 }))).toBe(2)
        })

        test("an ignored_by_productivity that is set wins over ignored_by_stats", () => {
            expect(amountIgnoredByProductivity(result({ amount: 3, ignored_by_stats: 2, ignored_by_productivity: 1 }))).toBe(1)
            expect(amountIgnoredByProductivity(result({ amount: 3, ignored_by_stats: 2, ignored_by_productivity: 0 }))).toBe(0)
        })

        test("never exceeds what a craft yields on average", () => {
            const chunk = result({ independent_probability: 0.3, ignored_by_stats: 1 })
            expect(amountIgnoredByProductivity(chunk)).toBeCloseTo(expectedAmount(chunk))
            expect(amountIgnoredByProductivity(chunk)).toBeCloseTo(0.3)
        })

        test("a result the recipe data gives only ignored_by_stats is not multiplied by productivity", () => {
            const chunk = RecipeMetadata.fromRecipeName("metallic-asteroid-crushing").outputs
                .find(it => sameItem(it.name, itemRef("metallic-asteroid-chunk")))
            expect(chunk).toBeDefined()
            expect(chunk).toMatchObject({ ignored_by_stats: 1 })
            expect(chunk).not.toHaveProperty("ignored_by_productivity")
            expect(amountIgnoredByProductivity(chunk!)).toBeCloseTo(expectedAmount(chunk!))
        })
    })
})
