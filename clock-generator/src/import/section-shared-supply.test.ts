import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprintFile } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

type Raw = Record<string, unknown>;
const at = (entity_number: number, name: string, x: number, y: number, extra: Raw = {}): Raw => ({
    entity_number,
    name,
    position: { x, y },
    ...extra,
});
const beltStrip = (start: number, x: number, y: number, count: number, direction = 4): Raw[] =>
    Array.from({ length: count }, (_, i) => at(start + i, "turbo-transport-belt", x + i, y, { direction }));
const stock = (...items: ReturnType<typeof itemRef>[]) => ({
    infinity_settings: {
        filters: items.map(({ name, quality }, index) => ({ index: index + 1, name, quality, comparator: "=", count: 50, mode: "at-least" })),
    },
});
const inserterFilter = (item: ReturnType<typeof itemRef>, mode: "whitelist" | "blacklist" = "whitelist") => ({
    use_filters: true,
    filter_mode: mode,
    filters: [{ index: 1, name: item.name, quality: item.quality, comparator: "=" }],
});
const loaderFilter = (item: ReturnType<typeof itemRef>, mode: "whitelist" | "blacklist" = "whitelist") => ({
    filter_mode: mode,
    filters: [{ index: 1, name: item.name, quality: item.quality, comparator: "=" }],
});
const extraSection = (base: number): Raw[] => [
    at(base, "infinity-chest", 60.5, -2.5, stock(itemRef("copper-plate"))),
    at(base + 1, "bulk-inserter", 60.5, -1.5, { direction: 0 }),
    at(base + 2, "assembling-machine-3", 60.5, 0.5, { recipe: "copper-cable" }),
    at(base + 3, "bulk-inserter", 60.5, 2.5, { direction: 0 }),
    at(base + 4, "steel-chest", 60.5, 3.5),
];

const run = (entities: Raw[], inputs: Pick<Partial<ImportInputs>, "selection" | "answers"> = {}, wires?: number[][]): ImportBuild => {
    const file = { blueprint: { item: "blueprint", version: 562949958139904, entities, ...(wires ? { wires } : {}) } };
    const text = encodeBlueprintFileBrowser(file as unknown as FactorioBlueprintFile);
    const out = importBlueprint(text, { research: RESEARCH, answers: {}, ...inputs }, DATA);
    if (out.kind !== "build") throw new Error(out.problem);
    return out;
};

const iron = itemRef("iron-plate");
const iron_ore = itemRef("iron-ore");
const copper = itemRef("copper-plate");
const gear = itemRef("iron-gear-wheel");
const uncommon_gear = itemRef("iron-gear-wheel", "uncommon");
const uncommon_iron = itemRef("iron-plate", "uncommon");

type Mover = "inserter" | "loader";
type FilterKind = "none" | "allows" | "blocks";

/** Left-out machine 20 takes iron-plate from belt 101 via inserter or input loader; section machine 10 takes from belt 101. */
function takesBuild(mover: Mover, filter_extra: Raw = {}): Raw[] {
    const belt_and_section: Raw[] = [
        ...beltStrip(101, 0.5, 0.5, 10),
        at(90, "infinity-chest", 0.5, -1.5, stock(iron)),
        at(91, "bulk-inserter", 0.5, -0.5, { direction: 0 }),
        at(11, "bulk-inserter", 7.5, 1.5, { direction: 0 }),
        at(10, "assembling-machine-3", 7.5, 3.5, { recipe: "iron-gear-wheel" }),
        at(12, "bulk-inserter", 7.5, 5.5, { direction: 0 }),
        at(14, "steel-chest", 7.5, 6.5),
    ];
    if (mover === "inserter") {
        return [
            ...belt_and_section,
            at(21, "bulk-inserter", 2.5, 1.5, { direction: 0, ...filter_extra }),
            at(20, "assembling-machine-3", 2.5, 3.5, { recipe: "iron-stick" }),
            at(22, "bulk-inserter", 2.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 2.5, 6.5),
        ];
    }
    // Input loader 121 sits at the east end of belt 101 (x=10.5..11.5) feeding left-out machine 20 at x=13.5
    return [
        ...belt_and_section,
        at(121, "turbo-loader", 11, 0.5, { direction: 4, type: "input", ...filter_extra }),
        at(20, "assembling-machine-3", 13.5, 0.5, { recipe: "iron-stick" }),
        at(22, "bulk-inserter", 13.5, 2.5, { direction: 0 }),
        at(24, "steel-chest", 13.5, 3.5),
    ];
}

