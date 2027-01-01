import assert from "../../common/assert";
import type { BeltDropLanding, BeltRateHints } from "../../common/belt-stretch";
import { assertInserterCoverage } from "../../config/inserter-coverage-validator";
import { validateCopies } from "../../config/copies-validator";
import { laneLoadsWithSides, type LaneLoad } from "../../config/lane-capacity-validator";
import { endsOfDrops } from "../../config/output-lines-plan";
import { assertOutputTransferGenerationSupported } from "../../config/output-transfer-generation";
import type { Config } from "../../config/schema";
import { isPositiveRate } from "../../config/setpoint-rate";
import { assertRecipesKnown } from "../../config/unknown-recipe";
import { Entity, handSizeFor } from "../../entities";
import { outputLineOf } from "../../entities/belt/join/output-line";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { TargetProductionRate } from "./target-production-rate";

export type BeltTargetRateScope = "whole" | "per_copy";

export interface BeltTargetRate {
    readonly belt_id: number;
    /**
     * Items per second carried by `[lane 1, lane 2]` in `config.belts` lane order.
     * `null` when the lane is empty, has no known rate, or only the combined belt total is known.
     */
    readonly lanes: readonly [number | null, number | null];
    /** Combined items per second across both lanes when the split between them is undecided; `null` otherwise. */
    readonly total: number | null;
    /** Scope of the belt's reported numbers (`"per_copy"` when `copies > 1` and every rated lane is per-copy, else `"whole"`). */
    readonly scope: BeltTargetRateScope;
    /** Per-lane scope for `[lane 1, lane 2]` when `copies > 1` (`"per_copy"` for per-copy lanes, `"whole"` for shared lanes). */
    readonly lane_scopes: readonly [BeltTargetRateScope, BeltTargetRateScope];
}

interface SideRates {
    readonly l1: number | null;
    readonly l2: number | null;
    readonly total: number | null;
}

const EPS = 1e-9;

function maxNonNull(a: number | null, b: number | null): number | null {
    if (a === null) return b;
    if (b === null) return a;
    return Math.max(a, b);
}

/**
 * Resolves a single direction (`drop` or `take`) from `LaneLoad[]` on one belt, scaling each lane by its copy factor.
 */
function ratesFromLoads(
    loads: readonly LaneLoad[],
    mult: readonly [number, number],
): SideRates {
    const one = (lane: 1 | 2) => loads.find(load => load.lanes.length === 1 && load.lanes[0] === lane);
    const l1_load = one(1);
    const l2_load = one(2);
    const both = loads.find(load => load.lanes.length === 2);
    const l1_raw = l1_load?.items_per_second.toDecimal() ?? 0;
    const l2_raw = l2_load?.items_per_second.toDecimal() ?? 0;
    const both_raw = both?.items_per_second.toDecimal() ?? 0;
    const undecided = both === undefined ? 0 : both_raw - l1_raw - l2_raw;

    if (undecided > EPS) {
        if (mult[0] !== mult[1]) return { l1: null, l2: null, total: null };
        return { l1: null, l2: null, total: both_raw * mult[0] };
    }
    if (l1_load === undefined && l2_load === undefined) {
        return { l1: null, l2: null, total: null };
    }
    return {
        l1: l1_load !== undefined ? l1_raw * mult[0] : null,
        l2: l2_load !== undefined ? l2_raw * mult[1] : null,
        total: null,
    };
}

interface OutputLineBeltDrops {
    l1: number;
    l2: number;
    both: number;
    ambiguous_belt: boolean;
    drop_count: number;
}

/**
 * Static terminal-lane drop totals from `config.output_lines` (`outputLineOf` + `endsOfDrops`), already summed over all
 * copies present in `output_lines`. For each drop landing directly on its terminal belt, a known landing from the read
 * is applied first, then `endsOfDrops`. A belt with any fallback drop is omitted so callers fall back to
 * `laneLoadsWithSides`.
 */
