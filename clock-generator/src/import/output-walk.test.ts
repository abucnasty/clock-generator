/**
 * The walk of a paste's output lines (output-walk.ts) through the import: each readable mock blueprint is encoded here and
 * imported with belt stacks of 4 and the target item `iron-plate` stated (the mocks have no machine, and the suggestion
 * reads chests too). The fixtures are the output lines' shapes (fixtures/output-lines/<shape>/).
 */
import fs from "fs";
import path from "path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import type { OutputLines, OutputLinesGraph } from "../config/output-lines";
import { OUTPUT_LINE_ADVISORY_COPY, outputLineFallbackFact } from "../config/output-line-advisories";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import { lanesCapacityOf } from "../config/lane-capacity-validator";
import { ConfigSchema, type Config } from "../config/schema";
import { SIDE_LOAD_POINT } from "../entities/belt/join/join-rules";
import { validateConfig } from "../crafting/plan/validate-config";

const FIXTURES = path.join(__dirname, "fixtures", "output-lines");
const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../..", "resources", "data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH_STACKS_OF_4: ImportInputs["research"] = {
    profile: "Belt stacks of 4", template: "no-research",
    bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 3, recipes: {} },
};
const RESEARCH_STACKS_OF_1: ImportInputs["research"] = { ...RESEARCH_STACKS_OF_4, profile: "No research", bonuses: { ...RESEARCH_STACKS_OF_4.bonuses, belt_stack_size_bonus: 0 } };
const IRON: ImportInputs = { research: RESEARCH_STACKS_OF_4, answers: {}, setpoint: { item: { name: "iron-plate", quality: "normal" } } };
const pack = (json: unknown): string => "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");

type Entity = Record<string, unknown> & { entity_number: number; name: string; position: { x: number; y: number } };
type Blueprint = { blueprint: { item: string; label: string; version: number; entities: Entity[] } };
const read = <T>(shape: string, file: string): T => JSON.parse(fs.readFileSync(path.join(FIXTURES, shape, file), "utf8")) as T;
const fixture = (shape: string) => read<Blueprint>(shape, "blueprint.json");
const sectionOf = (shape: string) => read<OutputLinesGraph>(shape, "output_lines.json");

function build(blueprint: Blueprint, inputs: ImportInputs = IRON): ImportBuild {
    const outcome = importBlueprint(pack(blueprint), inputs, DATA);
    if (outcome.kind !== "build") throw new Error(`no build: ${JSON.stringify(outcome)}`);
    return outcome;
}
/** The section of a build, read as the import gives it (no field before the walk) */
const section = (b: ImportBuild): OutputLines | null => (b as unknown as { output_lines?: OutputLines | null }).output_lines ?? null;
const fallbacksOf = (b: ImportBuild) => section(b)?.fallbacks ?? [];
const ENGINE = path.resolve(__dirname, "../..");
/** The import of a sample's scaffold */
function sampleBuild(sample: string, inputs: ImportInputs): ImportBuild {
    const outcome = importBlueprint(fs.readFileSync(path.join(ENGINE, "resources/config-samples", `${sample}.scaffold`), "utf8").trim(), inputs, DATA);
    if (outcome.kind !== "build") throw new Error(`no build: ${JSON.stringify(outcome)}`);
    return outcome;
}
/** The hand-written section of a sample */
const handSection = (sample: string) => JSON.parse(fs.readFileSync(path.join(ENGINE, "src/entities/belt/join/fixtures/converted-output-lines", `${sample}.json`), "utf8")) as OutputLinesGraph;
/**
 * Each drop's way to its ends, in 1/256 tile: the distance to each side load, splitter and end, and what stands there. The
 * lengths in line are summed, since a hand-written section has one line for many belts. A side load lands at a fixed
 * distance from its receiver's end, and a splitter splits the way in two.
 */
function waysOf({ lines, side_loads, splitters, drops, terminal_lanes }: OutputLinesGraph): unknown[][] {
    const lineOf = (id: string) => lines.find((l) => l.id === id)!;
    const wayFrom = (id: string, rest: number): unknown[] => {
        let at = lineOf(id), distance = rest;
        while (at.feeds !== undefined) {
            at = lineOf(at.feeds);
            distance += at.length;
        }
        if (at.end !== undefined) return [[distance, at.end, terminal_lanes.find((t) => t.line === at.id)!.physical]];
        const load = side_loads.find((s) => s.sender === at.id);
        if (load !== undefined) return [[distance, load.side, load.onto], ...wayFrom(load.receiver, SIDE_LOAD_POINT[load.onto][load.side]!)];
        const { inputs, outputs, input_priority, output_priority } = splitters.find((s) => [...s.inputs.left, ...s.inputs.right].includes(at.id))!;
        const side = inputs.left.includes(at.id) ? "left" : "right";
        const lane = inputs[side].indexOf(at.id);
        const [left, right] = [outputs.left[lane], outputs.right[lane]].map((out) => wayFrom(out, lineOf(out).length));
        return [[distance, "splitter", { side, input_priority, output_priority }], { left, right }];
    };
    return drops.map(({ line, spot }) => wayFrom(line, spot));
}
/** The titles of the advisories that the fallbacks of a build give */
const advisoryTitles = (b: ImportBuild) => [...new Set(fallbacksOf(b).map((f) => outputLineFallbackFact(f).kind))]
    .map((kind) => kind === null ? null : OUTPUT_LINE_ADVISORY_COPY[kind].title);

/** A copy of a blueprint with its entities changed */
function edited(blueprint: Blueprint, label: string, change: (entities: Entity[]) => Entity[]): Blueprint {
    const copy = structuredClone(blueprint);
    return { blueprint: { ...copy.blueprint, label, entities: change(copy.blueprint.entities) } };
}
/** New entities after the last entity number */
const added = (entities: Entity[], more: Omit<Entity, "entity_number">[]): Entity[] => {
    const last = Math.max(...entities.map((e) => e.entity_number));
    return [...entities, ...more.map((e, k) => ({ ...e, entity_number: last + 1 + k }) as Entity)];
};
const ironChest = (x: number, y: number, item = "iron-plate") => ({ name: "infinity-chest", position: { x, y }, infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: item, count: 50, mode: "exactly" }] } });
/** Fixture d moved down by `dy` tiles, its entity numbers after `after` */
function shiftedD(after: number, dy: number): Entity[] {
    return fixture("d").blueprint.entities.map((e) => ({ ...e, entity_number: e.entity_number + after, position: { x: e.position.x, y: e.position.y + dy } }));
}

/** The fixtures whose drops side-load, and fixture d (a lone exit): the walk gives their sections */
const SUPPORTED = ["a", "b", "c", "d", "e", "f", "g", "g2", "h", "i", "k"];

