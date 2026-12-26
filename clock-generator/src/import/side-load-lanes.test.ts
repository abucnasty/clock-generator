/**
 * The lane questions of a belt that other belts load from the side. Belt line 100 runs east from x 0, inside the
 * blueprint unless a case says otherwise. A side belt runs onto it from the north, onto its left lane (lane 1), or from
 * the south, onto its right lane (lane 2). An inserter drops onto a side belt's lane at its far end.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const research = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const [NORTH, EAST, SOUTH, WEST] = [0, 4, 8, 12];

type Entity = { entity_number: number; name: string; position: { x: number; y: number } } & Record<string, unknown>;
const at = (entity_number: number, name: string, x: number, y: number, more: Record<string, unknown> = {}): Entity => ({ entity_number, name, position: { x, y }, ...more });
const belt = (n: number, x: number, y = 0.5, direction = EAST) => at(n, "turbo-transport-belt", x, y, { direction });
const row = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => belt(100 + from + i, from + i + 0.5));
const arm = (n: number, x: number, y: number, direction: number) => at(n, "stack-inserter", x, y, { direction });
const stock = (n: number, x: number, y: number, item: string, quality = "normal") => at(n, "infinity-chest", x, y, {
    infinity_settings: { filters: [{ index: 1, name: item, quality, comparator: "=", count: 100, mode: "at-least" }], remove_unfiltered_items: false },
});
const underground = (n: number, x: number, type: "input" | "output") => at(n, "turbo-underground-belt", x, 0.5, { direction: EAST, type });

/** The three pieces of a side belt that runs onto the main belt at x: from the north (-1) or the south (1) */
const sideBelt = (n: number, x: number, side: -1 | 1) => [1, 2, 3].map(step => belt(n + step, x, 0.5 + side * step, side < 0 ? SOUTH : NORTH));
/** A side belt with an inserter that drops `item` from the east or the west onto its far lane */
const load = (n: number, x: number, side: -1 | 1, item: string, { from = 1, quality = "normal" }: { from?: -1 | 1; quality?: string } = {}) => {
    const y = 0.5 + side * 3;
    return [...sideBelt(n, x, side), stock(n + 4, x + 2 * from, y, item, quality), arm(n + 5, x + from, y, from > 0 ? EAST : WEST)];
};
const NORTH_IRON = load(20, 5.5, -1, "iron-plate");
const SOUTH_COPPER = load(40, 3.5, 1, "copper-plate");
/** An inserter north of the main belt drops onto its far lane, lane 2; one south of it onto lane 1 */
const dropped = (n: number, x: number, side: -1 | 1, item: string) => [stock(n, x, 0.5 + side * 2, item), arm(n + 1, x, 0.5 + side, side < 0 ? NORTH : SOUTH)];
const taker = (n: number, x: number) => [arm(n, x, 1.5, NORTH), at(n + 1, "steel-chest", x, 2.5)];
/** An inserter that brings what a chest with no filter holds */
const unknown = (n: number, x: number, side: -1 | 1) => dropped(n, x, side, "").map(e => e.entity_number === n ? at(n, "steel-chest", x, 0.5 + side * 2) : e);
/** Chests far from the belts: every belt then begins inside the blueprint */
const AROUND = [at(1, "steel-chest", -20.5, -20.5), at(2, "steel-chest", 40.5, 20.5)];

const paste = (entities: readonly Entity[], inputs: Partial<ImportInputs> = {}): ImportBuild => {
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562949954076673, entities } as unknown as FactorioBlueprint });
    const build = importBlueprint(text, { research, answers: {}, ...inputs }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};
const inside = (...parts: Entity[][]) => paste([...AROUND, ...row(0, 9), ...parts.flat()]);
const asked = (build: ImportBuild) => build.questions.filter(q => q.kind === "lane-item").map(q => [q.subject.lane, q.candidates.flatMap(c => typeof c === "string" ? c : c.name)]);
const lanes = (build: ImportBuild) => build.belts.map(b => b.lanes.map(l => l.ingredient?.name ?? null));
const BOTH = ["copper-plate", "iron-plate"];