function outputLineDropsByBelt(
    config: Config,
    cycle: OutputCyclePlan,
    landing_by_inserter?: ReadonlyMap<number, 1 | 2>,
): Map<number, OutputLineBeltDrops> {
    const result = new Map<number, OutputLineBeltDrops>();
    if (config.output_lines === undefined || !("lines" in config.output_lines)) return result;
    const output_line = outputLineOf(config);
    if (output_line === null || output_line.drops.size === 0 || output_line.terminal_lanes.length === 0) return result;

    const seconds = cycle.total_duration_ticks.divide(60);
    const inserter_rate = new Map<number, number>();
    for (const transfer of cycle.entity_transfer_map.values()) {
        if (!Entity.isInserter(transfer.entity)) continue;
        let rate = 0;
        for (const item of transfer.item_transfers) {
            rate += item.transfer_count.multiply(handSizeFor(transfer.entity, item.item_name)).divide(seconds).toDecimal();
        }
        inserter_rate.set(transfer.entity.entity_id.number, rate);
    }

    const sink_belt_of = new Map<number, number>();
    for (const [idx, ins] of config.inserters.entries()) {
        if (ins.sink.type === "belt") sink_belt_of.set(ins.id ?? idx + 1, ins.sink.id);
    }

    const fallback_belts = new Set<number>();
    for (const fb of output_line.fallbacks) {
        const belt_id = sink_belt_of.get(fb.inserter);
        if (belt_id !== undefined) fallback_belts.add(belt_id);
    }
    const ol_inserters = new Set([...output_line.drops.values()].map(drop => drop.inserter));
    for (const [id, belt_id] of sink_belt_of) {
        if (!ol_inserters.has(id)) fallback_belts.add(belt_id);
    }

    const shut = new Set(output_line.layout.lines.filter(line => line.end === "shut").map(line => line.id));
    const terminal_by_line = new Map(output_line.terminal_lanes.map(lane => [lane.line, lane]));
    const reached = endsOfDrops({ line: output_line, drops: [...output_line.drops.values()] });

    const entryOf = (belt_id: number): OutputLineBeltDrops => {
        let entry = result.get(belt_id);
        if (entry === undefined) {
            entry = { l1: 0, l2: 0, both: 0, ambiguous_belt: false, drop_count: 0 };
            result.set(belt_id, entry);
        }
        return entry;
    };

    for (const drop of output_line.drops.values()) {
        const rate = inserter_rate.get(drop.inserter) ?? 0;
        if (!(rate > 0)) continue;
        const ends = (reached.get(`${drop.inserter}/${drop.copy}`) ?? []).filter(end => !shut.has(end));
        const terminals = ends.map(end => terminal_by_line.get(end)).filter(term => term !== undefined);
        if (terminals.length === 0) continue;
        const belts = [...new Set(terminals.map(term => term.belt))];
        if (belts.length > 1) {
            for (const belt_id of belts) entryOf(belt_id).ambiguous_belt = true;
            continue;
        }
        const belt_id = belts[0];
        const entry = entryOf(belt_id);
        entry.drop_count += 1;
        // 1. Known landing from the read when dropping directly onto this terminal belt's own stretch.
        const known = sink_belt_of.get(drop.inserter) === belt_id ? landing_by_inserter?.get(drop.inserter) : undefined;
        if (known === 1) { entry.l1 += rate; continue; }
        if (known === 2) { entry.l2 += rate; continue; }
        // 2. Otherwise static output-line routing (`endsOfDrops`).
        const lanes = [...new Set(terminals.map(term => term.lane))];
        if (lanes.length === 1 && lanes[0] === 1) entry.l1 += rate;
        else if (lanes.length === 1 && lanes[0] === 2) entry.l2 += rate;
        else entry.both += rate;
    }

    for (const belt_id of fallback_belts) result.delete(belt_id);
    return result;
}

/**
 * Combines drop and take rates on one belt into what the belt's lanes carry in all.
 *
 * When drops and takes on a lane disagree (such as exports, by-products, or outside supply), the lane reports the
 * larger of the two; if an undecided belt total on one side exceeds the resolved lane sum on the other, only that
 * belt total is reported.
 */
