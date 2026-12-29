import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { decompressed } from "../../../tests/committed-data.cjs";
import type { BlueprintWire } from "../../blueprints/components";
import { parseConfig } from "../../config/loader";
import { itemRef } from "../../data/item-ref";
import { Duration, OpenRange } from "../../data-types";
import type { Config } from "../../config";
import { fraction } from "../../data-types/fraction";
import { Entity } from "../../entities";
import type { ReadableEntityRegistry } from "../../entities";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import type { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { EntityTransferCountMap } from "../sequence/cycle/swing-counts";
import { TargetProductionRate } from "../generate/target-production-rate";
import { deciderBuildOrderOf } from "../trial/trial-core";
import { witnessDeciderBuildOrder, witnessDeciderOrderOn, withWitnessDeciderOrder } from "./decider-order";
import { createWitnessBlueprint, validWitnessWires, witnessCircuitParity } from "./witness-blueprint";
import type { WitnessProgram } from "../plan/witness-feed-gates";

let config: Config;
let registry: ReadableEntityRegistry;
let cycle: OutputCyclePlan;
const item = itemRef("supercapacitor");
let ids: string[];

beforeAll(async () => {
    config = await parseConfig(decompressed(path.join(__dirname, "..", "fixtures", "takt-output-only.json.zst")));
    registry = createEntityRegistryFromConfig(config);
    const arms = registry.getAll().filter(Entity.isInserter);
    ids = arms.map(arm => arm.entity_id.id);
    for (const filtered of arms[0].filtered_items) arms[0].filtered_items.delete(filtered);
    arms[0].filtered_items.add({ name: "iron-plate", quality: "legendary" });
    cycle = { production_rate: TargetProductionRate.fromConfig(config.setpoint),
        total_duration: Duration.ofTicks(12), total_duration_ticks: fraction(12),
        entity_transfer_map: EntityTransferCountMap.fromEntries([]), fractional_swings_enabled: false, terminal_swing_count_overridden: false };
});

function startupProgram(): WitnessProgram {
    return { period: 12, buses: [{ q: 1, p: 12 }], open_feeds: [], gates: [
        { arm: ids[0], bus: 0, bands: [[1, 2], [12, 12]], open_at_phase_two: false },
        { arm: ids[1], bus: 0, bands: [[12, 12]], open_at_phase_two: true },
    ] };
}

describe("stand-alone residue clock", () => {
    it("offers installation metadata, tags, quality and named clocked arms", () => {
        const program = startupProgram();
        const built = createWitnessBlueprint(program, item, cycle, registry)!;
        expect(built).not.toBeNull();
        expect(built.blueprint.entities[0].player_description).toMatch(/^Clock for /);
        expect(built.blueprint.entities[0].tags?.clock_generator.generator?.name).toBeTruthy();
        expect(built.schedule.counted_ticks).toBe(12);
        expect(built.schedule.inserter_combinators).toHaveLength(2);
        const first = built.schedule.inserter_combinators.find(row => row.inserter_ids[0] === Number(ids[0].split(":")[1]))!;
        const entity = built.blueprint.entities[first.entity_number - 1];
        expect(entity.tags?.clock_generator.inserters).toEqual(first.inserter_ids);
        expect(entity.player_description).toMatch(/\([A-Z]+\)$/);
        expect(entity.control_behavior?.decider_conditions?.outputs?.[0].signal)
            .toEqual({ type: "item", name: "iron-plate", quality: "legendary" });
    });

    it("keeps all eight branches physically connected within reach", () => {
        const period = 97;
        const buses = Array.from({ length: 8 }, (_, i) => ({ q: i + 1, p: period }));
        const program: WitnessProgram = { period, buses, open_feeds: [], gates: buses.map(({ q }, i) =>
            ({ arm: ids[i], bus: i, bands: [[2 * q + 1, 2 * q + 1]], open_at_phase_two: false })) };
        const built = createWitnessBlueprint(program, item, cycle, registry)!;
        expect(built).not.toBeNull();
        expect(built.blueprint.entities).toHaveLength(27);
        expect(built.blueprint.wires).toContainEqual([17, 1, 19, 1]);
        expect(validWitnessWires(built.blueprint)).toBe(true);
    });

    it("refuses cross-color and over-reach wires", () => {
        const built = createWitnessBlueprint(startupProgram(), item, cycle, registry)!;
        const entities = [...built.blueprint.entities, { ...built.blueprint.entities[4], entity_number: 9 }];
        expect(validWitnessWires({ entities, wires: [[1, 3, 9, 1]] })).toBe(true);
        expect(validWitnessWires({ entities, wires: [[1, 4, 9, 1]] })).toBe(false);
        const blueprint = structuredClone(built.blueprint);
        blueprint.entities[4].position = { x: 10.5, y: 0 };
        expect(validWitnessWires({ ...blueprint, wires: [[1, 3, 5, 1]] })).toBe(false);
    });

    it("finds no parity in a circuit with a cross-color wire, where only the wire is wrong", () => {
        const program = startupProgram();
        const { blueprint, schedule } = createWitnessBlueprint(program, item, cycle, registry)!;
        const [{ entity_number }] = schedule.inserter_combinators;
        const mixed = { ...blueprint, wires: [...blueprint.wires, [entity_number, 3, entity_number, 4] as BlueprintWire] };
        expect(witnessCircuitParity(mixed, program, schedule)).toBe(false);
    });

    it("declines periods shorter than the startup pipeline", () => {
        expect(createWitnessBlueprint({ ...startupProgram(), period: 3, buses: [{ q: 1, p: 3 }] },
            item, cycle, registry)).toBeNull();
    });

    it.each([
        { entity: 4, comparator: ">", constant: 0 },
        { entity: 6, comparator: "=", constant: 1 },
    ])("detects a missing startup predicate ($comparator $constant)", ({ entity, comparator, constant }) => {
        const program = startupProgram();
        const { blueprint, schedule } = createWitnessBlueprint(program, item, cycle, registry)!;
        const mutated = structuredClone(blueprint);
        const conditions = mutated.entities[entity].control_behavior!.decider_conditions!.conditions!;
        const index = conditions.findIndex(row => row.first_signal.name === "signal-clock"
            && row.comparator === comparator && row.constant === constant);
        expect(index).toBeGreaterThanOrEqual(0);
        conditions.splice(index, 1);
        expect(witnessCircuitParity(blueprint, program, schedule)).toBe(true);
        expect(witnessCircuitParity(mutated, program, schedule)).toBe(false);
    });
});

describe("the decider order of the as-built check", () => {
    // inserter:6 and inserter:25 share one mask; inserter:10 stands between them by number and before inserter:6 as a string
    const windows = new Map([
        ["inserter:6", [OpenRange.from(0, 1), OpenRange.from(11, 11)]],
        ["inserter:10", [OpenRange.from(11, 11)]],
        ["inserter:25", [OpenRange.from(0, 1), OpenRange.from(11, 11)]],
    ]);
    const program: WitnessProgram = { period: 12, buses: [{ q: 1, p: 12 }], open_feeds: [], gates: [
        { arm: "inserter:25", bus: 0, bands: [[1, 2], [12, 12]], open_at_phase_two: false },
        { arm: "inserter:6", bus: 0, bands: [[1, 2], [12, 12]], open_at_phase_two: false },
        { arm: "inserter:10", bus: 0, bands: [[12, 12]], open_at_phase_two: true },
    ] };

    /** Every pair of clocked arms the check orders otherwise than the blueprint builds their deciders */
    function disagreements(order: Record<string, number>): string[] {
        const { schedule } = createWitnessBlueprint(program, item, cycle, registry)!;
        const built = new Map(schedule.inserter_combinators.map(row => [`inserter:${row.inserter_ids[0]}`, row.entity_number] as const));
        const keys = [...built.keys()];
        return keys.flatMap(a => keys.filter(b => Math.sign(order[a] - order[b]) !== Math.sign(built.get(a)! - built.get(b)!))
            .map(b => `${a} against ${b}`));
    }

    it("builds one decider per arm, numbered in the order of the arms' numbers", () => {
        const { schedule } = createWitnessBlueprint(program, item, cycle, registry)!;
        expect(schedule.inserter_combinators.map(row => row.inserter_ids)).toEqual([[6], [10], [25]]);
        expect(schedule.inserter_combinators.map(row => row.entity_number)).toEqual([6, 7, 8]);
    });

    it("orders the witness arms' deciders as the witness blueprint builds them", () => {
        expect(disagreements(withWitnessDeciderOrder(true, () => deciderBuildOrderOf(config, windows, 12)))).toEqual([]);
        expect(Object.fromEntries(witnessDeciderBuildOrder(windows, registry))).toEqual({ "inserter:6": 0, "inserter:10": 1, "inserter:25": 2 });
    });

    it("keeps the order of every other clock outside the witness's scope", () => {
        const order = deciderBuildOrderOf(config, windows, 12);
        // 25 and 6 share a decider, in the order of the windows
        expect(order["inserter:10"]).toBeLessThan(Math.min(order["inserter:6"], order["inserter:25"]));
        expect(Math.abs(order["inserter:6"] - order["inserter:25"])).toBe(1);
        expect(() => withWitnessDeciderOrder(true, () => { throw new Error("stop"); })).toThrow("stop");
        expect(witnessDeciderOrderOn()).toBe(false);
        expect(deciderBuildOrderOf(config, windows, 12)).toEqual(order);
    });
});
