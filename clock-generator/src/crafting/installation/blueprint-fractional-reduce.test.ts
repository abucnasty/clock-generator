import { beforeAll, describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../../blueprints/blueprint";
import type { EntityWithId } from "../../blueprints/components";
import { wholeBounds } from "../../common/subtick-window-cycle";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema, type Config } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { Duration, OpenRange } from "../../data-types";
import Fraction, { fraction } from "../../data-types/fraction";
import { Entity, EntityId, type EntityRegistry } from "../../entities";
import { ratioOf } from "../../entities/traits/ratio";
import { createSignalPerInserterBlueprint, type SubtickClock } from "./blueprint";
import { CircuitReplay } from "../clock/circuit-replay";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import type { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { EntityTransferCountMap } from "../sequence/cycle/swing-counts";
import { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import type { InserterClock } from "../sequence/unplanned-inserter-clock";
import { TargetProductionRate } from "../generate/target-production-rate";

const arm = EntityId.forInserter(1);
const shared_arm = EntityId.forInserter(5);
const drill = EntityId.forDrill(1);
type Window = readonly [start: number, end: number];

let config: Config;
let registry: EntityRegistry;
beforeAll(async () => {
    config = ConfigSchema.parse({
        ...await loadConfigFromFile(config_paths.ROCKET_FUEL_60),
        chests: [{ id: 1, type: "car" }],
        drills: { configs: [{
            id: 1, type: "big-mining-drill", mined_item_name: { name: "iron-ore", quality: "normal" },
            speed_bonus: 0, productivity: 0, target: { type: "chest", id: 1 },
        }] },
    });
    registry = createEntityRegistryFromConfig(config);
});

function transfers(windows: readonly Window[], item_name: string) {
    return windows.map(([start, end]) => ({ item_name: itemRef(item_name), amount: 1, tick_range: OpenRange.from(start, end) }));
}

function exportHistory(
    total_duration_ticks: Fraction,
    history: InventoryTransferHistory,
    subtick_clock?: SubtickClock,
    use_modulo = false,
    inserter_clocks?: ReadonlyMap<string, InserterClock>,
) {
    const total_duration = Duration.ofTicks(total_duration_ticks.toDecimal(), ratioOf(total_duration_ticks));
    const entity_transfer_map = EntityTransferCountMap.fromEntries([arm, shared_arm].map(id => {
        const entity = registry.getEntityByIdOrThrow(id);
        if (!Entity.isInserter(entity)) throw new Error("Expected a planned inserter");
        return [id, { entity, item_transfers: [], total_transfer_count: fraction(1), items_per_count: 1 }];
    }));
    const cycle: OutputCyclePlan = {
        total_duration, total_duration_ticks, entity_transfer_map,
        production_rate: TargetProductionRate.fromConfig(config.setpoint),
        fractional_swings_enabled: false,
        terminal_swing_count_overridden: false,
    };
    return createSignalPerInserterBlueprint(config.setpoint.item, cycle, total_duration, 1, history, registry,
        subtick_clock, use_modulo, inserter_clocks);
}

function exportWindows(
    period: number,
    scale: number,
    windows: readonly Window[],
    use_modulo = false,
) {
    const history = new InventoryTransferHistory(new Map([[arm, transfers(windows, "bioflux")]]));
    return exportHistory(fraction(period).divide(scale), history,
        scale === 1 ? undefined : { window_cycle_ticks: period, scale }, use_modulo);
}

function windowDecider(blueprint: FactorioBlueprint, id = arm): EntityWithId {
    const tag = EntityId.isInserter(id) ? "inserters" : "drills";
    const decider = blueprint.entities.find(entity => entity.tags?.clock_generator[tag]?.includes(id.number));
    if (!decider) throw new Error(`Expected a tagged decider for ${id}`);
    return decider;
}

function conditionBounds(decider: EntityWithId) {
    return decider.control_behavior!.decider_conditions!.conditions!.map(({ comparator, constant }) => [comparator, constant]);
}

/** Indices of enabled ticks over one steady repeat and eight ticks of the next repeat. */
function enabledPhases(blueprint: FactorioBlueprint, decider: EntityWithId, period: number): number[] {
    const replay = new CircuitReplay(blueprint);
    const phases: number[] = [];
    for (let tick = 0; tick < 2 * period + 8; tick++) {
        replay.step();
        if (tick >= period && Array.from(replay.output(decider.entity_number).values()).some(value => value > 0)) {
            phases.push(tick - period);
        }
    }
    return phases;
}

/** Compute each window's residue mask independently of the exporter's wrap and conditions. */
function intendedPhases(windows: readonly Window[], period: number, scale: number): number[] {
    const residues = new Set<number>();
    const wrap = (value: number) => ((value % period) + period) % period;
    for (const [start, end] of windows) {
        const bounds = wholeBounds(start * scale, end * scale);
        if (!bounds) continue;
        for (let value = bounds[0]; value <= bounds[1]; value++) {
            residues.add(wrap(value));
        }
    }
    return Array.from({ length: period + 8 }, (_, phase) => phase)
        .filter(phase => residues.has(wrap((phase - 2) * scale)));
}

describe("exporting fractional enable windows", () => {
    it("keeps the phase between two windows shut on a 10648/65 clock", () => {
        const { blueprint } = exportWindows(10648, 65, [[0, 0], [2 / 65, 2 / 65]]);
        expect(enabledPhases(blueprint, windowDecider(blueprint), 10648)).toEqual([2, 1804, 10650]);
    });

    it("keeps the phase between two windows shut on a 640/3 clock", () => {
        const { blueprint } = exportWindows(640, 3, [[0, 0], [2 / 3, 2 / 3]]);
        expect(enabledPhases(blueprint, windowDecider(blueprint), 640)).toEqual([2, 216, 642]);
    });

    it("rounds each fractional window inward on a whole-tick clock", () => {
        const { blueprint } = exportWindows(10, 1, [[0, 0.25], [1.25, 2]]);
        const decider = windowDecider(blueprint);
        expect(enabledPhases(blueprint, decider, 10)).toEqual([2, 4, 12, 14]);
        expect(decider.player_description).toContain(": open 1, 3");
    });

    it("discovers a modulo using the rounded whole-tick windows", () => {
        const windows = [0, 6, 12, 18].flatMap((start): Window[] => [[start, start + 0.25], [start + 1.25, start + 2]]);
        const { blueprint, modulo } = exportWindows(24, 1, windows, true);
        const decider = windowDecider(blueprint);
        const moduli = blueprint.entities.flatMap(entity => {
            const arithmetic = entity.control_behavior?.arithmetic_conditions;
            return arithmetic?.operation === "%" ? [arithmetic] : [];
        });
        expect(modulo).toBe(true);
        expect(moduli.map(arithmetic => arithmetic.second_constant)).toEqual([6]);
        expect(decider.control_behavior!.decider_conditions!.conditions!.map(condition => condition.first_signal)).toEqual([
            moduli[0].output_signal, moduli[0].output_signal,
        ]);
        expect(conditionBounds(decider)).toEqual([["=", 1], ["=", 3]]);
        expect(enabledPhases(blueprint, decider, 24)).toEqual([2, 4, 8, 10, 14, 16, 20, 22, 26, 28]);
    });

    it("rounds a boundary within tolerance before wrapping the latency shift", () => {
        const nearly_one = 1 - 1e-12;
        const { blueprint } = exportWindows(640, 3, [[nearly_one, nearly_one]]);
        const decider = windowDecider(blueprint);
        expect(conditionBounds(decider)).toEqual([["=", 1]]);
        expect(enabledPhases(blueprint, decider, 640)).toEqual([3, 643]);
    });

    it("covers all clock positions once when a window spans more than a repeat", () => {
        const { blueprint } = exportWindows(640, 3, [[0, 2 * 640 / 3]]);
        expect(conditionBounds(windowDecider(blueprint))).toEqual([["≥", 1], ["≤", 640]]);
    });
});

describe("preserving enable windows", () => {
    it("merges adjacent scaled residues into one window in the decider and description", () => {
        const { blueprint } = exportWindows(10648, 65, [[0, 0], [1 / 65, 1 / 65]]);
        const decider = windowDecider(blueprint);
        expect(conditionBounds(decider)).toEqual([["≥", 10584], ["≤", 10585]]);
        expect(decider.player_description).toContain(": open 10584–10585 (in 1/65 ticks)");
    });

    it("merges adjacent positions in the whole-tick fallback of a fractional period", () => {
        const { blueprint, schedule } = exportWindows(10.5, 1, [[0, 0], [1, 1]]);
        const decider = windowDecider(blueprint);
        expect(schedule.counted_ticks).toBe(10);
        expect(conditionBounds(decider)).toEqual([["≥", 1], ["≤", 2]]);
        expect(decider.player_description).toContain(": open 1–2");
    });

    it("keeps a span of exactly one repeat as a single full window", () => {
        const windows: Window[] = [[0, 640 / 3 - 1 / 3]];
        const { blueprint } = exportWindows(640, 3, windows);
        const decider = windowDecider(blueprint);
        expect(conditionBounds(decider)).toEqual([["≥", 1], ["≤", 640]]);
        expect(enabledPhases(blueprint, decider, 640)).toEqual(intendedPhases(windows, 640, 3));
    });

    it("replays wrapped windows for shared inserters and a tagged drill beside separate fuel clocks", () => {
        const p = 640;
        const q = 3;
        const arm_windows: Window[] = [[(p - 1) / q, (p + 1) / q]];
        const drill_windows: Window[] = [[0, 2]];
        const history = new InventoryTransferHistory(new Map([
            [arm, transfers(arm_windows, "bioflux")],
            [drill, transfers(drill_windows, "iron-ore")],
        ]));
        history.merged_entities = new Map([[arm.id, [shared_arm]]]);
        const fuel_windows: { id: EntityId; modulus: number; bounds: Window }[] = [
            { id: EntityId.forInserter(10), modulus: 11, bounds: [0, 2] },
            { id: EntityId.forInserter(12), modulus: 13, bounds: [7, 9] },
        ];
        const fuel_clocks = new Map<string, InserterClock>(fuel_windows.map(({ id, modulus, bounds }) => [
            id.id, { inserter_id: id, kind: "fuel", own_clock: true, modulus, window: OpenRange.from(...bounds) },
        ]));
        const { blueprint, schedule } = exportHistory(fraction(p).divide(q), history,
            { window_cycle_ticks: p, scale: q }, false, fuel_clocks);

        const shared_decider = windowDecider(blueprint, arm);
        expect(windowDecider(blueprint, shared_arm)).toBe(shared_decider);
        expect(schedule.inserter_combinators).toContainEqual({
            entity_number: shared_decider.entity_number, inserter_ids: [arm.number, shared_arm.number],
        });
        expect(enabledPhases(blueprint, shared_decider, p)).toEqual(intendedPhases(arm_windows, p, q));

        const drill_decider = windowDecider(blueprint, drill);
        expect(drill_decider.tags?.clock_generator.drills).toEqual([drill.number]);
        expect(enabledPhases(blueprint, drill_decider, p)).toEqual(intendedPhases(drill_windows, p, q));

        const fuel_counters = blueprint.entities.filter(entity => entity.player_description?.includes("Fuel clock: counts"));
        expect(fuel_counters.map(entity => entity.control_behavior?.decider_conditions?.conditions?.[0].constant)).toEqual([11, 13]);
        for (const { id, modulus, bounds } of fuel_windows) {
            const decider = windowDecider(blueprint, id);
            expect(enabledPhases(blueprint, decider, modulus)).toEqual(intendedPhases([bounds], modulus, 1));
        }
    });

    it("replays an already split pair of windows on both sides of a subtick cycle boundary", () => {
        const p = 640;
        const q = 3;
        const windows: Window[] = [[(p - 1) / q, p / q], [0, 1 / q]];
        const { blueprint } = exportWindows(p, q, windows);
        expect(enabledPhases(blueprint, windowDecider(blueprint), p)).toEqual(intendedPhases(windows, p, q));
    });

    it("preserves the intervals and combinator count of an integer-bounds whole-tick clock", () => {
        const windows: Window[] = [[0, 0], [1, 1], [3, 3]];
        const { blueprint } = exportWindows(10, 1, windows);
        const decider = windowDecider(blueprint);
        expect(blueprint.entities.filter(entity => entity.name === "decider-combinator")).toHaveLength(3);
        expect(conditionBounds(decider)).toEqual([["≥", 1], ["≤", 2], ["=", 4]]);
        expect(enabledPhases(blueprint, decider, 10)).toEqual(intendedPhases(windows, 10, 1));
    });
});