function combineDirections(drops: SideRates, takes: SideRates): SideRates {
    const drop_has_lanes = drops.l1 !== null || drops.l2 !== null;
    const take_has_lanes = takes.l1 !== null || takes.l2 !== null;

    if (drop_has_lanes && take_has_lanes) {
        return { l1: maxNonNull(drops.l1, takes.l1), l2: maxNonNull(drops.l2, takes.l2), total: null };
    }
    if (drop_has_lanes && takes.total !== null) {
        const drop_sum = (drops.l1 ?? 0) + (drops.l2 ?? 0);
        return takes.total > drop_sum + EPS
            ? { l1: null, l2: null, total: takes.total }
            : drops;
    }
    if (take_has_lanes && drops.total !== null) {
        const take_sum = (takes.l1 ?? 0) + (takes.l2 ?? 0);
        return drops.total > take_sum + EPS
            ? { l1: null, l2: null, total: drops.total }
            : takes;
    }
    if (drop_has_lanes) return drops;
    if (take_has_lanes) return takes;
    if (drops.total !== null || takes.total !== null) {
        return { l1: null, l2: null, total: maxNonNull(drops.total, takes.total) };
    }
    return { l1: null, l2: null, total: null };
}

function landingMapOf(drop_landings: readonly BeltDropLanding[] | undefined): ReadonlyMap<number, 1 | 2> | undefined {
    if (drop_landings === undefined || drop_landings.length === 0) return undefined;
    const map = new Map<number, 1 | 2>();
    const conflicted = new Set<number>();
    for (const { inserter_id, lane } of drop_landings) {
        if (conflicted.has(inserter_id)) continue;
        const prev = map.get(inserter_id);
        if (prev !== undefined && prev !== lane) {
            map.delete(inserter_id);
            conflicted.add(inserter_id);
        } else {
            map.set(inserter_id, lane);
        }
    }
    return map.size > 0 ? map : undefined;
}

const EMPTY_SIDE: SideRates = { l1: null, l2: null, total: null };

function laneHasOutsideSupply(
    belt: Config["belts"][number],
    role: string | null | undefined,
    index: 0 | 1,
): boolean {
    const lane = belt.lanes[index];
    if (lane === undefined) return false;
    if ("supply_rate" in lane && lane.supply_rate !== undefined) return true;
    return role === "input";
}

function laneLeavesBeltEnd(
    belt: Config["belts"][number],
    role: string | null | undefined,
    index: 0 | 1,
): boolean {
    const lane = belt.lanes[index];
    if (lane === undefined) return false;
    if ("consumption_per_second" in lane && lane.consumption_per_second !== undefined) return true;
    return role === "output";
}

function filterSideCompleteness(side: SideRates, complete_l1: boolean, complete_l2: boolean): SideRates {
    if (side.total !== null) {
        return complete_l1 && complete_l2 ? side : EMPTY_SIDE;
    }
    return {
        l1: complete_l1 ? side.l1 : null,
        l2: complete_l2 ? side.l2 : null,
        total: null,
    };
}

/**
 * Steady-state items per second carried by each belt and lane of `config` at its target setpoint, running the target
 * transfer plan (`OutputCyclePlan.forRates`) once and reusing `laneLoadsWithSides` and static `output_lines` routing
 * (`outputLineOf`, `endsOfDrops`).
 *
 * Balance completeness: a lane or total gets a number only where at least one side of its balance is complete
 * (everything entering the line is known, with no outside supply or unmodeled incoming line, or everything leaving it
 * is known, with no outgoing line or export); if neither side is complete, it returns `null` (shown as a dash).
 *
 * Drop-lane resolution: for each drop, lanes resolve in order — known landing on a stretch whose lanes are the belt's
 * own, else the only lane listing the item, else static `output_lines` routing, else the config drop side (never on a
 * pre-side-feed stub), else undecided (reported as a belt total).
 */
