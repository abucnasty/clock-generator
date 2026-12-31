// Stated belt direction and lane supply, secondary setpoint, end and sharing count from the start,
// stay saved when unused, expose calculated values for Reset, and restore the base when cleared.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, encode, importOf, settle } from "../../tests/import/layout-builds";
import { GEAR, GEARS, IRON } from "../../tests/import/made-builds";
import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { setBeltAdditions } from "../build/edits/additions";
import { editInOneStep } from "../build/edits/one-step";
import type { StoredBuild } from "../build/build";
import { BeltStrategy } from "../common/entity-types";
import type { BeltConfig } from "../config";
import { withByProductLanes } from "../config/by-product-lanes";
import { drillBeltProblems } from "../config/drill-belt";
import { outsideSupplyOf, withoutOutsideSupply } from "../config/outside-supply";
import { ConfigSchema } from "../config/schema";
import { targetRateMaxOf } from "../crafting/plan/max-rate";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { beltRowOf } from "../import/assemble-belts";
import { withExports } from "../import/export-lanes";
import type { BuildGeometry } from "../import/geometry-paths";
import type { BeltId } from "../import/ids";
import type { ImportBuild, ImportInputs } from "../import/outcome";
import { collectAssemblyMarks } from "../import/stated-marks";
import by_product_fixture from "../import/fixtures/by-product.json";
import type { LayoutBuildRead } from "../layout-build/read";
import { statedValuesOf } from "./result";
import { editDataOf } from "../stored-build/edit-data";
import { storedBuildOfPaste } from "../stored-build/of-paste";
import { readStoredBuild } from "../stored-build/read";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const ENGINE = path.resolve(__dirname, "../..");
const json = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ENGINE, rel), "utf8")) as T;
const textOf = (rel: string) => fs.readFileSync(path.join(ENGINE, rel), "utf8").trim();
const DATA = json<FactorioData>("resources/data-filtered.json");
const EDIT_DATA = editDataOf(DATA);
const ALL_RESEARCH = json<ImportInputs["research"]>("src/import/fixtures/parts/all-research.json");
const NO_RESEARCH: ImportInputs["research"] = {
    profile: "Test",
    template: "no-research",
    bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
};

const STONE = itemRef("stone");
const BRICK = itemRef("stone-brick");
const JELLY = itemRef("jelly");
const SEED = itemRef("jellynut-seed");

function readOf(build: StoredBuild): LayoutBuildRead {
    const outcome = readStoredBuild(structuredClone(build), DATA);
    if (outcome.kind !== "read") throw new Error("reason" in outcome ? outcome.reason : outcome.problem);
    return outcome;
}

const configOf = (read: LayoutBuildRead) => {
    if (read.status !== "ready") throw new Error("expected ready build");
    return read.config;
};

const statedOf = (read: LayoutBuildRead, line: number, field: string, lane?: 1 | 2) =>
    read.stated.find(entry => ("line" in entry ? entry.line : undefined) === line && entry.field === field && ("lane" in entry ? entry.lane : undefined) === lane);

function savedBlueprinted(
    entities: Parameters<typeof blueprintOf>[0],
    extra: {
        setpoint?: Partial<StoredBuild["setpoint"]>;
        research?: ImportInputs["research"];
        answers?: ImportInputs["answers"];
        selection?: number[];
    } = {},
): StoredBuild {
    const text = encode(blueprintOf(entities));
    const research = extra.research ?? ALL_RESEARCH;
    const answers = extra.answers ?? {};
    const inputs: ImportInputs = {
        research,
        answers,
        setpoint: { item: extra.setpoint?.item ?? null, copies: extra.setpoint?.copies ?? 1 },
        ...(extra.selection !== undefined && { selection: extra.selection }),
    };
    const stored = storedBuildOfPaste(text, inputs, importOf(text, inputs), DATA, { items_per_second: extra.setpoint?.items_per_second ?? 1 });
    if ("kind" in stored) throw new Error(stored.problem);
    return stored;
}

