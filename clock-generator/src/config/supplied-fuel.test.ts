import { describe, expect, it } from "vitest";
import { validateInserterCoverage } from "./inserter-coverage-validator";
import { type Config, ConfigSchema } from "./schema";
import { machineFuelOf, withBurnedFuels } from "./supplied-fuel";

/**
 * A stone furnace making iron plates from an infinity chest of `stock`, through an inserter of `filters`, its plates
 * taken to a second infinity chest (the config of tests/core/burner-default-fuel.test.ts)
 */
function furnaceBuild(stock: readonly string[], options: { fuel?: string; filters?: string[] } = {}): Config {
    return ConfigSchema.parse({
        setpoint: { item: "iron-plate", items_per_second: 0.1, copies: 1 },
        machines: [{ id: 1, recipe: "iron-plate", crafting_speed: 1, productivity: 0, prototype: "stone-furnace", ...(options.fuel && { fuel: options.fuel }) }],
        belts: [],
        chests: [
            { type: "infinity-chest", id: 1, item_filter: stock.map(item_name => ({ item_name, request_count: 50 })) },
            { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", ...(options.filters && { filters: options.filters }) },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter" },
        ],
    });
}

const fuelOf = (config: Config) => machineFuelOf(config.machines[0], config);

describe("the fuel a burner machine burns", () => {
    it("is the first fuel the build supplies to it where it names none: the coal of its ore chest", () => {
        const config = furnaceBuild(["iron-ore", "coal"]);
        expect(fuelOf(config)).toBe("coal");
        expect(validateInserterCoverage(config)).toEqual([]);
    });

    it("is its burner's first fuel, wood, where the build supplies none, which the coverage check reports as missing", () => {
        const config = furnaceBuild(["iron-ore"]);
        expect(fuelOf(config)).toBe("wood");
        expect(validateInserterCoverage(config)).toMatchObject([{ kind: "missing_input_inserter", machine_id: 1, item_name: "wood", is_fuel: true }]);
    });

    it("is the one the machine names, whatever the build supplies", () => {
        expect(fuelOf(furnaceBuild(["iron-ore", "coal"], { fuel: "wood" }))).toBe("wood");
        expect(validateInserterCoverage(furnaceBuild(["iron-ore", "coal"], { fuel: "wood" })))
            .toMatchObject([{ kind: "missing_input_inserter", machine_id: 1, item_name: "wood", is_fuel: true }]);
        expect(fuelOf(furnaceBuild(["iron-ore", "coal", "wood"], { fuel: "coal" }))).toBe("coal");
        expect(() => fuelOf(furnaceBuild(["iron-ore"], { fuel: "iron-ore" }))).toThrow("Unsupported fuel iron-ore");
    });

    it("is the first of two supplied fuels in the game data's order, not the chest's and not the alphabet's", () => {
        // the data lists wood, coal, solid fuel, rocket fuel, nuclear fuel, carbon, ...
        expect(fuelOf(furnaceBuild(["iron-ore", "coal", "wood"]))).toBe("wood");
        expect(fuelOf(furnaceBuild(["iron-ore", "carbon", "coal"]))).toBe("coal");
    });

    it("leaves out what the inserter's filters leave out", () => {
        expect(fuelOf(furnaceBuild(["iron-ore", "wood", "coal"], { filters: ["iron-ore", "coal"] }))).toBe("coal");
    });

    it("comes from a belt lane, or from a car by its contents or what the build puts into it", () => {
        const base = furnaceBuild(["iron-ore"]);
        const onBelt: Config = {
            ...base,
            belts: [{ id: 1, type: "transport-belt", lanes: [{ ingredient: "coal", stack_size: 1, lane_end: { kind: "infinite" } }] }],
            inserters: [...base.inserters, { id: 3, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } }],
        };
        expect(fuelOf(onBelt)).toBe("coal");
        const fromCar = (car: object, more: Config["inserters"] = []): Config => ConfigSchema.parse({
            ...base,
            chests: [...base.chests!, { type: "car", id: 3, ...car }],
            inserters: [...base.inserters, { id: 3, source: { type: "chest", id: 3 }, sink: { type: "machine", id: 1 } }, ...more],
        });
        expect(fuelOf(fromCar({ contents: [{ slot: 1, item: "solid-fuel", count: 10 }] }))).toBe("solid-fuel");
        expect(fuelOf(fromCar({}, [{ id: 4, source: { type: "chest", id: 1 }, sink: { type: "chest", id: 3 } }]))).toBe("wood");
        const coal_chest = { type: "infinity-chest", id: 4, item_filter: [{ item_name: "coal", request_count: 50 }] };
        expect(fuelOf(ConfigSchema.parse({
            ...fromCar({}),
            chests: [...fromCar({}).chests!, coal_chest],
            inserters: [...fromCar({}).inserters, { id: 4, source: { type: "chest", id: 4 }, sink: { type: "chest", id: 3 } }],
        }))).toBe("coal");
    });

    it("is written into the config only where it is not the burner's first", () => {
        const supplied = furnaceBuild(["iron-ore", "coal"]);
        expect(withBurnedFuels(supplied).machines[0].fuel).toBe("coal");
        expect(supplied.machines[0].fuel).toBeUndefined();
        const unsupplied = furnaceBuild(["iron-ore"]);
        expect(withBurnedFuels(unsupplied)).toBe(unsupplied);
        const wood = furnaceBuild(["iron-ore", "wood", "coal"]);
        expect(withBurnedFuels(wood)).toBe(wood);
    });
});
