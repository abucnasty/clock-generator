// The edits check what they write without the schemas of the records. Here each of them is held against its schema: for every
// field that an edit sets, with values at the limits and beyond, the edit refuses what the reader of a build refuses, and no more.
import { describe, expect, it } from "vitest";
import { at, buildOf, DATA, recordsOf } from "../../../tests/import/layout-builds";
import { recordOfEntity } from "../../blueprint-io/entity";
import { recordKindOf, type EntityRecord } from "../../entities/record/all";
import { isRecord } from "../../entities/record/refusal";
import { withAdditionsOn } from "../../layout-build/additions";
import type { Addition } from "../../layout-build/answers";
import { editDataOf } from "../../stored-build/edit-data";
import { typesIn } from "../../stored-build/read";
import { readBuild, type StoredBuild } from "../build";
import { setBeltAdditions, setEntityAdditions } from "./additions";
import { setAdvanced } from "./head";
import type { StatedOfEntity } from "./places";
import type { LayoutEdit } from "./records";
import { setValues, type EntityValues } from "./values";

const EDIT_DATA = editDataOf(DATA);
const typeOf = typesIn(DATA);

const HOSTILE: readonly unknown[] = [
    null, true, false, "", "x", "a/b", "normal", "epic", "input", 0, -0.5, 0.5, 1, 2, 15, 1.5, -1, -80, -80.5, -100, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, 1e300,
    Number.NaN, Number.POSITIVE_INFINITY, [], [null], {}, { name: "iron-plate" },
];

/** The value with each part of it, at any depth, replaced by each hostile value, left out, and with a key that nothing knows */
function variantsOf(value: unknown): unknown[] {
    const within = Array.isArray(value)
        ? value.flatMap((one, index) => variantsOf(one).map(variant => value.map((other, place) => place === index ? variant : other)))
        : isRecord(value) ? [
            ...Object.entries(value).flatMap(([key, one]) => variantsOf(one).map(variant => ({ ...value, [key]: variant }))),
            ...Object.keys(value).map(key => Object.fromEntries(Object.entries(value).filter(([other]) => other !== key))),
            { ...value, unknown_key: 1 },
        ] : [];
    return [value, ...HOSTILE, ...within];
}

const opens = (build: StoredBuild): boolean => readBuild(build, typeOf).kind === "build";
const buildWith = (record: EntityRecord): StoredBuild => ({ ...recordsOf(buildOf([])), entities: [record] });

/** Expects one decision and one record of the edit and of the reader for each variant, and both decisions at least once */
function expectOneDecision(given: StoredBuild, values: readonly unknown[], edit: (value: unknown) => LayoutEdit, expected: (value: unknown) => StoredBuild | undefined): void {
    const decisions = new Set<boolean>();
    for (const value of values) {
        const outcome = edit(value)(given, EDIT_DATA), right = expected(value);
        const said = JSON.stringify(value, (_key, one) => typeof one === "number" && !Number.isFinite(one) ? String(one) : one);
        expect([said, outcome.kind]).toEqual([said, right === undefined ? "refused" : "edited"]);
        decisions.add(right !== undefined);
        if (outcome.kind === "refused") {
            expect(outcome.code).toBe("wrong-value");
            expect(outcome.reason).toMatch(/^[A-Z][^\d]*\.$/);
            continue;
        }
        expect(outcome.build).toEqual(right);
        expect([said, opens(outcome.build)]).toEqual([said, true]);
    }
    expect(decisions.size).toBe(2);
}

const ITEM_FILTER = { index: 1, name: "iron-plate", quality: "rare", comparator: "=" };
const INVENTORY = { bar: 3, filters: [ITEM_FILTER] };
const VALUES: readonly [string, keyof EntityValues, unknown][] = [
    ["steel-chest", "quality", "rare"],
    ["assembling-machine-3", "recipe", "pipe"], ["assembling-machine-3", "recipe_quality", "rare"], ["assembling-machine-3", "mirror", true],
    ["stack-inserter", "override_stack_size", 4], ["stack-inserter", "use_filters", true], ["stack-inserter", "filters", [ITEM_FILTER]],
    ["stack-inserter", "filter_mode", "blacklist"], ["stack-inserter", "spoil_priority", "fresh-first"],
    ["loader", "filters", [ITEM_FILTER]], ["loader", "filter_mode", "whitelist"], ["loader", "type", "output"],
    ["steel-chest", "bar", 5], ["cargo-wagon", "inventory", INVENTORY], ["car", "trunk_inventory", INVENTORY],
    ["infinity-chest", "infinity_settings", { filters: [{ name: "iron-plate", index: 1, quality: "normal", count: 5, mode: "exactly" }], remove_unfiltered_items: true }],
    ["infinity-pipe", "infinity_settings", { name: "water", mode: "at-least", percentage: 0.5, temperature: 15 }],
    ["requester-chest", "request_filters", {
        sections: [{ index: 1, active: true, group: "one", multiplier: 2, filters: [{ ...ITEM_FILTER, count: 5, type: "item", import_from: "nauvis", request_from: "x", max_count: 9, minimum_delivery_count: 1 }] }], trash_not_requested: true,
    }],
    ["rocket-silo", "use_transitional_requests", true], ["underground-belt", "type", "input"],
    ["splitter", "input_priority", "left"], ["splitter", "output_priority", "right"], ["splitter", "filter", { name: "iron-plate", quality: "rare", comparator: "=" }],
];

