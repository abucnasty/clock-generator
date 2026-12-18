import { configForSimulator } from "../../crafting/plan/core-config";
import { askCorePart, type PartHand, type PartMachine, type PartStep } from "../../../tests/core/core-part";
import { createEntityRegistryFromConfig } from "../../crafting/sequence/config-registry";
import { itemRef } from "../../data/item-ref";
import { describe, expect, it } from "vitest";
import { ConfigSchema, type Config } from "../../config/schema";
import { FactorioDataService } from "../../data";
import { EntityId } from "../entity-id";
import { Entity } from "../entity";
import { buildTraits, InserterTraits } from "../traits/build-traits";

FactorioDataService.findRecipeOrThrow("transport-belt");
FactorioDataService.findRecipeOrThrow("copper-cable");

/**
 * An inserter with no `filters` carries the items its source gives that its sink takes (carriedItems): a belt gives its
 * lanes' items, a machine its products, a chest its filters; a machine takes its ingredients and fuel, a chest what it
 * accepts, a belt anything.
 */
function pickups(chest_items: string[], recipe: string, carried: string[], count: number) {
    const config = ConfigSchema.parse({
        setpoint: {item: itemRef(recipe), items_per_second: 1, copies: 1},
        machines: [{id: 2, recipe: { name: recipe, quality: 'normal' as const }, crafting_speed: 1.25, productivity: 0}],
        chests: [{type: "infinity-chest", id: 1, item_filter: chest_items.map(name => ({item_name: itemRef(name), request_count: 100}))}],
        belts: [], inserters: [{id: 1, source: {type: "chest", id: 1}, sink: {type: "machine", id: 2},
            stack_size: 16, filters: carried.map(name => itemRef(name))}],
    });
    const inserter = "inserter:1", steps: PartStep[] = [];
    for (let i = 0; i < count; i++) {
        steps.push({pickup: {inserter, tick: 0}});
        if (i < count - 1) steps.push({drop: {inserter, tick: 0}});
    }
    const {answers} = askCorePart(config, steps);
    return answers.filter((_, index) => index % 2 === 0).map(row => row as PartHand)
        .filter(hand => hand.item !== null).map(hand => [hand.item, hand.quantity]);
}

it("keeps a partly filled mixed hand on copper while ten iron plates remain in the source car", () => {
    const items = [itemRef("iron-plate"), itemRef("copper-plate")];
    const config = ConfigSchema.parse({setpoint: {item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1},
        machines: [{id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0}], belts: [],
        chests: [{id: 3, type: "car", contents: items.map((item, i) => ({slot: i + 1, item, count: 10}))},
            {id: 4, type: "car"}],
        inserters: [{id: 1, source: {type: "chest", id: 3}, sink: {type: "chest", id: 4}, filters: items, stack_size: 16}]});
    const pickup = {pickup: {inserter: "inserter:1", tick: 0}};
    expect(askCorePart(config, [pickup, pickup, {container: {container: "chest:3", item: { name: "iron-plate", quality: "normal" }}}]).answers)
        .toEqual([{item: itemRef("copper-plate"), quantity: 10}, {item: itemRef("copper-plate"), quantity: 10}, 10]);
});

it("takes circuits, cable, then plastic from either infinity chest filter order before the machine crafts", () => {
    const stock = ["electronic-circuit", "copper-cable", "plastic-bar", "processing-unit"];
    const carried = ["electronic-circuit", "plastic-bar", "copper-cable"];
    const expected = [[itemRef("electronic-circuit"),16], [itemRef("copper-cable"),16], [itemRef("plastic-bar"),16]];
    expect(pickups(stock, "advanced-circuit", carried, 4)).toEqual(expected);
    expect(pickups(stock.reverse(), "advanced-circuit", carried.reverse(), 4)).toEqual(expected);
});

it("takes advanced circuits before electronic circuits for the processing-unit machine", () => {
    const stock = ["electronic-circuit", "advanced-circuit"];
    expect(pickups(stock, "processing-unit", stock, 1)).toEqual([[itemRef("advanced-circuit"),16]]);
});

const chain = () => ConfigSchema.parse({
    setpoint: { item: { name: "transport-belt", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [
        { id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, productivity: 0, crafting_speed: 1 },
        { id: 2, recipe: { name: "transport-belt", quality: 'normal' as const }, productivity: 0, crafting_speed: 1 },
    ],
    inserters: [
        // belt to machine
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 4 },
        // machine to machine
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "machine", id: 2 }, stack_size: 4 },
        { id: 3, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 }, stack_size: 4 },
        // machine to chest
        { id: 4, source: { type: "machine", id: 2 }, sink: { type: "chest", id: 1 }, stack_size: 4 },
    ],
    belts: [{ id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }] }],
    chests: [{ type: "buffer-chest", id: 1, storage_size: 100, item_filter: { name: "transport-belt", quality: "normal" } }],
});

const carriedBy = (config: Config, id: number) => {
    const inserter = createEntityRegistryFromConfig(config).getEntityByIdOrThrow(EntityId.forInserter(id));
    if (!Entity.isInserter(inserter)) throw new Error("not an inserter");
    return [...inserter.filtered_items];
};