function editBelt(stored: StoredBuild, entity_number: number, patch: Parameters<typeof setBeltAdditions>[1]): StoredBuild {
    const outcome = setBeltAdditions(entity_number, patch)(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

function editSteps(stored: StoredBuild, edits: Parameters<typeof editInOneStep>[0]): StoredBuild {
    const outcome = editInOneStep(edits)(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

const beltByLine = (read: LayoutBuildRead, line_first: number): BeltConfig => {
    const id = read.build.layout.lines.find(line => line.first === line_first)?.belt;
    const belt = read.build.belts.find(row => row.id === id);
    if (belt === undefined) throw new Error(`No belt row for line ${line_first}`);
    return belt;
};

const leftOutDrills = (read: LayoutBuildRead) =>
    read.build.layout.left_out_drills.map(({ entity_number, code }) => ({ entity_number, code }));

describe("stated belt and lane fields count from the start and restore whole results when cleared", () => {
    it("applies supply_rate (not asked and asked in a cut), caps suggested_target, and restores on clear", () => {
        // Not asked: GEARS makes iron-gear-wheel (2 iron-plate per gear). Stating 4/s on lane 1 (with lane 2 empty) caps output to 2/s.
        const stored_one_lane = editBelt(
            savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } }),
            31,
            { lane_2: { item: null } },
        );
        const base = readOf(stored_one_lane);
        const uncapped = base.build.suggested_target!.target.items_per_second;
        expect(uncapped).toBeGreaterThan(2);

        const stated_build = editBelt(stored_one_lane, 31, { lane_1: { supply_rate: 4 } });
        const stated = readOf(stated_build);
        expect(unusedOf(stated)).toEqual([]);
        expect(beltByLine(stated, 31).lanes[0].supply_rate).toBe(4);
        expect(stated.build.suggested_target?.target.items_per_second).toBe(2);
        expect(stated.build.suggested_target?.build_limit).toBeDefined();
        expect(ConfigSchema.safeParse(configOf(stated)).error).toBeUndefined();

        const cleared = readOf(editBelt(stated_build, 31, { lane_1: { supply_rate: undefined } }));
        expect(cleared).toEqual(base);

        // Asked (cut takes lane): 2-stage build where machine 1 makes gears -> belt 41 -> machine 2 makes transport-belt.
        // State belt 41 lane 1 empty so only the gear-carrying takes lane supplies gears to machine 2.
        const two_stage = [
            ...GEARS,
            at(2, "assembling-machine-3", 1.5, 7.5, { recipe: "transport-belt" }),
            arm(14, 1.5, 5.5),
            at(50, "infinity-chest", -0.5, 7.5, { infinity_settings: { filters: [{ index: 1, name: "iron-plate", quality: "normal", count: 50, mode: "at-least" }] } }),
            at(15, "stack-inserter", 0.5, 7.5, { direction: 12 }),
            arm(16, 1.5, 9.5),
            ...belts(51, 3, 0.5, 10.5),
        ];
        const cut_stored = editBelt(
            savedBlueprinted(two_stage, {
                setpoint: { item: itemRef("transport-belt"), items_per_second: 1, copies: 1 },
                selection: [2],
            }),
            41,
            { lane_1: { item: null } },
        );
        const cut_base = readOf(cut_stored);
        const takes_lane = cut_base.build.selection?.lanes.find(lane => lane.role === "takes" && lane.supply_key !== undefined);
        expect(takes_lane).toBeDefined();
        // transport-belt uses 1 iron-gear-wheel to produce 2 transport-belts -> supply_rate: 1 on the only gear lane caps output at 2/s.
        const cut_stated_build = editBelt(cut_stored, takes_lane!.line, { [`lane_${takes_lane!.lane}`]: { supply_rate: 1 } });
        const cut_stated = readOf(cut_stated_build);
        expect(unusedOf(cut_stated)).toEqual([]);
        expect(cut_stated.build.suggested_target?.target.items_per_second).toBe(2);
        expect(cut_stated.build.suggested_target?.build_limit).toBeDefined();

        // Expected value matches a fresh paste with the lane-supply answer directly (using the saved build's row numbers).
        const paste_with_answer = importOf(encode(blueprintOf(two_stage)), {
            research: ALL_RESEARCH,
            answers: { "lane-item:41:1": null, [takes_lane!.supply_key!]: "1" },
            numbers: cut_stated.numbers,
            setpoint: { item: itemRef("transport-belt"), copies: 1 },
            selection: [2],
        });
        expect(cut_stated.build.suggested_target).toEqual(paste_with_answer.suggested_target);

        const cut_cleared = readOf(editBelt(cut_stated_build, takes_lane!.line, { [`lane_${takes_lane!.lane}`]: { supply_rate: undefined } }));
        expect(cut_cleared).toEqual(cut_base);
    });

    it("applies secondary_setpoint (asked and not asked), wins over stated lane_end, omits shared tiles, and restores on clear", () => {
        // Asked (throttle lane): gears throttle in by-product.json asks lane-export:21:2.
        const throttled_gears = [...by_product_fixture.gears, ...by_product_fixture.gears_throttle] as Parameters<typeof blueprintOf>[0];
        const asked_stored = savedBlueprinted(throttled_gears, {
            research: NO_RESEARCH,
            setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
        });
        const asked_base = readOf(asked_stored);
        expect(asked_base.questions.map(q => q.key)).toEqual(["lane-export:21:2"]);
        expect(asked_base.status).toBe("partial");

        const asked_stated_build = editBelt(asked_stored, 21, { lane_2: { export_rate: 1.5 } });
        const asked_stated = readOf(asked_stated_build);
        expect(asked_stated.questions).toEqual([]);
        expect(unusedOf(asked_stated)).toEqual([]);
        expect(asked_stated.status).toBe("ready");
        expect(beltByLine(asked_stated, 21)).toMatchObject({
            strategy: BeltStrategy.EXPORT,
            lanes: [{}, { consumption_per_second: 1.5 }],
        });
        expect(beltByLine(asked_stated, 21).lanes[1]).not.toHaveProperty("lane_end");
        // Asked export lane has no calculated value (removing it opens lane-export).
        expect(statedOf(asked_stated, 21, "export_rate", 2)).toMatchObject({ state: "used", calculated: { kind: "none" } });

        // Expected belt row matches answering lane-export directly on a paste.
        const paste_answered = importOf(encode(blueprintOf(throttled_gears)), {
            research: NO_RESEARCH,
            answers: { "lane-export:21:2": "1.5" },
            setpoint: { item: GEAR, copies: 1 },
        });
        expect(beltByLine(asked_stated, 21).lanes).toEqual(paste_answered.belts.find(b => b.id === beltByLine(asked_stated, 21).id)!.lanes);

        const asked_cleared = readOf(editBelt(asked_stated_build, 21, { lane_2: { export_rate: undefined } }));
        expect(asked_cleared).toEqual(asked_base);

        // Not asked (shared belt with supply_tiles): automation-240.scaffold.
        const text = textOf("resources/config-samples/science/automation/automation-240.scaffold");
        const { build: paste, inputs } = settle(text, { setpoint: { item: itemRef("automation-science-pack"), copies: 1 } });
        const shared_belt = paste.belts.find(({ lanes }) => lanes.every(lane => lane.supply_tiles !== undefined))!;
        const shared_line = paste.layout.lines.find(({ belt }) => belt === shared_belt.id)!;
        const stored_auto = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: 1 });
        if ("kind" in stored_auto) throw new Error(stored_auto.problem);
        const auto_base = readOf(stored_auto);

        const both_build = editBelt(stored_auto, shared_line.first, {
            lane_1: { export_rate: 5, lane_end: "dead_end" },
        });
        const both = readOf(both_build);
        const row = beltByLine(both, shared_line.first);
        expect(row.strategy).toBe(BeltStrategy.EXPORT);
        expect(row.lanes[0]).toMatchObject({ consumption_per_second: 5 });
        expect(row.lanes[0]).not.toHaveProperty("lane_end");
        expect(row.lanes[0]).not.toHaveProperty("supply_tiles");
        expect(row.lanes[0]).not.toHaveProperty("underground_entrances");
        // Other lane keeps its supply_tiles.
        expect(row.lanes[1].supply_tiles).toBeDefined();
        // Secondary setpoint wins over stated lane_end: lane_end is unused.
        expect(unusedOf(both)).toEqual([{ entity_number: shared_line.first, field: "lane_end", lane: 1 }]);
        expect(statedOf(both, shared_line.first, "export_rate", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(statedOf(both, shared_line.first, "lane_end", 1)).toMatchObject({ state: "unused", calculated: { kind: "none" } });
        expect(ConfigSchema.safeParse(configOf(both)).error).toBeUndefined();

        // Clearing export_rate lets stated lane_end apply.
        const only_end = readOf(editBelt(both_build, shared_line.first, { lane_1: { export_rate: undefined } }));
        expect(unusedOf(only_end)).toEqual([]);
        expect(beltByLine(only_end, shared_line.first).strategy).toBeUndefined();
        expect(beltByLine(only_end, shared_line.first).lanes[0].lane_end).toEqual({ kind: "dead_end" });

        // Clearing both restores exact base.
        const auto_cleared = readOf(editBelt(both_build, shared_line.first, { lane_1: { export_rate: undefined, lane_end: undefined } }));
        expect(auto_cleared).toEqual(auto_base);
    });

    it("applies lane_end (not asked and while lane-export is open), records calculated_belts, and restores on clear", () => {
        const stored = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const base = readOf(stored);
        expect(beltByLine(base, 31).lanes[0].lane_end).toEqual({ kind: "dead_end" });

        const stated_build = editBelt(stored, 31, { lane_1: { lane_end: "infinite" } });
        const stated = readOf(stated_build);
        expect(unusedOf(stated)).toEqual([]);
        expect(beltByLine(stated, 31).lanes[0].lane_end).toEqual({ kind: "infinite" });
        expect(statedOf(stated, 31, "lane_end", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "dead_end" } });

        const cleared = readOf(editBelt(stated_build, 31, { lane_1: { lane_end: undefined } }));
        expect(cleared).toEqual(base);

        // Asked (open lane-export question): stated lane_end still applies and calculated value is null.
        const throttled_gears = [...by_product_fixture.gears, ...by_product_fixture.gears_throttle] as Parameters<typeof blueprintOf>[0];
        const open_stored = savedBlueprinted(throttled_gears, { research: NO_RESEARCH, setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const open_base = readOf(open_stored);
        const open_end_build = editBelt(open_stored, 21, { lane_2: { lane_end: "dead_end" } });
        const open_end = readOf(open_end_build);
        expect(open_end.questions.map(q => q.key)).toEqual(["lane-export:21:2"]);
        expect(unusedOf(open_end)).toEqual([]);
        expect(beltByLine(open_end, 21).lanes[1].lane_end).toEqual({ kind: "dead_end" });
        expect(statedOf(open_end, 21, "lane_end", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(readOf(editBelt(open_end_build, 21, { lane_2: { lane_end: undefined } }))).toEqual(open_base);
    });

    it("applies sharing (asked with copies > 1 and not asked with copies === 1), updates shared tiles, and restores on clear", () => {
        // Asked (copies: 2 with underground entrance).
        const under = [
            ...GEARS,
            at(35, "turbo-underground-belt", 3.5, -1.5, { direction: 4, type: "input" }),
            at(36, "turbo-underground-belt", 6.5, -1.5, { direction: 4, type: "output" }),
        ];
        const two_copies = savedBlueprinted(under, { setpoint: { item: GEAR, items_per_second: 2, copies: 2 } });
        const two_base = readOf(two_copies);
        expect(two_base.questions.map(q => q.key)).toEqual(["lane-sharing:31", "lane-sharing:41"]);

        const answered_build = editSteps(two_copies, [
            setBeltAdditions(31, { lane_1: { sharing: "per_copy" }, lane_2: { sharing: "shared" } }),
            setBeltAdditions(41, { lane_1: { sharing: "shared" }, lane_2: { sharing: "shared" } }),
        ]);
        const answered = readOf(answered_build);
        expect(answered.questions).toEqual([]);
        expect(unusedOf(answered)).toEqual([]);
        expect(beltByLine(answered, 31).lanes.map(l => [l.sharing, l.underground_entrances])).toEqual([
            ["per_copy", undefined],
            ["shared", [2]],
        ]);
        // Asked lane-sharing answers have no calculated sharing to override.
        expect(statedOf(answered, 31, "sharing", 1)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(statedOf(answered, 31, "sharing", 2)).toMatchObject({ state: "used", calculated: { kind: "none" } });

        const two_cleared = readOf(editSteps(answered_build, [
            setBeltAdditions(31, { lane_1: { sharing: undefined }, lane_2: { sharing: undefined } }),
            setBeltAdditions(41, { lane_1: { sharing: undefined }, lane_2: { sharing: undefined } }),
        ]));
        expect(two_cleared).toEqual(two_base);

        // Not asked (copies: 1, no copy_offset): calculated sharing is null (omitted on row).
        const one_copy_gears = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const one_copy_base = readOf(one_copy_gears);
        const one_copy_stated_build = editBelt(one_copy_gears, 31, { lane_1: { sharing: "per_copy" } });
        const one_copy_stated = readOf(one_copy_stated_build);
        expect(unusedOf(one_copy_stated)).toEqual([]);
        expect(beltByLine(one_copy_stated, 31).lanes[0].sharing).toBe("per_copy");
        expect(statedOf(one_copy_stated, 31, "sharing", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(readOf(editBelt(one_copy_stated_build, 31, { lane_1: { sharing: undefined } }))).toEqual(one_copy_base);

        // Not asked (copies: 1 on automation-240.scaffold, which has copy_offset so geometry infers "shared"):
        // per_copy removes supply_tiles & underground_entrances and stated reports calculated "shared".
        const text = textOf("resources/config-samples/science/automation/automation-240.scaffold");
        const { build: paste, inputs } = settle(text, { setpoint: { item: itemRef("automation-science-pack"), copies: 1 } });
        const shared_belt = paste.belts.find(({ lanes }) => lanes.every(lane => lane.supply_tiles !== undefined))!;
        const shared_line = paste.layout.lines.find(({ belt }) => belt === shared_belt.id)!;
        const stored_one = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: 1 });
        if ("kind" in stored_one) throw new Error(stored_one.problem);
        const one_base = readOf(stored_one);

        const per_copy_build = editBelt(stored_one, shared_line.first, { lane_1: { sharing: "per_copy" } });
        const per_copy = readOf(per_copy_build);
        expect(unusedOf(per_copy)).toEqual([]);
        expect(beltByLine(per_copy, shared_line.first).lanes[0]).not.toHaveProperty("supply_tiles");
        expect(beltByLine(per_copy, shared_line.first).lanes[0]).not.toHaveProperty("underground_entrances");
        expect(beltByLine(per_copy, shared_line.first).lanes[1].supply_tiles).toBeDefined();
        expect(statedOf(per_copy, shared_line.first, "sharing", 1)).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: shared_belt.lanes[0].sharing ?? null },
        });
        expect(readOf(editBelt(per_copy_build, shared_line.first, { lane_1: { sharing: undefined } }))).toEqual(one_base);
    });

    it("applies flow_direction, records calculated flow_direction, and restores on clear", () => {
        const stored = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const base = readOf(stored);
        expect(beltByLine(base, 31).flow_direction).toBe(4);

        const stated_build = editBelt(stored, 31, { flow_direction: 12 });
        const stated = readOf(stated_build);
        expect(unusedOf(stated)).toEqual([]);
        expect(beltByLine(stated, 31).flow_direction).toBe(12);
        expect(statedOf(stated, 31, "flow_direction")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: 4 } });

        const cleared = readOf(editBelt(stated_build, 31, { flow_direction: undefined }));
        expect(cleared).toEqual(base);
    });

    it("handles stated values on a cut's drops lane and on a belt kept only in whole, restoring whole results on clear", () => {
        // Two-part build: jellynut (unit 1) and gears (unit 2) from by-product.json; select unit 1 alone while setpoint is GEAR
        // so jellynut's jelly drop (line 8 lane 1) asks lane-export:8:1, and gears' belt 21 exists only in whole.
        const both_units = [...by_product_fixture.jellynut, ...by_product_fixture.gears] as Parameters<typeof blueprintOf>[0];
        const stored = savedBlueprinted(both_units, {
            research: NO_RESEARCH,
            setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
            selection: [1],
        });
        const base = readOf(stored);
        expect(base.questions.map(q => q.key)).toContain("lane-export:8:1");

        const edited_build = editSteps(stored, [
            setBeltAdditions(8, { lane_1: { export_rate: 3 } }),
            setBeltAdditions(21, { flow_direction: 12 }),
        ]);
        const edited = readOf(edited_build);
        expect(edited.questions.map(q => q.key)).not.toContain("lane-export:8:1");
        expect(unusedOf(edited)).toEqual([]);
        expect(beltByLine(edited, 8)).toMatchObject({ strategy: BeltStrategy.EXPORT, lanes: [{ consumption_per_second: 3 }, {}] });
        // Belt 21 is only in whole: its stated direction is used there and stated reports its calculated direction from whole.
        const whole_base_21 = base.build.whole!.belts.find(b => b.id === base.build.whole!.layout.lines.find(l => l.first === 21)!.belt)!;
        const whole_belt_21 = edited.build.whole!.belts.find(b => b.id === edited.build.whole!.layout.lines.find(l => l.first === 21)!.belt)!;
        expect(whole_belt_21.flow_direction).toBe(12);
        expect(statedOf(edited, 21, "flow_direction")).toMatchObject({
            state: "used",
            calculated: { kind: "calculated", value: whole_base_21.flow_direction ?? null },
        });

        const cleared = readOf(editSteps(edited_build, [
            setBeltAdditions(8, { lane_1: { export_rate: undefined } }),
            setBeltAdditions(21, { flow_direction: undefined }),
        ]));
        expect(cleared).toEqual(base);
    });
});

