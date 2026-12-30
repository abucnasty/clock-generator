/**
 * The blueprint of a sample's own build (`<sample>-build.blueprint`) belongs to its sample: with the answers beside it, it
 * imports without an open question to the lists of the sample. Each difference is stated here with its cause. A change of the
 * sample, of the blueprint or of the import that moves one shows here; `scripts/sample-blueprints.js` writes the files.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { differencesFromSample, type SampleFile, type SampleLayout } from "../../tests/import/sample-build";
import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, isBlockingQuestion, type ImportInputs } from "./index";

const RESOURCES = path.resolve(__dirname, "../../resources");
const SAMPLES = path.join(RESOURCES, "config-samples");
const DATA = JSON.parse(fs.readFileSync(path.join(RESOURCES, "data-filtered.json"), "utf8")) as FactorioData;

/**
 * Four of the builds have no filter set on inserters where the sample states one. The filter names all that the inserter's source
 * gives, so it keeps nothing out.
 */
const BUILDS: Record<string, SampleLayout & { differences: string[] }> = {
    // The sample has the drills' speed of a copy that stands alone. Here the beacons of the neighbours reach them too.
    "grenade-240-fills-belt-exactly": { differences: [
        "12 x drills speed_bonus: 17.725, imported 19.0575",
    ] },
    // The sample feeds coal onto one lane. Without the feeder the import takes both as full, and it asks nothing. A belt of each copy's own states no sharing.
    "productivity-module-80-chest-chain": { step: { x: 0, y: 40 }, differences: [
        "6 x belt 1 lane 1 sharing: per_copy, imported nothing",
        "6 x belt 1 lane 2 ingredient: null, imported coal",
    ] },
    // The coil of belts after the last machine ends at a splitter, so the import does not know how the lanes end. Copies 2 and 4 are not quite like the others.
    "agricultural-250": { differences: [
        "1 x belt 1 lane 1 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "1 x belt 1 lane 2 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "1 x belt 2 flow_direction: 4, imported nothing",
        "1 x belt 2 lane 1 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "1 x belt 2 lane 2 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "2 x inserters: at another place",
        "3 x inserters source on belt 2 near_lane: 2, imported 1",
        "5 x chests item_filter: [{ item_name: agricultural-science-pack, request_count: 1 }], imported []",
    ] },
    // The sample lists the inserters and infinity chests that fill the belt with every copy. The build has them once, and one chest for each inserter.
    // The import does not write where such an inserter drops, only which way the belt runs.
    "automation-240": { differences: [
        "1 x belt 2 lane 2 ingredient: automation-science-pack, imported null",
        "1 x inserters sink on belt 1 drop: { lane: 1, position: 0 }, imported nothing",
        "1 x inserters sink on belt 1 drop: { lane: 2, position: 0 }, imported nothing",
        "16 x chests: only in the sample",
        "2 x chests: only in the blueprint",
        "2 x inserters: only in the blueprint",
        "34 x inserters: only in the sample",
        "9 x inserters filters: [automation-science-pack], imported nothing",
        "9 x inserters filters: [copper-plate, iron-gear-wheel], imported nothing",
    ] },
    // The packs land on the other lane of the second output belt than the sample states.
    "chemical-240-shared-foundry": { differences: [
        "1 x belt 6 lane 1 ingredient: chemical-science-pack, imported null",
        "1 x belt 6 lane 2 ingredient: null, imported chemical-science-pack",
    ] },
    // The sample leaves a lane empty that the import takes as full without the feeder, and names the circuits on both lanes of a belt where they land on one.
    "electromagnetic-240-recycler-belt-fed": { differences: [
        "1 x belt 2 lane 2 ingredient: null, imported processing-unit",
        "1 x belt 3 lane 1 ingredient: advanced-circuit, imported null",
    ] },
    // The two output inserters of a copy have a chest each, and the sample has one chest for both.
    "electromagnetic-330": { differences: [
        "11 x chests item_filter: [{ item_name: electromagnetic-science-pack, request_count: 64 }], imported []",
        "11 x chests: only in the blueprint",
        "11 x inserters: only in the blueprint",
        "11 x inserters: only in the sample",
    ] },
    "electromagnetic-480": { differences: [] },
    // The output inserters do not stand alike in every copy, and drop onto more than one belt.
    "logistic-240": { differences: [
        "1 x belt 1 lane 1 ingredient: logistic-science-pack, imported null",
        "2 x inserters sink on belt 1 belt_direction: 4, imported 12",
        "6 x inserters: at another place",
    ] },
    // The belt turns, so the import gives no one direction.
    "metallurgic-45": { differences: [
        "1 x belt 1 flow_direction: 4, imported nothing",
        "1 x inserters filters: [carbon], imported nothing",
        "1 x inserters filters: [coal, coal], imported nothing",
        "1 x inserters filters: [metallurgic-science-pack], imported nothing",
        "1 x inserters filters: [tungsten-carbide], imported nothing",
        "1 x inserters filters: [tungsten-plate], imported nothing",
        "3 x inserters filters: [tungsten-ore, tungsten-ore], imported nothing",
    ] },
    // The output belts run out of the blueprint. The coal goes on through splitters to the next copies, so the import does not know how those lanes end.
    "military-240": { differences: [
        "1 x belt 1 lane 1 lane_end: { kind: infinite }, imported nothing",
        "1 x belt 1 lane 2 lane_end: { kind: infinite }, imported nothing",
        "1 x belt 2 lane 1 lane_end: { kind: infinite }, imported nothing",
        "1 x belt 2 lane 2 lane_end: { kind: infinite }, imported nothing",
        "3 x belt 5 lane 1 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "3 x belt 5 lane 2 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "3 x belt 6 lane 1 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "3 x belt 6 lane 2 lane_end: { kind: dead_end }, imported { kind: unknown }",
    ] },
    "production-120-two-belts": { differences: [
        "7 x inserters filters: [iron-stick], imported nothing",
        "7 x inserters filters: [production-science-pack], imported nothing",
        "7 x inserters filters: [rail], imported nothing",
        "7 x inserters filters: [steel-plate], imported nothing",
    ] },
    // The import names the packs only on the lane they are dropped on, and the sample on both.
    "utility-120": { differences: [
        "1 x belt 3 lane 2 ingredient: utility-science-pack, imported null",
        "7 x inserters filters: [flying-robot-frame, low-density-structure], imported nothing",
        "7 x inserters filters: [processing-unit, low-density-structure], imported nothing",
        "7 x inserters filters: [utility-science-pack], imported nothing",
    ] },
    // The blueprint is a later form of the build. Eight inserters stand elsewhere, one belt brings what the sample has on two, and packs go onto the output belts in another way.
    "utility-320-metered-takers": { step: { x: 0, y: 40 }, over_diagonal: true, differences: [
        "24 x inserters: at another place",
        "3 x belt 1 flow_direction: 0, imported nothing",
        "3 x belt 2 flow_direction: 12, imported nothing",
        "3 x belt 5 flow_direction: 12, imported nothing",
        "3 x belt 5 lane 1 ingredient: flying-robot-frame, imported processing-unit",
        "3 x belt 5 lane 2 ingredient: processing-unit, imported flying-robot-frame",
        "3 x inserters direction: 12, imported 8",
        "3 x inserters direction: 4, imported 12",
        "3 x inserters sink on belt 3 belt_direction: 12, imported 4",
        "3 x inserters sink on belt 3 belt_direction: 8, imported 0",
        "3 x inserters sink on belt 4 belt_direction: 12, imported 4",
        "3 x inserters sink on belt 4 belt_direction: 8, imported 0",
        "3 x inserters source on belt 1 pickup_capture: { entity_name: express-transport-belt, entity_type: transport-belt, model: belt, model_version: 2, status: supported }, imported { entity_name: express-underground-belt, entity_type: underground-belt, model: belt, model_version: 2, status: supported }",
        "3 x inserters source on belt 1 pickup_layout: side-straight, imported front-entrance",
        "3 x inserters source on belt 1 pickup_length: 1, imported 0.5",
        "6 x belt 4 lane 2 ingredient: null, imported utility-science-pack",
        "9 x inserters source on belt 2 near_lane: 2, imported 1",
    ] },
    "stone-brick-120-drill-direct-insert": { step: { x: 0, y: 20 }, differences: [] },
    "stone-brick-half-drill-belt": { differences: [] },
};

