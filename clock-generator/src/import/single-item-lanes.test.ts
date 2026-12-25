/**
 * The belt lanes that get stacks of 1 whatever the research: those that only entities laying single items feed. The mocks
 * are hand-written blueprints, encoded as the game writes one. Each is one turbo belt that starts inside the blueprint,
 * with a stack inserter that takes iron plates from it into an assembling machine.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { applyResearch, researchDifferences } from "./apply-research";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";
import { RESEARCH_TEMPLATES } from "./research-templates";

const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const [NONE, ALL] = RESEARCH_TEMPLATES.map(({ id, name, bonuses }) => ({ profile: name, template: id, bonuses })) as ImportInputs["research"][];
const plate = itemRef("iron-plate");

type Entity = { entity_number: number; name: string; position: { x: number; y: number } } & Record<string, unknown>;
const at = (entity_number: number, name: string, x: number, y: number, more: Record<string, unknown> = {}): Entity => ({ entity_number, name, position: { x, y }, ...more });
const belt = (first: number, from: number, to: number, y = 0.5, direction = 4) =>
    Array.from({ length: to - from + 1 }, (_, i) => at(first + i, "turbo-transport-belt", from + i + 0.5, y, { direction }));
const stock = { infinity_settings: { filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=", count: 100, mode: "at-least" }], remove_unfiltered_items: false } };
/** The belt from x 0 to 9, its taker, and a chest far to the left, so that the belt's start is not at the blueprint's edge */
const LINE = [
    ...belt(100, 0, 9),
    at(1, "stack-inserter", 8.5, 1.5, { direction: 0, quality: "legendary" }),
    at(2, "assembling-machine-3", 8.5, 3.5, { recipe: "iron-gear-wheel" }),
    at(3, "stack-inserter", 8.5, 5.5, { direction: 0, quality: "legendary" }),
    at(4, "steel-chest", 8.5, 6.5),
];
const LEFT = at(5, "steel-chest", -9.5, 0.5);
const loader = (name = "turbo-loader") => [at(20, "steel-chest", -2.5, 0.5), at(21, name, -1, 0.5, { direction: 4, type: "output" })];
/** An inserter at the belt's right side: it drops on the far lane, lane 1 */
const arm = (id: number, name: string, x = 2.5) => [at(id, "infinity-chest", x, 2.5, stock), at(id + 1, name, x, 1.5, { direction: 8 })];

