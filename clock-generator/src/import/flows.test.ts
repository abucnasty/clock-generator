import { itemRef as fixtureItem, sameItem, type ItemRef } from '../data/item-ref';
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import type { FactorioData } from "../data/factorio-data-types";
import { flowsDataOf } from "./assemble";
import { BlueprintEntityRead } from "./blueprint-entities";
import { decodeBlueprint } from "./decode";
import { BuildFlows, FlowsData, FlowsInputs, FlowsVector, flowsOf, knownLaneItem, resolveInserterFilters } from "./flows";
import { GeometryData, GeometryRow, geometryOf } from "./geometry";
import { cutLaneRoles, suppliedCutLanes } from "./parts";
import { BuildWorld, PrototypeRow, WorldData, worldOf } from "./world";

const ENGINE = path.resolve(__dirname, "../..");
const FIXTURES = path.join(__dirname, "fixtures", "flows");
const SAMPLES = path.join(ENGINE, "resources", "config-samples");
const read = (file: string) => fs.readFileSync(file, "utf8");

// ---------------------------------------------------------------- the data slice, taken from the game data of the repository

type Raw = Record<string, Record<string, any>>;
const RAW = JSON.parse(read(path.join(ENGINE, "resources", "data-filtered.json"))) as Raw;
const GEOMETRY_SLICE = JSON.parse(read(path.join(__dirname, "fixtures", "geometry", "data-slice.json"))) as { rows: Record<string, GeometryRow & PrototypeRow> };

type Row = GeometryRow & PrototypeRow;

/**
 * One row for each entity name of the data's `entity_footprint` (its type, tile size and collision box), with the
 * `inserter` vectors, the belt `speed` and the underground belt's `max_distance` of the data's own sections. A name the
 * footprints leave out (a pole, a pipe, a combinator) takes the row of the geometry test's slice of the same game
 * version; two names no sample holds take a row written for the case that uses them.
 */
function rowsOf(): Record<string, Row> {
    const rows: Record<string, Row> = {};
    for (const [name, footprint] of Object.entries(RAW.entity_footprint)) {
        const row: Row = { type: footprint.type, tile_width: footprint.tile_width, tile_height: footprint.tile_height };
        if (footprint.collision_box) row.collision_box = footprint.collision_box;
        const inserter = RAW.inserter[name];
        if (inserter) {
            row.pickup_position = inserter.pickup_position;
            row.insert_position = inserter.insert_position;
        }
        for (const section of ["transport_belt", "underground_belt", "splitter", "loader"]) {
            const belt = RAW[section][name];
            if (belt?.speed !== undefined) row.speed = belt.speed;
            if (belt?.max_distance !== undefined) row.max_distance = belt.max_distance;
        }
        rows[name] = row;
    }
    for (const [name, row] of Object.entries(GEOMETRY_SLICE.rows)) {
        if (!(name in rows)) rows[name] = { type: row.type, tile_width: row.tile_width, tile_height: row.tile_height };
    }
    // written for the cases of a drill into a boiler and a locomotive: the game's type names and tile sizes
    rows["boiler"] = { type: "boiler", tile_width: 3, tile_height: 2 };
    rows["locomotive"] = { type: "locomotive" };
    return rows;
}

const ROWS = rowsOf();
const WORLD_DATA: WorldData = ROWS;
const GEOMETRY_DATA: GeometryData = ROWS;

const DATA: FlowsData = {
    entity_types: Object.fromEntries(Object.entries(ROWS).map(([name, row]) => [name, row.type])),
    mining_drills: Object.fromEntries(
        Object.entries(RAW["mining-drill"]).map(([name, row]) => [name, { resource_categories: row.resource_categories, vector_to_place_result: row.vector_to_place_result }]),
    ),
    resources: Object.fromEntries(Object.entries(RAW.resource).map(([name, row]) => [name, { ...(row.category ? { category: row.category } : {}), minable: row.minable }])),
    recipes: Object.fromEntries(Object.entries(RAW.recipe).map(([name, row]) => [name, { categories: row.categories, ingredients: row.ingredients, results: row.results }])),
    crafting_machines: Object.fromEntries(
        Object.entries(RAW.crafting_machine).map(([name, row]) => [
            name,
            { type: row.type, crafting_categories: row.crafting_categories, ...(row.vector_to_place_result ? { vector_to_place_result: row.vector_to_place_result } : {}) },
        ]),
    ),
    items: Object.keys(RAW.item),
};

// ---------------------------------------------------------------- building a world, a geometry and the flows

function decoded(file: string): BlueprintEntityRead[] {
    const outcome = decodeBlueprint(read(file).trim());
    if (outcome.kind !== "blueprint") throw new Error(`not a blueprint: ${file}`);
    return outcome.entities;
}

function flowsFor(entities: BlueprintEntityRead[], inputs: FlowsInputs = { answers: {} }): BuildFlows {
    const world = worldOf(entities, WORLD_DATA);
    return flowsOf(world, geometryOf(world, entities, GEOMETRY_DATA), entities, inputs, DATA);
}

describe("prototype drop vector targets", () => {
    function dropsFor(vector: FlowsVector | undefined, direction = 0, mirror = false, integer_origin = false) {
        const tiles = [[1, 0], [1, 1], [-1, 1], [0, -1], [-1, 0], [1, -1], [0, 1], [0, 0]];
        const entities: BlueprintEntityRead[] = [
            { entity_number: 1, name: "drill", position: integer_origin ? { x: 0, y: 0 } : { x: 0.5, y: 0.5 }, direction, mirror, quality: "normal", requests: [], filters: [], use_filters: false },
            { entity_number: 2, name: "recycler", position: integer_origin ? { x: 10, y: 0 } : { x: 10.5, y: 0.5 }, direction, mirror, quality: "normal", requests: [], filters: [], use_filters: false },
            ...[0, 10].flatMap((shift, group) => tiles.map(([x, y], index) => ({ entity_number: 100 + group * 10 + index, name: "sink", position: { x: shift + x + 0.5, y: y + 0.5 }, direction: 0, mirror: false, quality: "normal", requests: [], filters: [], use_filters: false }))),
        ];
        // Drop targets can share the source's tile; sources have no footprint in this synthetic world.
        const rows: GeometryData & WorldData = { drill: { type: "mining-drill" }, recycler: { type: "furnace" }, sink: { type: "container", tile_width: 1, tile_height: 1 } };
        const world = worldOf(entities, rows);
        const data: FlowsData = {
            entity_types: { drill: "mining-drill", recycler: "furnace", sink: "container" },
            mining_drills: vector === undefined ? {} : { drill: { resource_categories: ["basic-solid"], vector_to_place_result: vector } },
            resources: { ore: { minable: { result: "ore" } } }, recipes: {}, items: ["ore"],
            crafting_machines: { recycler: { type: "furnace", crafting_categories: ["recycling"], ...(vector === undefined ? {} : { vector_to_place_result: vector }) } },
        };
        return flowsOf(world, geometryOf(world, entities, rows), entities, { answers: {} }, data);
    }

    for (const [direction, plain, mirrored] of [[0, 100, 104], [4, 101, 105], [8, 102, 101], [12, 103, 106]]) {
        for (const mirror of [false, true]) {
            it(`chooses distinct tuple and object drop targets at ${direction}, mirror ${mirror}`, () => {
                const flows = dropsFor([1.25, -0.5], direction, mirror);
                expect(dropsFor({ x: 1.25, y: -0.5 }, direction, mirror)).toEqual(flows);
                const target = mirror ? mirrored : plain;
                expect(flows.left_out_drills).toEqual([]);
                expect(flows.drills.map((drill) => drill.target)).toEqual([{ kind: "chest", entity_number: target }]);
                expect(flows.recyclers).toEqual([{ entity_number: 2, mirrored: mirror, target: { kind: "chest", entity_number: target + 10 }, reason: null }]);
            });
        }
    }

    it.each([[NaN, 0], [0, Infinity], { x: -Infinity, y: 0 }, { x: 0, y: NaN }] as FlowsVector[])("keeps nonfinite vectors out of target lookup: %j", (vector) => {
        const flows = dropsFor(vector);
        expect(flows.drills).toEqual([]);
        expect(flows.left_out_drills).toEqual([{ entity_number: 1, name: "drill", reason: "no-target" }]);
        expect(flows.recyclers).toEqual([{ entity_number: 2, mirrored: false, target: null, reason: "no-data" }]);
    });

    it("retains absent drill data and an absent recycler vector", () => {
        const flows = dropsFor(undefined);
        expect(flows.drills).toEqual([]);
        expect(flows.left_out_drills).toEqual([{ entity_number: 1, name: "drill", reason: "no-data" }]);
        expect(flows.recyclers).toEqual([]);
    });

    it("looks up the preceding tile without snapping an offset just below its edge", () => {
        const flows = dropsFor([1 - 1 / 1024, 0], 0, false, true);
        expect(flows.left_out_drills).toEqual([]);
        expect(flows.drills.map((drill) => drill.target)).toEqual([{ kind: "chest", entity_number: 107 }]);
        expect(flows.recyclers[0].target).toEqual({ kind: "chest", entity_number: 117 });
    });
});

/** The entities with every infinity chest's filters taken out, as a build cut out of a factory and fed from outside */
const withoutFeeds = (entities: BlueprintEntityRead[]): BlueprintEntityRead[] =>
    entities.map((e) => (e.infinity ? { ...e, infinity: { ...e.infinity, filters: [] } } : e));

// ---------------------------------------------------------------- the fixture

type FixtureRow = {
    build: string;
    variant: "as-built" | "ores" | "no-feeds";
    label: string;
    source: string;
    items: string[];
    kind: "lane" | "chest" | "furnace";
    line?: number;
    lane?: 1 | 2;
    read_at?: "pickup-pieces" | "whole-line";
    pieces?: number[];
    waits_on_drill?: boolean;
    entity?: number;
    recipe?: string | null;
    via?: string;
    registered_difference?: string;
};
type FixtureDrill = {
    build: string;
    entity: number;
    prototype: string;
    target: number;
    target_prototype: string;
    step1_candidates: string[];
    ore: string | null;
};
type Fixture = {
    builds: Record<string, { scaffold: string; setpoint_item: string; ores: Record<string, string> }>;
    ores_source: string;
    drills: FixtureDrill[];
    rows: FixtureRow[];
};
const FIXTURE = JSON.parse(read(path.join(FIXTURES, "flows-rows.json"))) as Fixture;
const BUILD_NAMES = [...new Set(FIXTURE.rows.map((r) => r.build))];
const SCAFFOLD_ENTITIES = new Map(Object.entries(FIXTURE.builds).map(([name, build]) => [name, decoded(path.join(SAMPLES, build.scaffold))]));
const rowsOf2 = (variant: FixtureRow["variant"], build?: string) => FIXTURE.rows.filter((r) => r.variant === variant && (build === undefined || r.build === build));

/** What the port gives for one fixture row: the items of a lane or chest, or the recipe of a furnace */
function portValue(flows: BuildFlows, row: FixtureRow): ItemRef[] | string | null {
    if (row.kind === "lane") {
        const lane = flows.lanes.find((l) => l.line === row.line && l.lane === row.lane);
        if (!lane) throw new Error(`no lane ${row.build} ${row.label}`);
        return lane.items;
    }
    if (row.kind === "chest") return flows.chests.find((c) => c.entity_number === row.entity)?.items ?? [];
    return flows.machines.find((m) => m.entity_number === row.entity)?.recipe ?? null;
}

function expectedValue(row: FixtureRow): ItemRef[] | string | null {
    return row.kind === "furnace" ? row.recipe ?? null : row.items.map(name => fixtureItem(name));
}

const answersOfOres = (build: string): FlowsInputs['answers'] =>
    Object.fromEntries(Object.entries(FIXTURE.builds[build].ores).map(([drill, ore]) => [`drill-ore:${drill}`, fixtureItem(ore)]));

function flowsOfBuild(build: string, answers: FlowsInputs['answers'] = {}, entities = SCAFFOLD_ENTITIES.get(build)!): BuildFlows {
    return flowsFor(entities, { answers, setpoint: { item: fixtureItem(FIXTURE.builds[build].setpoint_item) } });
}

const questionKeys = (flows: BuildFlows) => flows.questions.map((q) => q.key);

describe("the fixture", () => {
    it("holds 43 rows a variant, on 7 builds, and 7 drills", () => {
        for (const variant of ["as-built", "ores", "no-feeds"] as const) expect(rowsOf2(variant)).toHaveLength(43);
        expect(BUILD_NAMES).toHaveLength(7);
        expect(FIXTURE.drills).toHaveLength(7);
    });
});

// ---------------------------------------------------------------- as built

describe("the rows as built, with each build's setpoint item", () => {
    it("gives the expected items, recipe or chest items of all 43 rows", () => {
        const differ: string[] = [];
        for (const build of BUILD_NAMES) {
            const flows = flowsOfBuild(build);
            for (const row of rowsOf2("as-built", build)) {
                if (JSON.stringify(portValue(flows, row)) !== JSON.stringify(expectedValue(row))) differ.push(`${build} ${row.label}: ${JSON.stringify(portValue(flows, row))} against ${JSON.stringify(expectedValue(row))}`);
            }
        }
        expect(differ).toEqual([]);
    });

    it("asks exactly one question, the ore of the iron build's drill: each lane of logistic 240's row inputs holds one item past the splitters", () => {
        const asked = BUILD_NAMES.flatMap((build) => flowsOfBuild(build).questions.map((q) => ({ build, key: q.key, candidates: q.candidates })));
        expect(asked).toEqual([
            { build: "iron", key: "drill-ore:1", candidates: [{ name: "calcite", quality: "normal" }, { name: "coal", quality: "normal" }, { name: "copper-ore", quality: "normal" }, { name: "iron-ore", quality: "normal" }, { name: "scrap", quality: "normal" }, { name: "stone", quality: "normal" }, { name: "tungsten-ore", quality: "normal" }, { name: "uranium-ore", quality: "normal" }] },
        ]);
    });

    it("keeps iron's 4 rows waiting on the drill's question, with no lane question", () => {
        const flows = flowsOfBuild("iron");
        expect(questionKeys(flows)).toEqual(["drill-ore:1"]);
        const lanes = flows.lanes.filter((l) => l.line === 9);
        expect(lanes.map((l) => [l.lane, l.waiting, l.items])).toEqual([
            [1, true, []],
            [2, true, []],
        ]);
        expect(flows.machines.filter((m) => m.recipe !== null)).toEqual([]);
        // until the drill's ore is answered, the two furnaces it feeds are named: their output shows nothing either
        expect(flows.no_product).toEqual([15, 16]);
        expect(flowsOfBuild("iron", { "drill-ore:1": { name: "iron-ore", quality: "normal" } }).no_product).toEqual([]);
    });

    it("gives each row the source of its value", () => {
        const differ: string[] = [];
        for (const build of BUILD_NAMES) {
            const flows = flowsOfBuild(build);
            for (const row of rowsOf2("as-built", build)) {
                if (row.kind === "lane") {
                    const lane = flows.lanes.find((l) => l.line === row.line && l.lane === row.lane)!;
                    if (lane.source !== row.source) differ.push(`${build} ${row.label}: ${lane.source} against ${row.source}`);
                    if (lane.waiting !== row.waits_on_drill) differ.push(`${build} ${row.label}: waiting ${lane.waiting}`);
                    if (lane.read_at !== row.read_at) differ.push(`${build} ${row.label}: read at ${lane.read_at}`);
                } else if (row.kind === "furnace") {
                    const how = flows.machines.find((m) => m.entity_number === row.entity)!;
                    const expected = row.source === "drill-ore" ? "ore" : row.source === "input" ? "input" : null;
                    if (how.how !== expected || !sameItem(how.via, row.via === undefined ? undefined : fixtureItem(row.via))) differ.push(`${build} ${row.label}: ${how.how} ${how.via}`);
                }
            }
        }
        expect(differ).toEqual([]);
    });
});

