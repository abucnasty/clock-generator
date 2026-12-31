/** Small blueprints that the tests of a saved build share. */
import fs from "node:fs";
import path from "node:path";
import { itemRef } from "../../src/data/item-ref";
import { arm, at, belts, blueprintOf, type Blueprint, type Raw } from "./layout-builds";

export const IRON = itemRef("iron-plate"), CABLE = itemRef("copper-cable"), GEAR = itemRef("iron-gear-wheel"), ORE = itemRef("iron-ore");

/** Gears (machine 1) from belt 31-34 onto belt 41-44 */
export const GEARS = [at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel" }), ...belts(31, 4, -0.5, -1.5), arm(12, 1.5, -0.5), arm(13, 1.5, 3.5), ...belts(41, 4, -0.5, 4.5)];
/** A machine of two ingredients (9), fed by belt 51-54, into a wagon (55) by inserter 57 */
export const CIRCUITS = [at(9, "assembling-machine-3", 11.5, 1.5), ...belts(51, 4, 9.5, -1.5), arm(56, 11.5, -0.5), arm(57, 11.5, 3.5), at(55, "cargo-wagon", 11.5, 7, { orientation: 0, inventory: null })];
/** A drill (20) into a wagon (24), and an inserter from there into a silo (26) */
export const ROCKET = [at(20, "electric-mining-drill", 20.5, 1.5, { direction: 8 }), at(24, "cargo-wagon", 20.5, 6, { orientation: 0, inventory: null }),
    arm(25, 22.5, 6.5, { direction: 12 }), at(26, "rocket-silo", 27.5, 6.5)];

const plateFilter = (index: number, more: Raw = {}) => ({ index, name: "iron-plate", quality: "normal", comparator: "=", ...more });
/** What the user sets in the blueprint itself: a machine with modules (70) takes from a requester chest and an infinity chest and fills a limited chest, beside a beacon */
export const STORES = [
    at(70, "assembling-machine-3", 41.5, 1.5, { quality: "rare", recipe: "iron-gear-wheel", recipe_quality: "normal",
        items: [{ id: { name: "productivity-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }] }),
    at(71, "requester-chest", 41.5, -1.5, { request_filters: { sections: [{ index: 1, filters: [plateFilter(1, { count: 50 })] }] } }), arm(72, 41.5, -0.5, { override_stack_size: 5 }),
    at(73, "infinity-chest", 40.5, -1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [plateFilter(1, { count: 200, mode: "at-least" })] } }),
    at(74, "fast-inserter", 40.5, -0.5, { quality: "epic", use_filters: true, filter_mode: "whitelist", filters: [plateFilter(1)] }),
    arm(75, 41.5, 3.5), at(76, "steel-chest", 41.5, 4.5, { bar: 5 }),
    at(77, "beacon", 46.5, 1.5, { items: [{ id: { name: "speed-module-3" }, items: { in_inventory: [{ inventory: 1, stack: 0 }] } }] }),
];
/** Gears (103) that side-load onto a belt (108) with an entrance (109) that has no exit */
export const outputAt = (x: number, first: number) => [
    at(first, "assembling-machine-3", x + 3.5, 0.5, { recipe: "iron-gear-wheel" }), arm(first + 2, x + 5.5, 0.5, { direction: 12 }),
    ...[[3, 6.5, 0.5, 8], [4, 5.5, 1.5, 4], [5, 6.5, 1.5, 4]].map(([n, dx, y, direction]) => at(first + n, "turbo-transport-belt", x + dx, y, { direction })),
    at(first + 6, "turbo-underground-belt", x + 7.5, 1.5, { direction: 4, type: "input" }),
];

/** Iron sticks (120) into a chest (127), from belt 121-124 by an inserter (125) in front of its last tile */
export const STICKS = [...belts(121, 4, -0.5, -9.5), arm(125, 3.5, -9.5, { direction: 12 }), at(120, "assembling-machine-3", 5.5, -9.5, { recipe: "iron-stick" }), arm(126, 5.5, -7.5), at(127, "steel-chest", 5.5, -6.5)];

/** The mock of circuit-recipe.test.ts: the wire of combinator 40 sets the recipe of foundry 1, which stores none */
export function wiredFoundries(): Blueprint {
    const { blueprint } = JSON.parse(fs.readFileSync(path.join(__dirname, "../../src/import/fixtures/circuit-recipe/two-foundries.json"), "utf8")) as { blueprint: Blueprint };
    return { ...blueprint, entities: blueprint.entities.map(({ recipe, ...entity }) => entity.entity_number === 1 ? entity : { ...entity, recipe }), wires: [[40, 1, 1, 1]] };
}
/** An inserter whose filters a circuit sets, with no wire */
export const filtered = blueprintOf(GEARS.map(entity => entity.entity_number === 12
    ? { ...entity, control_behavior: { circuit_set_filters: true }, use_filters: true, filters: [{ index: 1, name: "iron-plate" }] } : entity));
/** A chest whose requests a circuit sets */
export const requester = blueprintOf([...GEARS.filter(({ entity_number }) => entity_number < 31 || entity_number > 34), at(63, "constant-combinator", 20.5, 1.5),
    at(30, "requester-chest", 1.5, -1.5, { request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: "iron-plate", count: 50 }] }] }, control_behavior: { set_requests: true } })],
{ wires: [[30, 1, 63, 1]] });

/** A foundry that a pump supplies with molten iron from another one */
export const pumped = blueprintOf([
    at(10, "foundry", 0.5, 0.5, { recipe: "iron-ore-melting" }), at(20, "pipe", -0.5, -2.5), at(26, "pipe", -0.5, -5.5), at(30, "foundry", 0.5, -8.5, { recipe: "casting-iron" }),
    at(25, "pump", -0.5, -4, { direction: 0, control_behavior: { circuit_enabled: true } }), at(63, "constant-combinator", 20.5, 1.5),
], { wires: [[25, 1, 63, 1]] });
const plates = (index: number) => ({ index, name: "iron-plate", quality: "normal", comparator: "=" });
/** An editor loader that would put iron plates on both lanes, but for its circuit condition */
export const loader = blueprintOf([...CIRCUITS.map(entity => entity.entity_number === 9 ? { ...entity, recipe: "electronic-circuit" } : entity), at(64, "ee-infinity-loader", 8.5, -1.5, { direction: 4, type: "output", filter_mode: "whitelist", filters: [plates(1), plates(2)], control_behavior: { circuit_enabled: true } })]);