const textOf = (entities: readonly Entity[]) => encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562949954076673, entities } as unknown as FactorioBlueprint });
const run = (entities: readonly Entity[], inputs: Partial<ImportInputs> = {}): ImportBuild => {
    const answers = { "lane-item:100:1": plate, "lane-item:100:2": plate, ...inputs.answers };
    const build = importBlueprint(textOf(entities), { research: ALL, ...inputs, answers }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};
const paste = (feeders: readonly Entity[], inputs?: Partial<ImportInputs>) => run([...LINE, LEFT, ...feeders], inputs);
const stacks = (build: Pick<ImportBuild, "belts">) => build.belts.map(row => row.lanes.map(lane => lane.stack_size));

describe("the stack size of a lane that only single items reach", () => {
    it.each<[string, Entity[], [number, number], string[]]>([
        ["a turbo loader", loader(), [1, 1], ["turbo-loader"]],
        ["a one-tile loader", [at(20, "steel-chest", -1.5, 0.5), at(21, "loader-1x1", -0.5, 0.5, { direction: 4, type: "output" })], [1, 1], ["loader-1x1"]],
        ["a burner drill", [at(20, "burner-mining-drill", 3, 2, { direction: 0 })], [4, 1], ["burner-mining-drill"]],
        ["an electric drill", [at(20, "electric-mining-drill", 2.5, 2.5, { direction: 0 })], [4, 1], ["electric-mining-drill"]],
        ["a fast inserter", arm(20, "fast-inserter"), [1, 4], ["fast-inserter"]],
        ["a bulk inserter", arm(20, "bulk-inserter"), [1, 4], ["bulk-inserter"]],
        ["a recycler", [at(20, "recycler", 2.5, 3, { direction: 0 })], [4, 1], ["recycler"]],
    ])("is 1 for %s", (_, feeders, expected, names) => {
        const build = paste(feeders);
        expect(stacks(build)).toEqual([expected]);
        expect(build.single_item_lanes).toEqual(([1, 2] as const).filter(lane => expected[lane - 1] === 1)
            .map(lane => ({ line: 100, place: 1, lane, feeders: names })));
    });

    it("is 1 where several kinds of feeder all lay single items, and names each once", () => {
        const build = paste([...arm(20, "fast-inserter"), ...arm(30, "bulk-inserter", 4.5), ...arm(40, "fast-inserter", 6.5)]);
        expect(stacks(build)).toEqual([[1, 4]]);
        expect(build.single_item_lanes).toEqual([{ line: 100, place: 1, lane: 1, feeders: ["bulk-inserter", "fast-inserter"] }]);
    });

    it.each<[string, Entity[]]>([
        ["a stack inserter", arm(20, "stack-inserter")],
        ["a big drill", [at(20, "big-mining-drill", 2.5, 3.5, { direction: 0 })]],
        ["a fast and a stack inserter on one lane", [...arm(20, "fast-inserter"), ...arm(30, "stack-inserter", 4.5)]],
        ["nothing in the blueprint", []],
        ["an entity the game data does not have", [...arm(20, "fast-inserter"), at(30, "modded-loader", -1, 0.5, { direction: 4, type: "output" })]],
    ])("stays the researched one for %s", (_, feeders) => {
        const build = paste(feeders);
        expect(stacks(build)).toEqual([[4, 4]]);
        expect(build.single_item_lanes).toBeUndefined();
    });

    it("stays the researched one where the belt also comes in at the blueprint's edge", () => {
        expect(stacks(run([...LINE, ...arm(20, "fast-inserter")]))).toEqual([[4, 4]]);
        const exit = at(50, "turbo-underground-belt", -0.5, 0.5, { direction: 4, type: "output" });
        expect(stacks(paste([exit, ...arm(20, "fast-inserter")]))).toEqual([[4, 4]]);
    });

    it("follows the lane back through a side load and a splitter", () => {
        // from the north, both lanes of the side belt go onto the left lane of the line
        const side = (y: number, id: number) => at(id, "turbo-transport-belt", 1.5, y, { direction: 8 });
        const branch = [side(-0.5, 50), side(-1.5, 51), side(-2.5, 52)];
        const north = [LEFT, at(6, "steel-chest", 0.5, -9.5)];
        const onto = (name: string) => [at(60, "infinity-chest", 3.5, -2.5, stock), at(61, name, 2.5, -2.5, { direction: 4 })];
        expect(stacks(paste([...north.slice(1), ...branch, ...onto("fast-inserter")]))).toEqual([[1, 4]]);
        expect(stacks(paste([...north.slice(1), ...branch, ...onto("stack-inserter")]))).toEqual([[4, 4]]);
        const split = [at(70, "turbo-splitter", -0.5, 0, { direction: 4 }), ...belt(71, -4, -2, -0.5)];
        const before = (name: string) => [at(80, "infinity-chest", -2.5, -2.5, stock), at(81, name, -2.5, -1.5, { direction: 0 })];
        expect(stacks(paste([...split, ...before("fast-inserter")]))[0]).toEqual([4, 1]);
        expect(stacks(paste([...split, ...before("stack-inserter")]))[0]).toEqual([4, 4]);
    });

    it("reads the whole blueprint where only a section is taken", () => {
        const plates = (name: string) => ({ infinity_settings: { ...stock.infinity_settings, filters: [{ ...stock.infinity_settings.filters[0], name }] } });
        const maker = (id: number, x: number, name: string, recipe: string, input: string) => [
            at(id, name, x, 1.5, { direction: 8 }), at(id + 1, "assembling-machine-3", x, 3.5, { recipe }),
            at(id + 2, "stack-inserter", x, 5.5, { direction: 8 }), at(id + 3, "infinity-chest", x, 6.5, plates(input)),
        ];
        const cut = (second: string) => run([LEFT, ...belt(100, 0, 9), ...maker(20, 2.5, "fast-inserter", "copper-cable", "copper-plate"), ...maker(30, 6.5, second, "iron-gear-wheel", "iron-plate")],
            { answers: { "lane-item:100:1": itemRef("copper-cable") }, selection: [21] });
        const single = cut("fast-inserter"), mixed = cut("stack-inserter");
        for (const build of [single, mixed]) expect(build.machines).toHaveLength(1);
        expect(single.belts[0].lanes[0].stack_size).toBe(1);
        expect(single.selection!.lanes).toMatchObject([{ lane: 1, capacity: 30 }]);
        expect(mixed.belts[0].lanes[0].stack_size).toBe(4);
        expect(mixed.selection!.lanes).toMatchObject([{ lane: 1, capacity: 120 }]);
    });
});

describe("another research profile", () => {
    const listsOf = ({ machines, drills, inserters, belts, chests }: ImportBuild) => ({ machines, drills: { configs: drills }, inserters, belts, chests });

    it("keeps the single items, and reports no value as changed by hand", () => {
        const none = paste(arm(20, "fast-inserter"), { research: NONE });
        expect(stacks(none)).toEqual([[1, 1]]);
        expect(none.research.base.belts).toEqual([{ id: 1, single_item_lanes: [1] }]);
        const all = applyResearch(listsOf(none), none.research.base, ALL, DATA);
        expect(stacks(all.build)).toEqual([[1, 4]]);
        expect(researchDifferences({ ...all.build, research: all.block }, DATA)).toEqual({ recorded: true, edited: [], outside: [] });
    });

    it("names a stack that the user set on such a lane as changed by hand", () => {
        const build = paste(arm(20, "fast-inserter"));
        const belts = build.belts.map(row => ({ ...row, lanes: row.lanes.map(lane => ({ ...lane, stack_size: 4 })) })) as ImportBuild["belts"];
        expect(researchDifferences({ ...listsOf(build), belts, research: build.research }, DATA))
            .toMatchObject({ edited: [{ kind: "lane", id: 1, lane: 1, expected: 1, actual: 4 }] });
    });

    it("leaves a build saved without the marks as it is", () => {
        const build = paste(arm(20, "fast-inserter"));
        const saved = { ...listsOf(build), belts: build.belts.map(row => ({ ...row, lanes: row.lanes.map(lane => ({ ...lane, stack_size: 4 })) })) as ImportBuild["belts"] };
        const base = { ...build.research.base, belts: [{ id: 1 }] };
        expect(researchDifferences({ ...saved, research: { ...build.research, base } }, DATA)).toEqual({ recorded: true, edited: [], outside: [] });
        expect(stacks(applyResearch(saved, base, ALL, DATA).build)).toEqual([[4, 4]]);
    });
});
