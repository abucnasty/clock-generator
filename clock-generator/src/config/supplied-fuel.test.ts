import { type ItemRef, itemRef as fixtureItem } from '../data/item-ref';
import { describe, expect, it } from "vitest";
import { validateInserterCoverage } from "./inserter-coverage-validator";
import { type Config, ConfigSchema } from "./schema";
import { machineFuelOf, withBurnedFuels } from "./supplied-fuel";

/**
 * A stone furnace making iron plates from an infinity chest of `stock`, through an inserter of `filters`, its plates
 * taken to a second infinity chest (the config of tests/core/burner-default-fuel.test.ts)
 */
function furnaceBuild(stock: readonly (string | ItemRef)[], options: { fuel?: string | ItemRef; filters?: string[] } = {}): Config {
    const itemOf = (item: string | ItemRef) => typeof item === "string" ? fixtureItem(item) : item;
    return ConfigSchema.parse({
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 0.1, copies: 1 },
        machines: [{ id: 1, recipe: { name: "iron-plate", quality: 'normal' as const }, crafting_speed: 1, productivity: 0, prototype: "stone-furnace", ...(options.fuel && { fuel: itemOf(options.fuel) }) }],
        belts: [],
        chests: [
            { type: "infinity-chest", id: 1, item_filter: stock.map(item => ({ item_name: itemOf(item), request_count: 50 })) },
            { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", ...(options.filters && { filters: options.filters.map(name => fixtureItem(name)) }) },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter" },
        ],
    });
}

const fuelOf = (config: Config) => machineFuelOf(config.machines[0], config);

