// What the page says of an inserter before it is placed is what the import reads of it once it stands there.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FORMATS } from "../../../tests/import/edited-builds";
import { arm, at, buildOf, DATA, saved, settle, type RawEntity } from "../../../tests/import/layout-builds";
import { geometryDataOf, worldDataOf } from "../../import/assemble-data";
import type { BlueprintEntityRead } from "../../import/blueprint-entities";
import { decodeBlueprintJson } from "../../import/decode";
import { geometryOf } from "../../import/geometry";
import { admitWorldEntities, worldOf } from "../../import/world";
import { editDataOf } from "../../stored-build/edit-data";
import type { LayoutBuild } from "../../layout-build/schema";

const EDIT_DATA = editDataOf(DATA);
const SMELTING = path.resolve(__dirname, "../../../resources/config-samples/smelting");

function endsOfImport({ blueprint }: LayoutBuild) {
    const decoded = decodeBlueprintJson(blueprint);
    if (decoded.kind === "problem") throw new Error(decoded.problem);
    const entities: readonly BlueprintEntityRead[] = admitWorldEntities(decoded.entities).entities;
    return geometryOf(worldOf(entities, worldDataOf(DATA)), entities, geometryDataOf(DATA)).ends.map(({ inserter, source, sink, source_candidates, sink_candidates }) =>
        ({ inserter, from: source === null ? source_candidates : [source.entity_number], to: sink === null ? sink_candidates : [sink.entity_number] }));
}

describe.each(FORMATS)("on $format,", ({ edits: { inserterEndsIn } }) => {
    /** The answer for each inserter of the build, as if it was not there yet */
    const endsBefore = (build: LayoutBuild) => (build.blueprint.entities as RawEntity[]).filter(({ name }) => EDIT_DATA[name]?.type === "inserter").map(entity => {
        const { entity_number, name, position, direction } = entity as RawEntity & { position: { x: number; y: number }; direction?: number };
        return { inserter: entity_number, ...inserterEndsIn(build, EDIT_DATA, { name, position, direction }, new Set([entity_number])) };
    });
    const byInserter = (rows: { inserter: number }[]) => [...rows].sort((a, b) => a.inserter - b.inserter);

    describe("the ends of an inserter that is not placed yet", () => {
        it.each(["iron-plate/iron-plate-80-car-chest.scaffold", "steel-plate/steel-plate-26-wagon-chest.scaffold"])("are those of the import for every inserter of %s", file => {
            const text = fs.readFileSync(path.join(SMELTING, file), "utf8").trim();
            const { build: read, inputs } = settle(text);
            const build = saved(text, inputs, read);
            const before = endsBefore(build);
            expect(before.length).toBeGreaterThan(0);
            expect(before.some(({ from = [], to = [] }) => [...from, ...to].some(number => (build.blueprint.entities as RawEntity[]).some(({ entity_number, name }) => entity_number === number && ["car", "cargo-wagon"].includes(EDIT_DATA[name]?.type))))).toBe(true);
            expect(byInserter(before)).toEqual(byInserter(endsOfImport(build)));
        });

        it.each<[string, RawEntity[], { from: number[]; to: number[] }]>([
            ["leave out an inserter to take from", [arm(1, 0.5, 0.5)], { from: [], to: [] }],
            ["leave out an inserter to drop into", [arm(1, 0.5, 2.5)], { from: [], to: [] }],
            ["find a car that is over a part of the tile", [at(1, "car", 1.5, -0.5)], { from: [1], to: [] }],
            ["give both where the import cannot tell", [at(1, "steel-chest", 0.5, 0.5), at(2, "car", 1.5, -0.5)], { from: [1, 2], to: [] }],
        ])("%s", (_, entities, ends) => {
            const held = arm(9, 0.5, 1.5);
            expect(inserterEndsIn(buildOf(entities), EDIT_DATA, { name: held.name, position: { x: 0.5, y: 1.5 } })).toEqual(ends);
            expect(endsOfImport(buildOf([...entities, held])).find(({ inserter }) => inserter === 9)).toEqual({ inserter: 9, ...ends });
        });

        it("are not known for what is no inserter", () => {
            expect(inserterEndsIn(buildOf([]), EDIT_DATA, { name: "steel-chest", position: { x: 0.5, y: 0.5 } })).toBeNull();
        });
    });
});