describe("a lane whose one item a side load shows is not asked", () => {
    it.each<[string, Entity[][], (string | null)[]]>([
        ["loads from both sides at two places", [NORTH_IRON, SOUTH_COPPER], ["iron-plate", "copper-plate"]],
        ["a load from the left beside a known drop on the right lane", [NORTH_IRON, dropped(60, 1.5, -1, "copper-plate")], ["iron-plate", "copper-plate"]],
        ["a load from the right beside a known drop on the left lane", [load(40, 5.5, 1, "copper-plate"), dropped(60, 1.5, 1, "iron-plate")], ["iron-plate", "copper-plate"]],
        ["two loads from the left with an inserter that takes between them", [load(20, 2.5, -1, "iron-plate"), load(40, 8.5, -1, "copper-plate"), taker(80, 5.5)], ["iron-plate", null]],
    ])("%s", (_, parts, items) => {
        const build = inside(...parts);
        expect(asked(build)).toEqual([]);
        expect(lanes(build)).toEqual([items]);
        // the loading belts' other lanes are not reported as other items on the lane
        if (items[1] !== null) expect(build.shared_lanes).toBeUndefined();
    });

    it("a load onto an underground entrance, whose hood holds one of the side belt's two items back", () => {
        const build = paste([...AROUND, ...row(0, 1), underground(70, 2.5, "input"), underground(71, 4.5, "output"), ...row(5, 9),
            ...load(20, 2.5, -1, "iron-plate"), stock(28, 0.5, -2.5, "copper-plate"), arm(29, 1.5, -2.5, WEST)]);
        expect(asked(build)).toEqual([]);
        expect(lanes(build)).toEqual([["iron-plate", null]]);
    });

    it("a load after a splitter that brings another item on the other lane", () => {
        const build = paste([...AROUND, ...row(0, 2), at(70, "turbo-splitter", 3.5, 1, { direction: EAST }), ...row(4, 9), belt(75, 4.5, 1.5),
            ...dropped(60, 1.5, -1, "copper-plate"), ...NORTH_IRON]);
        expect(asked(build)).toEqual([]);
        expect(lanes(build)).toContainEqual(["iron-plate", "copper-plate"]);
    });

    it("only the lane that two items reach is asked, and mixed qualities are still refused there", () => {
        expect(asked(inside(load(20, 2.5, -1, "iron-plate"), load(40, 8.5, -1, "copper-plate")))).toEqual([[1, BOTH]]);
        const mixed = inside(load(20, 2.5, -1, "iron-plate"), load(40, 8.5, -1, "iron-plate", { quality: "rare" }));
        expect(asked(mixed)).toEqual([[1, ["iron-plate", "iron-plate"]]]);
        expect(mixed.paste_causes).toContainEqual(expect.objectContaining({ code: "mixed-quality-lane", lane: 1 }));
    });

    it("a saved answer to a question that is no longer asked changes nothing, in the whole paste and in a section", () => {
        const gears = [at(30, "assembling-machine-3", 9.5, -2.5, { recipe: "iron-gear-wheel" }), arm(31, 7.5, -2.5, EAST)];
        const cables = [at(50, "assembling-machine-3", 0.5, 3.5, { recipe: "copper-cable" }), arm(51, 2.5, 3.5, WEST)];
        const entities = [...AROUND, ...row(0, 9), ...sideBelt(20, 6.5, -1), ...sideBelt(40, 3.5, 1), ...gears, ...cables];
        const answers = { "lane-item:21:1": itemRef("coal"), "lane-item:21:2": null };
        for (const inputs of [{}, { selection: [30] }, { selection: [30, 50] }]) {
            const build = paste(entities, { ...inputs, answers });
            expect(build).toEqual(paste(entities, inputs));
            expect(asked(build)).toEqual([]);
        }
        expect(lanes(paste(entities, { answers }))).toEqual([["iron-gear-wheel", "copper-cable"]]);
        // the gears lie on lane 2 of their side belt, and leave on lane 1
        expect(paste(entities, { selection: [30] }).selection?.lanes).toMatchObject([{ lane: 1, role: "drops", item: itemRef("iron-gear-wheel") }]);
    });
});

/** An inserter that takes from the middle of the side belt at x into a chest */
const sideTaker = (n: number, x: number, side: -1 | 1) => [arm(n, x - 1, 0.5 + side * 2, EAST), at(n + 1, "steel-chest", x - 2, 0.5 + side * 2)];

describe("a pickup on a loading belt, with a lane of the main belt that no pickup shows", () => {
    const FROM_NORTH = [load(20, 5.5, -1, "iron-plate", { from: -1 }), sideTaker(80, 5.5, -1)];
    const FROM_SOUTH = [load(20, 5.5, 1, "iron-plate", { from: -1 }), sideTaker(80, 5.5, 1)];
    const COPPER_AND_STEEL = ["copper-plate", "steel-plate"];
    /** Copper and steel drop onto the main belt after the junction: from the north onto lane 2, from the south onto lane 1 */
    const twoDrops = (side: -1 | 1) => [dropped(60, 6.5, side, "copper-plate"), dropped(70, 8.5, side, "steel-plate")];

    it.each<[string, Entity[][], unknown[]]>([
        ["two items drop onto the lane that the belt from the north does not load", [...FROM_NORTH, ...twoDrops(-1)], [[2, COPPER_AND_STEEL]]],
        ["two items drop onto the lane that the belt from the south does not load", [...FROM_SOUTH, ...twoDrops(1)], [[1, COPPER_AND_STEEL]]],
        ["pickups stand on two loading belts and none on the main belt",
            [...FROM_NORTH, load(40, 1.5, -1, "iron-plate", { from: -1 }), sideTaker(82, 1.5, -1), ...twoDrops(-1)], [[2, COPPER_AND_STEEL]]],
        ["the pickup's belt is itself loaded from the side", [sideBelt(20, 5.5, -1), [belt(24, 5.5, -3.5, SOUTH), belt(90, 6.5, -2.5, WEST), belt(91, 7.5, -2.5, WEST),
            stock(92, 7.5, -4.5, "iron-plate"), arm(93, 7.5, -3.5, NORTH)], sideTaker(80, 5.5, -1), ...twoDrops(-1)], [[2, COPPER_AND_STEEL]]],
    ])("asks where %s", (_, parts, questions) => {
        expect(asked(inside(...parts))).toEqual(questions);
    });

    it("asks in a section too, and takes the answer there", () => {
        const entities = [...AROUND, ...row(0, 9), ...load(20, 5.5, -1, "iron-plate", { from: -1 }), ...twoDrops(-1).flat(),
            at(30, "assembling-machine-3", 2.5, -1.5, { recipe: "iron-gear-wheel" }), arm(80, 4.5, -1.5, EAST), at(32, "assembling-machine-3", 30.5, -10.5, { recipe: "copper-cable" })];
        const section = (answers: ImportInputs["answers"]) => paste(entities, { selection: [30], answers });
        expect(asked(section({}))).toEqual([[2, COPPER_AND_STEEL]]);
        expect(asked(section({ "lane-item:21:2": itemRef("steel-plate") }))).toEqual([]);
    });
});

