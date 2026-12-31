// A paste and a build that is saved from it take one way to their rows. What the user chose or stated does not part them.
import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, encode, importOf, inPasteNumbers, RESEARCH, takenOf, withoutLabels, type Blueprint, type Raw } from "../../tests/import/layout-builds";
import { CABLE, CIRCUITS, GEAR, GEARS, IRON, outputAt } from "../../tests/import/made-builds";
import { expectPasteAgain, readJson, storedJson } from "../../tests/import/stored-builds";
import { recipeRef } from "../data/item-ref";
import type { ImportInputs } from "../import";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const codesOf = (blueprint: Blueprint, change: Partial<ImportInputs> = {}) => importOf(encode(blueprint), change).notes.map(({ code, entity_number }) => [code, entity_number]);

describe("two copies with a recipe that a circuit sets", () => {
    /** Machines 1 and 5, four tiles apart on the same belts. The wire of combinator 200 sets the recipe of both. */
    const COPIES: Blueprint = blueprintOf([...belts(31, 8, -0.5, -1.5), ...belts(41, 8, -0.5, 4.5), at(200, "constant-combinator", 90.5, 90.5), ...[0, 4].flatMap(x => [
        at(1 + x, "assembling-machine-3", x + 1.5, 1.5, { control_behavior: { set_recipe: true } }), arm(2 + x, x + 1.5, -0.5), arm(3 + x, x + 1.5, 3.5),
    ])], { wires: [[1, 1, 200, 1], [5, 1, 200, 1]] });
    const chosen = (second: string) => expectPasteAgain(COPIES, { setpoint: { item: GEAR, copies: 2 }, circuit_recipes: { 1: recipeRef("iron-gear-wheel"), 5: recipeRef(second) } });

    it("are alike where the user chooses the same recipe for both", () => {
        const { copy_offset, machines, notes } = chosen("iron-gear-wheel");
        expect(copy_offset).toEqual({ x: 4, y: 0 });
        expect(machines.map(({ recipe }) => recipe.name)).toEqual(["iron-gear-wheel", "iron-gear-wheel"]);
        expect(notes.map(({ code }) => code)).not.toContain("circuit:wired-recipe");
    });

    it("are not alike where the user chooses two recipes", () => {
        const { copy_offset, machines } = chosen("iron-stick");
        expect(copy_offset ?? null).toBeNull();
        expect(machines.map(({ recipe }) => recipe.name)).toEqual(["iron-gear-wheel", "iron-stick"]);
    });
});

it("reads a section with a product once more by the setpoint's item, as a paste of the section with that item", () => {
    const blueprint = blueprintOf([...GEARS, ...outputAt(50, 103)]), text = encode(blueprint);
    const inputs = { research: RESEARCH, answers: {}, selection: [103], setpoint: { item: GEAR, copies: 1 } };
    const paste = importOf(text, inputs), json = storedJson(text, inputs, paste);
    const { build } = readJson({ ...json, section: { entities: [103], product: GEAR } });
    expect(build.selection?.units).toEqual([103]);
    expect(withoutLabels(inPasteNumbers(build, paste).taken)).toEqual(withoutLabels(takenOf(paste)));
});

describe("what the user states in a saved build", () => {
    const text = encode(blueprintOf([...GEARS, ...CIRCUITS.map(entity => entity.entity_number === 9 ? { ...entity, recipe: "electronic-circuit" } : entity)]));
    const inputs = { research: RESEARCH, answers: {}, setpoint: { item: GEAR, copies: 1 } };
    const plain = storedJson(text, inputs, importOf(text, inputs));
    const stated = (fields: Readonly<Record<number, Raw>>) => ({ ...plain, entities: (plain.entities as (Raw & { entity_number: number })[]).map(record => ({ ...record, ...fields[record.entity_number] })) });
    const LANES = { 51: { lanes: { 1: { item: IRON }, 2: { item: CABLE } } } };

    it("changes its rows, and the build without it is again as it was", () => {
        const before = readJson(stated(LANES));
        const with_more = readJson(stated({ 51: { lanes: { 1: { item: IRON, supply_rate: 12 }, 2: { item: CABLE } } }, 1: { overrides: { crafting_speed: 5 } } }));
        expect([before, with_more].map(({ build }) => build.machines[0].crafting_speed)).toEqual([1.25, 5]);
        expect(with_more.build.belts.find(({ id }) => id === with_more.numbers.belts[51])!.lanes[0]).toMatchObject({ supply_rate: 12 });
        expect(unusedOf(with_more)).toEqual([]);
        expect(readJson(stated(LANES))).toStrictEqual(before);
        expect(before.status).toBe("ready");
    });

    it("is asked where two pieces of one belt disagree, and there is no configuration meanwhile", () => {
        const read = readJson(stated({ ...LANES, 54: { lanes: { 1: { item: GEAR } } } }));
        expect(read.questions).toMatchObject([{ kind: "belt-addition", field: "item", values: [{ value: IRON, tiles: [51] }, { value: GEAR, tiles: [54] }] }]);
        expect(read.status).toBe("partial");
    });
});

describe("the notes of a paste", () => {
    it("tell of a combinator that no wire reaches", () => {
        expect(codesOf(blueprintOf([at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel" }), at(2, "decider-combinator", 5.5, 1.5)]))).toEqual([["circuit:removed", 0], ["world:unknown-name", 2]]);
    });

    it("tell of the other circuits of a machine whose recipe the user chose", () => {
        const wired = blueprintOf([at(1, "assembling-machine-3", 1.5, 1.5, { control_behavior: { set_recipe: true, circuit_set_filters: true } }), at(2, "decider-combinator", 5.5, 1.5)], { wires: [[1, 1, 2, 1]] });
        expect(codesOf(wired, { circuit_recipes: { 1: recipeRef("iron-gear-wheel") } })).toEqual([["circuit:removed", 0], ["circuit:filters", 1], ["world:unknown-name", 2]]);
    });

    it("say that the copies are not alike where two tanks have different logistic requests", () => {
        const requests = (quality: string): Raw => ({ request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: "iron-plate", quality, comparator: "=", count: 5 }] }] } });
        const codesWith = (first: Raw, second: Raw) => codesOf(blueprintOf([
            ...belts(1, 20, 0.5, 0.5), arm(31, 3.5, 1.5), at(32, "tank", 3.5, 3.5, first), arm(41, 13.5, 1.5), at(42, "tank", 13.5, 3.5, second),
        ])).map(([code]) => code);
        expect(codesWith(requests("rare"), requests("rare"))).not.toContain("unread:copy-offset");
        expect(codesWith(requests("rare"), requests("normal"))).toContain("unread:copy-offset");
        expect(codesWith(requests("rare"), {})).toContain("unread:copy-offset");
    });
});
