/**
 * Mining drills of a paste that get no drill row: each is listed in the layout with its place and the code of the one note
 * that gives the reason. The mocks are hand-written blueprints, encoded as the game writes one.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

const paste = (entities: object[], inputs: Partial<ImportInputs> = {}, data: FactorioData = DATA): ImportBuild => {
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562949954076673, entities } as unknown as FactorioBlueprint });
    const build = importBlueprint(text, { research: RESEARCH, answers: {}, ...inputs }, data);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};

const IRON_ORE = { "drill-ore:20": { name: "iron-ore", quality: "normal" as const } };

/** Every note that says a drill is left out, as the rows of the layout name it */
const drillNotes = (build: ImportBuild) => build.notes
    .filter(note => note.code.startsWith("drill:") || note.code.startsWith("drill-left-out:"))
    .map(({ entity_number, code }) => ({ entity_number, code }));

/**
 * Not in the order of their numbers: drill 9 drops onto the belt 10, drill 4 onto the ground, and a pumpjack gives no item.
 * Drill 20 drops into a machine with no recipe, so its ore is asked. Machine 1 is clocked.
 */
const MIXED = [
    { entity_number: 9, name: "electric-mining-drill", position: { x: 1.5, y: 4.5 } },
    { entity_number: 10, name: "transport-belt", position: { x: 1.5, y: 2.5 }, direction: 4 },
    { entity_number: 7, name: "pumpjack", position: { x: 10.5, y: 4.5 }, direction: 8 },
    { entity_number: 4, name: "electric-mining-drill", position: { x: 20.5, y: 4.5 }, direction: 4 },
    { entity_number: 20, name: "electric-mining-drill", position: { x: 30.5, y: 4.5 } },
    { entity_number: 21, name: "assembling-machine-2", position: { x: 30.5, y: 1.5 } },
    { entity_number: 1, name: "assembling-machine-2", position: { x: 40.5, y: 1.5 }, recipe: "iron-gear-wheel" },
];
const ROW_4 = { entity_number: 4, name: "electric-mining-drill", position: { x: 20.5, y: 4.5 }, direction: 4, code: "drill:no-target" };
const ROW_7 = { entity_number: 7, name: "pumpjack", position: { x: 10.5, y: 4.5 }, direction: 8, code: "drill:no-ore-item" };
const ROW_9 = { entity_number: 9, name: "electric-mining-drill", position: { x: 1.5, y: 4.5 }, direction: 0, code: "drill:onto-belt" };
const ROW_20 = { entity_number: 20, name: "electric-mining-drill", position: { x: 30.5, y: 4.5 }, direction: 0, code: "drill-left-out:target-has-no-id" };

describe("drills that get no row", () => {
    it("lists each one in the layout by entity number, with its place and the code of its note", () => {
        const build = paste(MIXED);
        expect(build.layout.left_out_drills).toEqual([ROW_4, ROW_7, ROW_9]);
        expect(drillNotes(build)).toEqual(build.layout.left_out_drills.map(({ entity_number, code }) => ({ entity_number, code })));
    });

    it("does not list a drill whose ore is asked, and lists it once the answer leaves it out", () => {
        const open = paste(MIXED);
        expect(open.questions).toMatchObject([{ kind: "drill-ore", subject: { entity_number: 20 } }]);
        expect(open.layout.left_out_drills.map(drill => drill.entity_number)).not.toContain(20);
        const settled = paste(MIXED, { answers: IRON_ORE });
        expect(settled.questions).toEqual([]);
        expect(settled.layout.left_out_drills).toEqual([ROW_4, ROW_7, ROW_9, ROW_20]);
        expect(drillNotes(settled)).toEqual(settled.layout.left_out_drills.map(({ entity_number, code }) => ({ entity_number, code })));
    });

    it("lists a drill the game data has no row for", () => {
        const { "electric-mining-drill": _dropped, ...drills } = DATA["mining-drill"];
        const build = paste(MIXED, {}, { ...DATA, "mining-drill": drills } as FactorioData);
        expect(build.layout.left_out_drills).toContainEqual({ ...ROW_9, code: "drill:no-data" });
    });

    it("lists no drill that has a row", () => {
        const furnace = { entity_number: 21, name: "electric-furnace", position: { x: 30.5, y: 1.5 } };
        const build = paste([MIXED[4], furnace], { answers: IRON_ORE });
        expect(build.drills).toHaveLength(1);
        expect(build.layout.left_out_drills).toEqual([]);
    });

    it("lists a drill onto a belt with the code of its own reason, and not one that is read", () => {
        const sample = fs.readFileSync(path.join(ENGINE, "resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.scaffold"), "utf8").trim();
        const research = { ...RESEARCH, bonuses: { ...RESEARCH.bonuses, mining_drill_productivity_bonus: 0 } };
        const { blueprint } = decodeBlueprintFileBrowser(sample) as unknown as { blueprint: { entities: object[] } };
        const inputs: Partial<ImportInputs> = { setpoint: { item: { name: "stone-brick", quality: "normal" } } };
        const build = paste([...blueprint.entities, ...MIXED.slice(0, 2).map(it => ({ ...it, entity_number: it.entity_number + 20, position: { x: it.position.x + 40, y: it.position.y } }))], { ...inputs, research });
        expect(drillNotes(build)).toEqual([{ entity_number: 29, code: "drill:onto-belt" }]);
        expect(build.layout.left_out_drills.map(drill => drill.entity_number)).toEqual([29]);
        // the productivity of the research alone leaves the first one out too
        expect(drillNotes(paste(blueprint.entities, inputs))).toEqual([{ entity_number: 7, code: "drill:belt-bonus" }]);
    });

    it("keeps all of them in the whole paste's layout where a selection takes only some machines", () => {
        const other = { entity_number: 30, name: "assembling-machine-2", position: { x: 50.5, y: 1.5 }, recipe: "copper-cable" };
        const cut = paste([...MIXED, other], { selection: [1] });
        expect(cut.selection?.units).toEqual([1]);
        expect(cut.whole?.layout.left_out_drills).toEqual([ROW_4, ROW_7, ROW_9]);
    });
});
