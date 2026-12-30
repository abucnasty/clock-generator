/**
 * The blueprint of a sample's own build (`<sample>-build.blueprint`) belongs to its sample: with the answers beside it, it
 * imports without an open question to the lists of the sample. Each difference is stated here with its cause. A change of the
 * sample, of the blueprint or of the import that moves one shows here; `scripts/sample-blueprints.js` writes the files.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { differencesFromSample, type SampleFile, type SampleLayout } from "../../tests/import/sample-build";
import { pairRows } from "../../tests/import/sample-rows.mjs";
import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, isBlockingQuestion, type ImportInputs } from "./index";

const RESOURCES = path.resolve(__dirname, "../../resources");
const SAMPLES = path.join(RESOURCES, "config-samples");
const DATA = JSON.parse(fs.readFileSync(path.join(RESOURCES, "data-filtered.json"), "utf8")) as FactorioData;

interface Expected {
    differences: string[];
    /** The drops that the output lines hold, where the import writes output lines. The sample states no lines to compare them with. */
    line_drops?: number;
    /** The drops that the import could not put on output lines */
    fallbacks?: number;
}
/**
 * Many of the builds have no filter set on inserters where the sample states one. The filter names all that the inserter's source
 * gives, so it keeps nothing out.
 */
const BUILDS: Record<string, SampleLayout & Expected> = {
    // The sample has the drills' speed of a copy that stands alone. Here the beacons of the neighbours reach them too.
    "grenade-240-fills-belt-exactly": { line_drops: 28, differences: [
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
    "automation-240": { line_drops: 9, differences: [
        "1 x belt 2 lane 2 ingredient: automation-science-pack, imported null",
        "1 x inserters sink on belt 1 drop: { lane: 1, position: 0 }, imported nothing",
        "1 x inserters sink on belt 1 drop: { lane: 1, position: 1 }, imported nothing",
        "1 x inserters sink on belt 1 drop: { lane: 2, position: 0 }, imported nothing",
        "1 x inserters sink on belt 1 drop: { lane: 2, position: 1 }, imported nothing",
        "16 x chests: only in the sample",
        "2 x chests: only in the blueprint",
        "2 x inserters source: chest, imported another chest",
        "32 x inserters: only in the sample",
        "9 x inserters filters: [automation-science-pack], imported nothing",
        "9 x inserters filters: [copper-plate, iron-gear-wheel], imported nothing",
    ] },
    // The packs land on the other lane of the second output belt than the sample states.
    "chemical-240-shared-foundry": { line_drops: 4, differences: [
        "1 x belt 6 lane 1 ingredient: chemical-science-pack, imported null",
        "1 x belt 6 lane 2 ingredient: null, imported chemical-science-pack",
    ] },
    // The sample leaves a lane empty that the import takes as full without the feeder, and names the circuits on both lanes of a belt where they land on one.
    "electromagnetic-240-recycler-belt-fed": { fallbacks: 5, differences: [
        "1 x belt 2 lane 2 ingredient: null, imported processing-unit",
        "1 x belt 3 lane 1 ingredient: advanced-circuit, imported null",
    ] },
    // The two output inserters of a copy have a chest each, and the sample has one chest for both.
    "electromagnetic-330": { differences: [
        "11 x chests item_filter: [{ item_name: electromagnetic-science-pack, request_count: 64 }], imported []",
        "11 x chests: only in the blueprint",
        "11 x inserters sink: chest, imported another chest",
    ] },
    "electromagnetic-480": { line_drops: 16, differences: [] },
    // The output inserters do not stand alike in every copy, and drop onto more than one belt.
    "logistic-240": { line_drops: 11, differences: [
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
    "military-240": { line_drops: 10, differences: [
        "1 x belt 1 lane 1 lane_end: { kind: infinite }, imported nothing",
        "1 x belt 1 lane 2 lane_end: { kind: infinite }, imported nothing",
        "1 x belt 2 lane 1 lane_end: { kind: infinite }, imported nothing",
        "1 x belt 2 lane 2 lane_end: { kind: infinite }, imported nothing",
        "3 x belt 5 lane 1 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "3 x belt 5 lane 2 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "3 x belt 6 lane 1 lane_end: { kind: dead_end }, imported { kind: unknown }",
        "3 x belt 6 lane 2 lane_end: { kind: dead_end }, imported { kind: unknown }",
    ] },
    "production-120-two-belts": { line_drops: 7, differences: [
        "7 x inserters filters: [iron-stick], imported nothing",
        "7 x inserters filters: [production-science-pack], imported nothing",
        "7 x inserters filters: [rail], imported nothing",
        "7 x inserters filters: [steel-plate], imported nothing",
    ] },
    // The import names the packs only on the lane they are dropped on, and the sample on both.
    "utility-120": { line_drops: 7, differences: [
        "1 x belt 3 lane 2 ingredient: utility-science-pack, imported null",
        "7 x inserters filters: [flying-robot-frame, low-density-structure], imported nothing",
        "7 x inserters filters: [processing-unit, low-density-structure], imported nothing",
        "7 x inserters filters: [utility-science-pack], imported nothing",
    ] },
    // The blueprint is a later form of the build. Eight inserters stand elsewhere, one belt brings what the sample has on two, one has its lanes the other way round, and packs go onto the output belts in another way.
    "utility-320-metered-takers": { step: { x: 0, y: 40 }, over_diagonal: true, line_drops: 18, differences: [
        "24 x inserters: at another place",
        "3 x belt 1 flow_direction: 0, imported nothing",
        "3 x belt 2 flow_direction: 12, imported nothing",
        "3 x belt 2 lane 1 ingredient: processing-unit, imported flying-robot-frame",
        "3 x belt 2 lane 2 ingredient: flying-robot-frame, imported processing-unit",
        "3 x belt 5 flow_direction: 12, imported nothing",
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
    // The belt runs on into a splitter whose drain is left out. The build has a chest for each inserter that takes the bacteria out, and the sample one for all.
    "iron-bacteria-380-cultivation": { differences: [
        "1 x belt 1 lane 1 lane_end: { kind: infinite }, imported { kind: unknown }",
        "1 x belt 1 lane 2 lane_end: { kind: infinite }, imported { kind: unknown }",
        "1 x chests item_filter: [{ item_name: iron-bacteria, request_count: 1 }], imported []",
        "3 x chests: only in the blueprint",
        "3 x inserters sink: chest, imported another chest",
    ] },
    // The loaders that drained the two input belts are left out, so one belt ends and the other stops at a splitter.
    "rocket-fuel-60": { line_drops: 2, differences: [
        "1 x belt 1 lane 1 lane_end: { kind: infinite }, imported { kind: dead_end }",
        "1 x belt 1 lane 2 lane_end: { kind: infinite }, imported { kind: dead_end }",
        "1 x belt 3 lane 1 lane_end: { kind: infinite }, imported { kind: unknown }",
        "1 x belt 3 lane 2 lane_end: { kind: infinite }, imported { kind: unknown }",
    ] },
    "accumulator-320": { line_drops: 18, differences: [] },
    // The scaffold's beacons and foundry are wider than the step that the sample states. The sample leaves a lane of the second circuits belt empty.
    "advanced-circuit-230": { line_drops: 6, differences: [
        "1 x belt 5 lane 2 ingredient: null, imported electronic-circuit",
        "1 x copies 10 apart, built 22 apart",
        "3 x inserters filters: [coal, coal], imported nothing",
        "6 x inserters filters: [advanced-circuit], imported nothing",
        "6 x inserters filters: [copper-cable], imported nothing",
        "6 x inserters filters: [electronic-circuit], imported nothing",
        "6 x inserters filters: [plastic-bar], imported nothing",
    ] },
    // As above.
    "advanced-circuit-240": { line_drops: 6, differences: [
        "1 x belt 4 lane 2 ingredient: null, imported electronic-circuit",
        "1 x copies 10 apart, built 22 apart",
        "3 x inserters filters: [coal, coal], imported nothing",
        "6 x inserters filters: [advanced-circuit], imported nothing",
        "6 x inserters filters: [copper-cable], imported nothing",
        "6 x inserters filters: [electronic-circuit], imported nothing",
        "6 x inserters filters: [plastic-bar], imported nothing",
    ] },
    // The product's belt runs through the build, so the import takes it for an output belt: it states how the lanes end only for a belt that feeds the build.
    "copper-cable-fast": { differences: [
        "1 x belt 2 lane 1 lane_end: { kind: infinite }, imported nothing",
        "1 x belt 2 lane 1 stack_size: 1, imported 4",
        "1 x belt 2 lane 2 lane_end: { kind: infinite }, imported nothing",
        "1 x inserters sink on belt 2 drop: { lane: 2, position: 0 }, imported nothing",
    ] },
    // The sample states the step of mirrored copies, and the packs' belt with furnaces on both lanes where they land on one.
    "electric-furnace-20": { line_drops: 2, differences: [
        "1 x belt 2 lane 2 ingredient: electric-furnace, imported null",
        "1 x copies 12 apart, built 23 apart",
        "2 x inserters filters: [advanced-circuit], imported nothing",
        "2 x inserters filters: [electric-furnace], imported nothing",
        "2 x inserters filters: [steel-plate], imported nothing",
        "6 x inserters filters: [stone-brick], imported nothing",
    ] },
    "electronic-circuit-2-belt-chest": { differences: [] },
    // The import reads the pickup from the last tile of the belt as inline, which no clock is made for yet.
    "electronic-circuit-2-front-straight-end": { differences: [
        "1 x inserters source on belt 1 front_end_supply: kept_fed, imported nothing",
        "1 x inserters source on belt 1 near_lane: 1, imported nothing",
        "1 x inserters source on belt 1 pickup_layout: front-straight-end, imported nothing",
        "1 x inserters source on belt 1 pickup_length: 1, imported nothing",
    ] },
    // As in `copper-cable-fast`.
    "electronic-circuit-long-handed": { differences: [
        "1 x belt 2 lane 1 lane_end: { kind: infinite }, imported nothing",
        "1 x belt 2 lane 1 stack_size: 1, imported 4",
        "1 x belt 2 lane 2 lane_end: { kind: infinite }, imported nothing",
        "1 x inserters sink on belt 2 drop: { lane: 2, position: 0 }, imported nothing",
    ] },
    // The build has its belts the other way round than the sample states. Both input belts turn, so the import gives them no one direction.
    "flying-robot-frame-80": { line_drops: 12, differences: [
        "1 x belt 1 lane 1 ingredient: flying-robot-frame, imported null",
        "1 x belt 1 lane 2 ingredient: null, imported flying-robot-frame",
        "1 x belt 2 flow_direction: 4, imported nothing",
        "1 x belt 2 lane 1 ingredient: steel-plate, imported electric-engine-unit",
        "1 x belt 2 lane 2 ingredient: electric-engine-unit, imported steel-plate",
        "1 x belt 5 flow_direction: 4, imported nothing",
        "1 x belt 5 lane 1 ingredient: electronic-circuit, imported battery",
        "1 x belt 5 lane 2 ingredient: battery, imported electronic-circuit",
        "12 x inserters filters: [electronic-circuit, battery], imported nothing",
        "12 x inserters filters: [flying-robot-frame], imported nothing",
        "12 x inserters filters: [steel-plate, electric-engine-unit], imported nothing",
        "12 x inserters source on belt 2 near_lane: 2, imported 1",
        "12 x inserters source on belt 5 near_lane: 1, imported 2",
    ] },
    // The copies are not quite alike: other beacons reach three machines. The circuits' belt turns, so the import gives it no one direction.
    "inserter-crafting-240-shared-signal-clock": { line_drops: 2, differences: [
        "1 x belt 2 flow_direction: 4, imported nothing",
        "1 x belt 3 lane 1 ingredient: inserter, imported null",
        "1 x inserters source on belt 2 near_lane: 1, imported 2",
        "1 x machines crafting_speed: 44.921875, imported 40.3125",
        "12 x inserters filters: [iron-ore], imported nothing",
        "12 x inserters filters: [iron-plate], imported nothing",
        "2 x machines crafting_speed: 91.875, imported 86.1655",
        "3 x inserters filters: [electronic-circuit], imported nothing",
        "3 x inserters filters: [inserter], imported nothing",
        "3 x inserters filters: [iron-gear-wheel], imported nothing",
    ] },
    // As in `copper-cable-fast`.
    "iron-gear-wheel-bulk": { differences: [
        "1 x belt 2 lane 1 lane_end: { kind: infinite }, imported nothing",
        "1 x belt 2 lane 1 stack_size: 1, imported 4",
        "1 x belt 2 lane 2 lane_end: { kind: infinite }, imported nothing",
        "1 x inserters sink on belt 2 drop: { lane: 2, position: 0 }, imported nothing",
    ] },
    // The sample feeds coal onto one lane. Without the feeder the import takes both as full, and it asks nothing.
    "lds-240": { line_drops: 4, differences: [
        "1 x belt 2 lane 2 ingredient: null, imported coal",
    ] },
    "processing-unit-15-chest-fed": { differences: [
        "1 x inserters filters: [processing-unit], imported nothing",
    ] },
    // The build stands a quarter turn from the sample's directions. The import names the units only on the lane they are dropped on. The inserters that take the exported circuits away stay, since the import asks the rate for them.
    "processing-unit-80-circuit-export": { differences: [
        "1 x belt 3 lane 1 ingredient: processing-unit, imported null",
        "1 x belt 4 lane 2 ingredient: processing-unit, imported null",
        "1 x inserters direction: 12, imported 0",
        "1 x inserters direction: 4, imported 8",
        "14 x inserters direction: 8, imported 12",
        "6 x inserters direction: 0, imported 4",
    ] },
    // The sample has one chest of ore for the four inserters that the build gives a chest each.
    "iron-ore-voider-400-exact-speed": { differences: [
        "1 x chests item_filter: [{ item_name: iron-ore, request_count: 1000 }], imported [{ item_name: iron-ore, request_count: 100 }]",
        "2 x inserters filters: [iron-ore], imported nothing",
        "3 x chests: only in the blueprint",
        "3 x inserters source: chest, imported another chest",
    ] },
    // As above.
    "iron-ore-voider-400-overbeaconed": { differences: [
        "1 x chests item_filter: [{ item_name: iron-ore, request_count: 1000 }], imported [{ item_name: iron-ore, request_count: 100 }]",
        "2 x inserters filters: [iron-ore], imported nothing",
        "3 x chests: only in the blueprint",
        "3 x inserters source: chest, imported another chest",
    ] },
    // A belt of each copy's own states no sharing, and the packs land on one lane.
    "automation-120-foundries-feed-belt-to-assembler": { differences: [
        "9 x belt 1 lane 1 sharing: per_copy, imported nothing",
        "9 x belt 1 lane 2 sharing: per_copy, imported nothing",
        "9 x belt 2 lane 1 ingredient: automation-science-pack, imported null",
    ] },
    // The step is that of the scaffold's two rows of beacons. The inserters of the two rows fill both lanes of an output belt.
    "logistic-240-direct-insert": { line_drops: 12, differences: [
        "1 x belt 1 lane 2 ingredient: null, imported logistic-science-pack",
        "1 x belt 2 lane 2 ingredient: null, imported logistic-science-pack",
        "1 x copies 12 apart, built 21 apart",
    ] },
    "utility-120-processing-unit-and-lds-on-one-belt": { line_drops: 7, differences: [
        "7 x inserters filters: [flying-robot-frame, flying-robot-frame], imported nothing",
        "7 x inserters filters: [low-density-structure, processing-unit], imported nothing",
        "7 x inserters filters: [utility-science-pack], imported nothing",
    ] },
    // The last copy is the left half of one. The packs leave each copy on belts of its own, and in one of the two rows they land on the other lane than the sample states.
    "utility-480-lds-foundry-chain": { line_drops: 28, differences: [
        "14 x inserters filters: [plastic-bar], imported nothing",
        "14 x inserters: only in the sample",
        "28 x inserters filters: [low-density-structure], imported nothing",
        "28 x inserters filters: [processing-unit, flying-robot-frame], imported nothing",
        "28 x inserters filters: [utility-science-pack], imported nothing",
        "4 x belt 4 lane 1 ingredient: utility-science-pack, imported null",
        "4 x belt 4 lane 2 ingredient: null, imported utility-science-pack",
        "4 x inserters filters: [coal], imported nothing",
        "6 x machines: only in the sample",
    ] },
    // The sample lists the test's chest behind the loader.
    "iron-plate-80-car-chest": { line_drops: 2, differences: [
        "1 x chests: only in the sample",
    ] },
    // The sample lists the test's chest behind the loader.
    "lithium-plate-80-silo-chest": { line_drops: 6, differences: [
        "1 x chests: only in the sample",
    ] },
    // As above. The steel lands on one lane.
    "steel-plate-26-wagon-chest": { differences: [
        "1 x belt 1 lane 1 ingredient: steel-plate, imported null",
        "1 x chests: only in the sample",
    ] },
};

const answered = fs.readdirSync(SAMPLES, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith("-build.answers"));
const folder_of = new Map(answered.map(file => [path.basename(file, "-build.answers"), path.join(SAMPLES, path.dirname(file))]));

const read = (name: string, end: string) => fs.readFileSync(path.join(folder_of.get(name)!, `${name}${end}`), "utf8").trim();
const buildOf = (text: string, inputs: ImportInputs) => {
    const build = importBlueprint(text, inputs, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};

describe("the blueprint of a sample's own build", () => {
    it("is there for each of these samples and no other", () => {
        expect([...folder_of.keys()].sort()).toEqual(Object.keys(BUILDS).sort());
    });

    it.each(Object.entries(BUILDS))("%s", (name, { differences, line_drops, fallbacks = 0, ...layout }) => {
        const sample = JSON.parse(read(name, ".json")) as SampleFile;
        const inputs = JSON.parse(read(name, "-build.answers")) as ImportInputs & { setpoint: SampleFile["setpoint"] };
        const text = read(name, "-build.blueprint");
        const build = buildOf(text, inputs);

        // the setpoint is that of all copies, which the blueprint holds as one
        const { item, items_per_second, counts } = sample.setpoint;
        expect(inputs.setpoint).toEqual({ item, items_per_second, counts, copies: 1 });
        expect(build.questions.filter(isBlockingQuestion).map(({ key }) => key).filter(key => !(key in inputs.answers))).toEqual([]);
        const { entities } = decodeBlueprintFileBrowser(text).blueprint!;
        expect(entities.filter(entity => /combinator|loader|infinity-pipe/.test(entity.name))).toEqual([]);
        expect(differencesFromSample(sample, build, layout)).toEqual(differences);
        const lines = build.output_lines;
        expect(lines !== null && "drops" in lines ? lines.drops.length : undefined).toBe(line_drops);
        expect(lines?.fallbacks ?? []).toHaveLength(fallbacks);
    });

    it.each([
        // the import writes the drop on the inserter, which takes from another chest than the sample states
        { name: "automation-240", inserter: 3, position: 5, line: "1 x inserters sink on belt 1 drop: { lane: 2, position: 5 }, imported nothing" },
        // the import has the drop on the output lines
        { name: "grenade-240-fills-belt-exactly", inserter: 0, position: 4, line: "7 x inserters sink on belt 1 drop: 4 after another, imported 3 after it" },
    ])("states a drop of $name that lands elsewhere", ({ name, inserter, position, line }) => {
        const sample = JSON.parse(read(name, ".json")) as SampleFile;
        Object.assign(sample.inserters[inserter].sink!.drop!, { position });
        const build = buildOf(read(name, "-build.blueprint"), JSON.parse(read(name, "-build.answers")) as ImportInputs);
        expect(differencesFromSample(sample, build)).toContain(line);
    });
});

describe("a sample without positions", () => {
    /** The sample, and the import of its scaffold: one build, whatever number of copies it holds */
    const scaffolded = (stem: string) => {
        const text = (end: string) => fs.readFileSync(path.join(SAMPLES, `${stem}${end}`), "utf8").trim();
        const sample = JSON.parse(text(".json")) as SampleFile;
        const { item, items_per_second } = sample.setpoint;
        const research = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
        const inputs = { research, setpoint: { item, items_per_second, copies: 1 }, answers: {} } as ImportInputs;
        return { sample, build: buildOf(text(".scaffold"), inputs) };
    };
    const LDS = "intermediates/lds/lds-240", ACCUMULATORS = "intermediates/accumulator/accumulator-320";

    it.each([LDS, ACCUMULATORS])("has a partner of its own for every row of %s", stem => {
        const { sample, build } = scaffolded(stem);
        for (const copies of Object.values(pairRows(sample, build as unknown as Parameters<typeof pairRows>[1]))) {
            const given = copies.flat();
            expect(copies).toHaveLength(sample.setpoint.copies);
            expect(given).not.toContain(undefined);
            expect(new Set(given).size).toBe(given.length);
        }
    });

    it("gives the same differences in another order of its rows, and one more for a filter that changes", () => {
        const { sample, build } = scaffolded(LDS);
        const differences = differencesFromSample(sample, build);
        const [first, second, plastic, third, fourth] = sample.machines;
        expect(differencesFromSample({ ...sample, machines: [third, second, plastic, first, fourth] }, build)).toEqual(differences);
        sample.inserters[2].filters = [{ name: "coal", quality: "normal" }];
        expect(differencesFromSample(sample, build)).toEqual([...differences, "1 x inserters filters: [coal], imported nothing"].sort());
    });

    it("lies the right way up on a build that is the same upside down but for the lanes of its belts", () => {
        const { sample, build } = scaffolded("science/utility/utility-480-lds-foundry-chain");
        sample.setpoint.copies = 1;
        // the search takes the first of equal places, so one of the two orders starts on the wrong side
        for (const machines of [build.machines, [...build.machines].reverse()]) {
            expect(differencesFromSample(sample, { ...build, machines }).filter(line => / x belt [12] /.test(line))).toEqual([]);
        }
    });

    it("states another step between the copies", () => {
        const { sample, build } = scaffolded(ACCUMULATORS);
        expect(differencesFromSample(sample, build)).toEqual([]);
        sample.setpoint.copy_offset = { x: 10, y: 0 };
        expect(differencesFromSample(sample, build)).toEqual(["1 x copies 10 apart, built 16 apart"]);
    });
});