/** Left-out machine 3 feeds iron-gear-wheel onto belt 10 via inserter or output loader; section machine 20 takes from belt 10. */
function feedsBuild(mover: Mover, filter_extra: Raw = {}): Raw[] {
    const consumer: Raw[] = [
        ...beltStrip(10, 1.5, 0.5, 8),
        at(21, "bulk-inserter", 4.5, 1.5, { direction: 0 }),
        at(20, "assembling-machine-3", 4.5, 3.5, { recipe: "transport-belt" }),
        at(25, "infinity-chest", 7.5, 3.5, stock(iron)),
        at(26, "bulk-inserter", 6.5, 3.5, { direction: 4 }),
        at(22, "bulk-inserter", 4.5, 5.5, { direction: 0 }),
        at(24, "steel-chest", 4.5, 6.5),
    ];
    if (mover === "inserter") {
        return [
            at(1, "infinity-chest", -1.5, -4.5, stock(iron)),
            at(2, "bulk-inserter", -1.5, -3.5, { direction: 0 }),
            at(3, "assembling-machine-3", 2.5, -2.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", 2.5, -0.5, { direction: 0, ...filter_extra }),
            at(5, "infinity-chest", 5.5, -2.5, stock(iron)),
            at(6, "bulk-inserter", 4.5, -2.5, { direction: 4 }),
            ...consumer,
        ];
    }
    return [
        at(1, "infinity-chest", -5.5, 0.5, stock(iron)),
        at(2, "bulk-inserter", -4.5, 0.5, { direction: 12 }),
        at(3, "assembling-machine-3", -2.5, 0.5, { recipe: "iron-gear-wheel" }),
        at(6, "turbo-loader", 0, 0.5, { direction: 4, type: "output", ...filter_extra }),
        ...consumer,
    ];
}

describe("section shared supply notes (belts only)", () => {
    it("separates fixed takers, fixed feeders and open-recipe takers on the same belt", () => {
        // One fixed taker (20) + one wired open-recipe taker (30) on Belt 1
        const fixed_and_open_takers = [
            ...takesBuild("inserter"),
            ...beltStrip(111, 10.5, 0.5, 4),
            at(31, "bulk-inserter", 12.5, 1.5, { direction: 0 }),
            at(30, "assembling-machine-3", 12.5, 3.5, { recipe: "pipe", control_behavior: { set_recipe: true } }),
            at(32, "bulk-inserter", 12.5, 5.5, { direction: 0 }),
            at(34, "steel-chest", 12.5, 6.5),
            at(99, "constant-combinator", 15.5, 3.5),
        ];
        expect(run(fixed_and_open_takers, { selection: [10] }, [[30, 1, 99, 1]]).shared_supply).toEqual([
            { line: 101, place: 1, feeders: [], takers: [20], open_takers: [30] },
        ]);

        // Fixed feeder (3) + open-recipe taker (30) on Belt 1
        const feeder_and_open_taker = [
            at(1, "infinity-chest", -2.5, -2.5, stock(iron)),
            at(2, "bulk-inserter", -2.5, -1.5, { direction: 0 }),
            at(3, "assembling-machine-3", -2.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", -2.5, 2.5, { direction: 0 }),
            ...beltStrip(100, -2.5, 3.5, 12),
            at(21, "bulk-inserter", 2.5, 4.5, { direction: 0 }),
            at(20, "assembling-machine-3", 2.5, 6.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 5.5, 6.5, stock(iron)),
            at(26, "bulk-inserter", 4.5, 6.5, { direction: 4 }),
            at(22, "bulk-inserter", 2.5, 8.5, { direction: 0 }),
            at(24, "steel-chest", 2.5, 9.5),
            at(31, "bulk-inserter", 7.5, 4.5, { direction: 0 }),
            at(30, "assembling-machine-3", 7.5, 6.5, { recipe: "transport-belt", control_behavior: { set_recipe: true } }),
            at(32, "bulk-inserter", 7.5, 8.5, { direction: 0 }),
            at(34, "steel-chest", 7.5, 9.5),
            at(99, "constant-combinator", 10.5, 6.5),
        ];
        expect(run(feeder_and_open_taker, { selection: [20] }, [[30, 1, 99, 1]]).shared_supply).toEqual([
            { line: 100, place: 1, feeders: [3], takers: [], open_takers: [30] },
        ]);
    });

    it("does not name a feeder when the section takes that item from a chest instead of the belt, or when it feeds a lane the section does not take", () => {
        // Gears come from chest 25 while Belt 1 carries only iron-plate on lane 2 (lane 1 empty)
        const gears_from_chest = [
            ...feedsBuild("loader").map(e => e.entity_number === 25 ? at(25, "infinity-chest", 7.5, 3.5, stock(gear)) : e),
            at(90, "infinity-chest", 2.5, -1.5, stock(iron)),
            at(91, "bulk-inserter", 2.5, -0.5, { direction: 0 }),
        ];
        expect(run(gears_from_chest, { selection: [20] }).shared_supply).toBeUndefined();

        // Belt 1 carries copper-plate on lane 1 (not taken by section) and iron-plate on lane 2 (taken by section).
        // Left-out furnace 3 drops iron-plate onto lane 1 (north lane, via south inserter facing south), NOT lane 2.
        const wrong_lane_feeder = [
            ...beltStrip(10, 0.5, 0.5, 10),
            // Iron-plate onto lane 2 (south lane, from north inserter facing north)
            at(90, "infinity-chest", 0.5, -1.5, stock(iron)),
            at(91, "bulk-inserter", 0.5, -0.5, { direction: 0 }),
            // Copper-plate onto lane 1 (north lane, from south inserter facing south)
            at(92, "infinity-chest", 0.5, 2.5, stock(copper)),
            at(93, "bulk-inserter", 0.5, 1.5, { direction: 8 }),
            // Left-out furnace 3 drops iron-plate onto lane 1 (north lane, from south inserter facing south)
            at(1, "infinity-chest", 3.5, 6.5, stock(iron_ore)),
            at(2, "bulk-inserter", 3.5, 5.5, { direction: 8 }),
            at(3, "electric-furnace", 3.5, 3.5),
            at(4, "bulk-inserter", 3.5, 1.5, { direction: 8 }),
            // Section machine 20 takes iron-plate from Belt 1 (lane 2 only; lane 1 is answered copper-plate)
            at(21, "bulk-inserter", 7.5, -0.5, { direction: 8 }),
            at(20, "assembling-machine-3", 7.5, -2.5, { recipe: "iron-gear-wheel" }),
            at(22, "bulk-inserter", 7.5, -4.5, { direction: 8 }),
            at(24, "steel-chest", 7.5, -5.5),
        ];
        expect(run(wrong_lane_feeder, { selection: [20], answers: { "lane-item:10:1": copper } }).shared_supply).toBeUndefined();
    });

    it("lists one machine in both feeders and takers when it both takes from and feeds the same belt", () => {
        // Belt 100 carries iron-plate on lane 2 (from outside) and iron-gear-wheel on lane 1 (from left-out machine 3).
        // Machine 3 takes iron-plate from belt 100 and drops iron-gear-wheel onto belt 100 upstream of section machine 20.
        const self_feed_and_take = [
            ...beltStrip(100, 0.5, 0.5, 12),
            at(4, "bulk-inserter", 3.5, 1.5, { direction: 0 }),
            at(5, "bulk-inserter", 4.5, 1.5, { direction: 8 }),
            at(3, "assembling-machine-3", 3.5, 3.5, { recipe: "iron-gear-wheel" }),
            at(21, "bulk-inserter", 8.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 8.5, 3.5, { recipe: "transport-belt" }),
            at(22, "bulk-inserter", 8.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 8.5, 6.5),
        ];
        expect(run(self_feed_and_take, { selection: [20], answers: { "lane-item:100:2": iron } }).shared_supply).toEqual([
            { line: 100, place: 1, feeders: [3], takers: [3], open_takers: [] },
        ]);
    });

    it.each<{ role: "takes" | "feeds"; mover: Mover; filter: FilterKind }>([
        { role: "takes", mover: "inserter", filter: "none" },
        { role: "takes", mover: "inserter", filter: "allows" },
        { role: "takes", mover: "inserter", filter: "blocks" },
        { role: "takes", mover: "loader", filter: "none" },
        { role: "takes", mover: "loader", filter: "allows" },
        { role: "takes", mover: "loader", filter: "blocks" },
        { role: "feeds", mover: "inserter", filter: "none" },
        { role: "feeds", mover: "inserter", filter: "allows" },
        { role: "feeds", mover: "inserter", filter: "blocks" },
        { role: "feeds", mover: "loader", filter: "none" },
        { role: "feeds", mover: "loader", filter: "allows" },
        { role: "feeds", mover: "loader", filter: "blocks" },
    ])("$role via $mover (filter: $filter)", ({ role, mover, filter }) => {
        const target_item = role === "takes" ? iron : gear;
        const filter_extra = filter === "none" ? {}
            : mover === "inserter"
                ? inserterFilter(filter === "allows" ? target_item : copper)
                : loaderFilter(filter === "allows" ? target_item : copper);
        if (role === "takes") {
            const build = run(takesBuild(mover, filter_extra), { selection: [10] });
            expect(build.shared_supply).toEqual(
                filter === "blocks" ? undefined : [{ line: 101, place: 1, feeders: [], takers: [20], open_takers: [] }],
            );
            return;
        }
        const build = run(feedsBuild(mover, filter_extra), {
            selection: [20],
            answers: { "lane-item:10:1": gear, "lane-item:10:2": gear },
        });
        expect(build.shared_supply).toEqual(
            filter === "blocks" ? undefined : [{ line: 10, place: 1, feeders: [3], takers: [], open_takers: [] }],
        );
    });

    it("names upstream and downstream takers once per belt, and lists both feeders and takers on one belt", () => {
        const entities = [
            ...beltStrip(101, 0.5, 0.5, 14),
            at(90, "infinity-chest", 0.5, -1.5, stock(iron)),
            at(91, "bulk-inserter", 0.5, -0.5, { direction: 0 }),
            at(21, "bulk-inserter", 2.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 2.5, 3.5, { recipe: "iron-stick" }),
            at(22, "bulk-inserter", 2.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 2.5, 6.5),
            at(11, "bulk-inserter", 7.5, 1.5, { direction: 0 }),
            at(10, "assembling-machine-3", 7.5, 3.5, { recipe: "iron-gear-wheel" }),
            at(12, "bulk-inserter", 7.5, 5.5, { direction: 0 }),
            at(14, "steel-chest", 7.5, 6.5),
            at(31, "bulk-inserter", 12.5, 1.5, { direction: 0 }),
            at(30, "assembling-machine-3", 12.5, 3.5, { recipe: "pipe" }),
            at(32, "bulk-inserter", 12.5, 5.5, { direction: 0 }),
            at(34, "steel-chest", 12.5, 6.5),
        ];
        expect(run(entities).shared_supply).toBeUndefined();
        expect(run(entities, { selection: [10] }).shared_supply).toEqual([
            { line: 101, place: 1, feeders: [], takers: [20, 30], open_takers: [] },
        ]);
        expect(run(entities, { selection: [20] }).shared_supply).toEqual([
            { line: 101, place: 1, feeders: [], takers: [10, 30], open_takers: [] },
        ]);

        const feed_and_take = [
            at(1, "infinity-chest", -2.5, -2.5, stock(iron)),
            at(2, "bulk-inserter", -2.5, -1.5, { direction: 0 }),
            at(3, "assembling-machine-3", -2.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", -2.5, 2.5, { direction: 0 }),
            ...beltStrip(100, -2.5, 3.5, 12),
            at(21, "bulk-inserter", 2.5, 4.5, { direction: 0 }),
            at(20, "assembling-machine-3", 2.5, 6.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 5.5, 6.5, stock(iron)),
            at(26, "bulk-inserter", 4.5, 6.5, { direction: 4 }),
            at(22, "bulk-inserter", 2.5, 8.5, { direction: 0 }),
            at(24, "steel-chest", 2.5, 9.5),
            at(31, "bulk-inserter", 7.5, 4.5, { direction: 0 }),
            at(30, "assembling-machine-3", 7.5, 6.5, { recipe: "transport-belt" }),
            at(35, "infinity-chest", 10.5, 6.5, stock(iron)),
            at(36, "bulk-inserter", 9.5, 6.5, { direction: 4 }),
            at(32, "bulk-inserter", 7.5, 8.5, { direction: 0 }),
            at(34, "steel-chest", 7.5, 9.5),
        ];
        expect(run(feed_and_take, { selection: [20] }).shared_supply).toEqual([
            { line: 100, place: 1, feeders: [3], takers: [30], open_takers: [] },
        ]);
    });

    it("does not name a feeder that puts items down only after the section's last pickup", () => {
        const after_pickup_inserter = [
            at(90, "infinity-chest", 1.5, -1.5, stock(gear)),
            at(91, "bulk-inserter", 1.5, -0.5, { direction: 0 }),
            ...beltStrip(10, 1.5, 0.5, 11),
            at(21, "bulk-inserter", 4.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 4.5, 3.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 7.5, 3.5, stock(iron)),
            at(26, "bulk-inserter", 6.5, 3.5, { direction: 4 }),
            at(22, "bulk-inserter", 4.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 4.5, 6.5),
            at(1, "infinity-chest", 10.5, -4.5, stock(iron)),
            at(2, "bulk-inserter", 10.5, -3.5, { direction: 0 }),
            at(3, "assembling-machine-3", 10.5, -2.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", 10.5, -0.5, { direction: 0 }),
        ];
        expect(run(after_pickup_inserter, { selection: [20] }).shared_supply).toBeUndefined();

        const after_pickup_loader = [
            at(90, "infinity-chest", 1.5, -1.5, stock(gear)),
            at(91, "bulk-inserter", 1.5, -0.5, { direction: 0 }),
            ...beltStrip(10, 1.5, 0.5, 11),
            at(21, "bulk-inserter", 4.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 4.5, 3.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 7.5, 3.5, stock(iron)),
            at(26, "bulk-inserter", 6.5, 3.5, { direction: 4 }),
            at(22, "bulk-inserter", 4.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 4.5, 6.5),
            at(1, "infinity-chest", 10.5, -6.5, stock(iron)),
            at(2, "bulk-inserter", 10.5, -5.5, { direction: 0 }),
            at(3, "assembling-machine-3", 10.5, -3.5, { recipe: "iron-gear-wheel" }),
            at(6, "turbo-loader", 10.5, -1, { direction: 8, type: "output" }),
        ];
        expect(run(after_pickup_loader, { selection: [20] }).shared_supply).toBeUndefined();
    });

    it("puts a taking machine with an open circuit recipe in open_takers (the only 'may') and stays silent when blocked", () => {
        for (const mover of ["inserter", "loader"] as const) {
            const open_entities = [
                ...takesBuild(mover).map(e => e.entity_number === 20 ? { ...e, control_behavior: { set_recipe: true } } : e),
                at(99, "constant-combinator", 5.5, 3.5),
                ...extraSection(200),
            ];
            const section = run(open_entities, { selection: [10] }, [[20, 1, 99, 1]]);
            expect(section.missing_circuit_recipes).toBeUndefined();
            expect(section.shared_supply).toEqual([
                { line: 101, place: 1, feeders: [], takers: [], open_takers: [20] },
            ]);

            const blocked_entities = [
                ...takesBuild(mover, mover === "inserter" ? inserterFilter(copper) : loaderFilter(copper))
                    .map(e => e.entity_number === 20 ? { ...e, control_behavior: { set_recipe: true } } : e),
                at(99, "constant-combinator", 5.5, 3.5),
                ...extraSection(200),
            ];
            expect(run(blocked_entities, { selection: [10] }, [[20, 1, 99, 1]]).shared_supply).toBeUndefined();
        }
    });

    it("follows an unfiltered splitter for feeders, and stays silent for every uncertain or out-of-scope case", () => {
        const throughSplitter = (splitter_extra: Raw = {}): Raw[] => [
            at(1, "infinity-chest", -5.5, 0.5, stock(iron)),
            at(2, "bulk-inserter", -4.5, 0.5, { direction: 12 }),
            at(3, "assembling-machine-3", -2.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(6, "turbo-loader", 0, 0.5, { direction: 4, type: "output" }),
            ...beltStrip(10, 1.5, 0.5, 2),
            at(15, "turbo-splitter", 3.5, 1, { direction: 4, ...splitter_extra }),
            ...beltStrip(30, 4.5, 0.5, 4),
            at(21, "bulk-inserter", 6.5, -0.5, { direction: 8 }),
            at(20, "assembling-machine-3", 6.5, -2.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 9.5, -2.5, stock(iron)),
            at(26, "bulk-inserter", 8.5, -2.5, { direction: 4 }),
            at(22, "bulk-inserter", 6.5, -4.5, { direction: 8 }),
            at(24, "steel-chest", 6.5, -5.5),
        ];
        expect(run(throughSplitter(), { selection: [20], answers: { "lane-item:30:1": gear, "lane-item:30:2": gear } }).shared_supply).toEqual([
            { line: 30, place: 1, feeders: [3], takers: [], open_takers: [] },
        ]);

        // Silent 1: splitter with a filter
        expect(run(
            throughSplitter({ output_priority: "left", filter: { name: "iron-gear-wheel", quality: "normal", comparator: "=" } }),
            { selection: [20], answers: { "lane-item:30:1": gear, "lane-item:30:2": gear } },
        ).shared_supply).toBeUndefined();

        // Silent 2: filter set by a circuit (wired inserter & wired loader)
        const wired_taker = [...takesBuild("inserter", { control_behavior: { circuit_set_filters: true } }), at(99, "constant-combinator", 4.5, 1.5)];
        expect(run(wired_taker, { selection: [10] }, [[21, 1, 99, 1]]).shared_supply).toBeUndefined();
        const wired_feeder = [...feedsBuild("loader", { control_behavior: { circuit_set_filters: true } }), at(99, "constant-combinator", 0.5, -1.5)];
        expect(run(wired_feeder, { selection: [20], answers: { "lane-item:10:1": gear, "lane-item:10:2": gear } }, [[6, 1, 99, 1]]).shared_supply).toBeUndefined();

        // Silent 3: unreadable filter (inexact comparator)
        const inexact_taker = takesBuild("inserter", {
            use_filters: true,
            filter_mode: "whitelist",
            filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: ">=" }],
        });
        expect(run(inexact_taker, { selection: [10] }).shared_supply).toBeUndefined();
        const inexact_loader = feedsBuild("loader", {
            filter_mode: "whitelist",
            filters: [{ index: 1, name: "iron-gear-wheel", quality: "normal", comparator: ">=" }],
        });
        expect(run(inexact_loader, { selection: [20], answers: { "lane-item:10:1": gear, "lane-item:10:2": gear } }).shared_supply).toBeUndefined();

        // Silent 4: way over a chest (machine -> inserter -> steel-chest -> output loader -> belt)
        const over_chest = [
            at(1, "infinity-chest", -5.5, 0.5, stock(iron)),
            at(2, "bulk-inserter", -4.5, 0.5, { direction: 12 }),
            at(3, "assembling-machine-3", -2.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", -0.5, 0.5, { direction: 12 }),
            at(5, "steel-chest", 0.5, 0.5),
            at(6, "turbo-loader", 2, 0.5, { direction: 4, type: "output" }),
            ...beltStrip(10, 3.5, 0.5, 6),
            at(21, "bulk-inserter", 6.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 6.5, 3.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 9.5, 3.5, stock(iron)),
            at(26, "bulk-inserter", 8.5, 3.5, { direction: 4 }),
            at(22, "bulk-inserter", 6.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 6.5, 6.5),
        ];
        expect(run(over_chest, { selection: [20], answers: { "lane-item:10:1": gear, "lane-item:10:2": gear } }).shared_supply).toBeUndefined();

        // Silent 5: upgrade by quality modules (normal gear assembler with quality module 3 feeding uncommon transport-belt section)
        const quality_upgrade = feedsBuild("loader").map(e =>
            e.entity_number === 3 ? { ...e, items: [{ id: { name: "quality-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } }] }
                : e.entity_number === 20 ? { ...e, recipe_quality: "uncommon" }
                    : e.entity_number === 25 ? at(25, "infinity-chest", 7.5, 3.5, stock(uncommon_iron))
                        : e,
        );
        expect(run(quality_upgrade, { selection: [20], answers: { "lane-item:10:1": uncommon_gear, "lane-item:10:2": uncommon_gear } }).shared_supply).toBeUndefined();
    });

    it("emits no note when sections are independent, share only an output belt, or use different items on one belt", () => {
        const shared_output = [
            at(1, "infinity-chest", 0.5, -2.5, stock(iron)),
            at(2, "bulk-inserter", 0.5, -1.5, { direction: 0 }),
            at(3, "assembling-machine-3", 0.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", 0.5, 2.5, { direction: 0 }),
            ...beltStrip(10, 0.5, 3.5, 10),
            at(21, "infinity-chest", 6.5, -2.5, stock(copper)),
            at(22, "bulk-inserter", 6.5, -1.5, { direction: 0 }),
            at(23, "assembling-machine-3", 6.5, 0.5, { recipe: "copper-cable" }),
            at(24, "bulk-inserter", 6.5, 2.5, { direction: 0 }),
        ];
        expect(run(shared_output, { selection: [3] }).shared_supply).toBeUndefined();

        const different_items = takesBuild("inserter").map(e =>
            e.entity_number === 20 ? { ...e, recipe: "copper-cable" } : e,
        );
        expect(run(different_items, { selection: [10] }).shared_supply).toBeUndefined();
    });
});
