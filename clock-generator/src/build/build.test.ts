// A build is opened with other game data than it was saved with: what a mod added then is known now, or the other way round.
import { describe, expect, it } from "vitest";
import { RESEARCH } from "../../tests/import/layout-builds";
import { readBuild, writtenBuild, type TypeOf } from "./build";

const TYPES: Readonly<Record<string, string>> = { "assembling-machine-3": "assembling-machine", "new-machine": "assembling-machine", "new-inserter": "inserter" };
const typeOf: TypeOf = prototype => TYPES[prototype];

const record = (kind: string, prototype: string, more: object = {}) => ({ kind, prototype, entity_number: 1, position: { x: 0.5, y: 0.5 }, ...more });
const buildOf = (...entities: object[]) => ({ format: "3.0", setpoint: { item: null, items_per_second: 10, copies: 1 }, research: RESEARCH, entities });
/** The entities of the saved file after it was opened, or the path and the reason of the refusal */
function opened(...entities: object[]): unknown {
    const read = readBuild(buildOf(...entities), typeOf);
    return read.kind === "refused" ? [read.path, read.reason] : (writtenBuild(read.build) as { entities: unknown }).entities;
}

describe("the kind of a saved entity", () => {
    it("becomes the one that the game data gives, with its settings out of the rest", () => {
        const other = record("other", "new-inserter", { number: 7, orientation: 0.5, blueprint_rest: { use_filters: true, filters: [{ index: 1, name: "coal", new: 1 }], filter_mode: "neither", tags: { mod: 1 },
            items: [{ id: { name: "coal" }, items: { in_inventory: [{ inventory: 1, stack: 0 }] } }] } });
        expect(opened(other)).toEqual([record("inserter", "new-inserter", {
            number: 7, use_filters: true, filters: [{ index: 1, name: "coal", blueprint_rest: { new: 1 } }], item_requests: [{ item: { name: "coal" }, inventory: 1, slot: 0 }],
            blueprint_rest: { filter_mode: "neither", orientation: 0.5, tags: { mod: 1 } },
        })]);
    });

    it("stays where the game data does not have the entity any more", () => {
        const gone = record("machine", "gone-machine", { recipe: "iron-gear-wheel", overrides: { crafting_speed: 5 } });
        const editor = record("loader", "ee-infinity-loader", { type: "output" });
        expect(opened(gone)).toEqual([gone]);
        expect(opened(editor)).toEqual([editor]);
    });

    it("is refused where the game data gives another one, and where it is none", () => {
        expect(opened(record("inserter", "new-machine"))).toEqual(["entities.0.kind", "The build has entity 1 as inserter, and new-machine is machine in this version."]);
        expect(opened(record("other", "ee-infinity-loader"), record("tower", "new-machine", { entity_number: 2 }))).toEqual(["entities.1.kind", "The field entities.1.kind has a wrong value."]);
        const { kind: _kind, ...none } = record("machine", "new-machine");
        expect(opened(none)).toEqual(["entities.0.kind", "The build does not have the field entities.0.kind."]);
        expect(opened([])).toEqual(["entities.0", "The field entities.0 has a wrong value."]);
    });

    it("is checked with the rest of the build", () => {
        expect(opened(record("machine", "new-machine"), record("machine", "new-machine"))).toEqual(["entities.1.entity_number", "The build has more than one entity with the number 1."]);
        expect(opened(record("machine", "new-machine", { recipe: 5 }))).toEqual(["entities.0.recipe", "The field entities.0.recipe has a wrong value."]);
        expect(readBuild({ format: 3 }, typeOf)).toMatchObject({ kind: "refused", path: "format" });
    });
});