describe("empty lanes, by-products, outside feeders, held-back belts and conflicts", () => {
    it("drops supply_rate and secondary_setpoint on an empty lane while keeping lane_end and sharing", () => {
        const stored = editBelt(
            savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } }),
            31,
            { lane_1: { item: null } },
        );
        const base = readOf(stored);
        const edited_build = editBelt(stored, 31, {
            lane_1: { supply_rate: 10, export_rate: 3, lane_end: "infinite", sharing: "per_copy" },
        });
        const edited = readOf(edited_build);
        const row = beltByLine(edited, 31);
        expect(row.strategy).toBeUndefined();
        expect(row.lanes[0]).not.toHaveProperty("supply_rate");
        expect(row.lanes[0]).not.toHaveProperty("consumption_per_second");
        expect(row.lanes[0].lane_end).toEqual({ kind: "infinite" });
        expect(row.lanes[0].sharing).toBe("per_copy");
        expect(edited.status).toBe("ready");
        expect(unusedOf(edited)).toEqual([
            { entity_number: 31, field: "supply_rate", lane: 1 },
            { entity_number: 31, field: "export_rate", lane: 1 },
        ]);
        // A stated lane_end beside a stated export_rate always has calculated: none until export_rate is cleared.
        expect(statedOf(edited, 31, "lane_end", 1)).toMatchObject({ state: "used", calculated: { kind: "none" } });
        expect(statedOf(edited, 31, "sharing", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        const without_export = readOf(editBelt(edited_build, 31, { lane_1: { export_rate: undefined } }));
        expect(statedOf(without_export, 31, "lane_end", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "dead_end" } });

        const cleared = readOf(editBelt(edited_build, 31, {
            lane_1: { supply_rate: undefined, export_rate: undefined, lane_end: undefined, sharing: undefined },
        }));
        expect(cleared).toEqual(base);
    });

    it("keeps stated secondary_setpoint on a by-product lane (read as infinite by the engine) and lets stated lane_end override the by-product default", () => {
        const throttled = [...by_product_fixture.jellynut, ...by_product_fixture.jellynut_throttle] as Parameters<typeof blueprintOf>[0];
        const stored = savedBlueprinted(throttled, {
            research: NO_RESEARCH,
            setpoint: { item: JELLY, items_per_second: 1, copies: 1 },
        });
        const base = readOf(stored);
        expect(base.questions).toEqual([]);
        expect(beltByLine(base, 11).lanes[1]).toMatchObject({ ingredient: SEED, lane_end: { kind: "infinite" } });

        // Stated secondary setpoint on by-product lane: kept on row, engine reads as infinite end, no demand on suggested_target.
        const with_rate_build = editBelt(stored, 11, { lane_2: { export_rate: 7.5 } });
        const with_rate = readOf(with_rate_build);
        expect(unusedOf(with_rate)).toEqual([]);
        expect(with_rate.questions).toEqual([]);
        expect(beltByLine(with_rate, 11)).toMatchObject({
            strategy: BeltStrategy.EXPORT,
            lanes: [{}, { ingredient: SEED, consumption_per_second: 7.5 }],
        });
        expect(beltByLine(with_rate, 11).lanes[1]).not.toHaveProperty("lane_end");
        expect(statedOf(with_rate, 11, "export_rate", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(with_rate.build.suggested_target).toEqual(base.build.suggested_target);
        // Engine normalization turns the by-product export into an infinite end on a normal belt.
        const engine_belt = withByProductLanes(configOf(with_rate)).belts.find(b => b.id === beltByLine(with_rate, 11).id)!;
        expect(engine_belt.strategy).toBe(BeltStrategy.NORMAL);
        expect(engine_belt.lanes[1]).toMatchObject({ ingredient: SEED, lane_end: { kind: "infinite" } });
        expect(engine_belt.lanes[1]).not.toHaveProperty("consumption_per_second");
        expect(readOf(editBelt(with_rate_build, 11, { lane_2: { export_rate: undefined } }))).toEqual(base);

        // Stated lane_end on by-product lane overrides default infinite end; stated reports calculated "infinite".
        const with_end_build = editBelt(stored, 11, { lane_2: { lane_end: "dead_end" } });
        const with_end = readOf(with_end_build);
        expect(unusedOf(with_end)).toEqual([]);
        expect(beltByLine(with_end, 11).lanes[1].lane_end).toEqual({ kind: "dead_end" });
        expect(statedOf(with_end, 11, "lane_end", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "infinite" } });
        expect(readOf(editBelt(with_end_build, 11, { lane_2: { lane_end: undefined } }))).toEqual(base);
    });

    it("applies stated supply_rate on a belt fed by an outside inserter and caps the clocked build without outside supply", () => {
        const entities = [
            at(20, "infinity-chest", -1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: "iron-plate", quality: "normal", count: 100, mode: "at-least" }] } }),
            at(10, "stack-inserter", -0.5, -1.5, { direction: 12, quality: "legendary" }),
            ...belts(31, 4, 0.5, -1.5),
            at(1, "assembling-machine-3", 2.5, 1.5, { recipe: "iron-gear-wheel" }),
            arm(11, 2.5, -0.5),
            arm(12, 2.5, 3.5),
            ...belts(41, 4, 0.5, 4.5),
        ];
        const stored = editBelt(
            savedBlueprinted(entities, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } }),
            31,
            { lane_1: { item: null } },
        );
        const base = readOf(stored);
        expect(outsideSupplyOf(configOf(base)).inserters.size).toBe(1);

        const capped_build = editBelt(stored, 31, { lane_2: { supply_rate: 4 } });
        const capped = readOf(capped_build);
        expect(unusedOf(capped)).toEqual([]);
        expect(beltByLine(capped, 31).lanes[1].supply_rate).toBe(4);
        expect(outsideSupplyOf(configOf(capped)).inserters.size).toBe(1);
        // Once outside supply is stripped for clocking, supply_rate: 4 on the iron-plate lane caps iron-gear-wheel to 2/s.
        const clocked = withoutOutsideSupply(configOf(capped));
        expect(targetRateMaxOf(clocked)?.per_copy_per_second).toBe(2);
        expect(readOf(editBelt(capped_build, 31, { lane_2: { supply_rate: undefined } }))).toEqual(base);
    });

    it("keeps stated values on held-back belts and handles belt-addition conflicts without leaking into rows", () => {
        // Held-back belt: lane 1 is open (asked), lane 2 carries seeds from jellynut.
        const unfed = [...by_product_fixture.jellynut, ...by_product_fixture.jellynut_throttle].filter(e => e.entity_number < 31) as Parameters<typeof blueprintOf>[0];
        const open_stored = savedBlueprinted(unfed, { research: NO_RESEARCH, setpoint: { item: JELLY, items_per_second: 1, copies: 1 } });
        const open_base = readOf(open_stored);
        expect(open_base.questions.map(q => q.key)).toEqual(["lane-item:11:1"]);
        expect(open_base.build.layout.held_back.belts).toHaveLength(1);

        const held_build = editBelt(open_stored, 11, { flow_direction: 8, lane_1: { lane_end: "infinite" }, lane_2: { export_rate: 4 } });
        const held = readOf(held_build);
        expect(unusedOf(held)).toEqual([]);
        expect(held.build.layout.held_back.belts[0]).toMatchObject({
            flow_direction: 8,
            strategy: BeltStrategy.EXPORT,
            lanes: [{ ingredient: null, lane_end: { kind: "infinite" } }, { ingredient: SEED, consumption_per_second: 4 }],
        });
        expect(statedOf(held, 11, "flow_direction")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: 4 } });
        expect(statedOf(held, 11, "lane_end", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "dead_end" } });
        expect(statedOf(held, 11, "export_rate", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(readOf(editBelt(held_build, 11, { flow_direction: undefined, lane_1: { lane_end: undefined }, lane_2: { export_rate: undefined } }))).toEqual(open_base);

        // Carrying lane 2 keeps export_rate over stated lane_end -> lane_end is unused even while lane 1 stays open,
        // while genuinely open lane 1 still defers its supply_rate and export_rate.
        const held_overridden_build = editBelt(open_stored, 11, {
            lane_1: { supply_rate: 2, export_rate: 3, lane_end: "infinite" },
            lane_2: { export_rate: 4, lane_end: "dead_end" },
        });
        const held_overridden = readOf(held_overridden_build);
        expect(held_overridden.questions.map(q => q.key)).toEqual(["lane-item:11:1"]);
        expect(held_overridden.build.layout.held_back.belts[0].lanes[1]).toEqual({ ingredient: SEED, stack_size: 1, consumption_per_second: 4 });
        expect(unusedOf(held_overridden)).toEqual([{ entity_number: 11, field: "lane_end", lane: 2 }]);
        expect(readOf(editBelt(held_overridden_build, 11, {
            lane_1: { supply_rate: undefined, export_rate: undefined, lane_end: undefined },
            lane_2: { export_rate: undefined, lane_end: undefined },
        }))).toEqual(open_base);

        // Conflicting statements on two pieces of one line: belt-addition conflict blocks config, hides import question, not unused.
        const conflict_stored = savedBlueprinted(GEARS, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const with_conflict: StoredBuild = {
            ...conflict_stored,
            entities: conflict_stored.entities.map(record => {
                if (record.entity_number === 31 && record.kind === "belt") return { ...record, flow_direction: 4, lanes: { 1: { lane_end: "dead_end" } } };
                if (record.entity_number === 34 && record.kind === "belt") return { ...record, flow_direction: 12, lanes: { 1: { lane_end: "infinite" } } };
                return record;
            }),
        };
        const conflict_read = readOf(with_conflict);
        expect(conflict_read.status).toBe("partial");
        expect(unusedOf(conflict_read)).toEqual([]);
        expect(conflict_read.questions.map(q => q.key)).toEqual(["belt-addition:31:0:flow_direction", "belt-addition:31:1:lane_end"]);
    });

    it("applies flow_direction on a splitter line (lane_lines: null) while marking lane statements unused", () => {
        const splitter_build = [
            at(1, "assembling-machine-3", 0.5, -1.5, { recipe: "iron-gear-wheel" }),
            at(2, "stack-inserter", 0.5, 0.5, { direction: 0 }),
            at(8, "steel-chest", -0.5, 1.5),
            at(9, "turbo-transport-belt", 0.5, 1.5, { direction: 4 }),
            at(10, "turbo-splitter", 1.5, 2, { direction: 4, input_priority: "left", output_priority: "left" }),
            at(12, "fast-inserter", 1.5, 3.5, { direction: 0 }),
            at(13, "steel-chest", 1.5, 4.5),
        ];
        const stored = savedBlueprinted(splitter_build, { setpoint: { item: GEAR, items_per_second: 1, copies: 1 } });
        const base = readOf(stored);
        const splitter_line = base.build.layout.lines.find(line => line.first === 10)!;
        expect(splitter_line.lane_lines).toBeNull();

        const edited_build = editBelt(stored, 10, {
            flow_direction: 12,
            lane_1: { supply_rate: 5, export_rate: 2, lane_end: "infinite", sharing: "per_copy" },
        });
        const edited = readOf(edited_build);
        expect(beltByLine(edited, 10).flow_direction).toBe(12);
        expect(statedOf(edited, 10, "flow_direction")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(unusedOf(edited)).toEqual([
            { entity_number: 10, field: "supply_rate", lane: 1 },
            { entity_number: 10, field: "lane_end", lane: 1 },
            { entity_number: 10, field: "sharing", lane: 1 },
            { entity_number: 10, field: "export_rate", lane: 1 },
        ]);
        expect(readOf(editBelt(edited_build, 10, {
            flow_direction: undefined,
            lane_1: { supply_rate: undefined, export_rate: undefined, lane_end: undefined, sharing: undefined },
        }))).toEqual(base);
    });
});

