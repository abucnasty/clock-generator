import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { decompressed } from "../../tests/committed-data.cjs";
import { parseConfig } from "../config/loader";
import { Duration } from "../data-types";
import { fraction } from "../data-types/fraction";
import { Entity } from "../entities";
import type { ReadableEntityRegistry } from "../entities";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import type { OutputCyclePlan } from "./sequence/cycle/output-cycle";
import { EntityTransferCountMap } from "./sequence/cycle/swing-counts";
import { TargetProductionRate } from "./target-production-rate";
import { createWitnessBlueprint, validWitnessWires, witnessCircuitParity } from "./witness-blueprint";
import type { WitnessProgram } from "./plan/witness-feed-gates";

let registry: ReadableEntityRegistry;
let cycle: OutputCyclePlan;
const item = "supercapacitor";
let ids: string[];

beforeAll(async () => {
    const config = await parseConfig(decompressed(path.join(__dirname, "fixtures", "takt-output-only.json.zst")));
    registry = createEntityRegistryFromConfig(config);
    const arms = registry.getAll().filter(Entity.isInserter);
    ids = arms.map(arm => arm.entity_id.id);
    arms[0].filtered_items.clear();
    arms[0].filtered_items.add("iron-plate/legendary");
    cycle = { production_rate: TargetProductionRate.fromConfig(config.setpoint),
        total_duration: Duration.ofTicks(12), total_duration_ticks: fraction(12),
        entity_transfer_map: EntityTransferCountMap.fromEntries([]), fractional_swings_enabled: false, terminal_swing_count_overridden: false };
});

function startupProgram(): WitnessProgram {
    return { period: 12, buses: [{ q: 1, p: 12 }], openFeeds: [], gates: [
        { arm: ids[0], bus: 0, bands: [[1, 2], [12, 12]], openAtPhaseTwo: false },
        { arm: ids[1], bus: 0, bands: [[12, 12]], openAtPhaseTwo: true },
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
        const program: WitnessProgram = { period, buses, openFeeds: [], gates: buses.map(({ q }, i) =>
            ({ arm: ids[i], bus: i, bands: [[2 * q + 1, 2 * q + 1]], openAtPhaseTwo: false })) };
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