describe("iron answered", () => {
    it("gives iron's 4 rows the rows with the ore typed, once drill-ore:1 is iron-ore", () => {
        const flows = flowsOfBuild("iron", { "drill-ore:1": { name: "iron-ore", quality: "normal" } });
        expect(flows.questions).toEqual([]);
        for (const row of rowsOf2("ores", "iron")) expect(portValue(flows, row)).toEqual(expectedValue(row));
        expect(flows.drills.map((d) => d.ore)).toEqual([{ item: { name: "iron-ore", quality: "normal" }, steps: ["answered"] }]);
    });

    it("gives all 43 rows the rows with the ore typed, every drill's ore given as an answer", () => {
        const differ: string[] = [];
        for (const build of BUILD_NAMES) {
            const flows = flowsOfBuild(build, answersOfOres(build));
            for (const row of rowsOf2("ores", build)) {
                if (JSON.stringify(portValue(flows, row)) !== JSON.stringify(expectedValue(row))) differ.push(`${build} ${row.label}`);
            }
        }
        expect(differ).toEqual([]);
    });
});

// ---------------------------------------------------------------- no feeds

describe("the rows with the infinity chests giving nothing", () => {
    it("gives the expected items, recipe or chest items of all 43 rows", () => {
        const differ: string[] = [];
        for (const build of BUILD_NAMES) {
            const flows = flowsOfBuild(build, {}, withoutFeeds(SCAFFOLD_ENTITIES.get(build)!));
            for (const row of rowsOf2("no-feeds", build)) {
                if (JSON.stringify(portValue(flows, row)) !== JSON.stringify(expectedValue(row))) differ.push(`${build} ${row.label}: ${JSON.stringify(portValue(flows, row))} against ${JSON.stringify(expectedValue(row))}`);
            }
        }
        expect(differ).toEqual([]);
    });

    it("asks the ore of iron's drill, a lane question for each of the 6 rows with more than one candidate, logistic 240's two row inputs from the takers and its two feed belts with none", () => {
        const asked = BUILD_NAMES.flatMap((build) => flowsOfBuild(build, {}, withoutFeeds(SCAFFOLD_ENTITIES.get(build)!)).questions.map((q) => ({ build, key: q.key, candidates: q.candidates })));
        const more = [fixtureItem('accumulator'), fixtureItem('supercapacitor')];
        const four = ['battery', 'electronic-circuit', 'holmium-plate', 'superconductor'].map(name => fixtureItem(name));
        expect(asked).toEqual([
            { build: "iron", key: "drill-ore:1", candidates: [{ name: "calcite", quality: "normal" }, { name: "coal", quality: "normal" }, { name: "copper-ore", quality: "normal" }, { name: "iron-ore", quality: "normal" }, { name: "scrap", quality: "normal" }, { name: "stone", quality: "normal" }, { name: "tungsten-ore", quality: "normal" }, { name: "uranium-ore", quality: "normal" }] },
            { build: "logistic-240", key: "lane-item:3:1", candidates: [] },
            { build: "logistic-240", key: "lane-item:3:2", candidates: [] },
            { build: "logistic-240", key: "lane-item:13:1", candidates: [] },
            { build: "logistic-240", key: "lane-item:13:2", candidates: [] },
            { build: "logistic-240", key: "lane-item:25:1", candidates: [{ name: "inserter", quality: "normal" }, { name: "transport-belt", quality: "normal" }] },
            { build: "logistic-240", key: "lane-item:25:2", candidates: [{ name: "inserter", quality: "normal" }, { name: "transport-belt", quality: "normal" }] },
            { build: "logistic-240", key: "lane-item:32:1", candidates: [{ name: "inserter", quality: "normal" }, { name: "transport-belt", quality: "normal" }] },
            { build: "logistic-240", key: "lane-item:32:2", candidates: [{ name: "inserter", quality: "normal" }, { name: "transport-belt", quality: "normal" }] },
            { build: "electromagnetic-240", key: "lane-item:3:1", candidates: more },
            { build: "electromagnetic-240", key: "lane-item:3:2", candidates: more },
            { build: "electromagnetic-240", key: "lane-item:10:1", candidates: four },
            { build: "electromagnetic-240", key: "lane-item:10:2", candidates: four },
            { build: "electromagnetic-240", key: "lane-item:20:1", candidates: four },
            { build: "electromagnetic-240", key: "lane-item:20:2", candidates: four },
        ]);
    });

    it("registers the one differing row: electromagnetic 240's belt 2 lane 2, where the sample config holds no item", () => {
        const registered = FIXTURE.rows.filter((r) => r.registered_difference);
        expect(registered.map((r) => [r.build, r.variant, r.label])).toEqual([["electromagnetic-240", "no-feeds", "belt 2 lane 2"]]);
        const flows = flowsOfBuild("electromagnetic-240", {}, withoutFeeds(SCAFFOLD_ENTITIES.get("electromagnetic-240")!));
        expect(flows.lanes.find((l) => l.line === 19 && l.lane === 2)?.items).toEqual([{ name: "processing-unit", quality: "normal" }]);
    });
});

// ---------------------------------------------------------------- drills

describe("the 7 drills of the samples", () => {
    it("gives each its target and its ore as the rule gives it", () => {
        for (const drill of FIXTURE.drills) {
            const flows = flowsOfBuild(drill.build);
            const found = flows.drills.find((d) => d.entity_number === drill.entity);
            expect(found, `${drill.build} drill ${drill.entity}`).toBeDefined();
            expect(found!.name).toBe(drill.prototype);
            expect(found!.target.entity_number).toBe(drill.target);
            expect(found!.candidates).toEqual(drill.step1_candidates.map(name => fixtureItem(name)));
            expect(found!.ore?.item ?? null, `${drill.build} drill ${drill.entity}`).toEqual(drill.ore === null ? null : fixtureItem(drill.ore));
            expect(flows.left_out_drills).toEqual([]);
        }
        expect(FIXTURE.drills.map((d) => [d.build, d.entity, d.target, d.target_prototype])).toEqual([
            ["iron", 1, 2, "car"],
            ["steel", 1, 5, "cargo-wagon"],
            ["stone-brick-120", 3, 6, "electric-furnace"],
            ["grenade-240", 31, 46, "assembling-machine-3"],
            ["grenade-240", 32, 47, "assembling-machine-3"],
            ["grenade-240", 75, 62, "assembling-machine-3"],
            ["grenade-240", 76, 64, "assembling-machine-3"],
        ]);
    });

    it("settles steel's drill by the filters as one source, the wagon's slot filters and an inserter's whitelist", () => {
        const flows = flowsOfBuild("steel");
        expect(flows.drills[0].ore).toEqual({ item: { name: "iron-ore", quality: "normal" }, steps: ["filters"] });
    });

    it("settles stone-brick-120's drill only by the setpoint, and asks when no setpoint is given", () => {
        const entities = SCAFFOLD_ENTITIES.get("stone-brick-120")!;
        expect(flowsOfBuild("stone-brick-120").drills[0].ore).toEqual({ item: { name: "stone", quality: "normal" }, steps: ["setpoint"] });
        const none = flowsFor(entities);
        expect(none.drills[0].ore).toBeNull();
        expect(questionKeys(none)).toEqual(["drill-ore:3"]);
        expect(none.questions[0].candidates).toEqual([{ name: "calcite", quality: "normal" }, { name: "coal", quality: "normal" }, { name: "copper-ore", quality: "normal" }, { name: "iron-ore", quality: "normal" }, { name: "scrap", quality: "normal" }, { name: "stone", quality: "normal" }, { name: "uranium-ore", quality: "normal" }]);
    });

    it("settles grenade-240's four drills by the recipe grenade, the mirrored drill 32 included", () => {
        const entities = SCAFFOLD_ENTITIES.get("grenade-240")!;
        expect(entities.find((e) => e.entity_number === 32)?.mirror).toBe(true);
        const flows = flowsOfBuild("grenade-240");
        expect(flows.drills.map((d) => [d.entity_number, d.ore])).toEqual([31, 32, 75, 76].map((n) => [n, { item: fixtureItem('coal'), steps: ["set-recipe"] }]));
    });
});

// ---------------------------------------------------------------- recyclers

describe("the recyclers", () => {
    const scaffold = (stem: string) => decoded(path.join(SAMPLES, stem));

    it("gives electromagnetic 240's mirrored recyclers 68 and 154 their plants 88 and 174, and the voiders' recyclers the car", () => {
        const em = flowsFor(scaffold("science/electromagnetic/electromagnetic-240-recycler-belt-fed.scaffold"), { answers: {} });
        expect(em.recyclers.map((r) => [r.entity_number, r.mirrored, r.target])).toEqual([
            [68, true, { kind: "machine", entity_number: 88 }],
            [154, true, { kind: "machine", entity_number: 174 }],
        ]);
        const exact = flowsFor(scaffold("recycling/iron-ore/iron-ore-voider-400-exact-speed.scaffold"), { answers: {} });
        expect(exact.recyclers.map((r) => [r.entity_number, r.mirrored, r.target])).toEqual([[9, false, { kind: "chest", entity_number: 4 }]]);
        const over = flowsFor(scaffold("recycling/iron-ore/iron-ore-voider-400-overbeaconed.scaffold"), { answers: {} });
        expect(over.recyclers.map((r) => [r.entity_number, r.mirrored, r.target])).toEqual([[10, false, { kind: "chest", entity_number: 4 }]]);
    });

    it("lists mirrored-recycler for 68 and 154 and not for a plain recycler", () => {
        const em = flowsFor(scaffold("science/electromagnetic/electromagnetic-240-recycler-belt-fed.scaffold"), { answers: {} });
        expect(em.unread.filter((u) => u.code === "mirrored-recycler")).toEqual([
            { code: "mirrored-recycler", entity_number: 68 },
            { code: "mirrored-recycler", entity_number: 154 },
        ]);
        const exact = flowsFor(scaffold("recycling/iron-ore/iron-ore-voider-400-exact-speed.scaffold"), { answers: {} });
        expect(exact.unread.filter((u) => u.code === "mirrored-recycler")).toEqual([]);
    });
});

// ---------------------------------------------------------------- the rule's cases, with inline entities

const ent = (n: number, name: string, x: number, y: number, extra: Partial<BlueprintEntityRead> = {}): BlueprintEntityRead => ({
    entity_number: n,
    name,
    position: { x, y },
    direction: 0,
    mirror: false,
    quality: "normal",
    requests: [],
    filters: [],
    use_filters: false,
    ...extra,
});

/** An electric drill (entity 1) facing north whose drop falls on tile (1, 4) */
const drill = (name = "electric-mining-drill", extra: Partial<BlueprintEntityRead> = {}) =>
    name === "big-mining-drill" ? ent(1, name, 2.5, 7.5, extra) : name === "pumpjack" ? ent(1, name, 1.5, 6.5, extra) : ent(1, name, 1.5, 6.5, extra);
/** A 3 by 3 machine with its tile (1, 4) under the drill's drop */
const machine = (n: number, recipe?: string, name = "assembling-machine-3", extra: Partial<BlueprintEntityRead> = {}) => ent(n, name, 1.5, 3.5, { ...(recipe ? { recipe } : {}), ...extra });
const STEP1_ELECTRIC = ['calcite', 'coal', 'copper-ore', 'iron-ore', 'scrap', 'stone', 'uranium-ore'].map(name => fixtureItem(name));
const filter = (item: string, index = 1) => ({ index, item, quality: "normal" });

/** The flows of the drill (entity 1) over these entities, and its one question where it has one */
function oreOf(entities: BlueprintEntityRead[], setpoint?: string, answers: FlowsInputs['answers'] = {}) {
    const flows = flowsFor(entities, { answers, ...(setpoint ? { setpoint: { item: fixtureItem(setpoint) } } : {}) });
    const question = flows.questions.find((q) => q.key === "drill-ore:1");
    return { flows, ore: flows.drills.find((d) => d.entity_number === 1)?.ore?.item ?? null, candidates: question?.candidates ?? null, left: flows.left_out_drills };
}

const drillQuestions = (flows: BuildFlows) => flows.questions.filter((q) => q.type === "drill-ore");