describe("drills onto a belt see stated supply, end, secondary setpoint and direction", () => {
    const drill_research: ImportInputs["research"] = {
        profile: "Test",
        template: null,
        bonuses: { ...ALL_RESEARCH.bonuses, mining_drill_productivity_bonus: 0, belt_stack_size_bonus: 3 },
    };
    const drillScaffold = () => {
        const text = textOf("resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.scaffold");
        const inputs: ImportInputs = { research: drill_research, answers: {}, setpoint: { item: BRICK, copies: 1 } };
        const stored = storedBuildOfPaste(text, inputs, importOf(text, inputs), DATA, { items_per_second: 0.5 });
        if ("kind" in stored) throw new Error(stored.problem);
        return stored;
    };

    it.each<[string, Parameters<typeof setBeltAdditions>[1], string]>([
        ["supply_rate on drill lane", { lane_2: { supply_rate: 10 } }, "drill:belt-other-supply"],
        ["infinite lane_end on drill lane", { lane_2: { lane_end: "infinite" } }, "drill:onto-belt"],
        ["unknown lane_end on empty lane 1", { lane_1: { lane_end: "unknown" } }, "drill:onto-belt"],
        ["secondary_setpoint on drill lane", { lane_2: { export_rate: 5 } }, "drill:onto-belt"],
        ["flow_direction other than east", { flow_direction: 8 }, "drill:onto-belt"],
    ])("leaves the drill out for %s, keeps the stated value on the belt row (not unused), and restores the whole result on clear", (_label, patch, code) => {
        const stored = drillScaffold();
        const base = readOf(stored);
        expect(base.build.drills).toHaveLength(1);
        expect(leftOutDrills(base)).toEqual([]);

        // Without lane item answers, the belt is held back with the stated values kept and not unused.
        const stated_build = editBelt(stored, 1, patch);
        const stated = readOf(stated_build);
        expect(stated.build.drills).toEqual([]);
        expect(leftOutDrills(stated)).toEqual([{ entity_number: 7, code }]);
        expect(unusedOf(stated)).toEqual([]);
        expect(stated.build.layout.held_back.belts).toHaveLength(1);

        // With lane items stated (lane 1 empty, lane 2 stone), belt 1 has a finished row carrying the stated value, still not unused, and Check accepts it.
        const with_items = readOf(editBelt(stated_build, 1, { lane_1: { item: null }, lane_2: { item: STONE } }));
        expect(with_items.build.drills).toEqual([]);
        expect(leftOutDrills(with_items)).toEqual([{ entity_number: 7, code }]);
        expect(unusedOf(with_items)).toEqual([]);
        expect(with_items.status).toBe("ready");
        expect(ConfigSchema.safeParse(configOf(with_items)).error).toBeUndefined();
        const row = beltByLine(with_items, 1);
        if (patch.flow_direction !== undefined) expect(row.flow_direction).toBe(patch.flow_direction);
        if (patch.lane_2?.supply_rate !== undefined) expect(row.lanes[1].supply_rate).toBe(patch.lane_2.supply_rate);
        if (patch.lane_2?.lane_end !== undefined) expect(row.lanes[1].lane_end).toEqual({ kind: patch.lane_2.lane_end });
        if (patch.lane_1?.lane_end !== undefined) expect(row.lanes[0].lane_end).toEqual({ kind: patch.lane_1.lane_end });
        if (patch.lane_2?.export_rate !== undefined) expect(row.lanes[1]).toMatchObject({ consumption_per_second: patch.lane_2.export_rate });

        // Clearing restores drill 7, its ore, and every row identically as a whole result.
        const clear_patch: Parameters<typeof setBeltAdditions>[1] = {
            ...(patch.flow_direction !== undefined && { flow_direction: undefined }),
            ...(patch.lane_1 !== undefined && { lane_1: Object.fromEntries(Object.keys(patch.lane_1).map(k => [k, undefined])) }),
            ...(patch.lane_2 !== undefined && { lane_2: Object.fromEntries(Object.keys(patch.lane_2).map(k => [k, undefined])) }),
        };
        const cleared = readOf(editBelt(stated_build, 1, clear_patch));
        expect(cleared).toEqual(base);
    });

    it("reports unused rates on a settled-empty lane while the other lane is open, and defers rates on unresolved lanes", () => {
        const stored = drillScaffold();
        const base = readOf(stored);

        // Direction 8 leaves the drill out; lane 1 is settled empty with rates while only lane 2 is open.
        const empty_lane1_build = editBelt(stored, 1, {
            flow_direction: 8,
            lane_1: { item: null, supply_rate: 2, export_rate: 4 },
            lane_2: { supply_rate: 6 },
        });
        const empty_lane1 = readOf(empty_lane1_build);
        expect(empty_lane1.questions.map(q => q.key)).toEqual(["lane-item:1:2"]);
        expect(unusedOf(empty_lane1)).toEqual([
            { entity_number: 1, field: "supply_rate", lane: 1 },
            { entity_number: 1, field: "export_rate", lane: 1 },
        ]);
        expect(readOf(editBelt(empty_lane1_build, 1, {
            flow_direction: undefined,
            lane_1: { item: undefined, supply_rate: undefined, export_rate: undefined },
            lane_2: { supply_rate: undefined },
        }))).toEqual(base);

        // While drill-ore:7 is open (setpoint.item: null): an unstated lane waiting on the drill defers its rate,
        // while a lane stated empty immediately reports its rates as unused.
        const open_ore: StoredBuild = { ...stored, setpoint: { ...stored.setpoint, item: null } };
        const open_ore_base = readOf(open_ore);
        expect(open_ore_base.questions.map(q => q.key)).toEqual(["drill-ore:7"]);

        const waiting_lane1_build = editBelt(open_ore, 1, { lane_1: { supply_rate: 2 } });
        const waiting_lane1 = readOf(waiting_lane1_build);
        expect(waiting_lane1.questions.map(q => q.key)).toEqual(["drill-ore:7"]);
        expect(unusedOf(waiting_lane1)).toEqual([]);
        expect(readOf(editBelt(waiting_lane1_build, 1, { lane_1: { supply_rate: undefined } }))).toEqual(open_ore_base);

        const settled_empty_waiting_build = editBelt(open_ore, 1, { lane_1: { item: null, supply_rate: 2, export_rate: 4 } });
        const settled_empty_waiting = readOf(settled_empty_waiting_build);
        expect(settled_empty_waiting.questions.map(q => q.key)).toEqual(["drill-ore:7"]);
        expect(unusedOf(settled_empty_waiting)).toEqual([
            { entity_number: 1, field: "supply_rate", lane: 1 },
            { entity_number: 1, field: "export_rate", lane: 1 },
        ]);
        expect(readOf(editBelt(settled_empty_waiting_build, 1, { lane_1: { item: undefined, supply_rate: undefined, export_rate: undefined } }))).toEqual(open_ore_base);
    });

    it("keeps the drill admitted for agreeing statements and empty-lane rates, and agrees with refusedBeltDrills when lane 2 is stated empty", () => {
        const stored = drillScaffold();
        // Agreeing statements keep the drill admitted.
        const agreeing = readOf(editBelt(stored, 1, {
            flow_direction: 4,
            lane_1: { lane_end: "dead_end", supply_rate: 10, export_rate: 5 },
            lane_2: { lane_end: "dead_end" },
        }));
        expect(leftOutDrills(agreeing)).toEqual([]);
        expect(agreeing.build.drills).toHaveLength(1);
        expect(agreeing.status).toBe("ready");
        expect(drillBeltProblems(configOf(agreeing))).toEqual([]);
        // supply_rate and export_rate on empty lane 1 are dropped and unused.
        expect(unusedOf(agreeing)).toEqual([
            { entity_number: 1, field: "supply_rate", lane: 1 },
            { entity_number: 1, field: "export_rate", lane: 1 },
        ]);

        // Lane 2 stated empty with supply_rate / export_rate: rates do not apply on an empty lane, so drill is not
        // falsely refused for belt-other-supply before flows; flows sees the stone contradiction instead.
        for (const extra of [{ supply_rate: 10 }, { export_rate: 5 }]) {
            const empty_lane2 = readOf(editBelt(stored, 1, { lane_2: { item: null, ...extra } }));
            expect(leftOutDrills(empty_lane2)).not.toEqual([{ entity_number: 7, code: "drill:belt-other-supply" }]);
            expect(empty_lane2.build.stated_contradictions).toEqual(expect.arrayContaining([
                expect.objectContaining({ entity_number: 1, lane: 2, field: "item", value: null }),
            ]));
            expect(unusedOf(empty_lane2)).toEqual([
                { entity_number: 1, field: "supply_rate" in extra ? "supply_rate" : "export_rate", lane: 2 },
            ]);
        }

        // With lane 1 carrying an item so belt 1 has a row, lane 2 stated empty + supply_rate gives the same refusal
        // (`drill:onto-belt`) as refusedBeltDrills, with supply_rate unused.
        const with_lane1_item = readOf(editBelt(stored, 1, { lane_1: { item: IRON }, lane_2: { item: null, supply_rate: 10 } }));
        expect(leftOutDrills(with_lane1_item)).toEqual([{ entity_number: 7, code: "drill:onto-belt" }]);
        expect(unusedOf(with_lane1_item)).toEqual([{ entity_number: 1, field: "supply_rate", lane: 2 }]);

        // Lane 2 stated empty with lane_end: "infinite": lane_end counts on an empty lane, so pre-flow check and refusedBeltDrills agree on drill:onto-belt.
        const empty_with_end = readOf(editBelt(stored, 1, { lane_2: { item: null, lane_end: "infinite" } }));
        expect(leftOutDrills(empty_with_end)).toEqual([{ entity_number: 7, code: "drill:onto-belt" }]);
    });

    it("never admits a drill whose blueprint shape is refused (wrong direction or non-dead-end)", () => {
        const text = textOf("resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.scaffold");
        const decoded = decodeBlueprintFileBrowser(text) as unknown as { blueprint: { entities: ({ entity_number: number; name: string; position: { x: number; y: number }; direction?: number })[] } };
        const base_entities = decoded.blueprint.entities;

        // Extend the belt past tile 6 (at x=4.5, y=-2.5) so its blueprint end is not a dead end at the pickup.
        const extended = [...base_entities, at(30, "turbo-transport-belt", 5.5, -2.5, { direction: 4 })];
        const ext_stored = savedBlueprinted(extended, { research: drill_research, setpoint: { item: BRICK, items_per_second: 0.5, copies: 1 } });
        expect(leftOutDrills(readOf(ext_stored))).toEqual([{ entity_number: 7, code: "drill:onto-belt" }]);
        const with_dead_end = readOf(editBelt(ext_stored, 1, { lane_1: { lane_end: "dead_end" }, lane_2: { lane_end: "dead_end" } }));
        expect(leftOutDrills(with_dead_end)).toEqual([{ entity_number: 7, code: "drill:onto-belt" }]);
        expect(with_dead_end.build.drills).toEqual([]);

        // Fast belt instead of turbo belt: stating flow_direction: 4 never admits it.
        const wrong_belt = base_entities.map(e => e.name === "turbo-transport-belt" ? { ...e, name: "fast-transport-belt" } : e);
        const fast_stored = savedBlueprinted(wrong_belt, { research: drill_research, setpoint: { item: BRICK, items_per_second: 0.5, copies: 1 } });
        const with_east = readOf(editBelt(fast_stored, 1, { flow_direction: 4 }));
        expect(leftOutDrills(with_east)).toEqual([{ entity_number: 7, code: "drill:onto-belt" }]);
        expect(with_east.build.drills).toEqual([]);
    });
});