describe("the fuel a burner machine burns", () => {
    it("is the first fuel the build supplies to it where it names none: the coal of its ore chest", () => {
        const config = furnaceBuild(["iron-ore", "coal"]);
        expect(fuelOf(config)).toEqual({ name: "coal", quality: "normal" });
        expect(validateInserterCoverage(config)).toEqual([]);
    });

    it("is its burner's first fuel, wood, where the build supplies none, which the coverage check reports as missing", () => {
        const config = furnaceBuild(["iron-ore"]);
        expect(fuelOf(config)).toEqual({ name: "wood", quality: "normal" });
        expect(validateInserterCoverage(config)).toMatchObject([{ kind: "missing_input_inserter", machine_id: 1, item_name: { name: "wood", quality: "normal" }, is_fuel: true }]);
    });

    it("is the one the machine names, whatever the build supplies", () => {
        expect(fuelOf(furnaceBuild(["iron-ore", "coal"], { fuel: "wood" }))).toEqual({ name: "wood", quality: "normal" });
        expect(validateInserterCoverage(furnaceBuild(["iron-ore", "coal"], { fuel: "wood" })))
            .toMatchObject([{ kind: "missing_input_inserter", machine_id: 1, item_name: { name: "wood", quality: "normal" }, is_fuel: true }]);
        expect(fuelOf(furnaceBuild(["iron-ore", "coal", "wood"], { fuel: "coal" }))).toEqual({ name: "coal", quality: "normal" });
        expect(() => fuelOf(furnaceBuild(["iron-ore"], { fuel: "iron-ore" }))).toThrow("Unsupported fuel iron-ore");
    });

    it("is the first of two supplied fuels in the game data's order, not the chest's and not the alphabet's", () => {
        // the data lists wood, coal, solid fuel, rocket fuel, nuclear fuel, carbon, ...
        expect(fuelOf(furnaceBuild(["iron-ore", "coal", "wood"]))).toEqual({ name: "wood", quality: "normal" });
        expect(fuelOf(furnaceBuild(["iron-ore", "carbon", "coal"]))).toEqual({ name: "coal", quality: "normal" });
    });

    it("leaves out what the inserter's filters leave out", () => {
        expect(fuelOf(furnaceBuild(["iron-ore", "wood", "coal"], { filters: ["iron-ore", "coal"] }))).toEqual({ name: "coal", quality: "normal" });
    });

    const legendary_coal = fixtureItem("coal", "legendary");

    it("is a fuel of a higher quality where no normal one reaches it", () => {
        const config = furnaceBuild(["iron-ore", legendary_coal]);
        expect(fuelOf(config)).toEqual(legendary_coal);
        expect(validateInserterCoverage(config)).toEqual([]);
        expect(withBurnedFuels(config).machines[0].fuel).toEqual(legendary_coal);
        expect(fuelOf(furnaceBuild(["iron-ore", legendary_coal, fixtureItem("solid-fuel", "uncommon")]))).toEqual(fixtureItem("solid-fuel", "uncommon"));
    });

    it("stays the normal fuel where fuels of a higher quality reach it too", () => {
        expect(fuelOf(furnaceBuild(["iron-ore", legendary_coal, fixtureItem("wood", "legendary"), "coal"]))).toEqual(fixtureItem("coal"));
    });

    it("is the quality that the machine names", () => {
        const config = furnaceBuild(["iron-ore", "coal", legendary_coal], { fuel: legendary_coal });
        expect(fuelOf(config)).toEqual(legendary_coal);
        expect(validateInserterCoverage(config)).toEqual([]);
        expect(validateInserterCoverage(furnaceBuild(["iron-ore", "coal"], { fuel: legendary_coal })))
            .toMatchObject([{ kind: "missing_input_inserter", machine_id: 1, item_name: legendary_coal, is_fuel: true }]);
    });

    it("comes from a belt lane, or from a car by its contents or what the build puts into it", () => {
        const base = furnaceBuild(["iron-ore"]);
        const on_belt: Config = {
            ...base,
            belts: [{ id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "coal", quality: "normal" }, stack_size: 1, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 1 }] }],
            inserters: [...base.inserters, { id: 3, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } }],
        };
        expect(fuelOf(on_belt)).toEqual({ name: "coal", quality: "normal" });
        const fromCar = (car: object, more: Config["inserters"] = []): Config => ConfigSchema.parse({
            ...base,
            chests: [...base.chests!, { type: "car", id: 3, ...car }],
            inserters: [...base.inserters, { id: 3, source: { type: "chest", id: 3 }, sink: { type: "machine", id: 1 } }, ...more],
        });
        expect(fuelOf(fromCar({ contents: [{ slot: 1, item: { name: "solid-fuel", quality: "normal" }, count: 10 }] }))).toEqual({ name: "solid-fuel", quality: "normal" });
        expect(fuelOf(fromCar({}, [{ id: 4, source: { type: "chest", id: 1 }, sink: { type: "chest", id: 3 } }]))).toEqual({ name: "wood", quality: "normal" });
        const coal_chest = { type: "infinity-chest", id: 4, item_filter: [{ item_name: { name: "coal", quality: "normal" }, request_count: 50 }] };
        expect(fuelOf(ConfigSchema.parse({
            ...fromCar({}),
            chests: [...fromCar({}).chests!, coal_chest],
            inserters: [...fromCar({}).inserters, { id: 4, source: { type: "chest", id: 4 }, sink: { type: "chest", id: 3 } }],
        }))).toEqual({ name: "coal", quality: "normal" });
    });

    it("uses inserted solid fuel while a drill places coal into ingredients only", () => {
        const config = furnaceBuild(["iron-ore", "solid-fuel"]);
        config.drills = { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, speed_bonus: 0, productivity: 0, target: { type: "machine", id: 1 } }] };
        expect(fuelOf(config)).toEqual({ name: "solid-fuel", quality: "normal" });
        expect(validateInserterCoverage(config)).toEqual([]);
        config.machines[0].fuel = { name: "coal", quality: "normal" };
        expect(validateInserterCoverage(config)).toMatchObject([{ item_name: { name: "coal", quality: "normal" }, is_fuel: true }]);
        config.drills.configs[0].mined_item_name = { name: "iron-ore", quality: "normal" };
        config.machines[0].fuel = { name: "solid-fuel", quality: "normal" };
        config.inserters[0].filters = [{ name: "solid-fuel", quality: "normal" }];
        expect(validateInserterCoverage(config)).toEqual([]);
    });

    it.each(["slot", "inserter"])("requires stock behind the %s filter before selecting wood ahead of coal", filter => {
        const base = furnaceBuild(["iron-ore"]);
        const config = ConfigSchema.parse({
            ...base,
            belts: [{ id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "iron-ore", quality: "normal" }, stack_size: 1 }, { ingredient: null, stack_size: 1 }] }],
            chests: [...base.chests!, { id: 3, type: "car", contents: [{ slot: 2, item: { name: "coal", quality: "normal" }, count: 10 }],
                slot_filters: filter === "slot" ? [{ slot: 1, item: fixtureItem('wood') }] : [] }],
            inserters: [
                { ...base.inserters[0], source: { type: "belt", id: 1 } }, base.inserters[1],
                { id: 3, source: { type: "chest", id: 3 }, sink: { type: "machine", id: 1 } },
                { id: 4, source: { type: "chest", id: 1 }, sink: { type: "chest", id: 3 }, filters: filter === "inserter" ? [fixtureItem('wood')] : [] },
            ],
        });
        expect(fuelOf(config)).toEqual({ name: "coal", quality: "normal" });
    });

    it("keeps direct recipe ingredients separate from the fuel slot when the same item can fill both", () => {
        const config = furnaceBuild(["coal"]);
        config.machines[0].recipe = { name: "wooden-chest", quality: 'normal' };
        config.machines.push({ id: 2, prototype: "recycler", recipe: { name: "wooden-chest-recycling", quality: 'normal' as const }, crafting_speed: 1, productivity: 0,
            result_target: { type: "machine", id: 1 } });
        const missing = () => validateInserterCoverage(config).filter(issue => issue.machine_id === 1 && issue.kind === "missing_input_inserter");
        expect(fuelOf(config)).toEqual({ name: "coal", quality: "normal" });
        expect(missing()).toEqual([]);
        config.machines[0].fuel = { name: "wood", quality: "normal" };
        expect(missing()).toMatchObject([{ item_name: { name: "wood", quality: "normal" }, is_fuel: true }]);
    });

    it("can burn coal that a drill places in an upstream buffer, even with a return route to the buffer", () => {
        const base = furnaceBuild(["solid-fuel", "iron-ore"]);
        const buffer = { type: "buffer-chest", id: 3, storage_size: 1, item_filter: { name: "coal", quality: "normal" } };
        const config = ConfigSchema.parse({
            ...base, chests: [...base.chests!, buffer, { ...buffer, id: 4 }],
            inserters: [...base.inserters,
                { source: { type: "chest", id: 3 }, sink: { type: "machine", id: 1 } },
                { source: { type: "chest", id: 4 }, sink: { type: "chest", id: 3 } },
                { source: { type: "chest", id: 3 }, sink: { type: "chest", id: 4 } }],
        });
        expect(fuelOf(config)).toEqual({ name: "solid-fuel", quality: "normal" });
        config.drills = { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, speed_bonus: 0, productivity: 0, target: { type: "chest", id: 4 } }] };
        expect(fuelOf(config)).toEqual({ name: "coal", quality: "normal" });
    });

    it("is the uncommon nutrients that a machine makes for a biochamber, as it is the normal ones", () => {
        const configFor = (qualified: boolean) => ConfigSchema.parse({
            setpoint: { item: { name: "bioflux", quality: "normal" }, items_per_second: 0.1, copies: 1 },
            belts: [],
            machines: [
                { id: 1, recipe: { name: "nutrients-from-spoilage", quality: qualified ? "uncommon" : "normal" }, crafting_speed: 1, productivity: 0 },
                { id: 2, recipe: { name: "bioflux", quality: 'normal' as const }, crafting_speed: 1, productivity: 0, prototype: "biochamber" },
            ],
            chests: [
                { id: 1, type: "infinity-chest", item_filter: [{ item_name: fixtureItem('spoilage', qualified ? 'uncommon' : 'normal'), request_count: 100 }] },
                { id: 2, type: "infinity-chest", item_filter: ["yumako-mash", "jelly"].map(name => ({ item_name: fixtureItem(name), request_count: 100 })) },
                { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
                { source: { type: "machine", id: 1 }, sink: { type: "machine", id: 2 } },
                ...["yumako-mash", "jelly"].map(item => ({ source: { type: "chest", id: 2 }, sink: { type: "machine", id: 2 }, filters: [fixtureItem(item)] })),
                { source: { type: "machine", id: 2 }, sink: { type: "chest", id: 3 } },
            ],
        });
        expect(validateInserterCoverage(configFor(false))).toEqual([]);
        expect(validateInserterCoverage(configFor(true))).toEqual([]);
        for (const quality of ["normal", "uncommon"] as const) {
            const config = configFor(quality !== "normal");
            expect(machineFuelOf(config.machines[1], config)).toEqual(fixtureItem("nutrients", quality));
        }
    });

    it("is written into the config only where it is not the burner's first", () => {
        const supplied = furnaceBuild(["iron-ore", "coal"]);
        expect(withBurnedFuels(supplied).machines[0].fuel).toEqual({ name: "coal", quality: "normal" });
        expect(supplied.machines[0].fuel).toBeUndefined();
        const unsupplied = furnaceBuild(["iron-ore"]);
        expect(withBurnedFuels(unsupplied)).toBe(unsupplied);
        const wood = furnaceBuild(["iron-ore", "wood", "coal"]);
        expect(withBurnedFuels(wood)).toBe(wood);
    });
});
