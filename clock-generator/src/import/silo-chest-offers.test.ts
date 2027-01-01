import { describe, expect, it } from "vitest";
import { byKind } from "../../tests/import/by-kind";
import { at, belts, blueprintOf, DATA, encode, importOf, type Raw, type RawEntity } from "../../tests/import/layout-builds";
import { itemRef } from "../data/item-ref";
import { flowsDataOf, geometryDataOf, worldDataOf } from "./assemble-data";
import { decodeBlueprint } from "./decode";
import { flowsOf } from "./flows";
import { geometryOf } from "./geometry";
import type { ImportInputs } from "./outcome";
import { worldOf } from "./world";

/**
 * What an inserter brings from a chest to a rocket silo is worked out twice: by the flows, which find recipes and the items
 * of belts, and by the silo checks, which report cargo in a silo with automatic requests and decide `remove_cargo`. These
 * builds state the results where the two differ, so that no change moves one of them unnoticed.
 */

const SILO = 1, CAR = 50, TO_SILO = 10;
const EAST = { direction: 12, quality: "legendary" }, NORTH = { direction: 8, quality: "legendary" };
const row = (name: string) => ({ index: 1, name, quality: "normal", comparator: "=" });
const silo = (x: number, more: Raw = {}) => at(SILO, "rocket-silo", x, 1.5, { recipe: "rocket-part", ...more });
const AUTOMATIC = { use_transitional_requests: true };
const car = (entity_number: number, x: number, slot_filter?: string) =>
    at(entity_number, "car", x, 1.5, { orientation: 0, ...(slot_filter !== undefined && { inventory: { filters: [row(slot_filter)] } }) });
const arm = (entity_number: number, x: number) => at(entity_number, "stack-inserter", x, 1.5, EAST);
const stock = (x: number, y: number, name: string, count = 100) =>
    at(60, "infinity-chest", x, y, { infinity_settings: { filters: [{ index: 1, name, quality: "normal", count, mode: "at-least" }] } });
/** A chest of the item and the inserter that brings it to what stands at 0.5 */
const fed = (name: string) => [stock(-1.5, 1.5, name), arm(9, -0.5)];

/** What reaches the silo by the flows, and by the silo checks: the inserters they report, and whether the cargo is removed */
function resultsOf(entities: readonly RawEntity[], inputs: Partial<ImportInputs> = {}) {
    const text = encode(blueprintOf(entities)), read = decodeBlueprint(text);
    if (read.kind !== "blueprint") throw new Error("not a blueprint");
    const world = worldOf(read.entities, worldDataOf(DATA)), kinds = byKind(read.entities);
    const { chests } = flowsOf(world, geometryOf(world, kinds, geometryDataOf(DATA)), kinds, { answers: {}, ...inputs }, flowsDataOf(DATA));
    const build = importOf(text, inputs);
    const numberOf = (id: number) => build.entities.find(entity => entity.row?.list === "inserters" && entity.row.id === id)!.entity_number;
    const silo_id = build.entities.find(({ entity_number }) => entity_number === SILO)?.row?.id, found = build.chests.find(({ id }) => id === silo_id);
    if (found?.type !== "rocket-silo") throw new Error("the silo is no chest of the build");
    return {
        flows: chests.find(({ entity_number }) => entity_number === SILO)?.items.map(({ name }) => name) ?? [],
        reported: (build.silo_blockers ?? []).flatMap(({ inserters }) => inserters.map(numberOf)),
        removed: found.remove_cargo === true,
    };
}

