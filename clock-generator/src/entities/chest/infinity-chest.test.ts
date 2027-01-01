import { expect, it } from "vitest";
import { askPartsOfConfig } from "../../../tests/core/core-part";
import { PartScenario } from "../../../tests/core/part-scenario";
import { ConfigSchema, type Config } from "../../config";
import { generateQuietClockAlternatives } from "../../crafting/alternatives/alternatives";
import { buildToNameOf } from "../../crafting/names/build-names";
import { configForSimulator } from "../../crafting/plan/core-config";
import { validateConfig } from "../../crafting/plan/validate-config";
import { itemRef } from "../../data/item-ref";
import { itemsPutInto } from "./items-put-into";

/** A filter list of an infinity chest: the count of each item */
const chest = (id: number, ...counts: [name: string, count: number][]) => ({ id, type: "infinity-chest",
    item_filter: counts.map(([name, request_count]) => ({ item_name: itemRef(name), request_count })) });
const arm = (id: number, source: [string, number], sink: [string, number], filters?: string[]) => ({ id, source: { type: source[0], id: source[1] },
    sink: { type: sink[0], id: sink[1] }, prototype: "stack-inserter", quality: "legendary", stack_size: 16, ...(filters && { filters: filters.map(name => itemRef(name)) }) });
/** Gears from the plates of chest 1 into chest 2 */
const gears = (chests: object[], ...more: object[]): Config => ConfigSchema.parse({
    setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 }, belts: [], chests,
    machines: [{ id: 1, recipe: itemRef("iron-gear-wheel"), prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
    inserters: [arm(1, ["chest", 1], ["machine", 1]), arm(2, ["machine", 1], ["chest", 2]), ...more],
});
const plates = chest(1, ["iron-plate", 100]);

it("makes a clock for a chest that removes the product, and the chest holds none after the run", () => {
    const config = gears([plates, chest(2, ["iron-gear-wheel", 0])]);
    expect(() => validateConfig(config)).not.toThrow();
    const generated = generateQuietClockAlternatives(config);
    expect(generated.alternatives[generated.selected_index]).toMatchObject({ verdict: "stable", assessment: { items_per_second: expect.closeTo(1, 6) } });
    expect(buildToNameOf(config).chests[1].holds).toEqual([]);

    const probe = new PartScenario(config);
    probe.advance(5_000);
    const hand = probe.hand("inserter:2"), gearsHeld = probe.quantity("chest:2", itemRef("iron-gear-wheel"));
    const room = probe.room("chest:2", itemRef("iron-gear-wheel"));
    probe.run();
    expect(hand().dropped).toBeGreaterThan(100);
    expect([gearsHeld(), room()]).toEqual([0, { full: false, room: "unbounded" }]);
});

it("supplies the item with a count and removes the item with a count of 0 in one chest", () => {
    const config = gears([chest(1, ["iron-gear-wheel", 0], ["iron-plate", 100])]);
    config.inserters[1].sink = { type: "chest", id: 1 };
    expect(() => validateConfig(config)).not.toThrow();
    const probe = new PartScenario(config);
    probe.advance(5_000);
    const [platesIn, gearsOut] = ["inserter:1", "inserter:2"].map(id => probe.hand(id));
    const held = ["iron-plate", "iron-gear-wheel"].map(name => probe.quantity("chest:1", itemRef(name)));
    probe.run();
    expect(platesIn().dropped).toBeGreaterThan(100);
    expect(gearsOut().dropped).toBeGreaterThan(100);
    expect(held.map(quantity => quantity())).toEqual([100, 0]);
    // an infinity chest that removes the item or has nothing filling it is refused clearly by its supply kind
    const refusalOf = (source: object) => { try { validateConfig(gears([source, chest(2, ["iron-gear-wheel", 1])])); return null; } catch (error) { return String(error); } };
    expect(refusalOf(chest(1, ["iron-plate", 0]))).toContain(
        "Infinity chest 1 is emptied, but it removes what it gets and supplies nothing. Set a count above 0 for the item it shall supply, or remove the inserter that empties it.",
    );
    expect(refusalOf(chest(1))).toContain(
        "Infinity chest 1 is emptied, and nothing in the build puts items into it. Add an inserter, a drill or a recycler that fills it, or use an infinity chest that supplies its item.",
    );
});

it.each([["with", ["iron-gear-wheel", "iron-plate"]], ["without", undefined]] as const)("does not pass a removed item on to the next chest, %s a filter on the inserter", (_name, filters) => {
    const config = gears([plates, chest(2, ["iron-gear-wheel", 0], ["iron-plate", 100]), { id: 3, type: "car" }], arm(3, ["chest", 2], ["chest", 3], filters && [...filters]));
    expect(itemsPutInto(config, 3, { machineOutputs: () => [], beltItems: () => [] })).toEqual([itemRef("iron-plate")]);
    expect(() => askPartsOfConfig(configForSimulator(config), [])).not.toThrow();
});

it.each([
    [[["iron-gear-wheel", 0], ["iron-gear-wheel", 5]], 'Chest 2: Item "Iron gear wheel" (normal quality) is listed twice in the infinity chest\'s filters'],
    [[["iron-gear-wheel", -1]], 'Chest 2: the count of Item "Iron gear wheel" (normal quality) in the infinity chest\'s filters is below 0'],
] as [[string, number][], string][])("refuses the filters %j", (counts, message) => {
    const config = gears([plates, chest(2, ["iron-gear-wheel", 0])]);
    config.chests![1] = chest(2, ...counts) as NonNullable<Config["chests"]>[number];
    expect(() => validateConfig(config)).toThrow(message);
});