export function computeBeltTargetRates(config: Config, hints?: BeltRateHints): BeltTargetRate[] {
    assertRecipesKnown(config);
    assertOutputTransferGenerationSupported(config);
    validateCopies(config);
    assert(isPositiveRate(config.setpoint.items_per_second), "Set a positive setpoint to see at-target rates.");
    assertInserterCoverage(config);

    const registry = createEntityRegistryFromConfig(config);
    const target = TargetProductionRate.fromConfig(config.setpoint);
    const cycle = OutputCyclePlan.forRates(target, registry, config);
    const landing_by_inserter = landingMapOf(hints?.drop_landings);
    const pre_side_feed = hints !== undefined && hints.pre_side_feed_inserters.length > 0
        ? new Set(hints.pre_side_feed_inserters)
        : undefined;
    const connections_by_belt = new Map((hints?.line_connections ?? []).map(conn => [conn.belt_id, conn]));
    const { loads, side_loads } = laneLoadsWithSides(config, cycle, landing_by_inserter, pre_side_feed);
    const facts = laneFactsOfConfig(config);
    const ol_drops = outputLineDropsByBelt(config, cycle, landing_by_inserter);
    const copies = config.setpoint.copies;

    return config.belts.map(belt => {
        const lane_info = facts.lanesOf(belt.id);
        const conn = connections_by_belt.get(belt.id);
        const lane_scopes: readonly [BeltTargetRateScope, BeltTargetRateScope] = [
            copies > 1 && lane_info[0]?.sharing === "per_copy" ? "per_copy" : "whole",
            copies > 1 && lane_info[1]?.sharing === "per_copy" ? "per_copy" : "whole",
        ];
        const mult: readonly [number, number] = [
            lane_scopes[0] === "per_copy" ? 1 : copies,
            lane_scopes[1] === "per_copy" ? 1 : copies,
        ];

        const ol = ol_drops.get(belt.id);
        let drops: SideRates;
        if (ol !== undefined) {
            if (ol.ambiguous_belt || conn?.has_outside_incoming_line === true) {
                drops = EMPTY_SIDE;
            } else {
                const raw_ol: SideRates = ol.both > EPS
                    ? { l1: null, l2: null, total: ol.l1 + ol.l2 + ol.both }
                    : { l1: ol.l1 > EPS ? ol.l1 : null, l2: ol.l2 > EPS ? ol.l2 : null, total: null };
                drops = filterSideCompleteness(
                    raw_ol,
                    !laneHasOutsideSupply(belt, lane_info[0]?.role, 0),
                    !laneHasOutsideSupply(belt, lane_info[1]?.role, 1),
                );
            }
        } else if (conn?.has_incoming_line === true) {
            drops = EMPTY_SIDE;
        } else {
            const raw_drops = ratesFromLoads(
                side_loads.filter(load => load.belt_id === belt.id && load.kind === "drop"),
                mult,
            );
            drops = filterSideCompleteness(
                raw_drops,
                !laneHasOutsideSupply(belt, lane_info[0]?.role, 0),
                !laneHasOutsideSupply(belt, lane_info[1]?.role, 1),
            );
        }

        const takes = conn?.has_outgoing_line === true
            ? EMPTY_SIDE
            : filterSideCompleteness(
                ratesFromLoads(
                    loads.filter(load => load.belt_id === belt.id && load.kind === "take"),
                    mult,
                ),
                !laneLeavesBeltEnd(belt, lane_info[0]?.role, 0),
                !laneLeavesBeltEnd(belt, lane_info[1]?.role, 1),
            );

        const combined = combineDirections(drops, takes);
        const rated_scopes: BeltTargetRateScope[] = [];
        if (combined.l1 !== null) rated_scopes.push(lane_scopes[0]);
        if (combined.l2 !== null) rated_scopes.push(lane_scopes[1]);
        if (combined.total !== null) rated_scopes.push(lane_scopes[0]);
        const scope: BeltTargetRateScope = rated_scopes.length > 0 && rated_scopes.every(s => s === "per_copy")
            ? "per_copy"
            : "whole";

        return {
            belt_id: belt.id,
            lanes: [combined.l1, combined.l2],
            total: combined.total,
            scope,
            lane_scopes,
        };
    });
}
