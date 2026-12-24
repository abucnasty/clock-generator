/**
 * A chest that no inserter touches is left out of a pasted build: here two infinity chests that loaders at the end of two
 * belts feed, as a build's sink. A chest an inserter takes from or drops into is imported as before. The blueprint is the
 * readable JSON below, encoded as the game writes it.
 */
import fs from "fs";
import path from "path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../..", "resources", "data-filtered.json"), "utf8")) as FactorioData;
// The filtered data omits walls. Give the wall a footprint so it closes belt A's inlet.
DATA.entity_footprint["stone-wall"] = { type: "wall", tile_width: 1, tile_height: 1, collision_box: [[-0.5, -0.5], [0.5, 0.5]] };
const VERSION_2 = 2 * 2 ** 48 + 1 * 2 ** 32 + 25 * 2 ** 16 + 10;
/** A blueprint string for a JSON value, as the game writes them: a zero, then base64 of the deflated text */
const pack = (json: unknown): string => "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");
const NO_RESEARCH: ImportInputs = {
    research: { profile: "No research", template: "no-research", bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} } },
    answers: {},
};

/**
 * Belt A (1 to 3, y 0.5) and belt B (11 to 13, y 4.5) run east into loaders 4 and 14, which put the items into the
 * unfiltered infinity chests 5 and 15: no inserter touches those two. Inserter 22 takes iron plates from the filtered
 * infinity chest 21 onto belt A, and inserter 23 takes them from belt A into the steel chest 24.
 */
const BLUEPRINT = {
    blueprint: {
        item: "blueprint",
        version: VERSION_2,
        entities: [
            { entity_number: 1, name: "transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
            { entity_number: 2, name: "transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
            { entity_number: 3, name: "transport-belt", position: { x: 2.5, y: 0.5 }, direction: 4 },
            { entity_number: 4, name: "loader", position: { x: 4, y: 0.5 }, direction: 4, type: "input" },
            { entity_number: 5, name: "infinity-chest", position: { x: 5.5, y: 0.5 }, infinity_settings: { remove_unfiltered_items: true } },
            { entity_number: 11, name: "transport-belt", position: { x: 0.5, y: 4.5 }, direction: 4 },
            { entity_number: 12, name: "transport-belt", position: { x: 1.5, y: 4.5 }, direction: 4 },
            { entity_number: 13, name: "transport-belt", position: { x: 2.5, y: 4.5 }, direction: 4 },
            { entity_number: 14, name: "loader", position: { x: 4, y: 4.5 }, direction: 4, type: "input" },
            { entity_number: 15, name: "infinity-chest", position: { x: 5.5, y: 4.5 }, infinity_settings: { remove_unfiltered_items: true } },
            {
                entity_number: 21, name: "infinity-chest", position: { x: 0.5, y: -1.5 },
                infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: "iron-plate", count: 50, mode: "exactly" }] },
            },
            { entity_number: 22, name: "stack-inserter", position: { x: 0.5, y: -0.5 }, direction: 0 },
            { entity_number: 23, name: "stack-inserter", position: { x: 2.5, y: 1.5 }, direction: 0 },
            { entity_number: 24, name: "steel-chest", position: { x: 2.5, y: 2.5 } },
            { entity_number: 25, name: "stone-wall", position: { x: -0.5, y: 0.5 } },
        ],
    },
};

function imported(): ImportBuild {
    const outcome = importBlueprint(pack(BLUEPRINT), NO_RESEARCH, DATA);
    if (outcome.kind !== "build") throw new Error(`the problem ${outcome.problem}`);
    return outcome;
}

/** The chests, the inserters, the belts' lanes and the rows of the outcome, one line each */
function sketch(build: ImportBuild): string[] {
    return [
        ...build.chests.map((c) => `chest ${c.id}: ${c.type} at ${c.position?.x},${c.position?.y}`),
        ...build.inserters.map((i) => `inserter ${i.id}: ${i.source.type} ${i.source.id} to ${i.sink.type} ${i.sink.id}`),
        ...build.belts.map((b) => `belt ${b.id}: ${b.lanes.map((l) => `${l.ingredient?.name ?? ""} ${l.lane_end?.kind ?? "none"}`).join(", ")}`),
        `rows ${build.entities.filter((e) => e.row).map((e) => `${e.entity_number}=${e.row!.list[0]}${e.row!.id}`).join(" ")}`,
    ];
}

describe("a chest that no inserter touches", () => {
    it("leaves out the two infinity chests that loaders feed, each with a note, and does not count them as read", () => {
        const build = imported();
        expect(build.chests.map((c) => c.position)).not.toContainEqual({ x: 5.5, y: 0.5 });
        expect(build.chests.map((c) => c.position)).not.toContainEqual({ x: 5.5, y: 4.5 });
        for (const n of [5, 15]) expect(build.entities.find((e) => e.entity_number === n)!.row).toBeUndefined();
        expect(build.notes.filter((n) => n.code === "chest:untouched").map((n) => [n.entity_number, n.please_check])).toEqual([[5, false], [15, false]]);
        expect(build.read).toEqual([{ name: "inserter", count: 2 }, { name: "belt", count: 2 }, { name: "chest", count: 2 }]);
        expect(sketch(build)).toEqual([
            "chest 3: infinity-chest at 0.5,-1.5",
            "chest 4: buffer-chest at 2.5,2.5",
            "inserter 1: chest 3 to belt 1",
            "inserter 2: belt 1 to chest 4",
            "belt 1:  infinite, iron-plate infinite",
            "rows 1=b1 2=b1 3=b1 4=b1 21=c3 22=i1 23=i2 24=c4",
        ]);
    });

    it("imports the chests that an inserter touches as before, with the belt the loader ends and no question", () => {
        const build = imported();
        const touched = build.chests.filter((c) => c.position?.x !== 5.5);
        expect(touched).toEqual([
            { type: "infinity-chest", id: 3, item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 50 }], remove_unfiltered_items: false, position: { x: 0.5, y: -1.5 } },
            { type: "buffer-chest", id: 4, storage_size: 48, item_filter: { name: "iron-plate", quality: "normal" }, prototype: "steel-chest", position: { x: 2.5, y: 2.5 } },
        ]);
        expect(build.inserters.map((i) => `${i.id}: ${i.source.type} ${i.source.id} to ${i.sink.type} ${i.sink.id}`)).toEqual(["1: chest 3 to belt 1", "2: belt 1 to chest 4"]);
        expect(build.belts.map((b) => b.lanes.map((l) => `${l.ingredient?.name ?? ""} ${l.lane_end?.kind ?? "none"}`))).toEqual([[" infinite", "iron-plate infinite"]]);
        expect(build.questions).toEqual([]);
        for (const [n, id] of [[21, 3], [24, 4]]) expect(build.entities.find((e) => e.entity_number === n)!.row).toEqual({ list: "chests", id });
    });
});