describe("the settings of a blueprint", () => {
    it.each(VALUES)("%s takes for %s what a paste takes", (name, key, valid) => {
        const entity = at(1, name, 0.5, 0.5);
        // the edit takes these two for no setting, as the page gives them
        const isNone = (value: unknown) => (value === null && key.endsWith("inventory")) || (value === false && key === "use_transitional_requests");
        const given = recordsOf(buildOf([entity]));
        expectOneDecision(given, variantsOf(valid).filter(value => !isNone(value)), value => setValues([1], { [key]: value }), value => {
            const read = recordOfEntity(recordKindOf(given.entities[0].kind), { ...entity, [key]: value }, { wired: false });
            return read.kind === "refused" || read.wrong.length > 0 ? undefined : { ...given, entities: [read.record] };
        });
    });
});

const IRON = { name: "iron-plate", quality: "normal" as const };
const CONSTANT = { type: "CONSTANT", value: 3 }, SOURCE = "SOURCE";
const conditions = (...sides: object[]) => sides.map(left => ({ left, operator: ">=", right: CONSTANT }));
const ON_ENTITIES = [
    { type: "INVENTORY_ITEM", entity: SOURCE, item_name: IRON }, { type: "AUTOMATED_INSERTION_LIMIT", entity: "SINK", item_name: IRON }, { type: "OUTPUT_BLOCK", entity: SOURCE },
    { type: "CRAFTING_PROGRESS", entity: SOURCE }, { type: "BONUS_PROGRESS", entity: SOURCE }, { type: "MACHINE_STATUS", entity: SOURCE, status: "WORKING" },
];
const ON_HAND = [{ type: "HAND_QUANTITY" }, { type: "HAND_QUANTITY", item_name: IRON }, { type: "INSERTER_STACK_SIZE" }];
const conditional = (...sides: object[]) => ({ mode: "CONDITIONAL", rule_set: { operator: "AND", rules: [...conditions(...sides), { operator: "OR", rules: conditions(CONSTANT) }] }, latch: { release: { operator: "OR", rules: conditions(CONSTANT) } } });
const CLOCKED = { mode: "CLOCKED", ranges: [{ start: 1, end: 5 }], window_cycle_ticks: 60, decider_build_order: 1, latency_ticks: 1 };

const STATED: readonly [string, string, keyof StatedOfEntity, readonly unknown[], object?][] = [
    ["a machine", "assembling-machine-3", "crafting_speed", [2.5]], ["a machine", "assembling-machine-3", "productivity", [10]], ["a machine", "assembling-machine-3", "energy_consumption_bonus", [-20]],
    ["a machine", "assembling-machine-3", "fuel", [IRON]], ["a machine", "assembling-machine-3", "recipe", [IRON], { recipe: null }],
    ["a silo", "rocket-silo", "crafting_speed", [2.5]], ["a silo", "rocket-silo", "productivity", [10]], ["a silo", "rocket-silo", "remove_cargo", [true]], ["a silo", "rocket-silo", "contents", [[{ item: IRON, count: 5 }]]],
    ["a drill", "electric-mining-drill", "productivity", [10]], ["a drill", "electric-mining-drill", "speed_bonus", [10]], ["a drill", "electric-mining-drill", "ore", [IRON]],
    ["a drill", "electric-mining-drill", "enable_control", [{ mode: "AUTO" }, CLOCKED, conditional(...ON_ENTITIES), conditional(...ON_HAND)]],
    ["an inserter", "stack-inserter", "enable_control", [{ mode: "ALWAYS" }, CLOCKED, conditional(...ON_ENTITIES, ...ON_HAND)]],
    ["an inserter", "stack-inserter", "filters", [[IRON]], { filters: null }], ["an inserter", "stack-inserter", "front_end_supply", ["kept_fed", "moving", "drained"]],
    ["a loader", "loader", "filters", [[IRON]], { filters: null }], ["a wagon", "cargo-wagon", "contents", [[{ slot: 1, item: IRON, count: 5 }]]],
    ["an underground belt", "underground-belt", "output_end", ["drain", "shut"]],
];

/** An item without its quality at any depth: the edit writes the normal one, which the next test covers */
const hasNoQuality = (value: unknown): boolean => Array.isArray(value) ? value.some(hasNoQuality)
    : isRecord(value) && (typeof value.name === "string" && (value.quality ?? null) === null || Object.values(value).some(hasNoQuality));