it("still asks for an empty lane beside one that a chest with unknown items feeds, before a pickup and two more loads", () => {
    const before = [...load(20, 1.5, -1, "iron-plate"), at(28, "steel-chest", -0.5, -2.5), arm(29, 0.5, -2.5, WEST)];
    const build = inside(before, taker(80, 3.5), load(40, 6.5, -1, "iron-plate"), load(50, 9.5, -1, "copper-plate"));
    expect(asked(build)).toEqual([[2, BOTH]]);
});

describe("a side load that asked nothing before asks nothing", () => {
    it.each<[string, Entity[][]]>([
        ["from the left", [NORTH_IRON]],
        ["from the right", [SOUTH_COPPER]],
        ["from the left, with a taker", [NORTH_IRON, taker(80, 8.5)]],
        ["from both sides, with a taker", [NORTH_IRON, SOUTH_COPPER, taker(80, 8.5)]],
    ])("%s", (_, parts) => expect(asked(inside(...parts))).toEqual([]));
});

describe("a lane whose item is not clear is still asked", () => {
    it("where the main belt comes in from outside", () => {
        expect(asked(paste([...row(0, 9), ...NORTH_IRON, ...SOUTH_COPPER]))).toEqual([[1, BOTH], [2, BOTH]]);
    });

    it("where a loading belt comes in from outside, on the lane that it loads", () => {
        const [, ...right_and_below] = AROUND;
        expect(asked(paste([...right_and_below, at(1, "steel-chest", -20.5, 0.5), ...row(0, 9), ...NORTH_IRON, ...SOUTH_COPPER]))).toEqual([[1, BOTH]]);
    });

    it.each<[string, Entity[][], unknown[]]>([
        ["a chest with unknown items feeds the lane", [NORTH_IRON, SOUTH_COPPER, unknown(60, 7.5, 1)], [[1, BOTH]]],
        ["a drill puts its ore onto the lane", [NORTH_IRON, SOUTH_COPPER, [at(60, "electric-mining-drill", 8.5, 2.5, { direction: NORTH })]], [[2, BOTH]]],
        ["a loader feeds the belt", [NORTH_IRON, SOUTH_COPPER, [at(60, "steel-chest", -2.5, 0.5), at(61, "turbo-loader", -1, 0.5, { direction: EAST, type: "output" })]], [[1, BOTH], [2, BOTH]]],
        ["an entity without game data stands beside the belt", [NORTH_IRON, SOUTH_COPPER, [at(60, "modded-loader", -0.5, 0.5, { direction: EAST })]], [[1, BOTH], [2, BOTH]]],
        ["the loading belt's items are unknown", [sideBelt(20, 5.5, -1), unknown(60, 3.5, -1).map(e => ({ ...e, position: { x: e.name === "steel-chest" ? 7.5 : 6.5, y: -2.5 }, direction: EAST })), taker(80, 8.5)], [[1, []], [2, []]]],
        ["a side load and a drop bring two items", [NORTH_IRON, dropped(60, 1.5, 1, "copper-plate")], [[1, BOTH]]],
        ["inserters take from a side belt and from the main belt, whose same lanes hold different items",
            [NORTH_IRON, dropped(60, 1.5, -1, "copper-plate"), [arm(80, 4.5, -1.5, EAST), at(81, "steel-chest", 3.5, -1.5)], taker(82, 8.5)], [[2, BOTH]]],
    ])("where %s", (_, parts, questions) => expect(asked(inside(...parts))).toEqual(questions));

    it("takes the user's answer, and another one after it", () => {
        const entities = [...row(0, 9), ...NORTH_IRON, ...SOUTH_COPPER];
        for (const [left, right] of [BOTH, [...BOTH].reverse()]) {
            const build = paste(entities, { answers: { "lane-item:21:1": itemRef(left), "lane-item:21:2": itemRef(right) } });
            expect(asked(build)).toEqual([]);
            expect(lanes(build)).toEqual([[left, right]]);
        }
    });
});