describe("the rule's cases, each named by its title (7, a mixed patch, and 11, a car's fuel slot, hold nothing a blueprint shows)", () => {
    describe("a recipe with two mineable ingredients (cases 1 to 4): the user is asked, with the two candidates", () => {
        it.each([
            ["iron-ore-melting", ["calcite", "iron-ore"]],
            ["copper-ore-melting", ["calcite", "copper-ore"]],
            ["advanced-thruster-oxidizer", ["calcite", "iron-ore"]],
            ["simple-coal-liquefaction", ["calcite", "coal"]],
        ])("recipe %s", (recipe, candidates) => {
            const out = oreOf([drill(), machine(2, recipe)]);
            expect(out.ore).toBeNull();
            expect(out.candidates).toEqual(candidates.map(name => fixtureItem(name)));
        });
    });

    it("a drill onto a belt that leaves the blueprint, with no taker (5): left out with its reason, no question", () => {
        const out = oreOf([drill(), ent(2, "turbo-transport-belt", 1.5, 4.5)]);
        expect(out.left).toEqual([{ entity_number: 1, name: "electric-mining-drill", reason: "onto-belt" }]);
        expect(drillQuestions(out.flows)).toEqual([]);
    });

    it("a drill onto a belt inside the blueprint (6): left out with its reason, no question, though a taker stands on the belt", () => {
        const out = oreOf([drill(), ent(2, "turbo-transport-belt", 1.5, 4.5), ent(3, "stack-inserter", 2.5, 4.5, { direction: 12 }), ent(4, "steel-chest", 3.5, 4.5)]);
        expect(out.left).toEqual([{ entity_number: 1, name: "electric-mining-drill", reason: "onto-belt" }]);
        expect(drillQuestions(out.flows)).toEqual([]);
    });

    it("scrap into a recycler: product stone (8): asks with scrap and stone", () => {
        const out = oreOf([drill(), ent(2, "recycler", 2, 3)], "stone");
        expect(out.ore).toBeNull();
        expect(out.candidates).toEqual([{ name: "scrap", quality: "normal" }, { name: "stone", quality: "normal" }]);
    });

    it("a drill into a burner's fuel slot: stone furnace, steel furnace (9): the setpoint settles the ore, never coal", () => {
        for (const furnace of ["stone-furnace", "steel-furnace"]) {
            for (const [setpoint, ore] of [["iron-plate", "iron-ore"], ["copper-plate", "copper-ore"], ["stone-brick", "stone"]]) {
                const out = oreOf([drill(), ent(2, furnace, 2, 4)], setpoint);
                expect(out.ore, `${furnace} ${setpoint}`).toEqual(fixtureItem(ore));
                expect(out.ore).not.toEqual({ name: "coal", quality: "normal" });
            }
        }
    });

    it("a drill into a burner's fuel slot: boiler, locomotive, burner drill (10): none of them is a drill target", () => {
        for (const target of [ent(2, "boiler", 1.5, 4), ent(2, "locomotive", 1.5, 4.5), ent(2, "burner-mining-drill", 1.5, 3.5, { direction: 8 })]) {
            const out = oreOf([drill(), target]);
            expect(out.left.filter((l) => l.entity_number === 1).map((l) => l.reason), target.name).toEqual(["no-target"]);
            expect(drillQuestions(out.flows)).toEqual([]);
        }
    });

    it("a chain of two machines with no recipe: the setpoint is two hops away (12): none, and a question with step 1's candidates", () => {
        const chain = [drill(), machine(2, undefined, "electric-furnace"), ent(3, "stack-inserter", 1.5, 1.5, { direction: 8 }), ent(4, "electric-furnace", 1.5, -0.5)];
        const out = oreOf(chain, "steel-plate");
        expect(out.ore).toBeNull();
        expect(out.candidates).toEqual(STEP1_ELECTRIC);
    });

    describe("a chest target (car, cargo wagon, infinity chest) (13)", () => {
        it("a cargo wagon with a slot filter and an inserter from it whitelisting the same item gives iron-ore", () => {
            const wagon = ent(2, "cargo-wagon", 1.5, 2.5, { orientation: 0, inventory: { filters: [filter("iron-ore")] } });
            const taker = ent(3, "stack-inserter", 3.5, 3.5, { direction: 12, use_filters: true, filters: [filter("iron-ore")] });
            expect(oreOf([drill(), wagon, taker, ent(4, "steel-chest", 4.5, 3.5)], "iron-plate").ore).toEqual({ name: "iron-ore", quality: "normal" });
        });
        it("a car with no filter and the setpoint iron-plate gives none and asks", () => {
            const out = oreOf([drill(), ent(2, "car", 1.5, 3.5, { orientation: 0 })], "iron-plate");
            expect(out.ore).toBeNull();
            expect(out.candidates).toEqual(STEP1_ELECTRIC);
        });
    });

    it("a setpoint item that another chain makes (14): iron-ore, the wrong ore for a drill on copper (a wrong-ore case)", () => {
        expect(oreOf([drill(), machine(2, undefined, "electric-furnace")], "iron-plate").ore).toEqual({ name: "iron-ore", quality: "normal" });
    });

    it("a setpoint given as a recipe name (15): none, and a question, because the item is taken as written", () => {
        const out = oreOf([drill(), ent(2, "recycler", 2, 3)], "scrap-recycling");
        expect(out.ore).toBeNull();
        expect(out.candidates).toEqual(STEP1_ELECTRIC);
    });

    it('counts is not an import input (16, counts: "destroyed"): a recycler with the setpoint iron-ore gives iron-ore by step 3', () => {
        const out = oreOf([drill(), ent(2, "recycler", 2, 3)], "iron-ore");
        expect(out.ore).toEqual({ name: "iron-ore", quality: "normal" });
        expect(out.flows.drills[0].ore?.steps).toEqual(["setpoint"]);
    });

    it("uranium-ore, which needs sulfuric acid (17): the one ore, though the acid is not seen", () => {
        expect(oreOf([drill(), machine(2, "uranium-processing")]).ore).toEqual({ name: "uranium-ore", quality: "normal" });
    });

    it("a candidate only the big drill mines (18): tungsten-ore for the big drill, a question for the electric drill", () => {
        expect(oreOf([drill("big-mining-drill"), ent(2, "assembling-machine-3", 2.5, 3.5, { recipe: "tungsten-plate" })]).ore).toEqual({ name: "tungsten-ore", quality: "normal" });
        const electric = oreOf([drill(), machine(2, "tungsten-plate")]);
        expect(electric.ore).toBeNull();
        expect(electric.candidates).toEqual(STEP1_ELECTRIC);
    });

    it("a pumpjack, or any drill whose categories hold only fluid resources (19): left out, no question", () => {
        const out = oreOf([drill("pumpjack"), machine(2, "grenade")]);
        expect(out.left.map((l) => [l.name, l.reason])).toEqual([["pumpjack", "no-ore-item"]]);
        expect(out.flows.questions).toEqual([]);
    });

    it("a target machine with no recipe that is not a furnace or recycler (20): none, and a question with step 1's candidates", () => {
        const out = oreOf([drill(), machine(2)]);
        expect(out.ore).toBeNull();
        expect(out.candidates).toEqual(STEP1_ELECTRIC);
    });

    it("a set recipe with no mineable ingredient (21): none, and a question with step 1's candidates", () => {
        const out = oreOf([drill(), machine(2, "electronic-circuit")]);
        expect(out.ore).toBeNull();
        expect(out.candidates).toEqual(STEP1_ELECTRIC);
    });

    it("a set recipe with one mineable ingredient, the rule's good case (22): coal", () => {
        const out = oreOf([drill(), machine(2, "grenade")]);
        expect(out.ore).toEqual({ name: "coal", quality: "normal" });
        expect(out.flows.drills[0].ore?.steps).toEqual(["set-recipe"]);
    });

    it("a drill that drops onto no entity (23): left out, no question", () => {
        const out = oreOf([drill()]);
        expect(out.left.map((l) => l.reason)).toEqual(["no-target"]);
        expect(out.flows.questions).toEqual([]);
    });
});

describe("answers and filters", () => {
    it("ignores an answer for a key that is not asked", () => {
        const entities = [drill(), machine(2, "electronic-circuit")];
        const plain = flowsFor(entities);
        const answered = flowsFor(entities, { answers: { "drill-ore:99": { name: "coal", quality: "normal" }, "lane-item:5:1": { name: "stone", quality: "normal" }, "other": "x" } });
        expect(answered).toEqual(plain);
        const settled = flowsFor([drill(), machine(2, "grenade")], { answers: { "drill-ore:1": { name: "iron-ore", quality: "normal" } } });
        expect(settled.drills[0].ore).toEqual({ item: { name: "coal", quality: "normal" }, steps: ["set-recipe"] });
    });

    it("takes an answer for the key that is asked, and keeps every other key", () => {
        const two = [drill(), machine(2, "electronic-circuit"), ent(11, "big-mining-drill", 12.5, 7.5), ent(12, "assembling-machine-3", 12.5, 3.5, { recipe: "electronic-circuit" })];
        const both = flowsFor(two);
        expect(questionKeys(both)).toEqual(["drill-ore:1", "drill-ore:11"]);
        const one = flowsFor(two, { answers: { "drill-ore:1": { name: "copper-ore", quality: "normal" } } });
        expect(questionKeys(one)).toEqual(["drill-ore:11"]);
        expect(one.drills.find((d) => d.entity_number === 1)?.ore).toEqual({ item: { name: "copper-ore", quality: "normal" }, steps: ["answered"] });
    });

    it("feeds the takers after an answered lane", () => {
        // The chest behind the belt closes its mouth. The other chest gives the taker no item candidate.
        const belt = [ent(10, "turbo-transport-belt", 20.5, 5.5, { direction: 8 }), ent(11, "turbo-transport-belt", 20.5, 6.5, { direction: 8 })];
        const taker = ent(12, "stack-inserter", 21.5, 5.5, { direction: 12 });
        const chest = ent(13, "steel-chest", 22.5, 5.5);
        const entities = [...belt, taker, chest, ent(14, "steel-chest", 20.5, 4.5)];
        const plain = flowsFor(entities);
        expect(plain.questions.map((q) => [q.key, q.candidates, q.reason])).toEqual([["lane-item:10:1", [], undefined], ["lane-item:10:2", [], undefined]]);
        const answered = flowsFor(entities, { answers: { "lane-item:10:1": { name: "iron-plate", quality: "normal" } } });
        expect(answered.questions).toEqual([]);
        expect(answered.lanes.map((l) => [l.line, l.lane, l.items, l.source])).toEqual([
            [10, 1, [fixtureItem("iron-plate")], "answered"],
            [10, 2, [], "other-lane"],
        ]);
        expect(answered.chests).toEqual([{ entity_number: 13, items: [{ name: "iron-plate", quality: "normal" }] }]);
    });

    describe("a drill into a chest with an inserter taking from it", () => {
        const base = (taker: Partial<BlueprintEntityRead>) => [drill(), ent(2, "steel-chest", 1.5, 4.5), ent(3, "stack-inserter", 2.5, 4.5, { direction: 12, ...taker }), ent(4, "steel-chest", 4.5, 4.5)];
        it("counts a whitelist", () => {
            expect(oreOf(base({ use_filters: true, filters: [filter("iron-ore")] })).ore).toEqual({ name: "iron-ore", quality: "normal" });
        });
        it.each<[string, Partial<BlueprintEntityRead>]>([
            ["use_filters false", { use_filters: false, filters: [filter("iron-ore")] }],
            ["a blacklist", { use_filters: true, filter_mode: "blacklist", filters: [filter("iron-ore")] }],
        ])("counts %s as no filter", (_, taker) => {
            const out = oreOf(base(taker));
            expect(out.ore).toBeNull();
            expect(out.candidates).toEqual(STEP1_ELECTRIC);
        });
    });

    it("counts a machine whose circuit sets its recipe as having the blueprint's recipe where no wire reaches it, and none where a wire does, and lists both (unmeasured: no sample holds one)", () => {
        const unwired = oreOf([drill(), machine(2, "grenade", "assembling-machine-3", { control_behavior: { set_recipe: true } })]);
        expect(unwired.ore).toEqual({ name: "coal", quality: "normal" });
        expect(unwired.flows.circuit_set).toEqual([{ entity_number: 2, sets: "recipe", wired: false }]);
        const wired = oreOf([drill(), machine(2, "grenade", "assembling-machine-3", { control_behavior: { set_recipe: true }, wired: true })]);
        expect(wired.ore).toBeNull();
        expect(wired.flows.circuit_set).toEqual([{ entity_number: 2, sets: "recipe", wired: true }]);
    });

    it("uses the stored filters of an inserter whose circuit sets them and lists it", () => {
        const taker = ent(3, "stack-inserter", 2.5, 4.5, { direction: 12, use_filters: true, filters: [filter("iron-ore")], control_behavior: { circuit_set_filters: true } });
        const filters = oreOf([drill(), ent(2, "steel-chest", 1.5, 4.5), taker, ent(4, "steel-chest", 4.5, 4.5)]);
        expect(filters.ore).toEqual({ name: "iron-ore", quality: "normal" });
        expect(filters.flows.circuit_set).toEqual([{ entity_number: 3, sets: "filters", wired: false }]);
    });
});

describe("lanes, reach and sources, on small builds", () => {
    /** A machine making `recipe` at (23.5, y) with an inserter at (21.5, y) that drops onto the belt column at x 20.5 */
    const dropper = (n: number, y: number, recipe: string) => [ent(n, "assembling-machine-3", 23.5, y, { recipe }), ent(n + 1, "stack-inserter", 21.5, y, { direction: 4 })];
    const column = (first: number, ys: number[]) => ys.map((y, i) => ent(first + i, "turbo-transport-belt", 20.5, y, { direction: 8 }));

    it("puts nothing on a lane for a hand of two items", () => {
        const flows = flowsFor([...dropper(20, 10.5, "uranium-processing"), ...column(10, [10.5])]);
        expect(flows.lanes.map((l) => l.items)).toEqual([[], []]);
        expect(flows.pieces).toEqual([]);
    });

    it("reads a lane at the pieces inserters take from, not over the whole line", () => {
        // the first dropper's item passes the taker, the second dropper's item enters below it
        const entities = [
            ...column(10, [10.5, 11.5, 12.5, 13.5]),
            ...dropper(20, 10.5, "grenade"),
            ...dropper(30, 13.5, "iron-gear-wheel"),
            ent(40, "stack-inserter", 19.5, 11.5, { direction: 4 }),
            ent(41, "steel-chest", 18.5, 11.5),
        ];
        const flows = flowsFor(entities);
        const read = flows.lanes.filter((l) => l.items.length > 0);
        expect(read.map((l) => [l.items, l.read_at])).toEqual([[[fixtureItem("grenade")], "pickup-pieces"]]);
        expect(flows.pieces.filter((p) => p.piece === 13).map((p) => p.items)).toEqual([[{ name: "grenade", quality: "normal" }, { name: "iron-gear-wheel", quality: "normal" }]]);
    });

    it("keeps a drill's ore to the item that every source gives: a whitelist of two and the setpoint give one", () => {
        const chest = [drill(), ent(2, "steel-chest", 1.5, 4.5), ent(3, "stack-inserter", 2.5, 4.5, { direction: 12, use_filters: true, filters: [filter("iron-ore"), filter("coal", 2)] }), ent(4, "steel-chest", 4.5, 4.5)];
        expect(oreOf(chest, "iron-ore").ore).toEqual({ name: "iron-ore", quality: "normal" });
        const two = oreOf(chest);
        expect(two.ore).toBeNull();
        expect(two.candidates).toEqual([{ name: "coal", quality: "normal" }, { name: "iron-ore", quality: "normal" }]);
    });

    it("counts a wagon's slot filters with no use_filters", () => {
        const wagon = ent(2, "cargo-wagon", 1.5, 2.5, { orientation: 0, inventory: { filters: [filter("iron-ore")] } });
        expect(oreOf([drill(), wagon]).ore).toEqual({ name: "iron-ore", quality: "normal" });
    });

    it("drops into a car whose box reaches 12/256 of a tile into the drop tile and not into one that reaches 11/256", () => {
        // the car's lower edge is at y + 1: tile 4 starts at y 4
        const car = (y: number) => [drill(), ent(2, "car", 1.5, y, { orientation: 0 })];
        expect(oreOf(car(780 / 256)).flows.drills.map((d) => d.target)).toEqual([{ kind: "chest", entity_number: 2 }]);
        expect(oreOf(car(779 / 256)).left.map((l) => l.reason)).toEqual(["no-target"]);
    });
});

// ---------------------------------------------------------------- what no game read holds

describe("the lanes that rest on a value with no game read", () => {
    /** A machine making grenades whose inserter drops onto the tile (6, 5) from the east; the belt there is built by the case */
    const dropper = (mirror: boolean) => [ent(20, "assembling-machine-3", 9.5, 5.5, { recipe: "grenade" }), ent(21, "stack-inserter", 7.5, 5.5, { direction: 4, mirror })];

    it("gives drop-lane-outside-pin for a mirrored drop onto a curve", () => {
        // belt 10 runs east into belt 11, which faces north with nothing behind it: a curve
        const entities = [...dropper(true), ent(10, "turbo-transport-belt", 5.5, 5.5, { direction: 4 }), ent(11, "turbo-transport-belt", 6.5, 5.5, { direction: 0 }), ent(12, "turbo-transport-belt", 6.5, 4.5, { direction: 0 })];
        const flows = flowsFor(entities);
        expect(flows.unread.filter((u) => u.code === "drop-lane-outside-pin")).toEqual([{ code: "drop-lane-outside-pin", entity_number: 10, lane: 1 }]);
    });

    it("gives infinity-loader on both lanes that a loader out of an infinity chest feeds (no game read; the world's graph is stubbed, since it gives an output loader no belt to feed)", () => {
        const entities = [
            ent(1, "infinity-chest", 5.5, 3.5, { infinity: { filters: [{ item: "iron-plate", quality: "normal" }], remove_unfiltered_items: false } }),
            ent(2, "turbo-loader", 5.5, 5, { direction: 0, type: "output" }),
            ent(3, "turbo-transport-belt", 7.5, 5.5, { direction: 4 }),
            ent(4, "stack-inserter", 7.5, 4.5, { direction: 8 }),
            ent(5, "steel-chest", 7.5, 3.5),
        ];
        const world = worldOf(entities, WORLD_DATA);
        expect(world.piece(2)?.loader?.chest).toBe(1);
        const geometry = geometryOf(world, entities, GEOMETRY_DATA);
        const feeding: BuildWorld = { ...world, lineAfter: (piece) => (piece.entity_number === 2 ? [world.piece(3)!] : world.lineAfter(piece)) };
        const flows = flowsOf(feeding, geometry, entities, { answers: {} }, DATA);
        expect(flows.lanes.map((l) => [l.line, l.lane, l.items, l.source])).toEqual([[3, 1, [fixtureItem("iron-plate")], "drops"], [3, 2, [fixtureItem("iron-plate")], "drops"]]);
        expect(flows.unread).toEqual([{ code: "infinity-loader", entity_number: 3, lane: 1 }, { code: "infinity-loader", entity_number: 3, lane: 2 }]);
        expect(flows.chests).toEqual([{ entity_number: 5, items: [{ name: "iron-plate", quality: "normal" }] }]);
        // with no filters in the chest nothing is fed and nothing is marked
        const bare = entities.map((e) => (e.infinity ? { ...e, infinity: { ...e.infinity, filters: [] } } : e));
        const none = flowsOf(feeding, geometryOf(worldOf(bare, WORLD_DATA), bare, GEOMETRY_DATA), bare, { answers: {} }, DATA);
        expect(none.unread).toEqual([]);
    });

    it("gives no mark for an unmirrored in-line drop onto an entrance from behind", () => {
        const entities = [
            ent(20, "assembling-machine-3", 6.5, 8.5, { recipe: "grenade" }),
            ent(21, "stack-inserter", 6.5, 6.5, { direction: 8 }),
            ent(10, "turbo-underground-belt", 6.5, 5.5, { direction: 0, type: "input" }),
            ent(11, "turbo-underground-belt", 6.5, 1.5, { direction: 0, type: "output" }),
        ];
        const flows = flowsFor(entities);
        expect(flows.lanes.some((l) => l.items.some(item => sameItem(item, fixtureItem('grenade'))))).toBe(true);
        expect(flows.unread).toEqual([]);
    });
});