describe("the walk of the output lines (supported fixtures)", () => {
    it.each(SUPPORTED)("gives fixture %s's section by value", (shape) => {
        const b = build(fixture(shape));
        expect(section(b)).toEqual(sectionOf(shape));
        expect(b.output_lines_item).toEqual(itemRef("iron-plate"));
    });

    it("writes no section for fixture c2, whose drop onto an entrance side-loads nowhere (no trigger)", () => {
        expect(section(build(fixture("c2")))).toBeNull();
    });

    it("writes no section for a mock with straight drops only, and imports it as before (no trigger)", () => {
        const straight = edited(fixture("a"), "straight drops only", (es) => added(es.filter((e) => ![6, 7, 8, 9].includes(e.entity_number)), [
            { name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 8 }, ironChest(1.5, 2.5),
        ]));
        const b = build(straight);
        expect(section(b)).toBeNull();
        expect(b.notes.some((n) => n.code === "drop:side-loaded")).toBe(false);
    });

    it("puts a drop in line onto a straight belt from upstream at the recorded spot, 77 from the end of the tile's lane", () => {
        const b = build(edited(fixture("a"), "an in-line drop onto the main belt", (es) => added(es, [
            { name: "stack-inserter", position: { x: -0.5, y: 0.5 }, direction: 12 }, ironChest(-1.5, 0.5),
        ])));
        expect(fallbacksOf(b)).toEqual([]);
        expect((section(b) as OutputLinesGraph).drops).toEqual([
            { inserter: 1, copy: 1, entity: 8, line: "6/1", spot: 128 },
            { inserter: 2, copy: 1, entity: 10, line: "1/2", spot: 77 },
        ]);
    });

    it("triggers on a lone exit whose passing lane a target drop reaches (fixture d)", () => {
        expect(section(build(fixture("d")))).toMatchObject({ drops: [{ inserter: 1, line: "6/2", spot: 128 }] });
    });

    it("keeps an item drop's fallback without naming a fluid as the output lines' item", () => {
        const mixed = edited(fixture("a"), "item belt beside a molten iron foundry", (entities) => added(entities, [
            { name: "foundry", position: { x: 20.5, y: 0.5 }, recipe: "iron-ore-melting" },
        ]));
        const pasted = build(mixed, { ...IRON, setpoint: { item: { name: "molten-iron", quality: "normal" } } });
        expect(pasted.suggested_target).toMatchObject({ target: { item: { name: "molten-iron", quality: "normal" } }, product_kind: "fluid" });
        expect(pasted.layout.not_clocked).toEqual([]);
        expect(pasted.output_lines_item).toBeNull();
        expect(Object.keys(section(pasted) ?? {})).toEqual(["fallbacks"]);
        expect(fallbacksOf(pasted)).toEqual(expect.arrayContaining([
            expect.objectContaining({ rule: "drop-no-rule", reason: expect.stringContaining("the paste has no target item") }),
        ]));
    });
});

describe("two target drops onto one run with no side load", () => {
    /** Fixture a's main belt and loader, with iron dropped onto it from the south at each x, and from the north */
    const run = (label: string, south: number[], north: number[] = []) => edited(fixture("a"), label, (es) => added(es.filter((e) => ![6, 7, 8, 9].includes(e.entity_number)), [
        ...south.flatMap((x) => [{ name: "stack-inserter", position: { x, y: 1.5 }, direction: 8 }, ironChest(x, 2.5)]),
        ...north.flatMap((x) => [{ name: "stack-inserter", position: { x, y: -0.5 }, direction: 0 }, ironChest(x, -1.5)]),
    ]));

    it.each([["on one lane", run("one lane", [0.5, 1.5])], ["on both lanes", run("both lanes", [0.5], [1.5])]])("writes the lines of drops %s", (_, blueprint) => {
        const b = build(blueprint);
        const lines = section(b) as OutputLinesGraph;
        expect(lines).toMatchObject({ side_loads: [], fallbacks: [] });
        expect(lines.drops.map((d) => d.inserter)).toEqual(b.inserters.map((i) => i.id));
        expect(b.output_lines_item).toEqual(itemRef("iron-plate"));
    });

    it("writes no section where the run cannot be modelled", () => {
        const fast = edited(run("fast belts", [0.5, 1.5]), "fast belts", (es) => es.map((e) => e.name === "turbo-transport-belt" ? { ...e, name: "fast-transport-belt" } : e));
        const b = build(fast);
        expect(b.inserters).toHaveLength(2);
        expect(section(b)).toBeNull();
        expect(b.notes.filter((n) => n.code === "drop:output-line-fallback")).toEqual([]);
    });

    it("reads the output belt of the iron plate 80 sample as its hand-written section gives it", () => {
        const outcome = sampleBuild("smelting/iron-plate/iron-plate-80-car-chest", { ...IRON, answers: { "drill-ore:1": itemRef("iron-ore") } });
        const hand = handSection("iron-plate-80-car-chest");
        const imported = section(outcome) as OutputLinesGraph;
        const dropsOf = ({ drops }: OutputLinesGraph) => drops.map(({ inserter, copy }) => ({ inserter, copy }));
        const endsOf = ({ terminal_lanes }: OutputLinesGraph) => terminal_lanes.map(({ belt, lane, physical }) => ({ belt, lane, physical }));
        expect(dropsOf(imported)).toEqual(dropsOf(hand));
        expect(waysOf(imported)).toEqual(waysOf(hand));
        expect(endsOf(imported)).toEqual(endsOf(hand));
        const { side_loads, splitters, copies, fallbacks } = imported;
        expect({ side_loads, splitters, copies, fallbacks }).toEqual({ side_loads: hand.side_loads, splitters: hand.splitters, copies: hand.copies, fallbacks: hand.fallbacks });
    });
});

it("reads the output belts of the automation science 240 sample, which end past a splitter, as its hand-written section gives them", () => {
    const b = sampleBuild("science/automation/automation-240", { ...IRON, setpoint: { item: { name: "automation-science-pack", quality: "normal" } } });
    const imported = section(b) as OutputLinesGraph;
    expect(fallbacksOf(b)).toEqual([]);
    expect(b.questions).toEqual([]);
    expect(imported.drops).toHaveLength(9);
    // the two belts into the splitter are belt 2 with packs on both lanes and belt 3 with packs on one
    const pack_item = itemRef("automation-science-pack");
    expect(imported.terminal_lanes.map(({ belt, lane, physical }) => [belt, lane, physical])).toEqual([[2, 1, 1], [2, 2, 2]]);
    expect(b.belts.find((belt) => belt.id === 2)!.lanes.map((lane) => lane.ingredient)).toEqual([pack_item, pack_item]);
    // the import numbers the inserters by entity, the hand-written section by copy
    const sorted = (graph: OutputLinesGraph) => waysOf(graph).map((way) => JSON.stringify(way)).sort();
    expect(sorted(imported)).toEqual(sorted(handSection("automation-240")));
});

describe("one rule for an unused parallel lane", () => {
    it("keeps fixture k's unused lines 1/1 to 4/1, which end on config lane 1", () => {
        const lines = (section(build(fixture("k"))) as OutputLinesGraph).lines.map((l) => l.id);
        expect(lines).toEqual(expect.arrayContaining(["1/1", "2/1", "3/1", "4/1"]));
    });
    it("keeps fixture g's unused main-belt lines 1/1 to 4/1, which end on its empty config lane 1", () => {
        const lines = (section(build(fixture("g"))) as OutputLinesGraph).lines.map((l) => l.id);
        expect(lines.filter((id) => id.endsWith("/1") && ["1", "2", "3", "4"].includes(id.split("/")[0]))).toEqual(["1/1", "2/1", "3/1", "4/1"]);
    });
});

/**
 * A component fallback: every drop of the component is a fallback with the rule, and its words are the note's sentence in
 * plain words: no rule id, no entity number, no item id
 */
function expectFallback(b: ImportBuild, rule: string, inserters: number[], words: string) {
    const fallbacks = fallbacksOf(b);
    expect(fallbacks.map((f) => [f.inserter, f.rule])).toEqual(inserters.map((i) => [i, rule]));
    for (const f of fallbacks) expect(f.reason).toBe(words);
}