describe("swapped lane_lines ([2, 1]) resolves every lane field and calculated_belts by physical lane", () => {
    it("maps physical lanes 1 and 2 to swapped row indices 1 and 0 across beltRowOf, withExports, calculatedBeltsOf and isImportAdditionUsed", () => {
        const geometry = {
            lines: [{
                first: 31,
                pieces: [31, 32],
                belt_type: { value: "turbo-transport-belt", basis: "game" },
                flow_direction: { value: 4, basis: "game" },
                pickups: [{
                    inserter: 11,
                    piece: 32,
                    lane_ends: [{ value: "dead_end", basis: "game" }, { value: "infinite", basis: "game" }],
                }],
                sharing: [{ value: "shared", basis: "game" }, { value: "per_copy", basis: "game" }],
            }],
            copy_offset: { value: { x: 0, y: 10 }, basis: "game" },
        } as unknown as BuildGeometry;

        // Swapped: row index 0 is physical lane 2 (IRON), row index 1 is physical lane 1 (GEAR).
        const belt_id: BeltId = {
            id: 1,
            lines: [31],
            first_line: 31,
            items: [IRON, GEAR],
            lanes: [{ ingredient: IRON }, { ingredient: GEAR }],
            lane_lines: [2, 1],
        };
        const lane_values: NonNullable<ImportInputs["lane_values"]> = {
            "31:1": { supply_rate: 11, lane_end: "infinite", sharing: "per_copy" },
            "31:2": { supply_rate: 22, export_rate: 7, lane_end: "dead_end", sharing: "shared" },
        };
        const belt_overrides: NonNullable<ImportInputs["belt_overrides"]> = { 31: { flow_direction: 12 } };

        const makeRow = beltRowOf({
            geometry,
            paths: new Map(),
            copies: 2,
            answers: {},
            lane_values,
            belt_overrides,
            sharing_answer: new Map(),
            cut_lanes: [],
            supplied_lanes: new Set(),
            asksRate: () => false,
            rates: new Map(),
            by_products: new Set(),
        });
        const row = withExports(makeRow(belt_id), belt_id, new Map(), new Set(), lane_values);

        expect(row.flow_direction).toBe(12);
        expect(row.strategy).toBe(BeltStrategy.EXPORT);
        // Row index 0 = physical lane 2: supply_rate 22, export_rate 7 (wins over lane_end: dead_end), sharing: shared.
        expect(row.lanes[0]).toMatchObject({ ingredient: IRON, supply_rate: 22, consumption_per_second: 7, sharing: "shared" });
        expect(row.lanes[0]).not.toHaveProperty("lane_end");
        // Row index 1 = physical lane 1: supply_rate 11, lane_end: infinite, sharing: per_copy.
        expect(row.lanes[1]).toMatchObject({ ingredient: GEAR, supply_rate: 11, lane_end: { kind: "infinite" }, sharing: "per_copy" });
        expect(row.lanes[1]).not.toHaveProperty("consumption_per_second");

        // collectAssemblyMarks + statedValuesOf resolve both state and calculated values by physical lane through lane_lines: [2, 1].
        const marks = collectAssemblyMarks({
            ids: { machines: [], drills: [], inserters: [], belts: [belt_id], chests: [], lines: [], differences: [], problems: [], left_out_inserters: [], left_out_drills: [], final: true },
            kept_inserters: [], kept_chests: [], held_inserters: new Set(), waiting_drills: new Set(), held_belt_ids: [],
            listed: { machines: [], drills: [], belts: [row], chests: [] },
            held_back: { belts: [], inserters: [], drills: [] },
            researched: { machines: new Map(), drills: new Map(), silos: new Map(), belt_stacks: new Map() },
            auto_remove_cargo: new Map(), front_end_marks: new Map(), speed_of: new Map(), entity_of: new Map(), ends_of: new Map(),
            drill_belts: new Map(),
            flows: { lanes: [], pieces: [], machines: [], chests: [], drills: [], left_out_drills: [], recyclers: [], circuit_set: [], unread: [], questions: [], no_product: [], drop_hands: [], used_stated_lanes: new Set(), used_drill_ores: new Set(), applied_lanes: new Map(), rejected_lanes: new Set() },
            geometry, paths: new Map(), copies: 2, arm_lines: [31], asks_sharing_lines: new Set(), asksRate: () => false,
            by_products: new Set(), singleItemFeeders: () => null, walked_stacks: new Set(), walked_items: new Set(),
            unpaired_entrances: [], cut_lane_lines: new Set(),
            inputs: { research: ALL_RESEARCH, answers: {}, lane_values, belt_overrides },
            data: DATA,
        });
        const fake_build = { whole: null, removed_entities: [] } as unknown as ImportBuild;
        const stated = statedValuesOf(
            { build: fake_build, chosen_marks: marks, whole_marks: marks, used_circuit_recipes: new Set() },
            {
                entities: [],
                agreed_belts: [
                    { addition: { on: "belt", at: 31, field: "flow_direction", value: 12 }, tiles: [31] },
                    { addition: { on: "lane", at: 31, lane: 1, field: "supply_rate", value: 11 }, tiles: [31] },
                    { addition: { on: "lane", at: 31, lane: 1, field: "lane_end", value: "infinite" }, tiles: [31] },
                    { addition: { on: "lane", at: 31, lane: 1, field: "sharing", value: "per_copy" }, tiles: [31] },
                    { addition: { on: "lane", at: 31, lane: 2, field: "supply_rate", value: 22 }, tiles: [31] },
                    { addition: { on: "lane", at: 31, lane: 2, field: "export_rate", value: 7 }, tiles: [31] },
                    { addition: { on: "lane", at: 31, lane: 2, field: "lane_end", value: "dead_end" }, tiles: [31] },
                    { addition: { on: "lane", at: 31, lane: 2, field: "sharing", value: "shared" }, tiles: [31] },
                ],
                conflicts: [],
                astray_belts: [],
                unused_loader_filters: [],
            },
        );
        const byKey = (field: string, lane?: 1 | 2) => stated.find(s => s.field === field && ("lane" in s ? s.lane : undefined) === lane);
        expect(byKey("flow_direction")).toMatchObject({ state: "used", calculated: { kind: "calculated", value: 4 } });
        expect(byKey("supply_rate", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(byKey("lane_end", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "dead_end" } });
        expect(byKey("sharing", 1)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "shared" } });
        expect(byKey("supply_rate", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(byKey("export_rate", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: null } });
        expect(byKey("sharing", 2)).toMatchObject({ state: "used", calculated: { kind: "calculated", value: "per_copy" } });
        // Physical lane 2's lane_end was beaten by export_rate: unused!
        expect(byKey("lane_end", 2)).toMatchObject({ state: "unused", calculated: { kind: "none" } });
    });
});
