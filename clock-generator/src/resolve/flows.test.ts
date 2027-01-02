// Stated lane items (including empty lanes) and stated burner fuels count in the flows, proven contradictions stop the clock, and clearing restores the old state.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, buildOf, encode, importOf, readStored, type RawEntity } from "../../tests/import/layout-builds";
import { CABLE, GEAR, GEARS, IRON, ORE } from "../../tests/import/made-builds";
import { setBeltAdditions, setEntityAdditions } from "../build/edits/additions";
import type { StoredBuild } from "../build/build";
import { validateInserterCoverage } from "../config/inserter-coverage-validator";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef, recipeRef } from "../data/item-ref";
import type { ImportInputs, ImportQuestion } from "../import/outcome";
import type { LayoutBuildRead } from "../layout-build/read";
import { editDataOf } from "../stored-build/edit-data";
import { storedBuildOfPaste } from "../stored-build/of-paste";
import { readStoredBuild } from "../stored-build/read";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const ENGINE = path.resolve(__dirname, "../..");
const json = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ENGINE, rel), "utf8")) as T;
const DATA = json<FactorioData>("resources/data-filtered.json");
const EDIT_DATA = editDataOf(DATA);
const ALL_RESEARCH = json<ImportInputs["research"]>("src/import/fixtures/parts/all-research.json");

const COAL = itemRef("coal");
const SOLID_FUEL = itemRef("solid-fuel");
const NUTRIENTS = itemRef("nutrients");
const BIOFLUX = itemRef("bioflux");
const LEGENDARY_COAL = itemRef("coal", "legendary");

function laneQuestion(read: LayoutBuildRead, key: string): ImportQuestion | undefined {
    return read.questions.find((q): q is ImportQuestion => q.kind === "lane-item" && q.key === key);
}

function readOf(build: StoredBuild): LayoutBuildRead {
    const outcome = readStoredBuild(structuredClone(build), DATA);
    if (outcome.kind !== "read") throw new Error("reason" in outcome ? outcome.reason : outcome.problem);
    return outcome;
}

const configOf = (read: LayoutBuildRead) => {
    if (read.status !== "ready") throw new Error(`expected ready build, got partial: ${read.missing.map(m => m.kind).join(", ")}`);
    return read.config;
};