// ---------------------------------------------------------------- the samples' unread lanes, from the world and the drop bases

describe("the lanes of the samples that rest on a value with no game read", () => {
    type Pin = { inserter: number; piece: number; line: number; lane: number };
    /** The drops whose lane mark is not null and whose line basis the geometry gives as unread, read from the world and the geometry alone */
    function pinDrops(build: string): Pin[] {
        const entities = SCAFFOLD_ENTITIES.get(build)!;
        const world = worldOf(entities, WORLD_DATA);
        const geometry = geometryOf(world, entities, GEOMETRY_DATA);
        const line_of = new Map(geometry.lines.flatMap((l) => l.pieces.map((p) => [p, l.first] as const)));
        return geometry.drops.flatMap((d) => {
            const end = geometry.ends.find((e) => e.inserter === d.inserter)!;
            const piece = world.piece(d.piece);
            const landing = piece ? world.laneOfDrop(end.drop, piece, world.entity(d.inserter)!.mirror) : null;
            return landing && landing.mark !== null && d.line.basis === "unread" ? [{ inserter: d.inserter, piece: d.piece, line: line_of.get(d.piece)!, lane: landing.line }] : [];
        });
    }

    /** The output loaders of a build, and those whose chest is an infinity chest with filters */
    function loaders(build: string): { output: number; fed: number } {
        const entities = SCAFFOLD_ENTITIES.get(build)!;
        const world = worldOf(entities, WORLD_DATA);
        const output = world.pieces.filter((p) => p.kind === "loader" && p.end === "output");
        const fed = output.filter((p) => p.loader?.chest != null && world.entity(p.loader.chest)?.prototype === "infinity-container" && (entities.find((e) => e.entity_number === p.loader!.chest)?.infinity?.filters.length ?? 0) > 0);
        return { output: output.length, fed: fed.length };
    }

    // by build: the lines that a pin drop falls on (line, drop lane, inserters), and the lanes the flows mark as built
    const PIN_DROPS: Record<string, [number, number, number[]][]> = {
        iron: [[9, 1, [14]], [9, 2, [17]]],
        lithium: [[15, 1, [20, 37]], [15, 2, [17, 36]]],
        "logistic-240": [[3, 1, [9]], [13, 1, [19]]],
    };
    const MARKED: Record<string, [number, number][]> = {
        lithium: [[15, 1], [15, 2]],
        "logistic-240": [[3, 1], [13, 1], [25, 1], [25, 2], [32, 1], [32, 2]],
    };

    it("lists, as built, the pin drops of each build and marks the lanes that rest on them", () => {
        const rows: string[] = ["build\tkind\tline\tlane\tdetail"];
        for (const build of BUILD_NAMES) {
            const pins = pinDrops(build);
            const grouped = new Map<string, number[]>();
            for (const p of pins) grouped.set(`${p.line},${p.lane}`, [...(grouped.get(`${p.line},${p.lane}`) ?? []), p.inserter]);
            const found = [...grouped.entries()].map(([k, v]) => [...k.split(",").map(Number), v] as [number, number, number[]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
            expect(found, `${build} pin drops`).toEqual(PIN_DROPS[build] ?? []);
            const flows = flowsOfBuild(build);
            const unread = flows.unread.filter((u) => u.code !== "mirrored-recycler");
            expect(unread.map((u) => [u.code, u.entity_number, u.lane]), `${build} unread`).toEqual((MARKED[build] ?? []).map(([line, lane]) => ["drop-lane-outside-pin", line, lane]));
            for (const [line, lane, inserters] of found) rows.push(`${build}\tpin drop\t${line}\t${lane}\t${inserters.join(" ")}`);
            for (const u of unread) rows.push(`${build}\t${u.code}\t${u.entity_number}\t${u.lane}\tas built, no answer`);
            const answered = flowsOfBuild(build, answersOfOres(build)).unread.filter((u) => u.code !== "mirrored-recycler");
            for (const u of answered) rows.push(`${build}\t${u.code}\t${u.entity_number}\t${u.lane}\twith every drill's ore answered`);
        }
        if (process.env.FLOWS_WITNESS_DIRECTORY) fs.writeFileSync(path.join(process.env.FLOWS_WITNESS_DIRECTORY, "unread.tsv"), rows.join("\n") + "\n");
    });

    it("carries the mark from logistic 240's two feed belts to both lanes of each row's input over a side load: both pin drops land on lane 1", () => {
        const entities = SCAFFOLD_ENTITIES.get("logistic-240")!;
        const world = worldOf(entities, WORLD_DATA);
        const geometry = geometryOf(world, entities, GEOMETRY_DATA);
        const rows = geometry.lines.filter((l) => l.first === 25 || l.first === 32).flatMap((l) => l.pieces);
        const crossing = world.pieces.flatMap((p) => p.side_loads.filter((s) => rows.includes(s.receiver) && s.lane !== s.passing[0]).map((s) => [p.entity_number, s.receiver, s.lane, s.passing] as const));
        expect(crossing.length).toBeGreaterThan(0);
        expect(flowsOfBuild("logistic-240").unread.map((u) => [u.entity_number, u.lane])).toEqual([[3, 1], [13, 1], [25, 1], [25, 2], [32, 1], [32, 2]]);
    });

    it("finds no output loader out of an infinity chest with filters on any of the 7 builds, so no lane is marked infinity-loader", () => {
        expect(Object.fromEntries(BUILD_NAMES.map((b) => [b, loaders(b)]))).toEqual(Object.fromEntries(BUILD_NAMES.map((b) => [b, { output: 0, fed: 0 }])));
        for (const build of BUILD_NAMES) expect(flowsOfBuild(build).unread.filter((u) => u.code === "infinity-loader")).toEqual([]);
    });
});

describe("the rows' lines against the geometry's", () => {
    it("reads each lane row at the pieces of one physical line: its first piece, its pickup pieces or the whole line", () => {
        const differ: string[] = [];
        for (const build of BUILD_NAMES) {
            const entities = SCAFFOLD_ENTITIES.get(build)!;
            const world = worldOf(entities, WORLD_DATA);
            const geometry = geometryOf(world, entities, GEOMETRY_DATA);
            for (const row of FIXTURE.rows.filter((r) => r.build === build && r.kind === "lane")) {
                const line = geometry.lines.filter((l) => l.pieces.includes(row.pieces![0]));
                if (line.length !== 1 || line[0].first !== row.line) {
                    differ.push(`${build} ${row.label}: line ${line.map((l) => l.first)}`);
                    continue;
                }
                const wanted = row.read_at === "pickup-pieces" ? line[0].pickups.map((p) => p.piece) : line[0].pieces;
                if (JSON.stringify([...wanted].sort((a, b) => a - b)) !== JSON.stringify(row.pieces)) differ.push(`${build} ${row.label}: pieces`);
                const inside = row.pieces!.every((p) => line[0].pieces.includes(p));
                if (!inside) differ.push(`${build} ${row.label}: a piece outside the line`);
            }
        }
        expect(differ).toEqual([]);
    });
});

describe("no throw", () => {
    it("takes the data's empty recipe, whose lists are empty objects, as a recipe of no item", () => {
        const empty = { categories: ["crafting"], ingredients: {}, results: {} } as unknown as FlowsData["recipes"][string];
        const world = worldOf([drill(), machine(2, "recipe-unknown")], WORLD_DATA);
        const entities = [drill(), machine(2, "recipe-unknown")];
        const flows = flowsOf(world, geometryOf(world, entities, GEOMETRY_DATA), entities, { answers: {} }, { ...DATA, recipes: { ...DATA.recipes, "recipe-unknown": empty } });
        expect(flows.questions.map((q) => q.key)).toEqual(["drill-ore:1"]);
    });

    it("gives a build with no data of the game a listed case, never a throw", () => {
        const none: FlowsData = { entity_types: {}, mining_drills: {}, resources: {}, recipes: {}, crafting_machines: {}, items: [] };
        const entities = SCAFFOLD_ENTITIES.get("steel")!;
        const world = worldOf(entities, {});
        const flows = flowsOf(world, geometryOf(world, entities, {}), entities, { answers: { "drill-ore:1": { name: "iron-ore", quality: "normal" } } }, none);
        expect(flows.lanes).toEqual([]);
        expect(flows.questions).toEqual([]);
    });
});

// ---------------------------------------------------------------- keys, order, purity

describe("keys, order and purity", () => {
    it("gives the same flows for the same input, and sorts every list by its key", () => {
        const entities = SCAFFOLD_ENTITIES.get("electromagnetic-240")!;
        const a = flowsFor(entities, { answers: {}, setpoint: { item: fixtureItem(FIXTURE.builds["electromagnetic-240"].setpoint_item) } });
        const b = flowsFor(entities, { answers: {}, setpoint: { item: fixtureItem(FIXTURE.builds["electromagnetic-240"].setpoint_item) } });
        expect(b).toEqual(a);
        const sorted = <T,>(list: T[], key: (item: T) => number[]) => {
            const keys = list.map(key);
            return keys.every((k, i) => i === 0 || k.some((v, j) => v > keys[i - 1][j] && keys[i - 1].slice(0, j).every((w, m) => w === k[m])) || JSON.stringify(k) === JSON.stringify(keys[i - 1]));
        };
        expect(sorted(a.lanes, (l) => [l.line, l.lane])).toBe(true);
        expect(sorted(a.pieces, (p) => [p.piece, p.lane])).toBe(true);
        expect(sorted(a.machines, (m) => [m.entity_number])).toBe(true);
        expect(sorted(a.chests, (c) => [c.entity_number])).toBe(true);
        expect(sorted(a.unread, (u) => [u.entity_number, u.lane ?? 0])).toBe(true);
        for (const list of [a.lanes.map((l) => l.items), a.questions.map((q) => q.candidates)]) {
            for (const items of list) expect(items).toEqual([...items].sort());
        }
    });

    it("keys the questions by the drill's entity number and by the line's first piece and lane", () => {
        const flows = flowsOfBuild("logistic-240", {}, withoutFeeds(SCAFFOLD_ENTITIES.get("logistic-240")!));
        expect(flows.questions.map((q) => [q.type, q.key, q.subject])).toEqual([3, 13, 25, 32].flatMap((line) => [1, 2].map((lane) => ["lane-item", `lane-item:${line}:${lane}`, { entity_number: line, lane }])));
        expect(flowsOfBuild("iron").questions.map((q) => [q.type, q.key, q.subject])).toEqual([["drill-ore", "drill-ore:1", { entity_number: 1 }]]);
    });

    it("keeps the key of every other line when one answer is given; the line's other lane, fed beside the answered one, asks nothing", () => {
        const entities = withoutFeeds(SCAFFOLD_ENTITIES.get("logistic-240")!);
        const all = flowsOfBuild("logistic-240", {}, entities);
        const one = flowsOfBuild("logistic-240", { "lane-item:25:1": { name: "transport-belt", quality: "normal" } }, entities);
        expect(questionKeys(one)).toEqual(questionKeys(all).filter((k) => !k.startsWith("lane-item:25:")));
        expect(one.lanes.filter((l) => l.line === 25).map((l) => [l.lane, l.items, l.source])).toEqual([[1, [fixtureItem("transport-belt")], "answered"], [2, [fixtureItem("inserter")], "takers"]]);
    });
});

describe("the other lane of a line that no drop or loader feeds, once one lane is answered", () => {
    /** A belt column of four pieces (entity 10 is the line's first) with a taker into a machine making `recipe` and a taker into a chest */
    const line = (recipe: string) => [
        ...[5.5, 6.5, 7.5, 8.5].map((y, i) => ent(10 + i, "turbo-transport-belt", 20.5, y, { direction: 8 })),
        ent(20, "stack-inserter", 21.5, 5.5, { direction: 12 }),
        ent(21, "assembling-machine-3", 23.5, 5.5, { recipe }),
        ent(22, "stack-inserter", 21.5, 8.5, { direction: 12 }),
        ent(23, "steel-chest", 22.5, 8.5),
    ];
    const lanesOf = (flows: BuildFlows) => flows.lanes.map((l) => [l.line, l.lane, l.items, l.source]);
    /** The flows with the source of lane 2 left out: the one thing that tells a fill from an answer */
    // a filled lane is marked as filled; apart from that and its source it is as if it were answered
    const withoutSource = (flows: BuildFlows) => ({ ...flows, lanes: flows.lanes.map(({ filled: _filled, ...l }) => ({ ...l, source: "-" })) });

    describe("with one item left for it", () => {
        const entities = line("logistic-science-pack");

        it("asks both lanes of the line, each with the two ingredients", () => {
            expect(flowsFor(entities).questions.map((q) => [q.key, q.candidates])).toEqual([
                ["lane-item:10:1", [fixtureItem("inserter"), fixtureItem("transport-belt")]],
                ["lane-item:10:2", [fixtureItem("inserter"), fixtureItem("transport-belt")]],
            ]);
        });

        it("fills lane 2 with the other ingredient, asks nothing, and gives the flows of both answers", () => {
            const one = flowsFor(entities, { answers: { "lane-item:10:1": { name: "inserter", quality: "normal" } } });
            expect(one.questions).toEqual([]);
            expect(lanesOf(one)).toEqual([[10, 1, [fixtureItem("inserter")], "answered"], [10, 2, [fixtureItem("transport-belt")], "takers"]]);
            const both = flowsFor(entities, { answers: { "lane-item:10:1": { name: "inserter", quality: "normal" }, "lane-item:10:2": { name: "transport-belt", quality: "normal" } } });
            expect(lanesOf(both)).toEqual([[10, 1, [fixtureItem("inserter")], "answered"], [10, 2, [fixtureItem("transport-belt")], "answered"]]);
            expect(one.lanes.map((l) => l.filled)).toEqual([undefined, true]);
            expect(both.lanes.map((l) => l.filled)).toEqual([undefined, undefined]);
            expect(withoutSource(one)).toEqual(withoutSource(both));
            // the chest's taker takes both items, as with both answers
            expect(one.chests).toEqual([{ entity_number: 23, items: [{ name: "inserter", quality: "normal" }, { name: "transport-belt", quality: "normal" }] }]);
        });

        it("fills lane 1 the same way where lane 2 is answered alone", () => {
            const one = flowsFor(entities, { answers: { "lane-item:10:2": { name: "transport-belt", quality: "normal" } } });
            expect(one.questions).toEqual([]);
            expect(lanesOf(one)).toEqual([[10, 1, [fixtureItem("inserter")], "takers"], [10, 2, [fixtureItem("transport-belt")], "answered"]]);
            const both = flowsFor(entities, { answers: { "lane-item:10:1": { name: "inserter", quality: "normal" }, "lane-item:10:2": { name: "transport-belt", quality: "normal" } } });
            expect(withoutSource(one)).toEqual(withoutSource(both));
        });

        it("keeps two answers given together as they are, the same item on both lanes included", () => {
            const same = flowsFor(entities, { answers: { "lane-item:10:1": { name: "inserter", quality: "normal" }, "lane-item:10:2": { name: "inserter", quality: "normal" } } });
            expect(same.questions).toEqual([]);
            expect(lanesOf(same)).toEqual([[10, 1, [fixtureItem("inserter")], "answered"], [10, 2, [fixtureItem("inserter")], "answered"]]);
        });
    });

    it("asks the other lane with the items left where two or more are left", () => {
        const flows = flowsFor(line("electric-mining-drill"), { answers: { "lane-item:10:1": { name: "iron-plate", quality: "normal" } } });
        expect(flows.questions.map((q) => [q.key, q.candidates])).toEqual([["lane-item:10:2", [fixtureItem("electronic-circuit"), fixtureItem("iron-gear-wheel")]]]);
        expect(lanesOf(flows)).toEqual([[10, 1, [fixtureItem("iron-plate")], "answered"], [10, 2, [fixtureItem("electronic-circuit"), fixtureItem("iron-gear-wheel")], "takers"]]);
    });
});

describe("the empty lane beside a dropped lane, where the inserters that take nothing from it bring biochambers their fuel", () => {
    /** The data with each crafting machine's burner fuels, as the import reads them from the game data */
    const FUEL_DATA: FlowsData = { ...DATA, crafting_machines: flowsDataOf(RAW as unknown as FactorioData).crafting_machines };
    const column = (first: number, x: number) => Array.from({ length: 11 }, (_, i) => ent(first + i, "turbo-transport-belt", x, 5.5 + i, { direction: 8 }));
    const only = (...items: string[]) => ({ use_filters: true, filters: items.map((item, i) => filter(item, i + 1)) });
    /**
     * Two belt lines running south, line 10 at x 20.5 and line 30 at x 26.5, with three biochambers between them: 1 and 3
     * make rocket fuel from jelly, 2 processes jellynuts and passes its jelly to 1 and 3 (inserters 48 and 49). Inserters
     * 41, 42 and 43 take from line 10 into 1, 2 and 3; 44 drops 2's jellynut seeds onto line 10, on its far lane, lane 2
     * (lane 1 is the east lane of a line running south). Inserters 45, 46 and 47 take from line 30, which nothing feeds,
     * into 1, 2 and 3.
     */
    const build = (): BlueprintEntityRead[] => [
        ...column(10, 20.5), ...column(30, 26.5),
        ent(1, "biochamber", 23.5, 6.5, { recipe: "rocket-fuel-from-jelly" }),
        ent(2, "biochamber", 23.5, 10.5, { recipe: "jellynut-processing" }),
        ent(3, "biochamber", 23.5, 14.5, { recipe: "rocket-fuel-from-jelly" }),
        ent(41, "stack-inserter", 21.5, 6.5, { direction: 12 }),
        ent(42, "stack-inserter", 21.5, 10.5, { direction: 12 }),
        ent(43, "stack-inserter", 21.5, 14.5, { direction: 12 }),
        ent(44, "stack-inserter", 21.5, 11.5, { direction: 4, ...only("jellynut-seed") }),
        ent(45, "stack-inserter", 25.5, 6.5, { direction: 4 }),
        ent(46, "stack-inserter", 25.5, 10.5, { direction: 4 }),
        ent(47, "stack-inserter", 25.5, 14.5, { direction: 4 }),
        ent(48, "stack-inserter", 23.5, 8.5, { direction: 8 }),
        ent(49, "stack-inserter", 23.5, 12.5, { direction: 0 }),
    ];
    const changed = (entities: BlueprintEntityRead[], n: number, change: Partial<BlueprintEntityRead>) => entities.map((e) => (e.entity_number === n ? { ...e, ...change } : e));
    const without = (entities: BlueprintEntityRead[], ...numbers: number[]) => entities.filter((e) => !numbers.includes(e.entity_number));
    const flowsWith = (entities: BlueprintEntityRead[], answers: FlowsInputs['answers'] = {}, data: FlowsData = FUEL_DATA, worldOfBuild: (world: BuildWorld) => BuildWorld = (w) => w) => {
        const world = worldOf(entities, WORLD_DATA);
        return flowsOf(worldOfBuild(world), geometryOf(world, entities, GEOMETRY_DATA), entities, { answers }, data);
    };
    const lanesOf = (flows: BuildFlows, line = 10) => flows.lanes.filter((l) => l.line === line).map((l) => [l.lane, l.items, l.source]);
    const INPUTS = ["bioflux", "jelly", "jellynut", "nutrients"].map(name => fixtureItem(name));
    /** What the import gives the fed line without the rule: lane 1 empty and not asked */
    const TODAY = [[1, [], "other-lane"], [2, [fixtureItem("jellynut-seed")], "drops"]];
    const withBurnerFuels = (fuels: string[]): FlowsData => ({ ...FUEL_DATA, crafting_machines: { ...FUEL_DATA.crafting_machines, biochamber: { ...FUEL_DATA.crafting_machines.biochamber, burner_fuels: fuels.map(name => fixtureItem(name)) } } });

    const jellynutLine = (filters: Partial<BlueprintEntityRead> = {}) => [
        ...column(10, 20.5),
        ent(1, "biochamber", 23.5, 6.5, { recipe: "jellynut-processing" }),
        ent(41, "stack-inserter", 21.5, 6.5, { direction: 12, ...filters }),
    ];
    const chestFeed = (y: number, item: string, west = true) => [
        ent(70, "infinity-chest", west ? 18.5 : 22.5, y, { infinity: { filters: [{ item, quality: "normal" }], remove_unfiltered_items: false } }),
        ent(71, "stack-inserter", west ? 19.5 : 21.5, y, { direction: west ? 12 : 4 }),
    ];
    const laneQuestions = (flows: BuildFlows, line = 10) => flows.questions.filter(q => q.subject.entity_number === line);
    const suggestions = (flows: BuildFlows) => laneQuestions(flows).map(q => [q.key, Reflect.get(q, "suggested_fuel")]);

    it("asks both ingredient and fuel lanes without placing candidates on pickup pieces", () => {
        const flows = flowsWith(jellynutLine());
        expect(laneQuestions(flows).map(q => q.candidates)).toEqual([[{ name: "jellynut", quality: "normal" }, { name: "nutrients", quality: "normal" }], [{ name: "jellynut", quality: "normal" }, { name: "nutrients", quality: "normal" }]]);
        expect(flows.pieces).toEqual([]);
        expect([1, 2].map(lane => knownLaneItem(flows, 10, lane))).toEqual([null, null]);
    });

    it("keeps the ingredient-only default for a gear assembler on the same belt", () => {
        const entities = changed(jellynutLine(), 1, { name: "assembling-machine-3", recipe: "iron-gear-wheel" });
        const flows = flowsWith(entities);
        expect(laneQuestions(flows)).toEqual([]);
        expect(lanesOf(flows)).toEqual([[1, [fixtureItem("iron-plate")], "takers"], [2, [fixtureItem("iron-plate")], "takers"]]);
    });

    it.each([
        [only("jellynut"), []],
        [{ ...only("nutrients"), filter_mode: "blacklist" as const }, []],
        [{ ...only("nutrients"), filter_mode: "blacklist" as const, use_filters: false }, ["jellynut", "nutrients"]],
        [{ ...only(), filter_mode: "blacklist" as const }, ["jellynut", "nutrients"]],
        [only("nutrients"), ["nutrients"]],
    ] as const)("uses the effective static filter %j when offering fuel", (filters, candidates) => {
        const flows = flowsWith(jellynutLine(filters));
        expect(laneQuestions(flows).map(q => q.candidates)).toEqual(candidates.length > 0 ? [candidates.map(name => fixtureItem(name)), candidates.map(name => fixtureItem(name))] : []);
    });

    it("uses the edited circuit filter for both the question and the cut role", () => {
        const entities = jellynutLine({ ...only("nutrients"), control_behavior: { circuit_set_filters: true } });
        const world = worldOf(entities, WORLD_DATA);
        const geometry = geometryOf(world, entities, GEOMETRY_DATA);
        const solve = (edited?: string[], answers: FlowsInputs['answers'] = {}) => {
            const filters = resolveInserterFilters(entities, edited === undefined ? undefined : { 41: edited.map(name => fixtureItem(name)) });
            return { filters, flows: flowsOf(world, geometry, entities, { answers }, FUEL_DATA, filters) };
        };
        expect(laneQuestions(solve().flows).map(q => q.candidates)).toEqual([[{ name: "nutrients", quality: "normal" }], [{ name: "nutrients", quality: "normal" }]]);
        expect(laneQuestions(solve(["jellynut"]).flows)).toEqual([]);
        expect(laneQuestions(solve([]).flows).map(q => q.candidates)).toEqual([[{ name: "jellynut", quality: "normal" }, { name: "nutrients", quality: "normal" }], [{ name: "jellynut", quality: "normal" }, { name: "nutrients", quality: "normal" }]]);
        const { flows, filters } = solve(["nutrients"], { "lane-item:10:2": { name: "nutrients", quality: "normal" } });
        expect(cutLaneRoles(geometry, flows, entities, RAW as unknown as FactorioData, new Set([41]), filters))
            .toEqual([{ line: 10, lane: 2, item: { name: "nutrients", quality: "normal" }, role: "takes" }]);
    });

    it("does not count a known fuel lane as taken after the cut taker blocks fuel", () => {
        const entities = [
            ...jellynutLine({ ...only("nutrients"), control_behavior: { circuit_set_filters: true } }),
            ...chestFeed(5.5, "nutrients"),
        ];
        const world = worldOf(entities, WORLD_DATA);
        const geometry = geometryOf(world, entities, GEOMETRY_DATA);
        const cut = (edited: string[]) => {
            const filters = resolveInserterFilters(entities, { 41: edited.map(name => fixtureItem(name)) });
            const flows = flowsOf(world, geometry, entities, { answers: {} }, FUEL_DATA, filters);
            expect(knownLaneItem(flows, 10, 1)).toEqual({ name: "nutrients", quality: "normal" });
            const arms = new Set([41]);
            const data = RAW as unknown as FactorioData;
            return { roles: cutLaneRoles(geometry, flows, entities, data, arms, filters), supply: suppliedCutLanes(geometry, flows, entities, data, arms, filters) };
        };
        const fuel_role = { line: 10, lane: 1, role: "takes", item: fixtureItem('nutrients') };
        expect(cut(["jellynut"]).roles).not.toContainEqual(fuel_role);
        expect(cut(["jellynut"]).supply).toEqual(new Set());
        expect(cut([])).toEqual({ roles: [fuel_role], supply: new Set(["10:1"]) });
    });

    it("suggests nutrients on the empty lane when the seed drop reaches all pickups", () => {
        const entities = [
            ...without(build(), 44), ent(72, "turbo-transport-belt", 20.5, 4.5, { direction: 8 }),
            ...chestFeed(4.5, "jellynut-seed", false),
        ];
        const flows = flowsWith(entities, { "lane-item:30:1": { name: "bioflux", quality: "normal" }, "lane-item:30:2": { name: "jellynut", quality: "normal" } });
        expect(suggestions(flows)).toEqual([["lane-item:10:1", fixtureItem("nutrients")]]);
        expect(knownLaneItem(flows, 10, 1)).toBe(null);
        expect(knownLaneItem(flows, 10, 2)).toEqual({ name: "jellynut-seed", quality: "normal" });
        expect(flows.pieces.some(piece => piece.piece === 11 && piece.lane === 1)).toBe(false);
    });

    it.each([false, true])("reads a downstream drop only where it reaches a pickup, with a downstream taker: %s", second => {
        const entities = [...jellynutLine(), ...chestFeed(9.5, "jellynut"), ...(second ? [
            ent(2, "biochamber", 23.5, 12.5, { recipe: "jellynut-processing" }),
            ent(42, "stack-inserter", 21.5, 12.5, { direction: 12 }),
        ] : [])];
        const flows = flowsWith(entities);
        expect(flows.pieces.find(piece => piece.piece === 11 && piece.lane === 1)).toBeUndefined();
        expect(flows.pieces.find(piece => piece.piece === 17 && piece.lane === 1)?.items).toEqual([{ name: "jellynut", quality: "normal" }]);
        expect(laneQuestions(flows)).toContainEqual(expect.objectContaining({ key: "lane-item:10:1", candidates: [{ name: "jellynut", quality: "normal" }, { name: "nutrients", quality: "normal" }] }));
        expect(knownLaneItem(flows, 10, 1)).toBe(null);
    });

    it("keeps the fuel question open when an answered upstream belt reaches only the downstream pickup", () => {
        const entities = [
            ...jellynutLine(), ...column(80, 18.5),
            ent(2, "biochamber", 23.5, 12.5, { recipe: "jellynut-processing" }),
            ent(42, "stack-inserter", 21.5, 12.5, { direction: 12 }),
            ent(71, "stack-inserter", 19.5, 9.5, { direction: 12, ...only("jellynut", "wood") }),
        ];
        const flows = flowsWith(entities, { "lane-item:80:1": { name: "jellynut", quality: "normal" }, "lane-item:80:2": { name: "jellynut", quality: "normal" } });
        expect(flows.pieces.find(piece => piece.piece === 11 && piece.lane === 1)).toBeUndefined();
        expect(flows.pieces.find(piece => piece.piece === 17 && piece.lane === 1)?.items).toEqual([{ name: "jellynut", quality: "normal" }]);
        expect(laneQuestions(flows)).toContainEqual(expect.objectContaining({ key: "lane-item:10:1", candidates: [{ name: "jellynut", quality: "normal" }, { name: "nutrients", quality: "normal" }] }));
        expect(knownLaneItem(flows, 10, 1)).toBe(null);
    });

    it("follows an answered lane through a side load only to the downstream pickup", () => {
        const entities = [
            ...jellynutLine(),
            ent(2, "biochamber", 23.5, 12.5, { recipe: "jellynut-processing" }),
            ent(42, "stack-inserter", 21.5, 12.5, { direction: 12 }),
            ...[15.5, 16.5, 18.5, 19.5].map((x, i) => ent(80 + i, "turbo-transport-belt", x, 9.5, { direction: 4 })),
            ent(84, "turbo-splitter", 17.5, 10, { direction: 4 }),
            ent(90, "stack-inserter", 15.5, 10.5, { direction: 0 }),
            ent(91, "steel-chest", 15.5, 11.5),
        ];
        const flows = flowsWith(entities, { "lane-item:80:1": { name: "jellynut", quality: "normal" }, "lane-item:80:2": { name: "jellynut", quality: "normal" } });
        expect([1, 2].map(lane => knownLaneItem(flows, 80, lane))).toEqual([{ name: "jellynut", quality: "normal" }, { name: "jellynut", quality: "normal" }]);
        expect(flows.pieces.find(piece => piece.piece === 11 && piece.lane === 2)).toBeUndefined();
        expect(flows.pieces.filter(piece => piece.piece === 17)).toEqual([{ piece: 17, lane: 2, items: [{ name: "jellynut", quality: "normal" }] }]);
        expect(laneQuestions(flows)).toContainEqual(expect.objectContaining({ key: "lane-item:10:2", candidates: [{ name: "jellynut", quality: "normal" }, { name: "nutrients", quality: "normal" }] }));
        expect(knownLaneItem(flows, 10, 2)).toBe(null);
    });

    const expectOrdinaryFuel = (flows: BuildFlows) => {
        expect(laneQuestions(flows)).toContainEqual(expect.objectContaining({ key: "lane-item:10:1", reason: "fuel", candidates: expect.arrayContaining([{ name: "nutrients", quality: "normal" }]) }));
        expect(suggestions(flows).every(([, item]) => item === undefined)).toBe(true);
    };

    describe("suggests fuel", () => {
        it("suggests fuel where the original seed drop reaches only the downstream pickup", () => {
            const flows = flowsWith(build());
            expect(suggestions(flows)).toEqual([["lane-item:10:1", fixtureItem("nutrients")], ["lane-item:10:2", undefined]]);
            expect(laneQuestions(flows, 30).map(q => q.candidates)).toEqual([INPUTS, INPUTS]);
            expect(flows.pieces.find(piece => piece.piece === 11 && piece.lane === 2)).toBeUndefined();
            expect(flows.pieces.find(piece => piece.piece === 19 && piece.lane === 2)?.items).toEqual([{ name: "jellynut-seed", quality: "normal" }]);
        });

        it("still suggests fuel once the other belt is answered bioflux and jellynut", () => {
            const flows = flowsWith(build(), { "lane-item:30:1": { name: "bioflux", quality: "normal" }, "lane-item:30:2": { name: "jellynut", quality: "normal" } });
            expect(suggestions(flows)).toEqual([["lane-item:10:1", fixtureItem("nutrients")], ["lane-item:10:2", undefined]]);
            expect(laneQuestions(flows, 30)).toEqual([]);
        });

        it("suggests fuel where a taker's whitelist names nutrients", () => {
            expect(suggestions(flowsWith(changed(build(), 41, only("nutrients"))))[0]).toEqual(["lane-item:10:1", fixtureItem("nutrients")]);
        });

        it("suggests fuel where a chest taker is below the seed drop", () => {
            const entities = [...build(), ent(62, "steel-chest", 18.5, 12.5), ent(63, "stack-inserter", 19.5, 12.5, { direction: 4 })];
            expect(suggestions(flowsWith(entities))[0]).toEqual(["lane-item:10:1", fixtureItem("nutrients")]);
        });

        it("counts nutrients as what the takers take in a cut through the line, where the seeds fall on lane 1", () => {
            // the seeds come from a jellynut chamber on the west side (60), whose inserter (61) drops them on the far lane, lane 1
            const entities = [...without(build(), 44), ent(60, "biochamber", 17.5, 10.5, { recipe: "jellynut-processing" }), ent(61, "stack-inserter", 19.5, 11.5, { direction: 12, ...only("jellynut-seed") })];
            const flows = flowsWith(entities, { "lane-item:10:1": { name: "jellynut-seed", quality: "normal" }, "lane-item:10:2": { name: "nutrients", quality: "normal" } });
            expect(lanesOf(flows)).toEqual([[1, [fixtureItem("jellynut-seed")], "answered"], [2, [fixtureItem("nutrients")], "answered"]]);
            const world = worldOf(entities, WORLD_DATA);
            const roles = cutLaneRoles(geometryOf(world, entities, GEOMETRY_DATA), flows, entities, RAW as unknown as FactorioData, new Set([41, 42, 43, 61]));
            expect(roles).toEqual([{ line: 10, lane: 1, role: "drops", item: { name: "jellynut-seed", quality: "normal" } }, { line: 10, lane: 2, role: "takes", item: { name: "nutrients", quality: "normal" } }]);
        });
    });

    describe("asks without a fuel suggestion", () => {
        it("on a line no drop feeds, with ingredients and fuel on both lanes", () => {
            expect(lanesOf(flowsWith(without(build(), 44)))).toEqual([[1, INPUTS, "takers"], [2, INPUTS, "takers"]]);
        });

        it("where the other lane holds an ingredient that a taker's chamber takes (jelly dropped in place of seeds)", () => {
            expectOrdinaryFuel(flowsWith(changed(build(), 44, only("jelly"))));
        });

        it("where the chambers burn nothing, or two items, in the data", () => {
            expect(lanesOf(flowsWith(build(), {}, withBurnerFuels([])))).toEqual(TODAY);
            expectOrdinaryFuel(flowsWith(build(), {}, withBurnerFuels(["nutrients", "wood"])));
        });

        it("where a taker's whitelist names only other items", () => {
            expectOrdinaryFuel(flowsWith(changed(build(), 41, only("jelly"))));
        });

        it("where a taker's blacklist names nutrients", () => {
            expectOrdinaryFuel(flowsWith(changed(build(), 41, { ...only("nutrients"), filter_mode: "blacklist" })));
        });

        it("where a circuit-set taker's saved filter blocks fuel", () => {
            expectOrdinaryFuel(flowsWith(changed(build(), 41, { ...only("jelly"), control_behavior: { circuit_set_filters: true } })));
            expectOrdinaryFuel(flowsWith(changed(build(), 41, { ...only("nutrients"), control_behavior: { circuit_set_filters: true } })));
        });

        it("where another inserter that takes nothing from the line goes into an assembler (condition 2)", () => {
            const entities = [...build(), ent(50, "assembling-machine-3", 17.5, 7.5, { recipe: "iron-gear-wheel" }), ent(51, "stack-inserter", 19.5, 7.5, { direction: 4 })];
            expectOrdinaryFuel(flowsWith(entities));
        });

        it("where an inserter into a chest takes from the line above the seeds' drop, where its hand meets nothing (condition 2, each hand read at its own pickup piece)", () => {
            const entities = [...build(), ent(62, "steel-chest", 18.5, 6.5), ent(63, "stack-inserter", 19.5, 6.5, { direction: 4 })];
            expectOrdinaryFuel(flowsWith(entities));
        });

        it("where no other inserter brings chamber 1 its bioflux (condition 3)", () => {
            expectOrdinaryFuel(flowsWith(changed(build(), 45, only("jelly"))));
        });

        it("where the unfed line is answered without bioflux, which turns condition 3 off", () => {
            const flows = flowsWith(build(), { "lane-item:30:1": { name: "jelly", quality: "normal" }, "lane-item:30:2": { name: "jellynut", quality: "normal" } });
            expectOrdinaryFuel(flows);
            expect(laneQuestions(flows, 30)).toEqual([]);
        });

        it("where both lanes are dropped", () => {
            const entities = [...build(), ent(52, "biochamber", 17.5, 13.5, { recipe: "jellynut-processing" }), ent(53, "stack-inserter", 19.5, 13.5, { direction: 12, ...only("jelly") })];
            expectOrdinaryFuel(flowsWith(entities));
        });

        it("where an output loader feeds the line (the world's graph is stubbed, as it gives an output loader no belt to feed)", () => {
            const entities = [...build(), ent(54, "steel-chest", 40.5, 3.5), ent(55, "turbo-loader", 40.5, 5, { direction: 0, type: "output" })];
            const feeding = (world: BuildWorld): BuildWorld => ({ ...world, lineAfter: (piece) => (piece.entity_number === 55 ? [world.piece(10)!] : world.lineAfter(piece)) });
            expect(worldOf(entities, WORLD_DATA).piece(55)?.kind).toBe("loader");
            expectOrdinaryFuel(flowsWith(entities, {}, FUEL_DATA, feeding));
        });

        it("where an inserter drops onto lane 1 a hand the flows cannot read (out of a chest that holds nothing known)", () => {
            const entities = [...build(), ent(56, "steel-chest", 18.5, 9.5), ent(57, "stack-inserter", 19.5, 9.5, { direction: 12 })];
            expectOrdinaryFuel(flowsWith(entities));
        });

        it("waits on an electric drill feeding the line before asking about fuel", () => {
            const entities = [
                ...build(), ent(56, "steel-chest", 18.5, 9.5), ent(57, "stack-inserter", 19.5, 9.5, { direction: 12 }),
                ent(58, "electric-mining-drill", 18.5, 11.5),
            ];
            const waiting = flowsWith(entities);
            expect(waiting.questions.map(q => q.key)).toContain("drill-ore:58");
            expect(laneQuestions(waiting)).toEqual([]);
            expectOrdinaryFuel(flowsWith(entities, { "drill-ore:58": { name: "iron-ore", quality: "normal" } }));
        });

        it("where the only taker goes into a captive biter spawner, whose recipe takes no item", () => {
            const entities = [...without(build(), 41, 42, 43), ent(58, "captive-biter-spawner", 16.5, 6.5, { recipe: "biter-egg" }), ent(59, "stack-inserter", 19.5, 6.5, { direction: 4 })];
            const flows = flowsWith(entities);
            expect(laneQuestions(flows)).toContainEqual(expect.objectContaining({ reason: "fuel", candidates: [{ name: "bioflux", quality: "normal" }], subject: { entity_number: 10, lane: 1 } }));
            expect(suggestions(flows).every(([, item]) => item === undefined)).toBe(true);
        });

        it("where the only taker goes into a biochamber making pentapod eggs, which takes nutrients as an ingredient", () => {
            // a chest (64) brings it its eggs and nutrients (65), so only nutrients being an ingredient stops the rule
            const supply = { infinity: { filters: [{ item: "pentapod-egg", quality: "normal" }, { item: "nutrients", quality: "normal" }], remove_unfiltered_items: false } };
            const entities = [
                ...without(build(), 41, 42, 43), ent(58, "biochamber", 17.5, 6.5, { recipe: "pentapod-egg" }), ent(59, "stack-inserter", 19.5, 6.5, { direction: 4 }),
                ent(64, "infinity-chest", 14.5, 6.5, supply), ent(65, "stack-inserter", 15.5, 6.5, { direction: 12 }),
            ];
            const flows = flowsWith(entities);
            expectOrdinaryFuel(flows);
            expect(laneQuestions(flows)[0].candidates).toEqual([{ name: "nutrients", quality: "normal" }, { name: "pentapod-egg", quality: "normal" }]);
        });
    });
});

describe("a furnace's recipe read from where its output inserters drop", () => {
    /**
     * An electric furnace (2) at (23.5, 5.5) with an inserter (12) into it from a belt column at x 20.5 that nothing feeds,
     * and the entities given: an inserter at (25.5, y) facing west takes from the furnace into what stands at x 27.5
     */
    const smelter = (...rest: BlueprintEntityRead[]) => [
        ent(10, "turbo-transport-belt", 20.5, 5.5, { direction: 8 }),
        ent(11, "turbo-transport-belt", 20.5, 6.5, { direction: 8 }),
        ent(12, "stack-inserter", 21.5, 5.5, { direction: 12 }),
        ent(2, "electric-furnace", 23.5, 5.5),
        ...rest,
    ];
    const output = (n: number, extra: Partial<BlueprintEntityRead> = {}) => ent(n, "stack-inserter", 25.5, 5.5, { direction: 12, ...extra });
    const into = (n: number, recipe: string) => ent(n, "assembling-machine-3", 27.5, 5.5, { recipe });
    /** A second output inserter, north of the furnace, into what stands on the tile at (23.5, 2.5) */
    const north = (n: number) => ent(n, "stack-inserter", 23.5, 3.5, { direction: 8 });
    const furnace = (flows: BuildFlows) => flows.machines.find((m) => m.entity_number === 2);
    const asked = (flows: BuildFlows) => flows.questions.map((q) => [q.key, q.candidates]);

    it("one recipe fits: the furnace makes it, and its input lane holds that recipe's ingredient, not asked", () => {
        const flows = flowsFor(smelter(output(3), into(4, "iron-gear-wheel")));
        expect(furnace(flows)).toEqual({ entity_number: 2, recipe: "iron-plate", how: "output", via: { name: "iron-plate", quality: "normal" } });
        expect(flows.lanes.map((l) => [l.line, l.lane, l.items])).toEqual([
            [10, 1, [{ name: "iron-ore", quality: "normal" }]],
            [10, 2, [{ name: "iron-ore", quality: "normal" }]],
        ]);
        expect(flows.questions).toEqual([]);
        expect(flows.no_product).toEqual([]);
    });

    it("offers every compatible furnace fuel through the same filters that govern the cut", () => {
        const entities = smelter(output(3), into(4, "iron-gear-wheel")).map(entity => entity.entity_number === 2
            ? { ...entity, name: "stone-furnace", position: { x: 23, y: 6 } } : entity.entity_number === 3
                ? { ...entity, position: { x: 24.5, y: 5.5 } } : entity.entity_number === 4
                    ? { ...entity, position: { x: 26.5, y: 5.5 } } : entity);
        const prototypes = RAW as unknown as FactorioData;
        const custom = { ...prototypes, item_prototype: { coal: prototypes.item_prototype.coal, wood: prototypes.item_prototype.wood } } as FactorioData;
        const run = (rows: BlueprintEntityRead[], answers: FlowsInputs['answers'] = {}) => {
            const world = worldOf(rows, WORLD_DATA);
            const geometry = geometryOf(world, rows, GEOMETRY_DATA);
            return { geometry, flows: flowsOf(world, geometry, rows, { answers }, flowsDataOf(custom)) };
        };
        expect(asked(run(entities).flows)).toEqual([
            ["lane-item:10:1", [fixtureItem("coal"), fixtureItem("iron-ore"), fixtureItem("wood")]],
            ["lane-item:10:2", [fixtureItem("coal"), fixtureItem("iron-ore"), fixtureItem("wood")]],
        ]);
        const filtered = entities.map(entity => entity.entity_number === 12
            ? { ...entity, use_filters: true, filter_mode: "blacklist" as const, filters: [filter("wood", 1)] } : entity);
        const { flows, geometry } = run(filtered, { "lane-item:10:2": { name: "coal", quality: "normal" } });
        expect(asked(flows)).toEqual([["lane-item:10:1", [fixtureItem("coal"), fixtureItem("iron-ore")]]]);
        expect(cutLaneRoles(geometry, flows, filtered, custom, new Set([12]))).toEqual([{ line: 10, lane: 2, role: "takes", item: { name: "coal", quality: "normal" } }]);
    });

    it("several recipes fit: no recipe, and their ingredients are the input lane's candidates", () => {
        // a heat pipe takes steel plate and copper plate: steel plate from iron plate, copper plate from copper ore
        const flows = flowsFor(smelter(output(3), into(4, "heat-pipe")));
        expect(furnace(flows)).toEqual({ entity_number: 2, recipe: null, how: null });
        expect(asked(flows)).toEqual([
            ["lane-item:10:1", [fixtureItem("copper-ore"), fixtureItem("iron-plate")]],
            ["lane-item:10:2", [fixtureItem("copper-ore"), fixtureItem("iron-plate")]],
        ]);
        expect(flows.no_product).toEqual([]);
    });

    it("several fit, then the lane is answered: the answer gives the recipe", () => {
        const flows = flowsFor(smelter(output(3), into(4, "heat-pipe")), { answers: { "lane-item:10:1": { name: "iron-plate", quality: "normal" }, "lane-item:10:2": { name: "iron-plate", quality: "normal" } } });
        expect(furnace(flows)).toEqual({ entity_number: 2, recipe: "steel-plate", how: "input", via: { name: "iron-plate", quality: "normal" } });
        expect(flows.questions).toEqual([]);
    });

    it("a filtered output inserter: its whitelist meets the machine's ingredients", () => {
        const flows = flowsFor(smelter(output(3, { use_filters: true, filters: [filter("copper-plate")] }), into(4, "heat-pipe")));
        expect(furnace(flows)).toEqual({ entity_number: 2, recipe: "copper-plate", how: "output", via: { name: "copper-plate", quality: "normal" } });
        expect(flows.questions).toEqual([]);
    });

    it("a filtered chest: its slot filters say what it takes", () => {
        const wagon = ent(5, "cargo-wagon", 23.5, 0.5, { orientation: 0, inventory: { filters: [filter("copper-plate")] } });
        const flows = flowsFor(smelter(north(3), wagon));
        expect(furnace(flows)).toMatchObject({ recipe: "copper-plate", how: "output" });
    });

    it("no recipe fits: today's question with no candidates, and the furnace is named", () => {
        // an advanced circuit takes no item that a furnace makes
        const flows = flowsFor(smelter(output(3), into(4, "advanced-circuit")));
        expect(furnace(flows)).toEqual({ entity_number: 2, recipe: null, how: null });
        expect(asked(flows)).toEqual([
            ["lane-item:10:1", []],
            ["lane-item:10:2", []],
        ]);
        expect(flows.no_product).toEqual([2]);
    });

    it("no output inserter: the furnace is named", () => {
        expect(flowsFor(smelter()).no_product).toEqual([2]);
    });

    it.each<[string, BlueprintEntityRead]>([
        ["an unfiltered chest", ent(5, "steel-chest", 23.5, 2.5)],
        ["a belt", ent(5, "turbo-transport-belt", 23.5, 2.5, { direction: 4 })],
        ["a machine with no recipe", ent(5, "assembling-machine-3", 23.5, 1.5)],
    ])("one output into a machine, another into %s, which takes any item: no recipe, and the furnace is named", (_, sink) => {
        const flows = flowsFor(smelter(output(3), into(4, "iron-gear-wheel"), north(6), sink));
        expect(furnace(flows)).toEqual({ entity_number: 2, recipe: null, how: null });
        expect(flows.no_product).toEqual([2]);
    });

    it("the second output reaches its machine: with a recipe, that machine's ingredients count", () => {
        const flows = flowsFor(smelter(output(3), into(4, "iron-gear-wheel"), north(6), ent(5, "assembling-machine-3", 23.5, 1.5, { recipe: "iron-chest" })));
        expect(furnace(flows)).toMatchObject({ recipe: "iron-plate", how: "output" });
    });

    it("two outputs into machines: the recipe fits both", () => {
        // heat pipe alone leaves two; automation science pack takes copper plate, so copper plate is left
        const flows = flowsFor(smelter(output(3), into(4, "heat-pipe"), north(6), ent(7, "assembling-machine-3", 23.5, 1.5, { recipe: "automation-science-pack" })));
        expect(furnace(flows)).toMatchObject({ recipe: "copper-plate", how: "output" });
    });

    it("an item that reaches the furnace wins over its output", () => {
        // an infinity chest makes copper ore, which an inserter brings to the furnace; its output goes to a gear machine
        const chest = ent(8, "infinity-chest", 23.5, 8.5, { infinity: { filters: [{ index: 1, item: "copper-ore", quality: "normal", count: 50, mode: "at-least" }], remove_unfiltered_items: false } });
        const flows = flowsFor(smelter(output(3), into(4, "iron-gear-wheel"), ent(9, "stack-inserter", 23.5, 7.5, { direction: 8 }), chest));
        expect(furnace(flows)).toEqual({ entity_number: 2, recipe: "copper-plate", how: "input", via: { name: "copper-ore", quality: "normal" } });
    });

    it("leaves a recycler out of the rule", () => {
        const flows = flowsFor([ent(2, "recycler", 23, 5.5, { direction: 4 })]);
        expect(furnace(flows)).toEqual({ entity_number: 2, recipe: null, how: null });
        expect(flows.no_product).toEqual([]);
    });
});

describe("an infinity chest with no filters that belt pickups fill", () => {
    const keep = { infinity: { filters: [], remove_unfiltered_items: false } };
    const only = (item: string, filter_mode?: "blacklist") => ({ use_filters: true, filters: [filter(item)], ...(filter_mode ? { filter_mode } : {}) });
    /**
     * Belt 1 runs south at x 0.5; arm 3 takes from it into chest 4 at (2.5, 0.5), and taker 5 takes from the chest into
     * stone furnace 6, which has no recipe
     */
    const build = (more: { chest?: Partial<BlueprintEntityRead>; arm?: Partial<BlueprintEntityRead>; taker?: Partial<BlueprintEntityRead> } = {}) => [
        ent(1, "turbo-transport-belt", 0.5, 0.5, { direction: 8 }),
        ent(2, "turbo-transport-belt", 0.5, 1.5, { direction: 8 }),
        ent(3, "stack-inserter", 1.5, 0.5, { direction: 12, ...more.arm }),
        ent(4, "infinity-chest", 2.5, 0.5, more.chest ?? keep),
        ent(5, "stack-inserter", 3.5, 0.5, { direction: 12, ...more.taker }),
        ent(6, "stone-furnace", 5, 1),
    ];
    const ORE = { "lane-item:1:1": fixtureItem("iron-ore"), "lane-item:1:2": fixtureItem("iron-ore") };
    /** Belt 8 runs south at x 2.5 under the chest; arm 7 takes from it into the chest */
    const second_arm = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8 }), ent(8, "turbo-transport-belt", 2.5, 2.5, { direction: 8 }), ent(9, "turbo-transport-belt", 2.5, 3.5, { direction: 8 })];
    const furnace = (flows: BuildFlows, n = 6) => flows.machines.find((m) => m.entity_number === n);

    it("gives the furnace fed from it the recipe of the belt's item", () => {
        expect(furnace(flowsFor(build(), { answers: ORE }))).toMatchObject({ recipe: "iron-plate", via: { name: "iron-ore", quality: "normal" } });
    });

    it("gives the item past an arm's blacklist", () => {
        const flows = flowsFor(build({ arm: only("copper-ore", "blacklist") }), { answers: { "lane-item:1:1": { name: "iron-ore", quality: "normal" }, "lane-item:1:2": { name: "copper-ore", quality: "normal" } } });
        expect(furnace(flows)).toMatchObject({ recipe: "iron-plate", via: { name: "iron-ore", quality: "normal" } });
    });

    it("gives it through a taker that whitelists it, and not through one that blacklists it", () => {
        expect(furnace(flowsFor(build({ taker: only("iron-ore") }), { answers: ORE }))).toMatchObject({ recipe: "iron-plate" });
        expect(furnace(flowsFor(build({ taker: only("iron-ore", "blacklist") }), { answers: ORE }))?.recipe).toBeNull();
    });

    it("gives nothing where the chest removes unfiltered items", () => {
        expect(furnace(flowsFor(build({ chest: { infinity: { filters: [], remove_unfiltered_items: true } } }), { answers: ORE }))?.recipe).toBeNull();
    });

    it("gives the chest's filter, not the belt's item, where the chest has a filter row", () => {
        const flows = flowsFor(build({ chest: { infinity: { filters: [filter("copper-ore")], remove_unfiltered_items: false } } }), { answers: ORE });
        expect(furnace(flows)).toMatchObject({ recipe: "copper-plate", via: { name: "copper-ore", quality: "normal" } });
    });

    it("gives nothing where a second belt brings another item", () => {
        const flows = flowsFor([...build(), ...second_arm], { answers: { ...ORE, "lane-item:8:1": { name: "copper-ore", quality: "normal" }, "lane-item:8:2": { name: "copper-ore", quality: "normal" } } });
        expect(flows.lanes.filter((l) => l.line === 8).map((l) => l.items)).toEqual([[{ name: "copper-ore", quality: "normal" }], [{ name: "copper-ore", quality: "normal" }]]);
        expect(furnace(flows)?.recipe).toBeNull();
    });

    it("gives nothing where the furnace's own plates come back to the chest on a belt", () => {
        // inserter 21 takes furnace 6's output onto belt 22, which runs west and turns north under arm 7, into the chest;
        // inserter 33 drops iron ore from infinity chest 32 onto the belt's other lane
        const loop = [...build(), ent(7, "stack-inserter", 2.5, 1.5, { direction: 8 }), ent(21, "stack-inserter", 4.5, 2.5, { direction: 0 }),
            ent(22, "turbo-transport-belt", 4.5, 3.5, { direction: 12 }), ent(23, "turbo-transport-belt", 3.5, 3.5, { direction: 12 }),
            ent(8, "turbo-transport-belt", 2.5, 3.5, { direction: 0 }), ent(9, "turbo-transport-belt", 2.5, 2.5, { direction: 0 }),
            ent(33, "stack-inserter", 4.5, 4.5, { direction: 8 }), ent(32, "infinity-chest", 4.5, 5.5, { infinity: { filters: [filter("iron-ore")], remove_unfiltered_items: false } })];
        const flows = flowsFor(loop, { answers: ORE });
        expect(flows.lanes.filter((l) => l.line === 8).flatMap((l) => l.items)).toContainEqual({ name: "iron-ore", quality: "normal" });
        expect(furnace(flows)?.recipe).toBeNull();
    });

    it("leaves a taker's whitelist to choose where two belt items reach it", () => {
        const flows = flowsFor([...build({ taker: only("iron-ore") }), ...second_arm], { answers: { ...ORE, "lane-item:8:1": { name: "copper-ore", quality: "normal" }, "lane-item:8:2": { name: "copper-ore", quality: "normal" } } });
        expect(furnace(flows)).toMatchObject({ recipe: "iron-plate", via: { name: "iron-ore", quality: "normal" } });
        expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
    });

    it("gives no recipe through a taker that whitelists another item than the belt brings", () => {
        const flows = flowsFor(build({ taker: only("copper-ore") }), { answers: ORE });
        expect(flows.chests.find((c) => c.entity_number === 4)?.items).toEqual([{ name: "iron-ore", quality: "normal" }]);
        expect(furnace(flows)?.recipe).toBeNull();
    });

    it("reads the furnace's recipe from the chest before its output", () => {
        // inserter 21 takes furnace 6's plates into copper cable machine 22, which only copper plate fits
        const out = [ent(21, "stack-inserter", 6.5, 0.5, { direction: 12 }), ent(22, "assembling-machine-3", 8.5, 0.5, { recipe: "copper-cable" })];
        const flows = flowsFor([...build(), ...out], { answers: ORE });
        expect(flows.chests.find((c) => c.entity_number === 4)?.items).toEqual([{ name: "iron-ore", quality: "normal" }]);
        expect(furnace(flows)).toMatchObject({ recipe: "iron-plate", how: "input" });
    });

    it("gives nothing where the belt arm's filters leave no item, though another inserter brings one", () => {
        // arm 3 blacklists the belt's copper ore; inserter 7 brings iron ore from infinity chest 32 into the chest
        const other = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8 }),
            ent(32, "infinity-chest", 2.5, 2.5, { infinity: { filters: [filter("iron-ore")], remove_unfiltered_items: false } })];
        const flows = flowsFor([...build({ arm: only("copper-ore", "blacklist") }), ...other], { answers: { "lane-item:1:1": { name: "copper-ore", quality: "normal" }, "lane-item:1:2": { name: "copper-ore", quality: "normal" } } });
        expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
        expect(furnace(flows)?.recipe).toBeNull();
    });

    it("gives nothing while a lane of the belt is still asked", () => {
        // arm 7 takes copper ore or stone off belt 1 into steel chest 8, so the lane beside the answered one is asked
        const asker = [ent(7, "stack-inserter", -0.5, 1.5, { direction: 4, use_filters: true, filters: [filter("copper-ore"), filter("stone")] }), ent(8, "steel-chest", -1.5, 1.5)];
        const flows = flowsFor([...build(), ...asker], { answers: { "lane-item:1:1": { name: "iron-ore", quality: "normal" } } });
        expect(flows.questions.map((q) => q.key)).toContain("lane-item:1:2");
        expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
        expect(furnace(flows)?.recipe).toBeNull();
    });

    it("gives nothing where another inserter brings it another item", () => {
        const other = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8 }),
            ent(32, "infinity-chest", 2.5, 2.5, { infinity: { filters: [filter("copper-ore")], remove_unfiltered_items: false } })];
        const flows = flowsFor([...build(), ...other], { answers: ORE });
        expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
        expect(furnace(flows)?.recipe).toBeNull();
    });

    it("gives the belt's item where another inserter brings the same item", () => {
        const other = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8 }),
            ent(32, "infinity-chest", 2.5, 2.5, { infinity: { filters: [filter("iron-ore")], remove_unfiltered_items: false } })];
        expect(furnace(flowsFor([...build(), ...other], { answers: ORE }))).toMatchObject({ recipe: "iron-plate", via: { name: "iron-ore", quality: "normal" } });
    });

    it("gives nothing where another inserter brings items that are not known", () => {
        const other = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8 }), ent(32, "steel-chest", 2.5, 2.5)];
        const flows = flowsFor([...build(), ...other], { answers: ORE });
        expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
        expect(furnace(flows)?.recipe).toBeNull();
    });

    it("gives nothing where an inserter brings it what a wired circuit sets a machine to make", () => {
        // inserter 7 takes from assembling machine 30, whose recipe a wired circuit sets, into the chest
        const wired = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8 }), ent(30, "assembling-machine-3", 2.5, 3.5, { control_behavior: { set_recipe: true }, wired: true })];
        const flows = flowsFor([...build(), ...wired], { answers: ORE });
        expect(flows.circuit_set).toEqual([{ entity_number: 30, sets: "recipe", wired: true }]);
        expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
        expect(furnace(flows)?.recipe).toBeNull();
    });

    describe("where inserter 11 drops onto belt 1's lane 1 from steel chest 12, whose items are not known", () => {
        // belt 10 runs south into belt 1; inserter 11 drops onto its far lane, lane 1
        const feed = [ent(10, "turbo-transport-belt", 0.5, -0.5, { direction: 8 }), ent(11, "stack-inserter", -0.5, -0.5, { direction: 12 }),
            ent(12, "steel-chest", -1.5, -0.5)];
        const lanesOf = (entities: BlueprintEntityRead[]) => {
            const world = worldOf(entities, WORLD_DATA);
            return geometryOf(world, entities, GEOMETRY_DATA).drops.filter((d) => d.inserter === 11).map((d) => d.line.value);
        };

        it("gives nothing where that lane has no answer", () => {
            expect(lanesOf([...build(), ...feed])).toEqual([1]);
            const flows = flowsFor([...build(), ...feed], { answers: { "lane-item:1:2": { name: "iron-ore", quality: "normal" } } });
            expect(flows.questions.map((q) => q.key)).not.toContain("lane-item:1:1");
            expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
            expect(furnace(flows)?.recipe).toBeNull();
        });

        it("gives the belt's item where both lanes are answered", () => {
            expect(furnace(flowsFor([...build(), ...feed], { answers: ORE }))).toMatchObject({ recipe: "iron-plate", via: { name: "iron-ore", quality: "normal" } });
        });
    });

    it("infers a recipe through a taker's stored circuit-set filter", () => {
        const flows = flowsFor(build({ taker: { ...only("iron-ore"), control_behavior: { circuit_set_filters: true } } }), { answers: ORE });
        expect(flows.chests.find((c) => c.entity_number === 4)?.items).toEqual([{ name: "iron-ore", quality: "normal" }]);
        expect(furnace(flows)?.recipe).toBe("iron-plate");
    });

    it("gives nothing where another inserter whitelists the belt's item out of a chest whose items are not known", () => {
        // inserter 7 takes from steel chest 32, which nothing fills, into the chest, and whitelists iron ore
        const other = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8, ...only("iron-ore") }), ent(32, "steel-chest", 2.5, 2.5)];
        const flows = flowsFor([...build(), ...other], { answers: ORE });
        expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
        expect(furnace(flows)?.recipe).toBeNull();
    });

    it("gives the belt's item where another inserter's blacklist holds back the other item it would bring", () => {
        // inserter 7 would bring copper ore from infinity chest 32 into the chest, but blacklists it
        const other = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8, ...only("copper-ore", "blacklist") }),
            ent(32, "infinity-chest", 2.5, 2.5, { infinity: { filters: [filter("copper-ore")], remove_unfiltered_items: false } })];
        const flows = flowsFor([...build(), ...other], { answers: ORE });
        expect(flows.chests.find((c) => c.entity_number === 4)?.items).toEqual([{ name: "iron-ore", quality: "normal" }]);
        expect(furnace(flows)).toMatchObject({ recipe: "iron-plate", via: { name: "iron-ore", quality: "normal" } });
    });

    describe("where electric mining drill 31 puts its ore straight into the chest", () => {
        const drill = [ent(31, "electric-mining-drill", 2.5, 2.5)];

        it("publishes no item for a chest that two belt items reach, and the selected pickup keeps its near lane", () => {
            const entities = [...build(), ...drill];
            const world = worldOf(entities, WORLD_DATA);
            const geometry = geometryOf(world, entities, GEOMETRY_DATA);
            const flows = flowsOf(world, geometry, entities, { answers: { "lane-item:1:1": { name: "iron-ore", quality: "normal" }, "lane-item:1:2": { name: "copper-ore", quality: "normal" } }, setpoint: { item: { name: "copper-ore", quality: "normal" } } }, DATA);
            expect(flows.drills.map((d) => [d.target, d.ore?.item])).toEqual([[{ kind: "chest", entity_number: 4 }, fixtureItem('copper-ore')]]);
            expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
            expect(cutLaneRoles(geometry, flows, entities, RAW as unknown as FactorioData, new Set([3]))).toEqual([{ line: 1, lane: 1, role: "takes", item: { name: "iron-ore", quality: "normal" } }]);
        });

        it("gives nothing where the drill's ore is another item than the belt's", () => {
            const flows = flowsFor([...build(), ...drill], { answers: ORE, setpoint: { item: { name: "copper-ore", quality: "normal" } } });
            expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
            expect(furnace(flows)?.recipe).toBeNull();
        });

        it("gives nothing while the drill's ore is still asked", () => {
            const flows = flowsFor([...build(), ...drill], { answers: ORE });
            expect(flows.questions.map((q) => q.key)).toContain("drill-ore:31");
            expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
            expect(furnace(flows)?.recipe).toBeNull();
        });

        it("gives the belt's item where the drill's ore is the same item", () => {
            const flows = flowsFor([...build(), ...drill], { answers: ORE, setpoint: { item: { name: "iron-ore", quality: "normal" } } });
            expect(flows.chests.find((c) => c.entity_number === 4)?.items).toEqual([{ name: "iron-ore", quality: "normal" }]);
            expect(furnace(flows)).toMatchObject({ recipe: "iron-plate", via: { name: "iron-ore", quality: "normal" } });
        });
    });

    describe("where an arm at a wired circuit-recipe machine drops on a lane that reaches the belt through a splitter", () => {
        // inserter 22 drops from assembling machine 23, whose recipe a wired circuit sets, onto lane 1 of belt 21, which
        // runs south through splitter 20 onto belt 1
        const upstream = [ent(20, "turbo-splitter", 1, -0.5, { direction: 8 }), ent(21, "turbo-transport-belt", 0.5, -1.5, { direction: 8 }),
            ent(22, "stack-inserter", -0.5, -1.5, { direction: 12 }), ent(23, "assembling-machine-3", -2.5, -1.5, { control_behavior: { set_recipe: true }, wired: true })];
        const entities = [...build(), ...upstream];

        it("gives nothing, and asks that lane of the belt, where only the other lane is answered", () => {
            const world = worldOf(entities, WORLD_DATA);
            expect(geometryOf(world, entities, GEOMETRY_DATA).drops.filter((d) => d.inserter === 22).map((d) => [d.piece, d.line.value])).toEqual([[21, 1]]);
            const flows = flowsFor(entities, { answers: { "lane-item:1:2": { name: "iron-ore", quality: "normal" } } });
            expect(flows.questions.map((q) => q.key)).toContain("lane-item:1:1");
            expect(flows.lanes.find((l) => l.line === 1 && l.lane === 1)?.source).not.toBe("other-lane");
            expect(flows.chests.find((c) => c.entity_number === 4)).toBeUndefined();
            expect(furnace(flows)?.recipe).toBeNull();
        });

        it("gives the belt's item where both lanes are answered", () => {
            expect(furnace(flowsFor(entities, { answers: ORE }))).toMatchObject({ recipe: "iron-plate", via: { name: "iron-ore", quality: "normal" } });
        });
    });

    describe("where a second item reaches it only once another furnace's recipe is found", () => {
        /**
         * Belt 8 runs north at x 2.5 from y 4.5 to the arm 7 pickup at y 2.5. Inserter 14 drops onto it from cargo wagon 15;
         * stone furnace 16 puts its plates into the wagon through inserter 10
         */
        const late = (wagon: Partial<BlueprintEntityRead>, more: BlueprintEntityRead[] = []) => [
            ...build(),
            ent(7, "stack-inserter", 2.5, 1.5, { direction: 8 }),
            ent(8, "turbo-transport-belt", 2.5, 4.5, { direction: 0 }),
            ent(20, "turbo-transport-belt", 2.5, 3.5, { direction: 0 }),
            ent(9, "turbo-transport-belt", 2.5, 2.5, { direction: 0 }),
            ent(14, "stack-inserter", 3.5, 4.5, { direction: 4 }),
            ent(15, "cargo-wagon", 5, 5.5, { orientation: 0, ...wagon }),
            ent(10, "stack-inserter", 6.5, 4.5, { direction: 4 }),
            ent(16, "stone-furnace", 8, 5),
            ...more,
        ];

        it("by the output rule: the furnace fed from the chest gets no recipe", () => {
            const flows = flowsFor(late({ inventory: { filters: [filter("copper-plate")] } }), { answers: ORE });
            expect(furnace(flows, 16)).toMatchObject({ recipe: "copper-plate", how: "output" });
            expect(furnace(flows)?.recipe).toBeNull();
        });

        it("by the output rule onto a belt that already brings the chest's item: the furnace fed from the chest gets no recipe", () => {
            // inserter 30 drops iron ore from infinity chest 31 onto belt 8's other lane, known from the first pass
            const ore = [ent(30, "stack-inserter", 1.5, 4.5, { direction: 12 }), ent(31, "infinity-chest", 0.5, 4.5, { infinity: { filters: [filter("iron-ore")], remove_unfiltered_items: false } })];
            const flows = flowsFor(late({ inventory: { filters: [filter("copper-plate")] } }, ore), { answers: ORE });
            expect(furnace(flows, 16)).toMatchObject({ recipe: "copper-plate", how: "output" });
            expect(flows.lanes.filter((l) => l.line === 8).flatMap((l) => l.items)).toEqual(expect.arrayContaining([{ name: "iron-ore", quality: "normal" }, { name: "copper-plate", quality: "normal" }]));
            expect(furnace(flows)?.recipe).toBeNull();
        });

        it("by an input: the furnace fed from the chest gets no recipe", () => {
            // belt 12 of copper ore runs south at x 10.5; inserter 11 takes from it into furnace 16
            const input = [ent(11, "stack-inserter", 9.5, 4.5, { direction: 4 }), ent(12, "turbo-transport-belt", 10.5, 4.5, { direction: 8 }),
                ent(13, "turbo-transport-belt", 10.5, 5.5, { direction: 8 })];
            const flows = flowsFor(late({}, input), { answers: { ...ORE, "lane-item:12:1": { name: "copper-ore", quality: "normal" }, "lane-item:12:2": { name: "copper-ore", quality: "normal" } } });
            expect(furnace(flows, 16)).toMatchObject({ recipe: "copper-plate", how: "input" });
            expect(furnace(flows)?.recipe).toBeNull();
        });
    });
});

