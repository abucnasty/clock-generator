// A user saves a build with inserters and opens it again: each one still has its filters, its hand and what the user set, and a rule of an inserter can read its hand.
import { describe, expect, it } from "vitest";
import { expectOwned, expectStored, expectThroughRecord, expectWrong, readEntity, refusedAt, samplesOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { itemRef } from "../../data/item-ref";
import { INSERTER, type InserterRecord } from "./record";

const NAME = "stack-inserter";
const coal = { name: "coal", quality: "normal", comparator: "=" };
const fuel = [{ item: { name: "coal" }, inventory: 1, slot: 0, count: 5 }];

it("gives every inserter of the samples back to its blueprint", () => {
    const samples = samplesOf(INSERTER);
    expect(samples.length).toBeGreaterThan(2000);
    expectThroughRecord(INSERTER, samples);
});

it("has each field that the blueprint states", () => {
    expectOwned(INSERTER, NAME, [{ use_filters: true }, { use_filters: false }, { filter_mode: "whitelist" }, { filter_mode: "blacklist" }, { spoil_priority: "spoiled-first" }, { spoil_priority: "fresh-first" },
        { override_stack_size: 0 }, { override_stack_size: 16 }, { filters: [] }, { filters: [{ index: 1, ...coal }, { index: 2 }, { index: 3, quality: "a mod's", comparator: "≥" }] },
        // listed, but switched off
        { use_filters: false, filters: [{ index: 1, ...coal }] }]);
    expectWrong(INSERTER, NAME, [{ use_filters: 1 }, { filter_mode: "none" }, { spoil_priority: "spoiled_first" }, { spoil_priority: null }, { override_stack_size: 1.5 }, { override_stack_size: -1 }, { filters: {} }, { filters: [{ name: "coal" }] }]);
    const burner = at(5, "burner-inserter", 0.5, 0.5, { items: [{ id: { name: "coal" }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 5 }] } }] });
    expect(readEntity(INSERTER, burner).record.item_requests).toStrictEqual(fuel);
    expect(throughRecord(INSERTER, burner)).toStrictEqual(burner);
});

it("keeps what a circuit sets, without the circuit", () => {
    const circuitSet = (control_behavior: object, wired: boolean) => readEntity(INSERTER, at(5, NAME, 0.5, 0.5, { control_behavior }), wired).record.circuit_set;
    expect(circuitSet({ circuit_enabled: true, circuit_condition: {} }, true)).toStrictEqual({ enabled: true });
    expect(circuitSet({ circuit_set_filters: true }, true)).toStrictEqual({ filters: null });
    expect(circuitSet({ circuit_set_stack_size: true, stack_control_input_signal: {} }, true)).toStrictEqual({ override_stack_size: true });
    const all = { circuit_enabled: true, circuit_set_filters: true, circuit_set_stack_size: true };
    expect(circuitSet(all, true)).toStrictEqual({ enabled: true, filters: null, override_stack_size: true });
    // the import counts the flag of the filters also without a wire
    expect(circuitSet(all, false)).toStrictEqual({ filters: null });
    expect(circuitSet({ circuit_read_hand_contents: true, circuit_set_filters: false }, true)).toBeUndefined();
    const saved = at(5, NAME, 0.5, 0.5, { use_filters: true, filters: [{ index: 1, ...coal }] });
    expect(readEntity(INSERTER, { ...saved, control_behavior: all }, true).record).toMatchObject({ filters: [coal], circuit_set: { filters: null } });
    expect(throughRecord(INSERTER, { ...saved, control_behavior: all }, true)).toEqual(saved);
});

const item = itemRef("coal");
const held = { left: { type: "HAND_QUANTITY", item_name: item }, operator: ">=", right: { type: "INSERTER_STACK_SIZE" } } as const;
const waiting = { left: { type: "INVENTORY_ITEM", entity: "SINK", item_name: item }, operator: "<", right: { type: "AUTOMATED_INSERTION_LIMIT", entity: "SINK", item_name: item } } as const;
const either = { operator: "OR", rules: [waiting, { operator: "AND", rules: [held] }] } as const;
const conditional = { mode: "CONDITIONAL", rule_set: either, latch: { release: { operator: "AND", rules: [held] } } } as const;
const control = (enable_control: object) => ({ overrides: { enable_control } });

describe("a stored inserter", () => {
    it("opens as it was saved, with no answer, an empty answer and a list apart", () => {
        const stored = [
            { circuit_set: {} }, { circuit_set: { filters: null } }, { circuit_set: { filters: [] } }, { circuit_set: { filters: [item] } }, { circuit_set: { enabled: true, override_stack_size: true } },
            { front_end_supply: "kept_fed" }, { front_end_supply: "moving" }, { front_end_supply: "drained" }, { overrides: {} },
            { overrides: { enable_control: { mode: "AUTO" } } }, { overrides: { enable_control: { mode: "ALWAYS" } } }, { overrides: { enable_control: { mode: "CLOCKED", ranges: [{ start: 0, end: 0 }], window_cycle_ticks: 60, decider_build_order: 0, latency_ticks: 1 } } },
            { overrides: { enable_control: structuredClone(conditional) } },
        ] as unknown as Partial<InserterRecord>[];
        expectStored(INSERTER, NAME, stored);
    });

    it("is refused with a wrong value, an unknown field or a missing one, at any depth of a rule", () => {
        const nested = (left: object) => control({ ...conditional, rule_set: { operator: "OR", rules: [waiting, { operator: "AND", rules: [{ ...held, left }] }] } });
        for (const [more, refused] of [
            [{ use_filters: null }, "wrong use_filters"], [{ filter_mode: 1 }, "wrong filter_mode"], [{ filters: [{ index: "1" }] }, "wrong filters.0.index"], [{ filters: [{ index: 1, count: 1 }] }, "unknown filters.0.count"], [{ spoil_priority: "none" }, "wrong spoil_priority"],
            [{ override_stack_size: "16" }, "wrong override_stack_size"], [{ modules: [] }, "unknown modules"], [{ item_requests: [{}] }, "missing item_requests.0.item"], [{ front_end_supply: "full" }, "wrong front_end_supply"],
            [{ circuit_set: { filters: [{ name: "coal" }] } }, "missing circuit_set.filters.0.quality"], [{ circuit_set: { filters: {} } }, "wrong circuit_set.filters"], [{ circuit_set: { enabled: false } }, "wrong circuit_set.enabled"], [{ circuit_set: { override_stack_size: 4 } }, "wrong circuit_set.override_stack_size"],
            [control({ mode: "NEVER" }), "wrong overrides.enable_control.mode"], [control({ mode: "CLOCKED", ranges: [] }), "wrong overrides.enable_control.ranges"], [control({ mode: "ALWAYS", ranges: [] }), "unknown overrides.enable_control.ranges"],
            [control({ mode: "CONDITIONAL" }), "missing overrides.enable_control.rule_set"], [nested({ type: "INSERTER_STACK_SIZE", item_name: item }), "unknown overrides.enable_control.rule_set.rules.1.rules.0.left.item_name"],
            // a configuration adds this quality by itself, and a record states nothing by itself
            [nested({ type: "HAND_QUANTITY", item_name: { name: "coal" } }), "missing overrides.enable_control.rule_set.rules.1.rules.0.left.item_name.quality"],
            [{ blueprint_rest: { spoil_priority: "fresh-first" } }, "misplaced blueprint_rest.spoil_priority"],
        ] as const) expect(refusedAt(INSERTER, NAME, more)).toBe(refused);
    });
});
