/**
 * A pasted belt that runs from the side into an underground entrance and goes on behind it. Belt line 100 runs east from
 * x 0 with iron plates on both lanes, and meets at x 10 the entrance of an underground belt that runs north. The hood holds
 * its left lane (lane 1) back; its right lane (lane 2) goes on, on the left lane of the belt behind the exit.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { pathPositionsOf } from "./geometry-paths";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const research = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const [NORTH, EAST, SOUTH, WEST] = [0, 4, 8, 12];

type Entity = { entity_number: number; name: string; position: { x: number; y: number } } & Record<string, unknown>;
const at = (entity_number: number, name: string, x: number, y: number, more: Record<string, unknown> = {}): Entity => ({ entity_number, name, position: { x, y }, ...more });
const belt = (n: number, x: number, y: number, direction: number) => at(n, "turbo-transport-belt", x, y, { direction });
const arm = (n: number, x: number, y: number, direction: number) => at(n, "stack-inserter", x, y, { direction });
const stock = (n: number, x: number, y: number, item: string) => at(n, "infinity-chest", x, y, {
    infinity_settings: { filters: [{ index: 1, name: item, quality: "normal", comparator: "=", count: 100, mode: "at-least" }], remove_unfiltered_items: false },
});
const AROUND = [at(1, "steel-chest", -20.5, -20.5), at(2, "steel-chest", 40.5, 20.5)];

/** The first belt with an inserter on each side that fills the lane across from it, and two takers at x 5 and x 8 */
const first = (south_item = "iron-plate") => [
    ...Array.from({ length: 10 }, (_, i) => belt(100 + i, i + 0.5, 0.5, EAST)),
    stock(10, 1.5, -1.5, south_item), arm(11, 1.5, -0.5, NORTH), stock(12, 1.5, 2.5, "iron-plate"), arm(13, 1.5, 1.5, SOUTH),
    arm(50, 5.5, 1.5, NORTH), at(51, "steel-chest", 5.5, 2.5), arm(52, 8.5, 1.5, NORTH), at(53, "steel-chest", 8.5, 2.5),
];
/** The underground belt north from x 10, two belts behind its exit, and a taker west of the last one */
const behind = [
    at(120, "turbo-underground-belt", 10.5, 0.5, { direction: NORTH, type: "input" }), at(121, "turbo-underground-belt", 10.5, -4.5, { direction: NORTH, type: "output" }),
    belt(122, 10.5, -5.5, NORTH), belt(123, 10.5, -6.5, NORTH),
    arm(54, 9.5, -6.5, EAST), at(55, "steel-chest", 8.5, -6.5),
];

const pasteWith = (answers: ImportInputs["answers"], ...parts: Entity[][]) => section(undefined, answers, ...parts);
const section = (selection: number[] | undefined, answers: ImportInputs["answers"], ...parts: Entity[][]): ImportBuild => {
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562949954076673, entities: [...AROUND, ...parts.flat()] } as unknown as FactorioBlueprint });
    const build = importBlueprint(text, { research, answers, selection }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};
const paste = (...parts: Entity[][]) => pasteWith({}, ...parts);
const ends = (build: ImportBuild) => build.belts.map(b => b.lanes.map(l => l.lane_end?.kind ?? null));
const TAKERS: Record<number, number> = { 50: 5.5, 52: 8.5, 54: 9.5 };
const pickup = (build: ImportBuild, entity: number) => {
    const source = build.inserters.find(i => i.position!.x === TAKERS[entity] && i.source.type === "belt")!.source;
    if (source.type !== "belt") throw new Error(`inserter ${entity} takes from no belt`);
    return source;
};

it("gives a place on the lanes that reach the pickup, and none where no lane does", () => {
    expect(pathPositionsOf({ midpoints: [null, 17.5], lanes: [2, 1] }, [1, 2])).toEqual({ 2: 17.5 });
    expect(pathPositionsOf({ midpoints: [null, null], lanes: [2, 1] }, [1, 2])).toBeUndefined();
});