describe("the lane a pickup into a chest takes in a cut", () => {
    /** Belt 1 runs south at x 0.5; arm 3 takes from it into chest 4, and taker 5 takes from the chest into gear machine 6 */
    const build = (chest: string, arm: Partial<BlueprintEntityRead> = {}, extra: Partial<BlueprintEntityRead> = {}, more: BlueprintEntityRead[] = []) => [
        ent(1, "turbo-transport-belt", 0.5, 0.5, { direction: 8 }),
        ent(2, "turbo-transport-belt", 0.5, 1.5, { direction: 8 }),
        ent(3, "stack-inserter", 1.5, 0.5, { direction: 12, ...arm }),
        ent(4, chest, 2.5, 0.5, extra),
        ent(5, "stack-inserter", 3.5, 0.5, { direction: 12 }),
        ent(6, "assembling-machine-3", 5.5, 0.5, { recipe: "iron-gear-wheel" }),
        ...more,
    ];
    const iron = { use_filters: true, filters: [filter("iron-plate")] };
    const keep = { infinity: { filters: [], remove_unfiltered_items: false } };
    /** Arm 7 takes copper plate off the belt into steel chest 8 on its west side, so that the belt's lanes are asked */
    const copper_arm = [ent(7, "stack-inserter", -0.5, 1.5, { direction: 4, use_filters: true, filters: [filter("copper-plate")] }), ent(8, "steel-chest", -1.5, 1.5)];
    const cutOf = (entities: BlueprintEntityRead[], answers: FlowsInputs['answers'], selected: number[] = [3]) => {
        const world = worldOf(entities, WORLD_DATA);
        const geometry = geometryOf(world, entities, GEOMETRY_DATA);
        const flows = flowsOf(world, geometry, entities, { answers }, DATA);
        return { flows, roles: cutLaneRoles(geometry, flows, entities, RAW as unknown as FactorioData, new Set(selected)) };
    };
    const rolesOf = (entities: BlueprintEntityRead[], answers: FlowsInputs['answers'], selected: number[] = [3]) => cutOf(entities, answers, selected).roles;
    const FAR_IRON = { "lane-item:1:1": fixtureItem("copper-plate"), "lane-item:1:2": fixtureItem("iron-plate") };

    it.each([["a plain chest", "steel-chest", {}], ["an infinity chest a belt fills", "infinity-chest", keep]] as const)("takes the lane of the item that %s holds", (_, chest, extra) => {
        expect(rolesOf(build(chest, iron, extra, copper_arm), FAR_IRON)).toEqual([{ line: 1, lane: 2, role: "takes", item: { name: "iron-plate", quality: "normal" } }]);
    });

    it("takes the near lane where the chest's item is on it", () => {
        expect(rolesOf(build("steel-chest", iron, {}, copper_arm), { "lane-item:1:1": { name: "iron-plate", quality: "normal" }, "lane-item:1:2": { name: "copper-plate", quality: "normal" } })).toEqual([{ line: 1, lane: 1, role: "takes", item: { name: "iron-plate", quality: "normal" } }]);
    });

    it("keeps the near lane for a selected arm whose blacklist holds the chest's item", () => {
        // arm 7 takes from belt 8, iron on its far lane (lane 1), into the chest, and blacklists iron; arm 3 gives the chest its iron
        const more = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8, use_filters: true, filters: [filter("iron-plate")], filter_mode: "blacklist" }),
            ent(8, "turbo-transport-belt", 2.5, 2.5, { direction: 12 }), ent(9, "turbo-transport-belt", 1.5, 2.5, { direction: 12 })];
        const answers = { "lane-item:1:1": fixtureItem("iron-plate"), "lane-item:1:2": fixtureItem("iron-plate"), "lane-item:8:1": fixtureItem("iron-plate") };
        const { flows, roles } = cutOf(build("steel-chest", {}, {}, more), answers, [7]);
        expect(flows.lanes.find((l) => l.line === 8 && l.lane === 1)?.items).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect(flows.chests.find((c) => c.entity_number === 4)?.items).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect(roles.filter((r) => r.line === 8 && r.role === "takes" && sameItem(r.item, fixtureItem('iron-plate')))).toEqual([]);
    });

    it("takes the chest's item on the far lane with an empty circuit-set filter", () => {
        const more = [ent(7, "stack-inserter", 2.5, 1.5, { direction: 8, control_behavior: { circuit_set_filters: true } }),
            ent(8, "turbo-transport-belt", 2.5, 2.5, { direction: 12 }), ent(9, "turbo-transport-belt", 1.5, 2.5, { direction: 12 })];
        const answers = { "lane-item:1:1": fixtureItem("iron-plate"), "lane-item:1:2": fixtureItem("iron-plate"), "lane-item:8:1": fixtureItem("iron-plate") };
        const { flows, roles } = cutOf(build("steel-chest", {}, {}, more), answers, [7]);
        expect(flows.lanes.find((l) => l.line === 8 && l.lane === 1)?.items).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect(flows.chests.find((c) => c.entity_number === 4)?.items).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect(roles.filter((r) => r.line === 8 && r.role === "takes" && sameItem(r.item, fixtureItem('iron-plate')))).toEqual([
            { line: 8, lane: 1, role: "takes", item: { name: "iron-plate", quality: "normal" } },
        ]);
    });
});