describe("what the flows and the silo checks say that a chest gives to a rocket silo", () => {
    it.each([
        { name: "agree on what an inserter puts into a car",
            entities: [...fed("iron-plate"), car(CAR, 0.5), arm(TO_SILO, 1.5), silo(6.5, AUTOMATIC)],
            expected: { flows: ["iron-plate"], reported: [TO_SILO], removed: true } },
        { name: "differ on a slot filter that nothing fills: only the flows count it",
            entities: [car(CAR, 0.5, "iron-plate"), arm(TO_SILO, 1.5), silo(6.5, AUTOMATIC)],
            expected: { flows: ["iron-plate"], reported: [], removed: true } },
        { name: "differ on that slot filter also through a second car",
            entities: [car(CAR, 0.5, "iron-plate"), arm(TO_SILO, 1.5), car(51, 2.5), arm(11, 3.5), silo(8.5, AUTOMATIC)],
            expected: { flows: ["iron-plate"], reported: [], removed: true } },
        { name: "agree on that slot filter once its item is on a belt",
            entities: [car(CAR, 0.5, "iron-plate"), arm(TO_SILO, 1.5), ...belts(31, 3, 2.5, 1.5), arm(11, 5.5), silo(10.5, AUTOMATIC)],
            expected: { flows: ["iron-plate"], reported: [11], removed: false } },
        { name: "differ on a slot filter for an ingredient: the cargo is removed",
            entities: [car(CAR, 0.5, "rocket-fuel"), arm(TO_SILO, 1.5), silo(6.5)],
            expected: { flows: ["rocket-fuel"], reported: [], removed: true } },
        { name: "differ on cargo beside a slot filter: the filter hides it from the flows alone",
            entities: [...fed("iron-plate"), car(CAR, 0.5, "rocket-fuel"), arm(TO_SILO, 1.5), silo(6.5, AUTOMATIC)],
            expected: { flows: ["rocket-fuel"], reported: [TO_SILO], removed: true } },
        { name: "differ on an ingredient beside a slot filter: the cargo is not removed",
            entities: [...fed("rocket-fuel"), car(CAR, 0.5, "iron-plate"), arm(TO_SILO, 1.5), silo(6.5)],
            expected: { flows: ["iron-plate"], reported: [], removed: false } },
        { name: "differ on what another inserter takes by its filter: only the flows count it",
            entities: [car(CAR, 0.5), arm(TO_SILO, 1.5), silo(6.5, AUTOMATIC), at(61, "steel-chest", 0.5, 4.5),
                at(12, "stack-inserter", 0.5, 3.5, { direction: 0, quality: "legendary", use_filters: true, filter_mode: "whitelist", filters: [row("iron-plate")] })],
            expected: { flows: ["iron-plate"], reported: [], removed: true } },
        { name: "differ on what a recycler places into a car: only the silo checks count it",
            entities: [stock(0.5, 5.5, "iron-gear-wheel"), at(9, "stack-inserter", 0.5, 4.5, NORTH), at(2, "recycler", 1, 2),
                at(CAR, "car", 0.5, -1.5, { orientation: 0 }), at(TO_SILO, "stack-inserter", 0.5, -3.5, NORTH), at(SILO, "rocket-silo", 0.5, -8.5, { recipe: "rocket-part", ...AUTOMATIC })],
            expected: { flows: [], reported: [TO_SILO], removed: true } },
        { name: "differ on stated cargo that leaves the silo and comes back: only the flows follow it round",
            entities: [car(CAR, 0.5), arm(TO_SILO, 1.5), at(11, "stack-inserter", 1.5, 0.5, { direction: 4, quality: "legendary" }), silo(6.5, AUTOMATIC)],
            inputs: { chest_overrides: { [SILO]: { contents: [{ item: itemRef("iron-plate"), count: 5 }] } } },
            expected: { flows: ["iron-plate"], reported: [], removed: false } },
        { name: "differ on an infinity chest's item with a count of 0: only the flows count it",
            entities: [stock(0.5, 1.5, "iron-plate", 0), arm(TO_SILO, 1.5), silo(6.5, AUTOMATIC)],
            expected: { flows: ["iron-plate"], reported: [], removed: true } },
        { name: "differ on an infinity chest that removes all that comes in: only the silo checks pass it on",
            entities: [...fed("iron-plate"), at(CAR, "infinity-chest", 0.5, 1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }), arm(TO_SILO, 1.5), silo(6.5, AUTOMATIC)],
            expected: { flows: [], reported: [TO_SILO], removed: true } },
    ])("$name", ({ entities, inputs, expected }) => {
        expect(resultsOf(entities, inputs)).toEqual(expected);
    });

    // what stays in the silo shows the recipe and the quality that were read
    it.each([
        { name: "no recipe, by its fixed one", recipe: {}, contents: [itemRef("iron-plate"), itemRef("rocket-fuel")], flows: ["iron-plate"], reported: [TO_SILO] },
        { name: "its recipe at another quality, by that quality", recipe: { recipe: "rocket-part", recipe_quality: "rare" }, contents: [itemRef("rocket-fuel", "rare")], flows: [], reported: [] },
        { name: "another recipe, in the flows by that one and in the silo checks by the fixed one", recipe: { recipe: "iron-gear-wheel" }, contents: [itemRef("iron-plate"), itemRef("rocket-fuel")], flows: ["rocket-fuel"], reported: [TO_SILO] },
    ])("keep the ingredients in a silo with $name", ({ recipe, contents, flows, reported }) => {
        const chest_overrides = { 2: { contents: contents.map(item => ({ item, count: 5 })) } };
        expect(resultsOf([at(2, "rocket-silo", 6.5, 1.5, recipe), arm(TO_SILO, 11.5), silo(16.5, AUTOMATIC)], { chest_overrides })).toMatchObject({ flows, reported });
    });
});