describe("a belt that runs from the side into an underground entrance", () => {
    it("ends where the lane that goes on ends", () => {
        expect(ends(paste(first(), behind))).toEqual([["dead_end", "dead_end"]]);
    });

    it("places every inserter along the way its items take", () => {
        const build = paste(first(), behind);
        expect(pickup(build, 50).path_position).toEqual({ 1: 5.5, 2: 5.5 });
        expect(pickup(build, 52).path_position).toEqual({ 1: 8.5, 2: 8.5 });
        // ten tiles, the entrance's half tile, the tunnel's five from entrance to exit, the exit's half tile, a belt and a half
        expect(pickup(build, 54).path_position).toEqual({ 2: 10 + 0.5 + 5 + 0.5 + 1.5 });
    });

    it("reads the same beside an electric pole, which the import has no data for", () => {
        const build = paste(first(), behind, [at(60, "medium-electric-pole", 11.5, 1.5), at(61, "medium-electric-pole", 11.5, -5.5)]);
        expect(ends(build)).toEqual([["dead_end", "dead_end"]]);
        expect(pickup(build, 54).path_position).toEqual({ 2: 17.5 });
    });

    it("names the near lane by the lane its items come from", () => {
        // the taker stands at the left lane, where the first belt's right lane lands
        expect(pickup(paste(first(), behind), 54).near_lane).toBe(2);
        expect(pickup(paste(first(), behind), 52).near_lane).toBe(2);
    });

    it("keeps an unknown end where another belt runs into the entrance from behind", () => {
        const build = paste(first(), behind, [belt(130, 10.5, 1.5, NORTH), belt(131, 10.5, 2.5, NORTH)]);
        expect(ends(build)[0]).toContain("unknown");
        expect(pickup(build, 54).path_position).toBeUndefined();
    });

    it.each<[string, Entity[]]>([
        ["an inserter", [arm(60, 10.5, 1.5, SOUTH), stock(61, 10.5, 2.5, "iron-plate")]],
        ["a mining drill", [at(60, "electric-mining-drill", 10.5, 2.5, { direction: NORTH })]],
        ["a recycler", [at(60, "recycler", 11, 3, { direction: NORTH })]],
        ["a one-tile loader", [at(60, "loader-1x1", 10.5, 1.5, { direction: NORTH, type: "output" })]],
    ])("keeps an unknown end where %s puts items onto the entrance", (_, feeder) => {
        const build = paste(first(), behind, feeder);
        expect(ends(build)[0]).toEqual(["dead_end", "unknown"]);
        expect(pickup(build, 54).path_position).toBeUndefined();
    });

    it("keeps the end unknown in a section whose cut takes the machine at the entrance away", () => {
        const gears = at(55, "assembling-machine-3", 7.5, -6.5, { recipe: "iron-gear-wheel" });
        const foundry = [arm(60, 10.5, 1.5, SOUTH), at(61, "foundry", 10.5, 4.5, { recipe: "casting-iron" })];
        const entities = [first(), behind.map(e => e.entity_number === 55 ? gears : e), foundry];
        for (const build of [section(undefined, {}, ...entities), section([55], {}, ...entities)]) {
            expect(ends(build)[0]).toEqual(["dead_end", "unknown"]);
            expect(pickup(build, 54).path_position).toBeUndefined();
        }
        expect(section([55], {}, ...entities).selection?.units).toEqual([55]);
    });

    it.each([
        ["the lane that the hood left empty: no places", 9.5, EAST, false],
        ["the lane that goes on: the places stay", 11.5, WEST, true],
    ])("where an inserter drops onto the belt behind the exit, on %s", (_, x, away, placed) => {
        // an inserter drops onto the lane across from it, which the arm at x 11 does on the left lane
        const chest_x = x < 10 ? 8.5 : 12.5;
        const build = paste(first(), behind, [arm(60, x, -5.5, away === EAST ? WEST : EAST), stock(61, chest_x, -5.5, "iron-plate")]);
        expect(pickup(build, 54).path_position !== undefined).toBe(placed);
        expect(ends(build)[0]).toEqual(["dead_end", "dead_end"]);
    });

    it("keeps the end of the lane that goes on past two side loads into a loader that removes every item", () => {
        const second = [belt(124, 10.5, -7.5, NORTH), at(125, "turbo-underground-belt", 10.5, -8.5, { direction: EAST, type: "input" }),
            at(126, "turbo-underground-belt", 13.5, -8.5, { direction: EAST, type: "output" }), belt(127, 14.5, -8.5, EAST),
            at(128, "turbo-loader", 16, -8.5, { direction: EAST, type: "input" }),
            at(129, "infinity-chest", 17.5, -8.5, { infinity_settings: { filters: [], remove_unfiltered_items: true } }),
            arm(56, 14.5, -9.5, SOUTH), at(57, "steel-chest", 14.5, -10.5)];
        TAKERS[56] = 14.5;
        const build = paste(first(), behind, second);
        expect(ends(build)[0]).toEqual(["dead_end", "infinite"]);
        expect(Object.keys(pickup(build, 56).path_position!)).toEqual(["2"]);
    });

    it("keeps an unknown end where the way comes back to a belt before the side load", () => {
        // north through the tunnel, west, south and east again, onto belt line 100 from behind
        const back = [belt(124, 10.5, -7.5, WEST), ...Array.from({ length: 11 }, (_, i) => belt(140 + i, 9.5 - i, -7.5, WEST)),
            belt(160, -1.5, -7.5, SOUTH), ...Array.from({ length: 7 }, (_, i) => belt(161 + i, -1.5, -6.5 + i, SOUTH)), belt(170, -1.5, 0.5, EAST), belt(171, -0.5, 0.5, EAST)];
        const build = paste(first(), behind, back);
        // the lane that the hood holds back ends there on every round
        expect(ends(build)[0]).toEqual(["dead_end", "unknown"]);
        expect(pickup(build, 54).path_position).toBeUndefined();
    });

    it.each([
        ["west", WEST, 9.5, -8.5],
        ["east", EAST, 11.5, -8.5],
    ])("gives a taker behind a second side load a place only where items reach it: %s", (_, direction, x, y) => {
        // the belt behind the exit runs from the side into an entrance that goes west or east; its left lane alone has items
        const step = direction === WEST ? -1 : 1;
        const second = [belt(124, 10.5, -7.5, NORTH), at(125, "turbo-underground-belt", 10.5, y, { direction, type: "input" }),
            at(126, "turbo-underground-belt", x + 2 * step, y, { direction, type: "output" }), belt(127, x + 3 * step, y, direction),
            arm(56, x + 3 * step, y - 1, SOUTH), at(57, "steel-chest", x + 3 * step, y - 2)];
        TAKERS[56] = x + 3 * step;
        const build = paste(first(), behind, second);
        // the hood stands downstream: it holds the left lane back where the entrance goes west, and the taker gets no item
        if (direction === WEST) expect(build.inserters.some(i => i.position!.x === TAKERS[56])).toBe(false);
        else expect(Object.keys(pickup(build, 56).path_position!)).toEqual(["2"]);
        expect(ends(build)[0]).toEqual(["dead_end", "dead_end"]);
    });

    it("keeps an unknown end where a splitter follows", () => {
        const build = paste(first(), behind, [at(124, "turbo-splitter", 11, -7.5, { direction: NORTH })]);
        // the hood ends the lane that it holds back, whatever follows
        expect(ends(build)[0]).toEqual(["dead_end", "unknown"]);
    });

    it("gives no places where the lanes hold two items, one of which goes on on the lane of the other", () => {
        const circuits = at(55, "assembling-machine-3", 7.5, -6.5, { recipe: "electronic-circuit" });
        const build = pasteWith({ "lane-item:100:1": itemRef("iron-plate") }, first("copper-plate"), behind.map(e => e.entity_number === 55 ? circuits : e));
        expect(build.belts[0].lanes.map(l => l.ingredient?.name)).toEqual(["iron-plate", "copper-plate"]);
        expect(pickup(build, 54)).toMatchObject({ near_lane: 1 });
        expect(pickup(build, 54).path_position).toBeUndefined();
    });
});