describe("outside-fed lane graph", () => {
    const belt = (n: number, x: number, y: number, direction = 8) =>
        ent(n, "turbo-transport-belt", x, y, { direction });
    const line = [belt(1, 0.5, 0.5), belt(2, 0.5, 1.5)];
    const taker = [ent(20, "stack-inserter", 1.5, 1.5, { direction: 12 }), ent(21, "steel-chest", 2.5, 1.5)];
    const outside = (entities: BlueprintEntityRead[]) => flowsFor(entities).questions
        .filter(q => Reflect.get(q, "reason") === "outside-feed").map(q => q.key);
    const both = ["lane-item:1:1", "lane-item:1:2"];

    it("follows an open mouth through a paired underground belt", () => {
        const tunnel = [
            ent(10, "turbo-underground-belt", 0.5, -3.5, { type: "input", direction: 8 }),
            ent(11, "turbo-underground-belt", 0.5, -0.5, { type: "output", direction: 8 }),
        ];
        expect(outside([...line, ...taker, ...tunnel])).toEqual(both);
        expect(outside([...line, ...taker, tunnel[1]])).toEqual([]);
        expect(outside([...line, ...taker, ...tunnel, ent(22, "steel-chest", 0.5, -4.5)])).toEqual([]);
    });

    it("excludes only the lane reached from an unread side load on another line", () => {
        const feed = [
            belt(10, -1.5, 1.5, 4), belt(11, -0.5, 1.5, 4),
            ent(12, "stack-inserter", -1.5, 0.5, { direction: 0 }), ent(13, "steel-chest", -1.5, -0.5),
        ];
        expect(outside([...line, ...taker, ...feed]).filter(key => key.startsWith("lane-item:1:"))).toEqual(["lane-item:1:1"]);
    });

    it("leaves closed loops, occupied mouths, logistic connections and car routes with their existing questions", () => {
        const loop = [belt(1, 0.5, 0.5), belt(2, 0.5, 1.5, 12), belt(3, -0.5, 1.5, 0), belt(4, -0.5, 0.5, 4)];
        for (const entities of [
            [...loop, ...taker],
            [...line, ...taker, ent(30, "steel-chest", 0.5, -0.5)],
            [...line, taker[0], ent(21, "requester-chest", 2.5, 1.5)],
            [...line, ...taker, ent(22, "requester-chest", -0.5, 0.5)],
            [...line, taker[0], ent(21, "car", 2.5, 1.5)],
        ]) {
            expect(outside(entities)).toEqual([]);
            expect(flowsFor(entities).questions.map(q => [q.key, q.candidates])).toEqual(both.map(key => [key, []]));
        }
    });

    it.each(["electric-mining-drill", "recycler"])("excludes a direct drop from %s with no known item", name => {
        const entities = [...line, ...taker, ent(30, name, -2.5, 0.5)];
        const world = worldOf(entities, WORLD_DATA);
        const geometry = geometryOf(world, entities, GEOMETRY_DATA);
        const vector_to_place_result = { x: 3.25, y: 0 };
        const data: FlowsData = {
            ...DATA,
            mining_drills: { ...DATA.mining_drills, "electric-mining-drill": { ...DATA.mining_drills["electric-mining-drill"], vector_to_place_result } },
            crafting_machines: { ...DATA.crafting_machines, recycler: { ...DATA.crafting_machines.recycler, vector_to_place_result } },
        };
        const flows = flowsOf(world, geometry, entities, { answers: {} }, data);
        expect(flows.questions.filter(q => Reflect.get(q, "reason") === "outside-feed").map(q => q.key)).toEqual(["lane-item:1:2"]);
    });

    it("takes splitter outputs into account when looking upstream", () => {
        const feed = [
            ent(10, "turbo-splitter", 1, -0.5, { direction: 8 }),
            belt(11, 1.5, -1.5),
        ];
        expect(outside([...line, ...taker, ...feed])).toEqual(both);
        const source = [ent(12, "stack-inserter", 0.5, -1.5, { direction: 12 }), ent(13, "steel-chest", -0.5, -1.5)];
        expect(outside([...line, ...taker, ...feed, ...source])).toEqual(["lane-item:1:2"]);
    });

    it("keeps a physical drop excluded when a circuit sets the machine recipe", () => {
        const feed = [
            ent(30, "stack-inserter", -0.5, 0.5, { direction: 12 }),
            ent(31, "assembling-machine-3", -2.5, 0.5, { control_behavior: { set_recipe: true }, wired: true }),
        ];
        expect(outside([...line, ...taker, ...feed])).toEqual(["lane-item:1:2"]);
    });
});
