import { expect, it } from "vitest";
import { type Config, ConfigSchema } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";

const at = (end: string) => ({ type: end.split(" ")[0], id: Number(end.split(" ")[1]) });
const arm = (id: number, source: string, sink: string, more: object = {}) =>
    ({ id, source: at(source), sink: at(sink), prototype: "stack-inserter", quality: "legendary", stack_size: 16, ...more });
const only = (...names: string[]) => ({ filters: names.map(name => itemRef(name)) });
const stock = (id: number, ...names: string[]) => ({ id, type: "infinity-chest", item_filter: names.map(name => ({ item_name: itemRef(name), request_count: 100 })) });
const trash = { id: 9, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true };
const maker = (id: number, recipe: string, prototype: string, crafting_speed: number, more: object = {}) =>
    ({ id, recipe: itemRef(recipe), prototype, crafting_speed, productivity: 0, ...more });
const belt = (stack_size: number, ...names: (string | null)[]) => ({
    id: 1, type: "turbo-transport-belt",
    lanes: names.map(name => name === null ? { ingredient: null, stack_size } : { ingredient: itemRef(name), stack_size, lane_end: { kind: "dead_end" } }),
});
const beside = { source: { type: "belt", id: 1, near_lane: 1, pickup_layout: "side-straight" } };
const make = (item: string, items_per_second: number, machines: object[], belts: object[], chests: object[], inserters: object[]): Config =>
    ConfigSchema.parse({ format: 2, setpoint: { item: itemRef(item), items_per_second, copies: 1 }, machines, belts, chests: [...chests, trash], inserters });

const barrels = (hand: number) => make("water-barrel", 5, [maker(1, "water-barrel", "assembling-machine-3", 1.25)], [], [stock(1, "barrel")],
    [arm(1, "chest 1", "machine 1", { stack_size: hand }), arm(2, "machine 1", "chest 9")]);
const furnace = (...inputs: object[]) => make("iron-plate", 0.5, [maker(1, "iron-plate", "steel-furnace", 2, { fuel: itemRef("coal") })], [belt(2, "iron-ore", "coal")], [],
    [...inputs.map((more, index) => arm(index + 3, "belt 1", "machine 1", { ...beside, stack_size: 2, ...more })), arm(2, "machine 1", "chest 9", { stack_size: 2 })]);
const recycled = (recycles: string, item: string, items_per_second: number, ...inserters: object[]) => make(item, items_per_second, [maker(1, `${recycles}-recycling`, "recycler", 2), maker(2, item, "assembling-machine-3", 2)], [],
    [stock(1, recycles), stock(3, "iron-plate")], [arm(1, "chest 1", "machine 1"), ...inserters, arm(4, "machine 2", "chest 9")]);
const bacteria = (belts: object[], stocked: string[], more: object = {}) => make("iron-bacteria", 8,
    [maker(1, "iron-bacteria-cultivation", "biochamber", 10, { productivity: 50 })], belts, [stock(1, "bioflux", "nutrients", ...stocked)],
    [...["bioflux", "nutrients"].map((name, index) => arm(index + 1, "chest 1", "machine 1", only(name))),
        arm(3, "chest 1", "machine 1", { ...only("iron-bacteria"), ...more }), arm(4, "machine 1", "chest 9")]);

it.each([
    ["water barrels, with a hand over what the machine takes", barrels(16)],
    ["water barrels, with a hand of 8", barrels(8)],
    ["a furnace with ore and coal from one inserter", furnace({})],
    ["a furnace with an inserter each for ore and coal", furnace(only("iron-ore"), only("coal"))],
    ["a by-product straight into the next machine", recycled("electronic-circuit", "iron-gear-wheel", 1,
        arm(2, "machine 1", "machine 2", only("iron-plate")), arm(3, "machine 1", "chest 9", only("copper-cable")))],
    ["two by-products straight into the next machine", recycled("gun-turret", "automation-science-pack", 0.3,
        arm(2, "machine 1", "machine 2", only("iron-gear-wheel", "copper-plate")), arm(3, "machine 1", "chest 9", only("iron-plate")))],
    ["a main product straight into the next machine", recycled("electronic-circuit", "electronic-circuit", 1,
        arm(2, "machine 1", "machine 2", only("copper-cable")), arm(3, "machine 1", "chest 9", only("iron-plate")), arm(5, "chest 3", "machine 2"))],
    ["bacteria from a chest", bacteria([], ["iron-bacteria"])],
    ["bacteria from a belt", bacteria([belt(4, "iron-bacteria", null)], [], beside)],
])("%s: the build has clocks", (_, config) => {
    const { alternatives } = generateClockAlternatives(config, { logger: quiet });
    expect(alternatives.length).toBeGreaterThan(0);
    for (const { result, verdict } of alternatives) {
        expect(Object.values(result.clock_windows).flat().length).toBeGreaterThan(0);
        expect(["stable", "unstable"]).toContain(verdict);
    }
});