describe("what only the user states", () => {
    it.each(STATED)("for %s (%s): the edit takes for %s what the reader takes", (_what, name, field, valid, circuit_set) => {
        const plain = recordsOf(buildOf([at(1, name, 0.5, 0.5)]));
        const given = buildWith({ ...plain.entities[0], ...(circuit_set && { circuit_set }) } as EntityRecord);
        expectOneDecision(given, valid.flatMap(variantsOf).filter(value => !hasNoQuality(value)), value => setEntityAdditions([1], { [field]: value }), value => {
            const build = buildWith(withAdditionsOn(given.entities[0], [{ on: "entity", at: 1, field, value } as Addition], undefined));
            return opens(build) ? build : undefined;
        });
    });

    it("has the normal quality for an item that comes without one", () => {
        const given = recordsOf(buildOf([at(1, "electric-mining-drill", 1.5, 1.5)]));
        const rule = { mode: "CONDITIONAL", rule_set: { operator: "AND", rules: conditions({ type: "INVENTORY_ITEM", entity: SOURCE, item_name: { name: "iron-ore" } }) } };
        const outcome = setEntityAdditions([1], { ore: { name: "iron-ore" }, enable_control: rule } as never)(given, EDIT_DATA);
        if (outcome.kind === "refused") throw new Error(outcome.reason);
        expect(opens(outcome.build)).toBe(true);
        const IRON_ORE = { name: "iron-ore", quality: "normal" };
        expect(outcome.build.entities[0]).toMatchObject({ ore: IRON_ORE, overrides: { enable_control: { rule_set: { rules: [{ left: { item_name: IRON_ORE } }] } } } });
    });
});

const BELT_STATED: readonly [string, Record<string, unknown>, (value: unknown) => object][] = [
    ["flow_direction", { flow_direction: 4 }, value => ({ flow_direction: value })],
    ["item", { lane_1: { item: IRON } }, value => ({ lane_1: { item: value } })],
    ["supply_rate", { lane_1: { supply_rate: 12.5 } }, value => ({ lane_1: { supply_rate: value } })],
    ["lane_end", { lane_1: { lane_end: "infinite" } }, value => ({ lane_1: { lane_end: value } })],
    ["sharing", { lane_1: { sharing: "per_copy" } }, value => ({ lane_1: { sharing: value } })],
    ["stack_size", { lane_1: { stack_size: 4 } }, value => ({ lane_1: { stack_size: value } })],
    ["export_rate", { lane_2: { export_rate: 6 } }, value => ({ lane_2: { export_rate: value } })],
];

describe("what is stated for a belt", () => {
    it.each(BELT_STATED)("takes for %s what the reader takes", (field, valid_patch, patchOf) => {
        const given = recordsOf(buildOf([at(1, "transport-belt", 0.5, 0.5)]));
        const raw = field === "flow_direction" ? valid_patch.flow_direction : (valid_patch[field === "export_rate" ? "lane_2" : "lane_1"] as Record<string, unknown>)[field];
        const values = field === "item" ? [null, ...variantsOf(raw).filter(value => !hasNoQuality(value))] : variantsOf(raw);
        const lane_key = field === "export_rate" ? "2" : "1";
        const record_field = field === "export_rate" ? "secondary_setpoint" : field;
        expectOneDecision(given, values, value => setBeltAdditions(1, patchOf(value)), value => {
            const record = field === "flow_direction"
                ? { ...given.entities[0], flow_direction: value }
                : { ...given.entities[0], lanes: { [lane_key]: { [record_field]: value } } };
            const build = buildWith(record as EntityRecord);
            // The saved format accepts stack sizes above 4 so the reader can open and report a contradiction, while edits refuse them.
            if (field === "stack_size" && typeof value === "number" && value > 4) return undefined;
            return opens(build) ? build : undefined;
        });
    });

    it("keeps saved builds with stack sizes above four openable even though edits refuse them", () => {
        const given = recordsOf(buildOf([at(1, "transport-belt", 0.5, 0.5)]));
        expect(opens(buildWith({ ...given.entities[0], lanes: { 1: { stack_size: 5 } } } as EntityRecord))).toBe(true);
    });

    it("has the normal quality for a lane item that comes without one", () => {
        const given = recordsOf(buildOf([at(1, "transport-belt", 0.5, 0.5)]));
        const outcome = setBeltAdditions(1, { lane_1: { item: { name: "iron-plate" } as never } })(given, EDIT_DATA);
        if (outcome.kind === "refused") throw new Error(outcome.reason);
        expect(opens(outcome.build)).toBe(true);
        expect(outcome.build.entities[0]).toMatchObject({ lanes: { 1: { item: IRON } } });
    });
});

it.each([["terminal_swing_count", 2], ["search_for_fewer_wake_ups", true], ["judged_start", "cold"]] as const)("the Advanced setting %s takes what the reader takes", (key, valid) => {
    const given = recordsOf(buildOf([]));
    expectOneDecision(given, variantsOf(valid), value => setAdvanced({ [key]: value }), value => {
        const build = { ...given, advanced: { [key === "terminal_swing_count" ? "setpoint_swing_count" : key]: value } } as StoredBuild;
        return opens(build) ? build : undefined;
    });
});