function edit(stored: StoredBuild, fn: ReturnType<typeof setBeltAdditions> | ReturnType<typeof setEntityAdditions>): StoredBuild {
    const outcome = fn(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

function storedOf(entities: readonly RawEntity[], inputs: Partial<ImportInputs> = {}, items_per_second = 1): StoredBuild {
    const text = encode(blueprintOf(entities));
    const full_inputs: ImportInputs = { research: ALL_RESEARCH, answers: {}, setpoint: { copies: 1 }, ...inputs };
    const paste = importOf(text, full_inputs);
    const stored = storedBuildOfPaste(text, full_inputs, paste, DATA, { items_per_second });
    if ("kind" in stored) throw new Error(stored.problem);
    return stored;
}

describe("stated lane items count in the flows", () => {
    it("changes an unasked lane, drives a furnace recipe and output belt, matches the blueprint-fed control, and restores when cleared", () => {
        // Belt 31-37 feeds a gear assembler (1 taker: iron-plate, so belt 31 is unasked) AND an electric furnace (20) dropping onto belt 51-53.
        const with_input: RawEntity[] = [
            ...GEARS,
            at(35, "turbo-transport-belt", 3.5, -1.5, { direction: 4 }),
            at(36, "turbo-transport-belt", 4.5, -1.5, { direction: 4 }),
            at(37, "turbo-transport-belt", 5.5, -1.5, { direction: 4 }),
            at(20, "electric-furnace", 5.5, 1.5),
            arm(21, 5.5, -0.5),
            arm(22, 5.5, 3.5),
            ...belts(51, 3, 4.5, 4.5),
        ];
        const base = storedOf(with_input, { setpoint: { item: GEAR, copies: 1 } });
        const base_read = readOf(base);
        // Without a statement, unasked belt 31 is only inferred from takers after the fixed point, so furnace 20 has no recipe yet.
        expect(base_read.build.machines.find(m => m.prototype === "electric-furnace")).toBeUndefined();
        expect(base_read.questions.map(q => q.key)).toEqual(["lane-item:51:1", "lane-item:51:2"]);

        // Control: an infinity chest drops iron-ore onto belt 31 via an inserter.
        const control = readOf(storedOf([
            ...with_input,
            at(80, "infinity-chest", -0.5, -3.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(81, -0.5, -2.5),
        ], { setpoint: { item: GEAR, copies: 1 } }));
        expect(control.build.machines.find(m => m.prototype === "electric-furnace")?.recipe).toEqual(recipeRef("iron-plate"));
        expect(control.questions).toEqual([]);

        // Stating iron-ore on unasked belt 31 gives furnace 20 recipe iron-plate, puts iron-plate on belt 51, and closes belt 51's questions.
        const stated_build = edit(base, setBeltAdditions(31, { lane_1: { item: ORE }, lane_2: { item: ORE } }));
        const stated = readOf(stated_build);
        expect(unusedOf(stated)).toEqual([]);
        expect(stated.questions).toEqual([]);
        expect(stated.build.stated_contradictions).toBeUndefined();
        expect(stated.build.machines.find(m => m.prototype === "electric-furnace")?.recipe).toEqual(control.build.machines.find(m => m.prototype === "electric-furnace")?.recipe);
        expect(stated.build.belts.find(b => b.id === stated.numbers.belts[51])?.lanes[1].ingredient).toEqual(IRON);

        // Clearing restores the original build.
        const cleared = readOf(edit(stated_build, setBeltAdditions(31, { lane_1: { item: undefined }, lane_2: { item: undefined } })));
        expect(cleared.build.machines).toEqual(base_read.build.machines);
        expect(cleared.questions).toEqual(base_read.questions);
    });

    it("propagates stated items downstream through unfiltered priority splitters, filtered splitters and undergrounds", () => {
        // Belt 31-35 (with gear assembler pickup from GEARS) feeds unfiltered priority splitter 60 -> belt 61-63 -> electric furnace 70 -> output belt 80-82.
        const priority_split_layout: RawEntity[] = [
            ...GEARS,
            at(35, "turbo-transport-belt", 3.5, -1.5, { direction: 4 }),
            at(60, "turbo-splitter", 4.5, -1, { direction: 4, input_priority: "left", output_priority: "left" }),
            ...belts(61, 3, 5.5, -1.5),
            at(70, "electric-furnace", 7.5, 1.5),
            arm(71, 7.5, -0.5),
            arm(72, 7.5, 3.5),
            ...belts(80, 3, 6.5, 4.5),
        ];
        const base = storedOf(priority_split_layout, { setpoint: { item: GEAR, copies: 1 } });
        const control = readOf(storedOf([
            ...priority_split_layout,
            at(90, "infinity-chest", -0.5, -3.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(91, -0.5, -2.5),
        ], { setpoint: { item: GEAR, copies: 1 } }));
        expect(control.build.machines.find(m => m.prototype === "electric-furnace")?.recipe).toEqual(recipeRef("iron-plate"));
        expect(control.questions).toEqual([]);

        const stated = readOf(edit(base, setBeltAdditions(31, { lane_1: { item: null }, lane_2: { item: ORE } })));
        expect(stated.questions).toEqual([]);
        expect(stated.build.machines.find(m => m.prototype === "electric-furnace")?.recipe).toEqual(recipeRef("iron-plate"));
        expect(stated.build.belts.find(b => b.id === stated.numbers.belts[61])?.lanes.map(l => l.ingredient)).toEqual([null, ORE]);
        expect(stated.build.belts.find(b => b.id === stated.numbers.belts[80])?.lanes[1].ingredient).toEqual(IRON);

        // Local statements on downstream belt 61 override upstream stated items rather than leaking ore through.
        const COPPER_ORE = itemRef("copper-ore");
        const stated_upstream = edit(base, setBeltAdditions(31, { lane_1: { item: null }, lane_2: { item: ORE } }));
        const emptied_downstream = readOf(edit(stated_upstream, setBeltAdditions(61, { lane_2: { item: null } })));
        expect(emptied_downstream.build.machines.find(m => m.prototype === "electric-furnace")).toBeUndefined();
        expect(emptied_downstream.questions.map(q => q.key)).toEqual(["lane-item:80:1", "lane-item:80:2"]);
        const copper_downstream = readOf(edit(stated_upstream, setBeltAdditions(61, { lane_1: { item: null }, lane_2: { item: COPPER_ORE } })));
        expect(copper_downstream.build.machines.find(m => m.prototype === "electric-furnace")?.recipe).toEqual(recipeRef("copper-plate"));
        expect(copper_downstream.questions).toEqual([]);

        // Stating an active rowless input splitter (60) empty against a proven chest drop stops the clock with no unused entry.
        const chest_control_build = storedOf([
            ...priority_split_layout,
            at(90, "infinity-chest", -0.5, -3.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(91, -0.5, -2.5),
        ], { setpoint: { item: GEAR, copies: 1 } });
        const splitter_empty = readOf(edit(chest_control_build, setBeltAdditions(60, { lane_2: { item: null } })));
        expect(splitter_empty.status).toBe("partial");
        expect(unusedOf(splitter_empty)).toEqual([]);
        expect(splitter_empty.build.stated_contradictions).toEqual([{
            entity_number: 60,
            lane: 2,
            field: "item",
            value: null,
            reason: `Belt ${splitter_empty.numbers.belts[60]}, lane 2 is stated as empty, but the build puts iron ore onto it.`,
        }]);

        // Filtered priority splitter + underground belt: iron-ore goes left through underground to furnace 20, copper-ore goes right to furnace 30.
        const filtered_and_under: RawEntity[] = [
            ...belts(10, 2, 0.5, 0.5),
            at(15, "turbo-splitter", 2.5, 1, { direction: 4, output_priority: "left", filter: { name: "iron-ore", quality: "normal", comparator: "=" } }),
            at(16, "turbo-underground-belt", 3.5, 0.5, { direction: 4, type: "input" }),
            at(17, "turbo-underground-belt", 5.5, 0.5, { direction: 4, type: "output" }),
            at(18, "turbo-transport-belt", 6.5, 0.5, { direction: 4 }),
            at(20, "electric-furnace", 6.5, -2.5),
            arm(21, 6.5, -0.5, { direction: 8 }),
            arm(22, 6.5, -4.5, { direction: 8 }),
            ...belts(25, 2, 6.5, -5.5),
            ...belts(31, 3, 3.5, 1.5),
            at(35, "electric-furnace", 5.5, 4.5),
            arm(36, 5.5, 2.5),
            arm(37, 5.5, 6.5),
            ...belts(40, 2, 5.5, 7.5),
        ];
        const split_base = storedOf(filtered_and_under, { setpoint: { item: IRON, copies: 1 } });
        const split_stated = readOf(edit(split_base, setBeltAdditions(10, { lane_1: { item: ORE }, lane_2: { item: COPPER_ORE } })));
        expect(split_stated.questions).toEqual([]);
        expect(unusedOf(split_stated)).toEqual([]);
        const recipes = Object.fromEntries(split_stated.build.machines.map(m => [
            split_stated.build.entities.find(e => e.row?.list === "machines" && e.row.id === m.id)!.entity_number,
            m.recipe.name,
        ]));
        expect(recipes).toEqual({ 20: "iron-plate", 35: "copper-plate" });
    });

    it("drives chest contents and a belt-fed infinity chest from a stated item, and closes a paired-lane question", () => {
        // Belt 10-12 (closed mouth) feeds a belt-fed infinity chest (23) and a steel chest (25).
        const chest_build = storedOf([
            at(1, "steel-chest", 19.5, 5.5),
            ...belts(10, 3, 20.5, 5.5),
            arm(22, 21.5, 6.5),
            at(23, "infinity-chest", 21.5, 7.5, { infinity_settings: { remove_unfiltered_items: false } }),
            arm(24, 22.5, 6.5),
            at(25, "steel-chest", 22.5, 7.5),
        ]);
        expect(readOf(chest_build).questions.map(q => q.key)).toEqual(["lane-item:10:1", "lane-item:10:2"]);
        const stated = edit(chest_build, setBeltAdditions(10, { lane_1: { item: IRON } }));
        const read = readOf(stated);
        expect(read.questions).toEqual([]);
        expect(unusedOf(read)).toEqual([]);
        expect(read.build.chests.find(c => c.id === read.numbers.chests[25])).toMatchObject({ type: "buffer-chest", item_filter: IRON });
        expect(read.build.chests.find(c => c.id === read.numbers.chests[23])).toMatchObject({ type: "infinity-chest" });
        const cleared = readOf(edit(stated, setBeltAdditions(10, { lane_1: { item: undefined } })));
        expect(cleared.questions.map(q => q.key)).toEqual(["lane-item:10:1", "lane-item:10:2"]);

        // Two-ingredient machine: stating only lane 1 fills lane 2 and closes both lane questions.
        const two_build = storedOf([
            at(9, "assembling-machine-3", 11.5, 1.5, { recipe: "electronic-circuit" }),
            ...belts(51, 4, 9.5, -1.5),
            arm(56, 11.5, -0.5),
        ], { setpoint: { item: itemRef("electronic-circuit"), copies: 1 } });
        expect(readOf(two_build).questions.map(q => q.key)).toEqual(["lane-item:51:1", "lane-item:51:2"]);
        const one_stated = edit(two_build, setBeltAdditions(51, { lane_1: { item: IRON } }));
        const filled = readOf(one_stated);
        expect(filled.questions).toEqual([]);
        expect(filled.build.belts[0].lanes.map(l => l.ingredient)).toEqual([IRON, CABLE]);
        const cleared_two = readOf(edit(one_stated, setBeltAdditions(51, { lane_1: { item: undefined } })));
        expect(cleared_two.questions.map(q => q.key)).toEqual(["lane-item:51:1", "lane-item:51:2"]);
    });
});

describe("lanes stated as empty count in the flows", () => {
    it("empties one lane without wiping the other on a 1-taker belt, removes the row when both are empty, and restores when cleared", () => {
        const base = storedOf(GEARS, { setpoint: { item: GEAR, copies: 1 } });
        const base_read = readOf(base);

        // Stating lane 1 as iron-plate on a 1-taker belt keeps lane 2 as iron-plate.
        const confirm_one = readOf(edit(base, setBeltAdditions(31, { lane_1: { item: IRON } })));
        expect(confirm_one.build.belts[0].lanes.map(l => l.ingredient)).toEqual([IRON, IRON]);
        expect(unusedOf(confirm_one)).toEqual([]);

        // Stating lane 1 as empty leaves lane 2 carrying iron-plate and paints lane 1 empty in belt_tiles.
        const one_empty_build = edit(base, setBeltAdditions(31, { lane_1: { item: null } }));
        const one_empty = readOf(one_empty_build);
        expect(one_empty.build.belts[0].lanes.map(l => l.ingredient)).toEqual([null, IRON]);
        expect(one_empty.belt_tiles.find(t => t.entity_number === 31)?.lanes).toEqual([{ items: [] }, { items: [IRON] }]);
        expect(unusedOf(one_empty)).toEqual([]);
        expect(one_empty.build.stated_contradictions).toBeUndefined();

        // Stating both lanes empty leaves the input belt without a row (belt-left-out:no-item), with neither addition unused.
        const both_empty_build = edit(one_empty_build, setBeltAdditions(31, { lane_2: { item: null } }));
        const both_empty = readOf(both_empty_build);
        expect(both_empty.build.belts.find(b => b.id === both_empty.numbers.belts[31])).toBeUndefined();
        expect(both_empty.build.notes).toContainEqual(expect.objectContaining({ code: "belt-left-out:no-item", entity_number: 31 }));
        expect(unusedOf(both_empty)).toEqual([]);

        // Clearing both restores the original build.
        const cleared = readOf(edit(both_empty_build, setBeltAdditions(31, { lane_1: { item: undefined }, lane_2: { item: undefined } })));
        expect(cleared.build.belts).toEqual(base_read.build.belts);
        expect(cleared.build.inserters).toEqual(base_read.build.inserters);
    });

    it("keeps a paste with an answered lane and one taker reading as before", () => {
        // Rocket silo with a quality-filtered pickup has 1 taker candidate and asks both lanes (`filtered_silo`);
        // answering lane 1 with that item settles lane 2 to empty (`other-lane`) and closes both questions.
        const silo_paste = encode(blueprintOf([
            at(1, "rocket-silo", 4.5, 4.5),
            ...belts(10, 4, 2.5, -1.5),
            arm(15, 4.5, -0.5, { use_filters: true, filter_mode: "whitelist", filters: [{ index: 1, name: "iron-plate", quality: "legendary", comparator: "=" }] }),
        ]));
        const legendary_iron = itemRef("iron-plate", "legendary");
        const open = importOf(silo_paste, { research: ALL_RESEARCH, answers: {}, setpoint: { copies: 1 } });
        expect(open.questions.map(q => q.key)).toEqual(["lane-item:10:1", "lane-item:10:2"]);
        const answered = importOf(silo_paste, { research: ALL_RESEARCH, answers: { "lane-item:10:1": legendary_iron }, setpoint: { copies: 1 } });
        expect(answered.questions).toEqual([]);
        expect(answered.belts[0].lanes.map(l => l.ingredient)).toEqual([legendary_iron, null]);
    });
});

describe("stated burner fuels count in the flows without proving supply", () => {
    it("narrows burner fuel question candidates and suggestion without auto-answering, preserves missing-fuel checks, and restores when cleared", () => {
        // Stone furnace (1) receives iron-ore on belt 10-14 lane 2 from chest (2), takes from belt 10-14 via inserter (22),
        // and outputs iron-plate to a gear assembler (24) so its recipe is known even when coal is also on belt 10-14.
        const furnace_layout: RawEntity[] = [
            at(1, "stone-furnace", 5, 3),
            at(2, "infinity-chest", 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(3, 1.5, -0.5),
            ...belts(10, 5, 1.5, 0.5),
            arm(22, 4.5, 1.5, { direction: 0 }),
            arm(23, 4.5, 4.5, { direction: 0 }),
            at(24, "assembling-machine-3", 5.5, 6.5, { recipe: "iron-gear-wheel" }),
        ];
        const base = storedOf(furnace_layout, { setpoint: { item: GEAR, copies: 1 } });
        const base_read = readOf(base);
        const base_q = laneQuestion(base_read, "lane-item:10:1")!;
        expect(base_q.reason).toBe("fuel");
        expect(base_q.candidates.length).toBeGreaterThan(2);
        expect(base_q.suggested_fuel).toBeUndefined();

        // Stating fuel: coal narrows fuel candidates to coal (plus iron-ore), but STILL asks the lane question!
        const with_coal = edit(base, setEntityAdditions([1], { fuel: COAL }));
        const coal_read = readOf(with_coal);
        const coal_q = laneQuestion(coal_read, "lane-item:10:1")!;
        expect(coal_q.reason).toBe("fuel");
        expect(coal_q.candidates).toEqual([COAL, ORE]);
        expect(coal_read.status).toBe("partial");
        expect(coal_read.build.machines.find(m => m.prototype === "stone-furnace")?.fuel).toEqual(COAL);
        expect(unusedOf(coal_read)).toEqual([]);

        // When the furnace gets its ingredient from elsewhere and a separate belt carries another item on lane 2,
        // stating fuel: coal makes coal the sole fuel and produces suggested_fuel: coal while still asking the lane.
        const separate_fuel_belt = storedOf([
            at(1, "stone-furnace", 5, 3),
            at(2, "infinity-chest", 4.5, 5.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(3, 4.5, 4.5, { direction: 8 }),
            at(4, "infinity-chest", 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: "copper-plate", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(5, 1.5, -0.5),
            ...belts(10, 5, 1.5, 0.5),
            arm(22, 4.5, 1.5, { direction: 0 }),
            arm(23, 5.5, 4.5, { direction: 0 }),
            at(24, "assembling-machine-3", 6.5, 6.5, { recipe: "iron-gear-wheel" }),
        ], { setpoint: { item: GEAR, copies: 1 } });
        expect(laneQuestion(readOf(separate_fuel_belt), "lane-item:10:1")?.suggested_fuel).toBeUndefined();
        const suggested = readOf(edit(separate_fuel_belt, setEntityAdditions([1], { fuel: COAL })));
        expect(laneQuestion(suggested, "lane-item:10:1")).toMatchObject({ reason: "fuel", suggested_fuel: COAL });
        expect(suggested.status).toBe("partial");

        // Answering lane 1 as empty shows that stated fuel NEVER proves supply: coverage check reports missing coal!
        const unsupplied = readOf(edit(with_coal, setBeltAdditions(10, { lane_1: { item: null } })));
        expect(unsupplied.status).toBe("ready");
        expect(unsupplied.build.machines.find(m => m.prototype === "stone-furnace")?.fuel).toEqual(COAL);
        expect(validateInserterCoverage(configOf(unsupplied)).filter(issue => issue.is_fuel)).toMatchObject([{ kind: "missing_input_inserter", item_name: COAL, is_fuel: true }]);

        // Answering lane 1 with coal satisfies coverage; switching stated fuel to legendary coal reports legendary coal missing!
        const supplied_coal = edit(with_coal, setBeltAdditions(10, { lane_1: { item: COAL } }));
        const supplied_read = readOf(supplied_coal);
        expect(supplied_read.build.machines.find(m => m.prototype === "stone-furnace")?.fuel).toEqual(COAL);
        expect(validateInserterCoverage(configOf(supplied_read)).filter(issue => issue.is_fuel)).toEqual([]);
        const legendary_read = readOf(edit(supplied_coal, setEntityAdditions([1], { fuel: LEGENDARY_COAL })));
        expect(legendary_read.build.machines.find(m => m.prototype === "stone-furnace")?.fuel).toEqual(LEGENDARY_COAL);
        expect(validateInserterCoverage(configOf(legendary_read)).filter(issue => issue.is_fuel)).toMatchObject([{ kind: "missing_input_inserter", item_name: LEGENDARY_COAL, is_fuel: true }]);

        // Clearing fuel restores the original wide fuel candidates and no suggested_fuel.
        const cleared = readOf(edit(with_coal, setEntityAdditions([1], { fuel: undefined })));
        expect(cleared.questions).toEqual(base_read.questions);
        expect(cleared.build.machines.find(m => m.prototype === "stone-furnace")).not.toHaveProperty("fuel");
    });

    it("lets a requester arm carry the stated fuel only when the requester actually requests it", () => {
        // Stone furnace (1) outputs into an assembling machine (6) making iron-gear-wheel so its recipe (iron-plate) is known via output rule.
        const make = (requests: string[]) => storedOf([
            at(1, "stone-furnace", 5, 3),
            at(2, "requester-chest", 4.5, 0.5, { request_filters: { sections: [{ index: 1, filters: requests.map((name, i) => ({ index: i + 1, name, quality: "normal", comparator: "=", count: 50 })) }] } }),
            arm(3, 4.5, 1.5, { direction: 0 }),
            arm(4, 4.5, 4.5, { direction: 0 }),
            at(6, "assembling-machine-3", 4.5, 6.5, { recipe: "iron-gear-wheel" }),
        ], { setpoint: { item: GEAR, copies: 1 } });

        // Requester requests iron-ore AND coal: without stated fuel stone-furnace has no sole fuel, with stated coal the requester arm takes [coal, iron-ore].
        const has_coal = make(["iron-ore", "coal"]);
        expect(readOf(has_coal).build.inserters[0].filters).toEqual([ORE]);
        const stated_coal_build = edit(has_coal, setEntityAdditions([1], { fuel: COAL }));
        const stated_coal = readOf(stated_coal_build);
        expect(stated_coal.build.inserters[0].filters).toEqual([COAL, ORE]);
        expect(validateInserterCoverage(configOf(stated_coal)).filter(issue => issue.is_fuel)).toEqual([]);
        expect(readOf(edit(stated_coal_build, setEntityAdditions([1], { fuel: undefined }))).build.inserters[0].filters).toEqual([ORE]);

        // Requester requests only iron-ore: stating coal does NOT invent coal on the requester arm, and coverage reports coal missing.
        const no_coal = readOf(edit(make(["iron-ore"]), setEntityAdditions([1], { fuel: COAL })));
        expect(no_coal.build.inserters[0].filters).toEqual([ORE]);
        expect(validateInserterCoverage(configOf(no_coal))).toContainEqual(expect.objectContaining({ kind: "missing_input_inserter", item_name: COAL, is_fuel: true }));
    });

    it("accepts a fuel stated on an electric machine and lists it as unused, and applies or blocks when changed to a burner", () => {
        const base = storedOf(GEARS, { setpoint: { item: GEAR, copies: 1 } });
        const base_read = readOf(base);
        const with_fuel = edit(base, setEntityAdditions([1], { fuel: COAL }));
        const read = readOf(with_fuel);
        expect(configOf(read)).toEqual(configOf(base_read));
        expect(read.build.machines).toEqual(base_read.build.machines);
        expect(read.build.stated_contradictions).toBeUndefined();
        expect(unusedOf(read)).toEqual([{ entity_number: 1, field: "fuel" }]);

        // Changing an electric furnace with stated fuel to a stone-furnace makes valid coal count again and blocks impossible nutrients.
        const furnace_base = storedOf([
            at(1, "electric-furnace", 5, 3),
            ...belts(10, 5, 1.5, 0.5),
            arm(22, 4.5, 1.5, { direction: 0 }),
            arm(23, 4.5, 4.5, { direction: 0 }),
            ...belts(30, 3, 4.5, 5.5),
        ], { setpoint: { item: IRON, copies: 1 } });
        const electric_coal = edit(edit(furnace_base, setBeltAdditions(10, { lane_1: { item: COAL }, lane_2: { item: ORE } })), setEntityAdditions([1], { fuel: COAL }));
        expect(unusedOf(readOf(electric_coal))).toEqual([{ entity_number: 1, field: "fuel" }]);
        const asBurner = (build: StoredBuild): StoredBuild => ({
            ...build,
            entities: build.entities.map(entity => entity.entity_number === 1 ? { ...entity, prototype: "stone-furnace" } : entity),
        });
        const burner_coal = readOf(asBurner(electric_coal));
        expect(burner_coal.status).toBe("ready");
        expect(unusedOf(burner_coal)).toEqual([]);
        expect(burner_coal.build.machines[0].fuel).toEqual(COAL);
        expect(burner_coal.build.machines[0].recipe).toEqual(recipeRef("iron-plate"));

        const electric_nutrients = edit(electric_coal, setEntityAdditions([1], { fuel: NUTRIENTS }));
        expect(unusedOf(readOf(electric_nutrients))).toEqual([{ entity_number: 1, field: "fuel" }]);
        const burner_nutrients = readOf(asBurner(electric_nutrients));
        expect(burner_nutrients.status).toBe("partial");
        expect(unusedOf(burner_nutrients)).toEqual([]);
        expect(burner_nutrients.build.machines[0].fuel).toEqual(NUTRIENTS);
        expect(burner_nutrients.build.stated_contradictions).toEqual([{
            entity_number: 1,
            field: "fuel",
            value: NUTRIENTS,
            reason: "Machine 1 cannot burn nutrients.",
        }]);

        // Stating wood or legendary coal on the same normal-coal/iron-ore belt keeps the iron-plate furnace and reports missing fuel.
        for (const wanted of [itemRef("wood"), LEGENDARY_COAL]) {
            const read_wanted = readOf(asBurner(edit(electric_coal, setEntityAdditions([1], { fuel: wanted }))));
            expect(read_wanted.status).toBe("ready");
            expect(unusedOf(read_wanted)).toEqual([]);
            expect(read_wanted.build.machines[0].recipe).toEqual(recipeRef("iron-plate"));
            expect(read_wanted.build.machines[0].fuel).toEqual(wanted);
            expect(validateInserterCoverage(configOf(read_wanted)).filter(issue => issue.is_fuel))
                .toMatchObject([{ kind: "missing_input_inserter", item_name: wanted, is_fuel: true }]);
        }
    });

    it("ignores burner fuel when inferring a furnace recipe from its input belt", () => {
        // Stone furnace fed only by belt 10-14 (no chest or downstream assembler) dropping onto eastbound output belt 30-32 at y=5.5.
        const bare_furnace = storedOf([
            at(1, "stone-furnace", 5, 3),
            ...belts(10, 5, 1.5, 0.5),
            arm(22, 4.5, 1.5, { direction: 0 }),
            arm(23, 4.5, 4.5, { direction: 0 }),
            ...belts(30, 3, 4.5, 5.5),
        ], { setpoint: { item: IRON, copies: 1 } });
        const with_empty_lane1 = edit(
            edit(bare_furnace, setEntityAdditions([1], { fuel: COAL })),
            setBeltAdditions(10, { lane_1: { item: null }, lane_2: { item: ORE } }),
        );
        const empty_read = readOf(with_empty_lane1);
        expect(empty_read.build.machines[0].recipe).toEqual(recipeRef("iron-plate"));
        expect(empty_read.questions).toEqual([]);

        // Changing lane 1 from empty to coal keeps iron-plate, leaves both output lanes settled, and uses fuel: coal.
        const with_coal_lane1 = readOf(edit(with_empty_lane1, setBeltAdditions(10, { lane_1: { item: COAL } })));
        expect(with_coal_lane1.questions).toEqual([]);
        expect(unusedOf(with_coal_lane1)).toEqual([]);
        expect(with_coal_lane1.build.machines[0].recipe).toEqual(recipeRef("iron-plate"));
        expect(with_coal_lane1.build.machines[0].fuel).toEqual(COAL);
        expect(with_coal_lane1.build.belts.find(b => b.id === with_coal_lane1.numbers.belts[30])?.lanes[1].ingredient).toEqual(IRON);
        expect(validateInserterCoverage(configOf(with_coal_lane1)).filter(issue => issue.is_fuel)).toEqual([]);

        // A furnace that chests feed iron ore and coal takes its recipe from the ore alone: the coal is no second input,
        // before the fuel is stated, while it is stated and after it is cleared.
        const unstated_chests = storedOf([
            at(1, "stone-furnace", 5, 3),
            at(2, "infinity-chest", 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(3, 1.5, -0.5, { direction: 0 }),
            at(4, "infinity-chest", 2.5, 2.5, { infinity_settings: { filters: [{ index: 1, name: "coal", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(5, 2.5, 1.5, { direction: 8 }),
            ...belts(10, 5, 1.5, 0.5),
            arm(22, 4.5, 1.5, { direction: 0 }),
            arm(23, 4.5, 4.5, { direction: 0 }),
            ...belts(30, 3, 4.5, 5.5),
        ], { setpoint: { item: IRON, copies: 1 } });
        const unstated_read = readOf(unstated_chests);
        expect(unstated_read.build.machines[0].recipe).toEqual(recipeRef("iron-plate"));
        expect(unstated_read.questions).toEqual([]);
        const stated_chests = edit(unstated_chests, setEntityAdditions([1], { fuel: COAL }));
        const stated_chests_read = readOf(stated_chests);
        expect(stated_chests_read.build.machines[0].recipe).toEqual(recipeRef("iron-plate"));
        expect(stated_chests_read.questions).toEqual([]);
        expect(stated_chests_read.status).toBe("ready");
        const cleared_read = readOf(edit(stated_chests, setEntityAdditions([1], { fuel: undefined })));
        expect(cleared_read.build.machines[0].recipe).toEqual(recipeRef("iron-plate"));
        expect(cleared_read.questions).toEqual([]);
    });
});

describe("contradictions proven by the flows stop the clock while keeping the stated value visible", () => {
    it("stops on a lane item or empty lane that contradicts a proven drop, and clears cleanly", () => {
        const base = storedOf(GEARS, { setpoint: { item: GEAR, copies: 1 } });

        const wrong_item_build = edit(base, setBeltAdditions(41, { lane_2: { item: IRON } }));
        const wrong_item = readOf(wrong_item_build);
        expect(wrong_item.status).toBe("partial");
        expect(unusedOf(wrong_item)).toEqual([]);
        expect(wrong_item.build.belts.find(b => b.id === wrong_item.numbers.belts[41])?.lanes[1].ingredient).toEqual(IRON);
        expect(wrong_item.build.stated_contradictions).toEqual([{
            entity_number: 41,
            lane: 2,
            field: "item",
            value: IRON,
            reason: "Belt 2, lane 2 is stated as iron plate, but the build puts iron gear wheel onto it.",
        }]);

        const wrong_empty_build = edit(base, setBeltAdditions(41, { lane_2: { item: null } }));
        const wrong_empty = readOf(wrong_empty_build);
        expect(wrong_empty.status).toBe("partial");
        expect(unusedOf(wrong_empty)).toEqual([]);
        expect(wrong_empty.build.stated_contradictions).toEqual([{
            entity_number: 41,
            lane: 2,
            field: "item",
            value: null,
            reason: "Belt 2, lane 2 is stated as empty, but the build puts iron gear wheel onto it.",
        }]);

        const cleared = readOf(edit(wrong_item_build, setBeltAdditions(41, { lane_2: { item: undefined } })));
        expect(cleared.status).toBe("ready");
        expect(cleared.build.stated_contradictions).toBeUndefined();
    });

    it("stops on a burner fuel that the burner cannot burn without throwing, and keeps the value visible", () => {
        // Stone furnace (1) receives iron-ore from chest (2) via inserter (3) and outputs into a gear assembler (6) so its recipe is iron-plate.
        const furnace_layout: RawEntity[] = [
            at(1, "stone-furnace", 5, 3),
            at(2, "infinity-chest", 4.5, 0.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(3, 4.5, 1.5, { direction: 0 }),
            at(6, "infinity-chest", 5.5, 0.5, { infinity_settings: { filters: [{ index: 1, name: "coal", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(7, 5.5, 1.5, { direction: 0 }),
            arm(4, 4.5, 4.5, { direction: 0 }),
            at(5, "assembling-machine-3", 4.5, 6.5, { recipe: "iron-gear-wheel" }),
        ];
        const base = storedOf(furnace_layout, { setpoint: { item: GEAR, copies: 1 } });
        const bad_fuel = edit(base, setEntityAdditions([1], { fuel: ORE }));
        const read = readOf(bad_fuel);
        expect(read.status).toBe("partial");
        expect(unusedOf(read)).toEqual([]);
        expect(read.build.machines.find(m => m.prototype === "stone-furnace")?.fuel).toEqual(ORE);
        expect(read.build.stated_contradictions).toEqual([{
            entity_number: 1,
            field: "fuel",
            value: ORE,
            reason: "Machine 1 cannot burn iron ore.",
        }]);

        const cleared = readOf(edit(bad_fuel, setEntityAdditions([1], { fuel: undefined })));
        expect(cleared.status).toBe("ready");
        expect(cleared.build.stated_contradictions).toBeUndefined();
    });
});

describe("loops, rejection, order independence and cuts", () => {
    it("terminates on a self-contradicting furnace loop and reports the contradiction", () => {
        // Belt 2-5 -> inserter 10 -> electric-furnace 11 -> inserter 12 drops upstream of inserter 10 on belt 2-5 lane 1.
        const loop_entities: RawEntity[] = [
            at(1, "steel-chest", -0.5, 0.5),
            ...belts(2, 4, 0.5, 0.5),
            arm(12, 1.5, 1.5, { direction: 8 }),
            at(11, "electric-furnace", 2.5, 3.5),
            arm(10, 3.5, 1.5, { direction: 0 }),
        ];
        const base = storedOf(loop_entities);
        const stated = edit(base, setBeltAdditions(2, { lane_1: { item: ORE }, lane_2: { item: null } }));
        const read = readOf(stated);
        expect(read.status).toBe("partial");
        expect(read.build.machines[0]?.recipe).toEqual(recipeRef("iron-plate"));
        expect(read.build.stated_contradictions).toEqual([{
            entity_number: 2,
            lane: 1,
            field: "item",
            value: ORE,
            reason: "Belt 1, lane 1 is stated as iron ore, but the build puts iron plate onto it.",
        }]);
    });

    it("produces the same flows regardless of the order in which lane statements appear in records", () => {
        const entities: RawEntity[] = [
            at(1, "assembling-machine-3", 5.5, 1.5, { recipe: "electronic-circuit" }),
            ...belts(10, 3, 4.5, -1.5),
            arm(15, 5.5, -0.5),
            ...belts(20, 3, 4.5, 4.5),
            arm(25, 5.5, 3.5),
        ];
        const a = readStored(buildOf(entities, { additions: { belts: { 10: { lane_1: { item: IRON }, lane_2: { item: CABLE } }, 20: { lane_1: { item: null } } } } }));
        const b = readStored(buildOf([...entities].reverse(), { additions: { belts: { 20: { lane_1: { item: null } }, 10: { lane_2: { item: CABLE }, lane_1: { item: IRON } } } } }));
        expect(a.build.belts).toEqual(b.build.belts);
        expect(a.build.machines).toEqual(b.build.machines);
        expect(a.build.stated_contradictions).toEqual(b.build.stated_contradictions);
    });

    it("keeps fuel-lane feed conflict rejection and restart with no duplicate stated contradiction", () => {
        // Biochamber (1) making rocket-fuel-from-jelly; inserter 3 drops nutrients onto belt 10-14 lane 2; inserter 22 takes from belt 10-14 into biochamber 1.
        const entities: RawEntity[] = [
            at(1, "biochamber", 5.5, 3.5, { recipe: "rocket-fuel-from-jelly" }),
            at(2, "infinity-chest", 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: "nutrients", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(3, 1.5, -0.5),
            ...belts(10, 5, 1.5, 0.5),
            arm(22, 5.5, 1.5, { direction: 0 }),
            arm(23, 5.5, 5.5, { direction: 0 }),
            at(24, "infinity-chest", 5.5, 6.5, { infinity_settings: { remove_unfiltered_items: true } }),
        ];
        const base = storedOf(entities, { setpoint: { item: itemRef("rocket-fuel"), copies: 1 } });
        const contradicted = edit(base, setBeltAdditions(10, { lane_2: { item: BIOFLUX } }));
        const read = readOf(contradicted);
        expect(read.status).toBe("partial");
        expect(read.questions).toContainEqual(expect.objectContaining({
            key: "lane-item:10:2",
            kind: "lane-item",
            feed_conflict: expect.objectContaining({ item: NUTRIENTS }),
        }));
        expect(read.build.stated_contradictions).toBeUndefined();
        expect(read.build.layout.held_back.belts[0].lanes[1].ingredient).toEqual(BIOFLUX);
    });

    it("checks contradictions from the whole build in a cut and trims unused external fuel supplies by stated fuel", () => {
        // Unit 1 (machine 1) drops gears onto belt 41 lane 2; Unit 2 (machine 20) picks up from belt 41. Unit 3 (machine 30) is unrelated.
        const entities: RawEntity[] = [
            ...GEARS,
            arm(19, 2.5, 5.5, { direction: 0 }),
            at(20, "assembling-machine-3", 2.5, 7.5, { recipe: "automation-science-pack" }),
            at(30, "assembling-machine-3", 20.5, 1.5, { recipe: "iron-stick" }),
            ...belts(35, 3, 19.5, -1.5),
            arm(38, 20.5, -0.5),
        ];
        // Select only Unit 2 (machine 20) and contradict belt 41 lane 2 (fed by removed Unit 1): still caught via whole.
        const cut_u2 = storedOf(entities, { selection: [20], setpoint: { item: itemRef("automation-science-pack"), copies: 1 } });
        const contradicted = readOf(edit(cut_u2, setBeltAdditions(41, { lane_2: { item: IRON } })));
        expect(contradicted.status).toBe("partial");
        expect(contradicted.build.stated_contradictions).toEqual([expect.objectContaining({ entity_number: 41, lane: 2, field: "item", value: IRON })]);

        // Select unrelated Unit 3 (machine 30): contradicting belt 41 does not block Unit 3.
        const cut_u3 = storedOf(entities, { selection: [30], setpoint: { item: itemRef("iron-stick"), copies: 1 } });
        const u3_read = readOf(edit(cut_u3, setBeltAdditions(41, { lane_2: { item: IRON } })));
        expect(u3_read.build.stated_contradictions).toBeUndefined();
        expect(u3_read.status).toBe("ready");

        // Cut with a stone-furnace (50, outputting into a gear assembler 69 so recipe is known) and an unrelated unit (60),
        // plus an external wood supply inserter (53) onto belt 55-59 feeding furnace 50.
        const fuel_cut_entities: RawEntity[] = [
            at(50, "stone-furnace", 5, 3),
            at(51, "infinity-chest", 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: "iron-ore", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(52, 1.5, -0.5),
            at(54, "infinity-chest", 2.5, 2.5, { infinity_settings: { filters: [{ index: 1, name: "wood", quality: "normal", count: 50, mode: "exactly" }] } }),
            arm(53, 2.5, 1.5, { direction: 8 }),
            ...belts(55, 5, 1.5, 0.5),
            arm(66, 4.5, 1.5, { direction: 0 }),
            arm(67, 4.5, 4.5, { direction: 0 }),
            at(69, "assembling-machine-3", 4.5, 6.5, { recipe: "iron-gear-wheel" }),
            at(60, "assembling-machine-3", 20.5, 1.5, { recipe: "iron-stick" }),
            ...belts(61, 3, 19.5, -1.5),
            arm(65, 20.5, -0.5),
        ];
        const fuel_cut = storedOf(fuel_cut_entities, { selection: [50], setpoint: { item: GEAR, copies: 1 } });
        // Without stated fuel, wood is an accepted fuel for stone-furnace so inserter 53 is kept; with stated fuel: solid-fuel, wood is unused!
        expect(readOf(fuel_cut).build.notes.some(n => n.code === "inserter-left-out:unused-supply" && n.entity_number === 53)).toBe(false);
        const with_solid = readOf(edit(fuel_cut, setEntityAdditions([50], { fuel: SOLID_FUEL })));
        expect(with_solid.build.notes).toContainEqual(expect.objectContaining({ code: "inserter-left-out:unused-supply", entity_number: 53 }));
    });
});