const answered = fs.readdirSync(SAMPLES, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith("-build.answers.json"));
const folder_of = new Map(answered.map(file => [path.basename(file, "-build.answers.json"), path.join(SAMPLES, path.dirname(file))]));

describe("the blueprint of a sample's own build", () => {
    it("is there for each of these samples and no other", () => {
        expect([...folder_of.keys()].sort()).toEqual(Object.keys(BUILDS).sort());
    });

    it.each(Object.entries(BUILDS))("%s", (name, { differences, ...layout }) => {
        const read = (end: string) => fs.readFileSync(path.join(folder_of.get(name)!, `${name}${end}`), "utf8").trim();
        const sample = JSON.parse(read(".json")) as SampleFile;
        const inputs = JSON.parse(read("-build.answers.json")) as ImportInputs & { setpoint: SampleFile["setpoint"] };
        const text = read("-build.blueprint");
        const build = importBlueprint(text, inputs, DATA);
        if (build.kind !== "build") throw new Error(build.problem);

        // the setpoint is that of all copies, which the blueprint holds as one
        const { item, items_per_second } = sample.setpoint;
        expect(inputs.setpoint).toEqual({ item, items_per_second, copies: 1 });
        expect(build.questions.filter(isBlockingQuestion).map(({ key }) => key).filter(key => !(key in inputs.answers))).toEqual([]);
        const { entities } = decodeBlueprintFileBrowser(text).blueprint!;
        expect(entities.filter(entity => /combinator|loader|infinity-pipe/.test(entity.name))).toEqual([]);
        expect(differencesFromSample(sample, build, layout)).toEqual(differences);
    });
});