const LOADER_END = "Only loader ends that take every item into an infinity chest that removes them are modelled there; this line's loader end does not.";
const HOOD_SHUT = "It drops onto a belt whose lane 1 side-loads onto lane 2 of a turbo underground belt, which the underground's hood shuts: no item passes.";

describe("component fallbacks", () => {
    it("falls back for fixture j's splitter with no priority, all three drops, as { fallbacks }", () => {
        const b = build(fixture("j"));
        expect(Object.keys(section(b) ?? {})).toEqual(["fallbacks"]);
        expectFallback(b, "splitter-priority-none", [1, 2, 3], "Only splitters with a left or right input priority are modelled there; this line's splitter has no input priority.");
    });

    const prioritised = (label: string, more: (es: Entity[]) => Entity[] = (es) => es) => edited(fixture("j"), label, (es) => more(es.map((e) =>
        e.entity_number === 4 ? { ...e, input_priority: "left", output_priority: "left" } : e)));

    it("falls back for a filtered splitter", () => {
        const b = build(prioritised("a filtered splitter", (es) => es.map((e) => e.entity_number === 4 ? { ...e, filter: { name: "iron-plate" } } : e)));
        expectFallback(b, "splitter-filtered", [1, 2, 3], "Only splitters with no filter are modelled there; this line's splitter has a filter.");
    });

    it("falls back for a second splitter in one component", () => {
        const two: Blueprint = { blueprint: { item: "blueprint", label: "two splitters in a row", version: fixture("a").blueprint.version, entities: [
            { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
            { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
            { entity_number: 3, name: "turbo-splitter", position: { x: 2.5, y: 1 }, direction: 4, input_priority: "left", output_priority: "left" },
            { entity_number: 4, name: "turbo-transport-belt", position: { x: 3.5, y: 0.5 }, direction: 4 },
            { entity_number: 5, name: "turbo-transport-belt", position: { x: 3.5, y: 1.5 }, direction: 4 },
            { entity_number: 6, name: "turbo-splitter", position: { x: 4.5, y: 1 }, direction: 4, input_priority: "left", output_priority: "left" },
            { entity_number: 7, name: "turbo-loader", position: { x: 6, y: 0.5 }, direction: 4, type: "input" },
            { entity_number: 8, name: "infinity-chest", position: { x: 7.5, y: 0.5 }, infinity_settings: { remove_unfiltered_items: true } },
            { entity_number: 9, name: "turbo-loader", position: { x: 6, y: 1.5 }, direction: 4, type: "input" },
            { entity_number: 10, name: "infinity-chest", position: { x: 7.5, y: 1.5 }, infinity_settings: { remove_unfiltered_items: true } },
            { entity_number: 11, name: "turbo-transport-belt", position: { x: 1.5, y: -0.5 }, direction: 8 },
            { entity_number: 12, name: "stack-inserter", position: { x: 0.5, y: -0.5 }, direction: 12 },
            { entity_number: 13, ...ironChest(-0.5, -0.5) },
        ] as Entity[] } };
        expectFallback(build(two), "splitter-several", [1], "Only one splitter on a line is modelled there; this line has 2 splitters.");
    });

    it("falls back for a drop onto a splitter, with the cause of a splitter or loader drop", () => {
        const b = build(prioritised("a drop onto the splitter", (es) => added(es, [
            { name: "stack-inserter", position: { x: 3.5, y: 2.5 }, direction: 8 }, ironChest(3.5, 3.5),
        ])));
        expectFallback(b, "drop-no-rule", [1, 2, 3, 4], "An inserter of this line drops onto a splitter; that is not modelled.");
        expect(fallbacksOf(b).map((f) => f.cause)).toEqual(Array(4).fill("splitter-or-loader-drop"));
        expect(advisoryTitles(b)).toEqual(["These drops land on a splitter or a loader"]);
    });

    it("falls back for a drop onto a loader: the import reads no lane there, so the drop is another feed of the line", () => {
        const b = build(edited(fixture("a"), "a drop onto the loader", (es) => added(es, [
            { name: "stack-inserter", position: { x: 3.5, y: 1.5 }, direction: 8 }, ironChest(3.5, 2.5),
        ])));
        expectFallback(b, "other-feed", [1], "An inserter that the site leaves out drops onto this line; that is not modelled.");
        expect(advisoryTitles(b)).toEqual(["Another source feeds these output belts"]);
    });

    it("falls back for a loader end that does not void, and for a filtered loader", () => {
        const keeps = build(edited(fixture("a"), "a loader into a chest that keeps its items", (es) => es.map((e) =>
            e.entity_number === 5 ? { ...e, infinity_settings: { remove_unfiltered_items: false } } : e)));
        expectFallback(keeps, "loader-end-not-modelled", [1], LOADER_END);
        const filtered = build(edited(fixture("a"), "a filtered loader", (es) => es.map((e) =>
            e.entity_number === 4 ? { ...e, filters: [{ index: 1, name: "iron-plate" }] } : e)));
        expectFallback(filtered, "loader-end-not-modelled", [1], LOADER_END);
    });

    it("falls back for a belt that is not turbo, and for stacks other than 4", () => {
        const fast = build(edited(fixture("a"), "fast belts", (es) => es.map((e) => e.name === "turbo-transport-belt" ? { ...e, name: "fast-transport-belt" } : e)));
        expectFallback(fast, "belt-not-modelled", [1], "Only turbo belts are modelled there; this line uses fast transport belts.");
        const ones = build(fixture("a"), { ...IRON, research: RESEARCH_STACKS_OF_1 });
        expectFallback(ones, "belt-not-modelled", [1], "Only belts with stacks of 4 items are modelled there; this line has stacks of 1.");
        // the chests far off keep the belts' starts inside the blueprint
        const single = build(edited(fixture("a"), "bulk inserters", (es) => added(es.map((e) => e.name === "stack-inserter" ? { ...e, name: "bulk-inserter" } : e), [ironChest(-20.5, -20.5), ironChest(20.5, 20.5)])));
        expectFallback(single, "belt-not-modelled", [1], "Only belts with stacks of 4 items are modelled there; this line has stacks of 1.");
    });

    it("falls back for an inserter that takes from the line", () => {
        const b = build(edited(fixture("a"), "a pickup from the main belt", (es) => added(es, [
            { name: "stack-inserter", position: { x: 2.5, y: 1.5 }, direction: 0 }, { name: "wooden-chest", position: { x: 2.5, y: 2.5 } },
        ])));
        expectFallback(b, "pickup-from-line", [1], "Only lines that no inserter takes from are modelled there; an inserter takes from this line.");
    });

    it("falls back for another feed: a drop of another item, and a loader that feeds the line", () => {
        const copper = build(edited(fixture("a"), "copper onto the main belt", (es) => added(es, [
            { name: "stack-inserter", position: { x: 2.5, y: 1.5 }, direction: 8 }, ironChest(2.5, 2.5, "copper-plate"),
        ])), { ...IRON, answers: { "lane-item:1:1": { name: "copper-plate", quality: "normal" } } });
        expect(fallbacksOf(copper).map((f) => f.rule)).toEqual(["other-feed", "other-feed"]);
        for (const f of fallbacksOf(copper)) expect(f.reason).toBe("Only drops of iron plate are modelled there; an inserter drops copper plate onto this line.");
        const loader = build(edited(fixture("a"), "a loader onto the main belt", (es) => added(es, [
            { name: "turbo-loader", position: { x: -1, y: 0.5 }, direction: 4, type: "output" }, ironChest(-2.5, 0.5),
        ])));
        expectFallback(loader, "other-feed", [1], "A loader puts items onto this line; that is not modelled.");
    });

    it("falls back for a loop with no end (cycle-no-end)", () => {
        const ring: Blueprint = { blueprint: { item: "blueprint", label: "a ring of belts with a buffer onto it", version: fixture("a").blueprint.version, entities: [
            { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
            { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
            { entity_number: 3, name: "turbo-transport-belt", position: { x: 2.5, y: 0.5 }, direction: 8 },
            { entity_number: 4, name: "turbo-transport-belt", position: { x: 2.5, y: 1.5 }, direction: 12 },
            { entity_number: 5, name: "turbo-transport-belt", position: { x: 1.5, y: 1.5 }, direction: 12 },
            { entity_number: 6, name: "turbo-transport-belt", position: { x: 0.5, y: 1.5 }, direction: 0 },
            { entity_number: 7, name: "turbo-transport-belt", position: { x: 1.5, y: -0.5 }, direction: 8 },
            { entity_number: 8, name: "stack-inserter", position: { x: 0.5, y: -0.5 }, direction: 12 },
            { entity_number: 9, ...ironChest(-0.5, -0.5) },
        ] as Entity[] } };
        expectFallback(build(ring), "cycle-no-end", [1], "Only lines that reach an end are modelled there; this line goes round in a loop.");
    });

    const without = (...left_out: number[]) => (es: Entity[]) => es.filter((e) => !left_out.includes(e.entity_number));
    /** The belt row, its lane and the lane's item that each line with an end stands for */
    const endRows = (b: ImportBuild) => Object.fromEntries((section(b) as OutputLinesGraph).terminal_lanes.map(({ line, belt, lane }) =>
        [line, [belt, lane, b.belts.find((row) => row.id === belt)!.lanes[lane - 1].ingredient?.name ?? null]]));
    const NO_BELT = "This line ends on no belt of the config, so it is not modelled.";

    it("ends a splitter output that no inserter touches on the belt row before the splitter, and an output with a row on its own", () => {
        const b = build(prioritised("a splitter output that no inserter touches", without(14, 15)));
        expect(fallbacksOf(b)).toEqual([]);
        expect(endRows(b)).toEqual({ "7/1": [1, 1, "iron-plate"], "7/2": [1, 2, null], "9/1": [2, 1, "iron-plate"], "9/2": [2, 2, null] });
    });

    it("takes, of the two belt rows into the splitter, one with an item on the end's lane, and then the one with items on more lanes", () => {
        /** A second belt into the splitter, with iron on lane 2 from a side belt, and `more` */
        const twoBelts = (label: string, more: Omit<Entity, "entity_number">[]) => build(prioritised(label, (es) => added(without(14, 15, 16, 17)(es), [
            ...[0.5, 1.5, 2.5].map((x) => ({ name: "turbo-transport-belt", position: { x, y: 1.5 }, direction: 4 })),
            { name: "turbo-transport-belt", position: { x: 1.5, y: 2.5 }, direction: 0 }, { name: "stack-inserter", position: { x: 0.5, y: 2.5 }, direction: 12 }, ironChest(-0.5, 2.5),
            ...more,
        ])));
        const rowsOf = (b: ImportBuild) => b.belts.map((row) => row.lanes.map((lane) => lane.ingredient?.name ?? null));
        const crossed = twoBelts("each belt with iron on its own lane", []);
        expect(rowsOf(crossed)).toEqual([["iron-plate", null], [null, "iron-plate"]]);
        expect(fallbacksOf(crossed)).toEqual([]);
        expect(endRows(crossed)).toEqual({ "7/1": [1, 1, "iron-plate"], "7/2": [2, 2, "iron-plate"], "9/1": [1, 1, "iron-plate"], "9/2": [2, 2, "iron-plate"] });
        const full = twoBelts("the second belt with iron on both lanes", [{ name: "stack-inserter", position: { x: 2.5, y: 2.5 }, direction: 8 }, ironChest(2.5, 3.5)]);
        expect(rowsOf(full)).toEqual([["iron-plate", null], ["iron-plate", "iron-plate"]]);
        expect(fallbacksOf(full)).toEqual([]);
        expect(endRows(full)).toEqual({ "7/1": [2, 1, "iron-plate"], "7/2": [2, 2, "iron-plate"], "9/1": [2, 1, "iron-plate"], "9/2": [2, 2, "iron-plate"] });
    });

    it("ends an empty lane past the splitter on the row's empty lane, but refuses it where a drop reaches the end", () => {
        const one_lane = build(prioritised("items on one lane into the splitter", without(14, 15, 16, 17)));
        expect(fallbacksOf(one_lane)).toEqual([]);
        expect(endRows(one_lane)).toEqual({ "7/1": [1, 1, "iron-plate"], "7/2": [1, 2, null], "9/1": [1, 1, "iron-plate"], "9/2": [1, 2, null] });
        // the right output turns onto lane 2 of the left one and brings it the items of lane 1, so the empty lane does not stand for its end
        const reached = build(prioritised("one output side-loads onto the other", (es) => added(without(9, 10, 14, 15, 16, 17)(es)
            .map((e) => [7, 8].includes(e.entity_number) ? { ...e, position: { ...e.position, x: e.position.x + 1 } } : e), [
            { name: "turbo-transport-belt", position: { x: 5.5, y: 0.5 }, direction: 4 }, { name: "turbo-transport-belt", position: { x: 5.5, y: 1.5 }, direction: 0 },
        ])));
        expectFallback(reached, "graph-refused", [1], NO_BELT);
    });

    it.each([
        ["that no inserter touches", [14, 15]],
        // the entrance has a row, so only the other output's end would make the import ask
        ["beside an output that no inserter touches", [16, 17]],
    ])("falls back with no question for a splitter output into an entrance with no exit %s", (_, left_out) => {
        const b = build(prioritised("an entrance with no exit past the splitter", (es) => without(8, ...left_out)(es).map((e) => e.entity_number === 7
            ? { entity_number: 7, name: "turbo-underground-belt", position: { x: 5.5, y: 0.5 }, direction: 4, type: "input" } : e)));
        expectFallback(b, "graph-refused", [1, 2], NO_BELT);
        expect(b.questions).toEqual([]);
    });

    it("writes a mixed paste: one graph component and one fallback component (marked drops in the section)", () => {
        const b = build(edited(fixture("f"), "one line voids, the other does not", (es) => es.map((e) =>
            e.entity_number === 13 ? { ...e, infinity_settings: { remove_unfiltered_items: false } } : e)));
        const s = section(b) as OutputLinesGraph;
        expect(s.drops.map((d) => d.inserter)).toEqual([1]);
        expect(s.fallbacks.map((f) => [f.inserter, f.rule])).toEqual([[2, "loader-end-not-modelled"]]);
        // every marked target drop is a drop or a fallback
        const marked = b.inserters.filter((i) => (i.sink as { drop_capture?: unknown }).drop_capture !== undefined).map((i) => i.id);
        expect([...s.drops.map((d) => d.inserter), ...s.fallbacks.map((f) => f.inserter)].sort()).toEqual(marked.sort());
    });
});

describe("marked drops that no component holds", () => {
    const copper_a = edited(fixture("a"), "a's buffer drops copper", (es) => es.map((e) => e.entity_number === 9 ? { ...e, ...ironChest(0.5, 3.5, "copper-plate") } : e));
    /** A buffer onto a paired exit from the south, its drop on the lane the hood shuts */
    const shut = (): Entity[] => [
        { entity_number: 1, name: "turbo-underground-belt", position: { x: 1.5, y: 0.5 }, direction: 4, type: "input" },
        { entity_number: 2, name: "turbo-underground-belt", position: { x: 4.5, y: 0.5 }, direction: 4, type: "output" },
        { entity_number: 3, name: "turbo-transport-belt", position: { x: 5.5, y: 0.5 }, direction: 4 },
        { entity_number: 4, name: "turbo-loader", position: { x: 7, y: 0.5 }, direction: 4, type: "input" },
        { entity_number: 5, name: "infinity-chest", position: { x: 8.5, y: 0.5 }, infinity_settings: { remove_unfiltered_items: true } },
        { entity_number: 6, name: "turbo-transport-belt", position: { x: 4.5, y: 1.5 }, direction: 0 },
        { entity_number: 7, name: "stack-inserter", position: { x: 5.5, y: 1.5 }, direction: 4 },
        { entity_number: 8, ...ironChest(6.5, 1.5) },
    ] as Entity[];
    const version = fixture("a").blueprint.version;

    it("writes { fallbacks } for a paste whose only marked drop is of another item, its words naming the item", () => {
        const b = build(copper_a);
        expect(Object.keys(section(b) ?? {})).toEqual(["fallbacks"]);
        expectFallback(b, "drop-no-rule", [1], "It drops copper plate onto a belt that side-loads, and the site read only the output lines of iron plate.");
    });

    it("writes { fallbacks } for a paste whose only marked drop is on a lane an underground's hood shuts, its words naming the lane", () => {
        const b = build({ blueprint: { item: "blueprint", label: "a drop onto the shut lane of an exit", version, entities: shut() } });
        expect(b.inserters[0].sink).toMatchObject({ drop_capture: { status: "side-loaded" } });
        expect(Object.keys(section(b) ?? {})).toEqual(["fallbacks"]);
        expectFallback(b, "drop-no-rule", [1], HOOD_SHUT);
        expect(fallbacksOf(b)[0].cause).toBe("shut-lane");
    });

    it("writes each beside a triggered component", () => {
        const copper_beside = build(edited(copper_a, "copper beside fixture d", (es) => [...es, ...shiftedD(es.length, 10)]));
        const s1 = section(copper_beside) as OutputLinesGraph;
        expect(s1.drops.map((d) => d.line)).toEqual(["15/2"]);
        expect(s1.fallbacks.map((f) => [f.inserter, f.rule])).toEqual([[1, "drop-no-rule"]]);
        const shut_beside = build({ blueprint: { item: "blueprint", label: "a shut drop beside fixture d", version, entities: [...shut(), ...shiftedD(8, 10)] } });
        const s2 = section(shut_beside) as OutputLinesGraph;
        expect(s2.drops.map((d) => d.line)).toEqual(["14/2"]);
        expect(s2.fallbacks.map((f) => [f.inserter, f.rule])).toEqual([[1, "drop-no-rule"]]);
        expect(s2.fallbacks[0].reason).toBe(HOOD_SHUT);
    });
});

describe("the notes", () => {
    it("shows a fallback drop's reason in place of the side-loaded note, and keeps its drop_capture mark", () => {
        const b = build(edited(fixture("a"), "a loader into a chest that keeps its items", (es) => es.map((e) =>
            e.entity_number === 5 ? { ...e, infinity_settings: { remove_unfiltered_items: false } } : e)));
        const notes = b.notes.filter((n) => n.entity_number === 8);
        expect(notes.map((n) => n.code)).toEqual(["drop:output-line-fallback"]);
        expect((notes[0] as { reason?: string }).reason).toBe(fallbacksOf(b)[0].reason);
        expect(b.inserters[0].sink).toMatchObject({ drop_capture: { status: "side-loaded", tiles: 2 } });
    });

    it("gives the fallback note its sentence in plain words: no rule id, no entity number, the item's game name", () => {
        const noteOf = (b: ImportBuild) => b.notes.filter((n) => n.code === "drop:output-line-fallback").map((n) => (n as { reason?: string }).reason);
        const fast = build(edited(fixture("a"), "fast belts", (es) => es.map((e) => e.name === "turbo-transport-belt" ? { ...e, name: "fast-transport-belt" } : e)));
        expect(noteOf(fast)).toEqual(["Only turbo belts are modelled there; this line uses fast transport belts."]);
        const copper = build(edited(fixture("a"), "a's buffer drops copper", (es) => es.map((e) => e.entity_number === 9 ? { ...e, ...ironChest(0.5, 3.5, "copper-plate") } : e)));
        expect(noteOf(copper)).toEqual(["It drops copper plate onto a belt that side-loads, and the site read only the output lines of iron plate."]);
    });

    it("imports fixture i with no side-loaded note, and its drain chest is no longer untouched", () => {
        const b = build(fixture("i"));
        expect(b.notes.filter((n) => n.code === "drop:side-loaded")).toEqual([]);
        expect(b.notes.filter((n) => n.code === "chest:untouched")).toEqual([]);
        expect(b.chests.map((c) => c.id)).toHaveLength(8);
    });
});

describe("the ends", () => {
    it("drains a whole paste's line that leaves the blueprint (g) with no question, voids into a loader (a), asks with drain default for an unpaired entrance (g2)", () => {
        const g = build(fixture("g"));
        expect((section(g) as OutputLinesGraph).lines.find((l) => l.id === "drain/4/2")).toEqual({ id: "drain/4/2", length: 128, end: "loader" });
        expect(g.questions).toEqual([]);
        expect((section(build(fixture("a"))) as OutputLinesGraph).lines.find((l) => l.id === "4/2")).toMatchObject({ end: "loader" });

        const g2_default = build(fixture("g2"));
        expect((section(g2_default) as OutputLinesGraph).lines.find((l) => l.id === "4/2")).toMatchObject({ feeds: "drain/4/2" });
        expect((section(g2_default) as OutputLinesGraph).lines.find((l) => l.id === "drain/4/2")).toEqual({ id: "drain/4/2", length: 128, end: "loader" });
        expect(g2_default.belts.length).toBeGreaterThan(0);
        expect(g2_default.inserters.length).toBeGreaterThan(0);
        expect(g2_default.questions).toEqual([{
            key: "output-end:4",
            kind: "output-end",
            subject: { label: "Belt 1", entity_number: 4 },
            candidates: ["drain", "shut"],
            default_answer: "drain",
        }]);

        const g2_shut = build(fixture("g2"), { ...IRON, answers: { "output-end:4": "shut" } });
        expect((section(g2_shut) as OutputLinesGraph).lines.find((l) => l.id === "4/2")).toMatchObject({ end: "shut" });
        expect(g2_shut.questions).toEqual([]);

        const g2_drain = build(fixture("g2"), { ...IRON, answers: { "output-end:4": "drain" } });
        expect((section(g2_drain) as OutputLinesGraph).lines.find((l) => l.id === "drain/4/2")).toEqual({ id: "drain/4/2", length: 128, end: "loader" });
        expect(g2_drain.questions).toEqual([]);
    });

    it("stops a line at an entity in front that takes nothing from it (a dead end) with no question", () => {
        const b = build(edited(fixture("g"), "g with a chest in front of its last belt", (es) => added(es, [{ name: "wooden-chest", position: { x: 4.5, y: 0.5 } }])));
        expect((section(b) as OutputLinesGraph).lines.find((l) => l.id === "4/2")).toMatchObject({ end: "shut" });
        expect(b.questions).toEqual([]);
    });

    it("validates a minimal mock ending in an unpaired output underground entrance by default, fails with 0/s when answered shut or physically obstructed, and leaves input lane_end defaults untouched", () => {
        const UNCOMMON_COAL = itemRef("coal", "uncommon");
        const UNCOMMON_IRON = itemRef("iron-plate", "uncommon");
        const UNCOMMON_GRENADE = itemRef("grenade", "uncommon");
        // Assembler making uncommon grenades:
        // - takes from an unfed turbo input belt (entities 1..2, ending in an unpaired underground entrance at 2)
        // - also has an infinity chest (entity 11) supplying uncommon iron plate so setting both belt lanes to uncommon coal is viable
        // - drops onto a side-loaded output belt (entity 6 -> 7 -> 8 -> 9) ending in an unpaired underground entrance (entity 9)
        const mockEntities = (end_piece: Entity, obstruction?: Entity): Entity[] => [
            { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 8 },
            { entity_number: 2, name: "turbo-underground-belt", position: { x: 0.5, y: 1.5 }, direction: 8, type: "input" },
            { entity_number: 3, name: "stack-inserter", quality: "legendary", position: { x: 1.5, y: 0.5 }, direction: 12 },
            { entity_number: 4, name: "assembling-machine-3", position: { x: 3.5, y: 0.5 }, recipe: "grenade", recipe_quality: "uncommon" },
            { entity_number: 5, name: "stack-inserter", quality: "legendary", position: { x: 5.5, y: 0.5 }, direction: 12 },
            { entity_number: 6, name: "turbo-transport-belt", position: { x: 6.5, y: 0.5 }, direction: 8 },
            { entity_number: 7, name: "turbo-transport-belt", position: { x: 5.5, y: 1.5 }, direction: 4 },
            { entity_number: 8, name: "turbo-transport-belt", position: { x: 6.5, y: 1.5 }, direction: 4 },
            end_piece,
            { entity_number: 10, name: "stack-inserter", quality: "legendary", position: { x: 3.5, y: 2.5 }, direction: 8 },
            {
                entity_number: 11,
                name: "infinity-chest",
                position: { x: 3.5, y: 3.5 },
                infinity_settings: {
                    remove_unfiltered_items: false,
                    filters: [{ index: 1, name: "iron-plate", quality: "uncommon", count: 50, mode: "exactly" }],
                },
            },
            ...(obstruction ? [obstruction] : []),
        ];
        const bpOf = (end_piece: Entity, obstruction?: Entity): Blueprint => ({
            blueprint: { item: "blueprint", label: "minimal output underground end mock", version: fixture("g2").blueprint.version, entities: mockEntities(end_piece, obstruction) },
        });
        const underground_end: Entity = { entity_number: 9, name: "turbo-underground-belt", position: { x: 7.5, y: 1.5 }, direction: 4, type: "input" };
        const plain_end: Entity = { entity_number: 9, name: "turbo-transport-belt", position: { x: 7.5, y: 1.5 }, direction: 4 };
        const blocker: Entity = { entity_number: 12, name: "wooden-chest", position: { x: 8.5, y: 1.5 } };
        const toConfig = (b: ImportBuild): Config => ConfigSchema.parse(pasteConfigOf(b, { item: UNCOMMON_GRENADE, items_per_second: 0.1, copies: 1 }));

        // 1. Default (no answer to output-end:9) with split input lanes -> drains, passes validateConfig, input entrance stays dead_end with no question
        const split = build(bpOf(underground_end), { research: RESEARCH_STACKS_OF_4, answers: { "lane-item:1:1": UNCOMMON_COAL } });
        expect(split.questions).toEqual([expect.objectContaining({ key: "output-end:9", kind: "output-end", default_answer: "drain" })]);
        // Input belt's unpaired underground entrance (entity 2) keeps dead_end default and asks no output-end question
        expect(split.questions.some((q) => q.subject.entity_number === 2)).toBe(false);
        expect(split.belts[0].lanes.map((l) => l.lane_end?.kind)).toEqual(["dead_end", "dead_end"]);
        expect((section(split) as OutputLinesGraph).lines.find((l) => l.id === "drain/9/2")).toEqual({ id: "drain/9/2", length: 128, end: "loader" });
        expect(() => validateConfig(toConfig(split))).not.toThrow();

        // 2. Both input lanes set to uncommon coal -> still drains and passes validateConfig
        const both_coal = build(bpOf(underground_end), { research: RESEARCH_STACKS_OF_4, answers: { "lane-item:1:1": UNCOMMON_COAL, "lane-item:1:2": UNCOMMON_COAL } });
        expect(both_coal.belts[0].lanes.map((l) => l.ingredient)).toEqual([UNCOMMON_COAL, UNCOMMON_COAL]);
        expect(() => validateConfig(toConfig(both_coal))).not.toThrow();

        // 3. Answering "shut" on output-end:9 -> end: "shut", capacity 0, validateConfig fails with "The output can carry 0 a second"
        const shut = build(bpOf(underground_end), { research: RESEARCH_STACKS_OF_4, answers: { "lane-item:1:1": UNCOMMON_COAL, "lane-item:1:2": UNCOMMON_IRON, "output-end:9": "shut" } });
        expect(shut.questions).toEqual([]);
        expect((section(shut) as OutputLinesGraph).lines.find((l) => l.id === "9/2")).toMatchObject({ end: "shut" });
        expect(() => validateConfig(toConfig(shut))).toThrow(/The output can carry 0 a second/);

        // 4. Real in-blueprint obstruction ahead of plain end -> end: "shut", capacity 0, no output-end question
        const obstructed = build(bpOf(plain_end, blocker), { research: RESEARCH_STACKS_OF_4, answers: { "lane-item:1:1": UNCOMMON_COAL, "lane-item:1:2": UNCOMMON_IRON } });
        expect(obstructed.questions).toEqual([]);
        expect((section(obstructed) as OutputLinesGraph).lines.find((l) => l.id === "9/2")).toMatchObject({ end: "shut" });
        expect(() => validateConfig(toConfig(obstructed))).toThrow(/The output can carry 0 a second/);
    });
});

/** One unit: an assembler of gears whose output inserter drops onto a buffer of a tile and a curve (as fixture a) that side-loads onto its own output line, at `dy` */
const unit = (dy: number, first: number): Entity[] => [
    ...Array.from({ length: 5 }, (_, k) => ({ entity_number: first + k, name: "turbo-transport-belt", position: { x: k + 0.5, y: dy + 0.5 }, direction: 4 }) as Entity),
    { entity_number: first + 5, name: "turbo-loader", position: { x: 6, y: dy + 0.5 }, direction: 4, type: "input" },
    { entity_number: first + 6, name: "infinity-chest", position: { x: 7.5, y: dy + 0.5 }, infinity_settings: { remove_unfiltered_items: true } },
    { entity_number: first + 7, name: "turbo-transport-belt", position: { x: 2.5, y: dy + 1.5 }, direction: 0 },
    { entity_number: first + 8, name: "stack-inserter", position: { x: 1.5, y: dy + 2.5 }, direction: 8 },
    { entity_number: first + 9, name: "assembling-machine-3", position: { x: 1.5, y: dy + 4.5 }, recipe: "iron-gear-wheel" },
    { entity_number: first + 10, name: "fast-inserter", position: { x: 1.5, y: dy + 6.5 }, direction: 8 },
    { entity_number: first + 11, ...ironChest(1.5, dy + 7.5) },
    { entity_number: first + 12, name: "turbo-transport-belt", position: { x: 1.5, y: dy + 1.5 }, direction: 4 },
] as Entity[];
/** Two units of gears, each onto its own output line */
const paste: Blueprint = { blueprint: { item: "blueprint", label: "two units of gears, each onto its own output line", version: fixture("a").blueprint.version,
    entities: [...unit(0, 1), ...unit(10, 14)] } };

describe("the cut and the whole paste each walk their own lines", () => {
    const gears: ImportInputs = { research: RESEARCH_STACKS_OF_4, answers: {} };

    it("walks the whole paste for the suggested item, and a cut of one unit on its own entities", () => {
        const whole = build(paste, gears);
        expect(whole.units.length).toBe(2);
        expect(whole.output_lines_item).toEqual(itemRef("iron-gear-wheel"));
        expect(section(whole)).toMatchObject({ drops: [{ entity: 9, line: "13/1", spot: 128 }, { entity: 22, line: "26/1", spot: 128 }], fallbacks: [] });

        const cut = build(paste, { ...gears, selection: [10] });
        expect(cut.selection?.units).toEqual([10]);
        const cut_section = section(cut) as OutputLinesGraph;
        expect(cut_section.drops.map((d) => d.entity)).toEqual([9]);
        expect(cut_section.lines.filter((l) => l.end !== undefined).map((l) => l.id)).toEqual(["6/1", "6/2"].filter((id) => cut_section.lines.some((l) => l.id === id)));
        expect(cut_section.lines.some((l) => l.entity !== undefined && l.entity > 13)).toBe(false);
        // the whole view keeps its own section and item
        expect((cut.whole as unknown as { output_lines: OutputLinesGraph }).output_lines.drops.map((d) => d.entity)).toEqual([9, 22]);
        expect(cut.whole?.output_lines_item).toEqual(itemRef("iron-gear-wheel"));
    });

    /** Unit 1's output line ends against unit 2's output chest; a cut of unit 1 leaves that chest out, so nothing stands in front of the line's end */
    const facing: Blueprint = { blueprint: { item: "blueprint", label: "a unit whose output line ends against the next unit's output chest", version: fixture("a").blueprint.version,
        entities: [
            ...unit(0, 1).filter((e) => e.entity_number !== 6 && e.entity_number !== 7),
            { entity_number: 14, ...ironChest(11.5, 0.5) },
            { entity_number: 15, name: "fast-inserter", position: { x: 10.5, y: 0.5 }, direction: 4 },
            { entity_number: 16, name: "assembling-machine-3", position: { x: 8.5, y: 0.5 }, recipe: "iron-gear-wheel" },
            { entity_number: 17, name: "fast-inserter", position: { x: 6.5, y: 0.5 }, direction: 4 },
            { entity_number: 18, name: "wooden-chest", position: { x: 5.5, y: 0.5 } },
        ] as Entity[] } };

    it("ends a cut's line as the whole paste does where the cut leaves out the entity in front of it: a dead end, not a drain", () => {
        const whole = build(facing, gears);
        const endsOf = (s: OutputLines | null) => s === null || !("lines" in s) ? [] : s.lines.filter((l) => l.end !== undefined || l.id.startsWith("drain/")).map((l) => [l.id, l.end]);
        const whole_ends = endsOf(section(whole));
        expect(whole_ends.length).toBeGreaterThan(0);
        expect(whole_ends.every(([, end]) => end === "shut")).toBe(true);
        const cut = build(facing, { ...gears, selection: [10] });
        expect(cut.selection?.units).toEqual([10]);
        expect(cut.entities.some((e) => e.entity_number === 18)).toBe(false);
        expect(endsOf(section(cut))).toEqual(whole_ends);
    });
});

describe("the paste's config and lane limits", () => {
    /** What each end lane of a view's section carries: its config belt's lane, at its stack size */
    const endLimits = (view: { belts: ImportBuild["belts"]; output_lines: OutputLines | null }) => {
        const lines = view.output_lines as OutputLinesGraph;
        return lines.terminal_lanes.map((t) => lanesCapacityOf(view.belts.find((b) => b.id === t.belt)! as Config["belts"][number], [t.lane]).toDecimal());
    };

    it("gives generation the walked graph with its fallback records, and refuses it at other copies than the paste's", () => {
        const f = build(edited(fixture("f"), "one line voids, the other does not", (es) => es.map((e) =>
            e.entity_number === 13 ? { ...e, infinity_settings: { remove_unfiltered_items: false } } : e)));
        const graph = section(f) as OutputLinesGraph;
        expect(graph.fallbacks.length).toBeGreaterThan(0);
        expect(pasteConfigOf(f, { item: { name: "iron-plate", quality: "normal" }, items_per_second: 15, copies: 1 }).output_lines).toEqual(graph);
        const twice = pasteConfigOf(f, { item: { name: "iron-plate", quality: "normal" }, items_per_second: 15, copies: 2 }).output_lines as { fallbacks: { inserter: number; rule: string; reason: string }[] };
        expect(Object.keys(twice)).toEqual(["fallbacks"]);
        expect(twice.fallbacks.map((it) => it.rule).sort()).toEqual([...graph.fallbacks.map((it) => it.rule), ...graph.drops.map(() => "graph-refused")].sort());
        expect(twice.fallbacks.find((it) => it.rule === "graph-refused")!.reason).toMatch(/hold 1 copy as the blueprint does, and the setpoint asks for 2/);
    });

    it("reports the same physical lane limits in the whole view and in the part view: 120 a second a lane (fixture i, the two units of gears)", () => {
        expect(endLimits(build(fixture("i")))).toEqual([120, 120]);
        const cut = build(paste, { research: RESEARCH_STACKS_OF_4, answers: {}, selection: [10] });
        const whole = cut.whole as unknown as { belts: ImportBuild["belts"]; output_lines: OutputLines };
        expect(new Set(endLimits(cut))).toEqual(new Set([120]));
        expect(new Set(endLimits(whole))).toEqual(new Set([120]));
    });
});

describe("the flying robot frame's two output lines", () => {
    // a mock of the build's two output lines into voiding loaders (fixtures/output-walk/frame/blueprint.json, a plain hand-drawn mock, 38
    // entities, no input belt). Each line has a drop onto a straight belt that goes on through two curves, an underground
    // pair and two curves to its loader, and a drop onto an underground exit whose belt side-loads onto the first drop's
    // line. The lower line mirrors the upper; a stub of two belts curls into its start and, as entities 1 and 2, makes
    // the lower line belt 1. Inserters 1 and 2 drop onto the upper line, 3 and 4 onto the lower.
    const FRAME_RESEARCH: ImportInputs["research"] = { ...RESEARCH_STACKS_OF_4, bonuses: { ...RESEARCH_STACKS_OF_4.bonuses, inserter_stack_size_bonus: 3 } };

    /** Each drop's way to its end: the distance in 1/256 tile from its spot to each join, the join, and the distance on to the end */
    function routesOf(graph: OutputLinesGraph): Record<number, unknown[]> {
        const lines = new Map(graph.lines.map((l) => [l.id, l]));
        const sides = new Map(graph.side_loads.map((s) => [s.sender, s]));
        return Object.fromEntries(graph.drops.map((drop) => {
            const route: unknown[] = [];
            let at = drop.line;
            let distance = drop.spot;
            for (;;) {
                const line = lines.get(at)!;
                if (line.end !== undefined) { route.push([distance, "end", line.end]); break; }
                if (line.feeds !== undefined) { at = line.feeds; distance += lines.get(at)!.length; continue; }
                const side = sides.get(at)!;
                route.push([distance, "side", side.side, side.onto]);
                at = side.receiver;
                distance = lines.get(at)!.length;
            }
            return [drop.inserter, route];
        }));
    }

    it("puts every drop of the mock on the lines, at its drawn place and route", () => {
        const frame = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "output-walk", "frame", "blueprint.json"), "utf8")) as Blueprint;
        const b = build(frame, { research: FRAME_RESEARCH, answers: {}, setpoint: { item: { name: "flying-robot-frame", quality: "normal" } } });
        const graph = section(b) as OutputLinesGraph;
        expect(graph.fallbacks).toEqual([]);
        // the upper drops land on lane 2 (from the north), the lower on lane 1 (from the south)
        expect(graph.drops.map((d) => [d.inserter, d.line.split("/")[1], d.spot])).toEqual([[1, "2", 128], [2, "2", 127], [3, "1", 128], [4, "1", 127]]);
        // in 1/256 tile: a straight belt 256, a curve's inner lane 106 and outer 295, an underground end 128, its tunnel
        // 256 a tile (3 here), a loader 128; the drop's spot is 128 before its line's end, 127 beside an underground exit (recorded: such stacks
        // land at 127 less a step)
        const straight = [[128 + 295 + 106 + 128 + 768 + 128 + 256 + 106 + 295 + 128, "end", "loader"]];
        const joined = [[127 + 256 + 295, "side", "downstream", "belt"], [256 + 106 + 295 + 128, "end", "loader"]];
        expect(routesOf(graph)).toEqual({ 1: straight, 2: joined, 3: straight, 4: joined });
        expect(graph.side_loads.map((s) => [s.side, s.onto])).toEqual([["upstream", "belt"], ["downstream", "belt"], ["upstream", "belt"], ["downstream", "belt"]]);
        // four loader ends: the upper line's two lanes are belt 2 (its lane 1 empty), the lower line's two lanes are belt 1 (the stub numbers it first)
        expect(graph.terminal_lanes.map((t) => [t.belt, t.lane, t.physical])).toEqual([[2, 1, 1], [2, 2, 2], [1, 1, 1], [1, 2, 2]]);
        expect(graph.lines.filter((l) => l.end !== undefined).map((l) => l.end)).toEqual(["loader", "loader", "loader", "loader"]);
    });
});

describe("unpaired_output_entrances and route_pieces for output ends", () => {
    it("lists g2's unpaired output underground entrance in unpaired_output_entrances and route_pieces before and after answering shut or drain", () => {
        const g2_default = build(fixture("g2"));
        const g2_shut = build(fixture("g2"), { ...IRON, answers: { "output-end:4": "shut" } });
        const g2_drain = build(fixture("g2"), { ...IRON, answers: { "output-end:4": "drain" } });

        for (const outcome of [g2_default, g2_shut, g2_drain]) {
            expect(outcome.layout.unpaired_output_entrances).toEqual([4]);
            const piece = outcome.layout.route_pieces?.find((p) => p.entity_number === 4);
            expect(piece).toEqual({
                entity_number: 4,
                name: "turbo-underground-belt",
                line: 1,
                kind: "underground",
                x: 3.5,
                y: 0.5,
                width: 1,
                height: 1,
                direction: 4,
                end: "input",
                inputs: [3],
            });
            expect("partner" in piece!).toBe(false);
            expect(outcome.layout.lines.find((l) => l.first === piece!.line)?.place).toBe(1);
        }
        expect(g2_default.questions.map((q) => q.key)).toEqual(["output-end:4"]);
        expect(g2_shut.questions).toEqual([]);
        expect(g2_drain.questions).toEqual([]);
    });

    it("resolves unpaired output underground entrances downstream of a splitter and a side-load via route_pieces and keeps them in unpaired_output_entrances after answering", () => {
        const splitter_with_unpaired_ends = edited(fixture("j"), "splitter outputs ending in unpaired underground entrances", (es) =>
            es.filter((e) => ![8, 10].includes(e.entity_number)).map((e) => {
                if (e.entity_number === 4) return { ...e, input_priority: "left", output_priority: "left" };
                if (e.entity_number === 7) return { entity_number: 7, name: "turbo-underground-belt", position: { x: 5.5, y: 0.5 }, direction: 4, type: "input" };
                if (e.entity_number === 9) return { entity_number: 9, name: "turbo-underground-belt", position: { x: 5.5, y: 1.5 }, direction: 4, type: "input" };
                return e;
            }));

        const open = build(splitter_with_unpaired_ends);
        const answered = build(splitter_with_unpaired_ends, { ...IRON, answers: { "output-end:7": "shut", "output-end:9": "drain" } });

        expect(open.questions.map((q) => q.key)).toEqual(["output-end:7", "output-end:9"]);
        expect(answered.questions).toEqual([]);

        for (const outcome of [open, answered]) {
            expect(outcome.layout.unpaired_output_entrances).toEqual([7, 9]);
            const splitter = outcome.layout.route_pieces?.find((p) => p.entity_number === 4);
            expect(splitter).toMatchObject({ kind: "splitter", line: 4, width: 1, height: 2, inputs: [3], outputs: [5, 6] });
            for (const [entrance, expected_line] of [[7, 5], [9, 6]] as const) {
                const piece = outcome.layout.route_pieces?.find((p) => p.entity_number === entrance);
                expect(piece).toMatchObject({ entity_number: entrance, kind: "underground", end: "input", line: expected_line });
                expect("partner" in piece!).toBe(false);
                // Unreached entrance is absent from LayoutLine.pieces but resolvable via route_pieces
                const layout_line = outcome.layout.lines.find((l) => l.first === piece!.line);
                expect(layout_line).toBeDefined();
                expect(layout_line!.pieces.some((p) => p.entity_number === entrance)).toBe(false);
                const question = open.questions.find((q) => q.key === `output-end:${entrance}`);
                expect(question?.subject.label).toBe(`Belt ${layout_line!.place}`);
            }
        }

        // Side-load lane change (fixture e) ending in an unpaired underground entrance
        const side_load_with_unpaired_end = edited(fixture("e"), "lane change ending in an unpaired underground entrance", (es) =>
            es.filter((e) => e.entity_number !== 14).map((e) =>
                e.entity_number === 13 ? { entity_number: 13, name: "turbo-underground-belt", position: { x: 5.5, y: -2.5 }, direction: 0, type: "input" } : e));
        const e_open = build(side_load_with_unpaired_end);
        const e_shut = build(side_load_with_unpaired_end, { ...IRON, answers: { "output-end:13": "shut" } });
        expect(e_open.questions.map((q) => q.key)).toEqual(["output-end:13"]);
        expect(e_shut.questions).toEqual([]);
        for (const outcome of [e_open, e_shut]) {
            expect(outcome.layout.unpaired_output_entrances).toEqual([13]);
            const piece = outcome.layout.route_pieces?.find((p) => p.entity_number === 13);
            expect(piece).toMatchObject({ entity_number: 13, kind: "underground", end: "input", direction: 0, line: 1 });
            expect("partner" in piece!).toBe(false);
            const layout_line = outcome.layout.lines.find((l) => l.first === piece!.line);
            expect(layout_line!.place).toBe(1);
            expect(layout_line!.pieces.some((p) => p.entity_number === 13)).toBe(false);
        }
    });
});
