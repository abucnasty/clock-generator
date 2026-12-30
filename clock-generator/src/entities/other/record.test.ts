// A user saves a build with poles, lamps, trains and entities of a mod: all of them are still there, with each of their settings.
import { expect, it } from "vitest";
import { expectOwned, expectWrong, expectThroughRecord, readEntity, refusedAt, sampleEntities, throughRecord, typeOf } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { isCombinator as isCombinatorOfImport } from "../../import/stored-blueprint";
import { isCombinator, OTHER, type OtherRecord } from "./record";

it("gives everything of the samples that the game data does not have back to its blueprint", () => {
    const samples = sampleEntities().filter(({ raw }) => typeOf(raw) === undefined && !isCombinator(raw.name));
    expect(new Set(samples.map(({ raw }) => raw.name))).toEqual(new Set(["medium-electric-pole", "small-lamp", "display-panel", "straight-rail"]));
    expectThroughRecord(OTHER, samples);
});

it("keeps every setting of an entity of a mod as it is, its requested items and their order included", () => {
    const more = { recipe: "iron-gear-wheel", filters: "none", infinity_settings: null, bar: -1, type: ["a"], tags: { a: { b: null } }, items: [{ id: { name: "wood" }, items: { in_inventory: [{ inventory: 4, stack: 1, count: 1 }] } }, 7] };
    const raw = at(5, "a-mod-thing", 0.5, 0.5, { direction: 15, quality: "a mod's", ...more });
    const record: OtherRecord = { entity_number: 5, kind: "other", prototype: "a-mod-thing", position: { x: 0.5, y: 0.5 }, direction: 15, quality: "a mod's", blueprint_rest: more };
    expect(readEntity(OTHER, raw)).toEqual({ kind: "record", wrong: [], record });
    expect(throughRecord(OTHER, raw)).toStrictEqual(raw);
    expect(JSON.stringify((throughRecord(OTHER, raw) as typeof more).items)).toBe(JSON.stringify(more.items));
});

it("has the orientation of a locomotive", () => {
    expectOwned(OTHER, "locomotive", [{ orientation: 0 }, { orientation: 0.25 }]);
    expectWrong(OTHER, "locomotive", [{ orientation: "north" }]);
    expect(refusedAt(OTHER, "locomotive", { orientation: null })).toBe("wrong orientation");
    expect(refusedAt(OTHER, "locomotive", { fuel: {} })).toBe("unknown fuel");
});

it("refuses a combinator in a saved build, of the same names as the import", () => {
    for (const name of ["arithmetic-combinator", "decider-combinator", "constant-combinator", "selector-combinator"]) {
        expect([isCombinator(name), isCombinatorOfImport({ name })]).toEqual([true, true]);
        expect(refusedAt(OTHER, name, {})).toBe("Entity 5 is a combinator, and a build is saved without its circuits. prototype");
    }
});
