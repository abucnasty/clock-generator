// A user saves a build with mining drills and opens it again: each one still has its modules, its ore and its rule. A rule that reads a hand is refused, because a drill has none.
import { describe, expect, it } from "vitest";
import { expectStored, expectThroughRecord, readEntity, refusedAt, samplesOf, storedOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { readRecord } from "../../build/read-record";
import { itemRef } from "../../data/item-ref";
import { MODULE_INVENTORY } from "../../import/speeds";
import { INSERTER } from "../inserter/record";
import { DRILL, type DrillRecord } from "./record";

const NAME = "electric-mining-drill";
const module = { name: "speed-module-3", quality: "legendary" };

it("gives every mining drill of the samples back to its blueprint", () => {
    const samples = samplesOf(DRILL);
    expect(samples.length).toBeGreaterThan(90);
    expectThroughRecord(DRILL, samples);
});

it("has its modules by slot, and its other requests", () => {
    const raw = at(5, NAME, 0.5, 0.5, { items: [{ id: module, items: { in_inventory: [{ inventory: 2, stack: 1 }] } }, { id: { name: "coal" }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 5 }] } }] });
    expect(readEntity(DRILL, raw).record).toStrictEqual(storedOf(DRILL, NAME, { modules: [null, module], item_requests: [{ item: { name: "coal" }, inventory: 1, slot: 0, count: 5 }] }));
    expect(throughRecord(DRILL, raw)).toStrictEqual(raw);
    expect(DRILL.items?.module_inventory).toBe(MODULE_INVENTORY.drill);
    const wrong = at(5, NAME, 0.5, 0.5, { items: {} });
    expect(readEntity(DRILL, wrong)).toMatchObject({ record: { blueprint_rest: { items: {} } }, wrong: [{ path: ["items"] }] });
    expect(throughRecord(DRILL, wrong)).toStrictEqual(wrong);
});

it("keeps that a circuit can stop it, without the circuit", () => {
    const raw = at(5, NAME, 0.5, 0.5), circuit = { ...raw, control_behavior: { circuit_enabled: true, circuit_read_resources: false } };
    expect(readEntity(DRILL, circuit, true).record.circuit_set).toStrictEqual({ enabled: true });
    expect(throughRecord(DRILL, circuit, true)).toStrictEqual(raw);
    expect(readEntity(DRILL, circuit).record).not.toHaveProperty("circuit_set");
});

const constant = { type: "CONSTANT", value: 1 } as const;
const full = { left: { type: "INVENTORY_ITEM", entity: "SINK", item_name: itemRef("coal") }, operator: ">", right: constant } as const;
const conditional = (rule_set: object, release?: object) => ({ overrides: { enable_control: { mode: "CONDITIONAL", rule_set, ...(release !== undefined && { latch: { release } }) } } });
const all = (...rules: object[]) => ({ operator: "AND", rules });

describe("a stored mining drill", () => {
    it("opens as it was saved, and is refused with a wrong value", () => {
        const stored = [{ ore: itemRef("iron-ore") }, { overrides: { speed_bonus: 0, productivity: 0 } }, { overrides: { speed_bonus: -0.5, productivity: 120.5 } }, { overrides: { enable_control: { mode: "ALWAYS" } } }, conditional(all(full, all(full)), all(full))] as Partial<DrillRecord>[];
        expectStored(DRILL, NAME, stored);
        for (const [more, refused] of [
            [{ ore: "iron-ore" }, "wrong ore"], [{ ore: { name: "iron-ore" } }, "missing ore.quality"], [{ overrides: { speed_bonus: "1" } }, "wrong overrides.speed_bonus"], [{ overrides: { productivity: -1 } }, "wrong overrides.productivity"],
            [{ overrides: { crafting_speed: 1 } }, "unknown overrides.crafting_speed"], [{ circuit_set: { enabled: false } }, "wrong circuit_set.enabled"], [{ modules: [1] }, "wrong modules.0"],
            [conditional(all({ ...full, left: { ...full.left, item_name: { name: "coal" } } })), "missing overrides.enable_control.rule_set.rules.0.left.item_name.quality"],
        ] as const) expect(refusedAt(DRILL, NAME, more)).toBe(refused);
    });

    it.each(["HAND_QUANTITY", "INSERTER_STACK_SIZE"])("is refused with %s in its rule, which an inserter can have", type => {
        const [left, right] = [{ ...full, left: { type } }, { ...full, right: { type } }];
        for (const [more, path] of [
            [conditional(all(left)), "rule_set.rules.0.left.type"], [conditional(all(full, right)), "rule_set.rules.1.right.type"],
            [conditional(all(full, all(full, all(right)))), "rule_set.rules.1.rules.1.rules.0.right.type"], [conditional(all(full), all(all(left))), "latch.release.rules.0.rules.0.left.type"],
        ] as const) {
            expect(readRecord(DRILL, storedOf(DRILL, NAME, more), ["entities", 3])).toEqual({ kind: "refused", path: `entities.3.overrides.enable_control.${path}`,
                reason: "The rule of mining drill 5 reads the hand of an inserter, and a mining drill has no hand." });
            expectStored(INSERTER, "stack-inserter", [more]);
        }
    });
});