function observed(config: Config, ticks: number) {
    const steps: PartStep[] = Array.from({length: ticks}, (_, i) => ({probe_tick: {tick: i + 1}}));
    const hands = config.inserters.map((ins, i) => steps.push({hand: {inserter: `inserter:${ins.id ?? i + 1}`}}) - 1);
    const machines = config.machines.map(m => steps.push({machine: {machine: `machine:${m.id}`}}) - 1);
    const chests = (config.chests ?? []).flatMap(chest => chest.type === "buffer-chest" ?
        [steps.push({container: {container: `chest:${chest.id}`, item: chest.item_filter}}) - 1] : []);
    const {answers} = askCorePart(configForSimulator(config), steps);
    return {hands: hands.map(i => answers[i] as PartHand), machines: machines.map(i => answers[i] as PartMachine), chests: chests.map(i => answers[i] as number)};
}

describe("the items an inserter carries when its config names no filters", () => {
    it("are the iron plates a belt gives to a machine that takes them, and the machine moves them", () => {
        const config = chain();
        expect(carriedBy(config, 1)).toEqual([{ name: "iron-plate", quality: "normal" }]);
        const seen = observed(config, 600);
        const state = seen.hands[0];
        expect(state.dropped).toBeGreaterThan(0);
        expect(seen.machines[0].finished).toBeGreaterThan(0);
    });

    it("are the product of a machine that its sink machine takes as an ingredient, and not its other ingredient", () => {
        const config = chain();
        // the second machine takes iron plates and gears; the first makes only gears
        expect(carriedBy(config, 2)).toEqual([{ name: "iron-gear-wheel", quality: "normal" }]);
        expect(carriedBy(config, 3)).toEqual([{ name: "iron-plate", quality: "normal" }]);
        const seen = observed(config, 1_200);
        expect(seen.hands[1].dropped).toBeGreaterThan(0);
        expect(seen.machines[1].finished).toBeGreaterThan(0);
    });

    it("are the product of a machine that a chest accepts, and the chest fills with it", () => {
        const config = chain();
        expect(carriedBy(config, 4)).toEqual([{ name: "transport-belt", quality: "normal" }]);
        const seen = observed(config, 2_400);
        expect(seen.hands[3].dropped).toBeGreaterThan(0);
        expect(seen.chests[0]).toBeGreaterThan(0);
    });

    it("leave out a lane of the belt that the machine does not take", () => {
        const config = ConfigSchema.parse({
            setpoint: { item: { name: "copper-cable", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "copper-cable", quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }],
            inserters: [{ id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 4 }],
            belts: [{ id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }] }],
            chests: [],
        });
        expect(carriedBy(config, 1)).toEqual([{ name: "copper-plate", quality: "normal" }]);
        const seen = observed(config, 600);
        expect(seen.hands[0].dropped).toBeGreaterThan(0);
        expect(seen.machines[0].finished).toBeGreaterThan(0);
    });

    it("are the product of a machine on a belt that has a lane for it, and the belt receives it", () => {
        const config = ConfigSchema.parse({
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 4 },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 4 },
            ],
            belts: [{ id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }] }],
            chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] }],
        });
        // a chest gives the items of its filter
        expect(carriedBy(config, 1)).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect(carriedBy(config, 2)).toEqual([{ name: "iron-gear-wheel", quality: "normal" }]);
        const seen = observed(config, 1_200);
        expect(seen.hands[0].dropped).toBeGreaterThan(0);
        expect(seen.hands[1].dropped).toBeGreaterThan(0);
    });

    it("are nothing for a chest that accepts none of what the machine makes, and nothing moves", () => {
        const config = ConfigSchema.parse({
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }],
            inserters: [
                { id: 1, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, stack_size: 4 },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 4 },
            ],
            belts: [],
            chests: [
                { type: "buffer-chest", id: 1, storage_size: 10, item_filter: { name: "iron-plate", quality: "normal" } },
                { type: "infinity-chest", id: 2, item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] },
            ],
        });
        expect(carriedBy(config, 2)).toEqual([]);
        const seen = observed(config, 1_200);
        expect(seen.hands[1].dropped).toBe(0);
    });

    it("are the same in the traits as in the entity", () => {
        const config = chain();
        const traits = buildTraits(config);
        [1, 2, 3, 4].forEach(id => {
            const t = traits[EntityId.forInserter(id).id] as InserterTraits;
            expect([...t.hand.items]).toEqual(carriedBy(config, id));
        });
    });
});

it.each([
    ["copper-plate", "shotgun-shell", ["iron-plate"], []],
    ["copper-cable", "electronic-circuit", ["iron-plate", "copper-cable"], ["copper-cable"]],
])("carries only whitelisted items on a belt of %s", (ingredient, recipe, filters, carried) => {
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef(recipe), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: recipe, quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef(ingredient), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
        inserters: [{ id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 4, filters: filters.map(name => itemRef(name)) }],
    });
    expect(carriedBy(config, 1)).toEqual(carried.map(name => itemRef(name)));
});
