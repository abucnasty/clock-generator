import assert from "../../common/assert";
import type { BeltDropLanding, BeltLineConnections, BeltRateHints } from "../../common/belt-stretch";
import { BeltStrategy } from "../../common/entity-types";
import { withByProductLanes } from "../../config/by-product-lanes";
import { assertInserterCoverage } from "../../config/inserter-coverage-validator";
import { validateCopies } from "../../config/copies-validator";
import { laneLoadsWithSides, type LaneLoad } from "../../config/lane-capacity-validator";
import type { OutputLinesLine } from "../../config/output-lines";
import { endsOfDrops } from "../../config/output-lines-plan";
import { assertOutputTransferGenerationSupported } from "../../config/output-transfer-generation";
import { feedersFromOutside } from "../../config/outside-supply";
import type { BeltConfig, Config } from "../../config/schema";
import { isPositiveRate } from "../../config/setpoint-rate";
import { assertRecipesKnown } from "../../config/unknown-recipe";
import { sameItem, type ItemRef } from "../../data/item-ref";
import { Entity, EntityId, EntityType, handSizeFor } from "../../entities";
import { outputLineOf } from "../../entities/belt/join/output-line";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import type { LaneEnd, LaneFacts, LaneSharing } from "../../entities/traits/lane-facts";
import type { LaneRole } from "../../entities/traits/lane-role";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { fuelOnlyInserters, isByProductOnlyInserter } from "../sequence/unplanned-inserter-clock";
import { TargetProductionRate } from "./target-production-rate";

function assertNever(value: never): never {
    throw new Error(`Unhandled value: ${String(value)}`);
}

function isShutOutputLine(end: OutputLinesLine["end"]): boolean {
    switch (end) {
        case "shut":
            return true;
        case "loader":
        case undefined:
            return false;
        default:
            return assertNever(end);
    }
}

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
    connections_by_belt: ReadonlyMap<number, BeltLineConnections>,
    landing_by_inserter?: ReadonlyMap<number, 1 | 2>,
): Map<number, OutputLineBeltDrops> {
    const result = new Map<number, OutputLineBeltDrops>();
    if (config.output_lines === undefined || !("lines" in config.output_lines)) return result;
    const output_line = outputLineOf(config);
    if (output_line === null || output_line.drops.size === 0 || output_line.terminal_lanes.length === 0) return result;
    if (output_line.copies !== config.setpoint.copies) return result;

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

    const shut = new Set(output_line.layout.lines.filter(line => isShutOutputLine(line.end)).map(line => line.id));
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
        if (terminals.length !== ends.length) {
            for (const term of terminals) entryOf(term.belt).ambiguous_belt = true;
            continue;
        }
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
    if (output_line.fallbacks.length > 0) {
        for (const belt_id of [...result.keys()]) {
            if (connections_by_belt.get(belt_id)?.has_incoming_line) result.delete(belt_id);
        }
    }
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

type EntrySourceKind = "direct_drops" | "output_lines";

interface EntryBalanceInput {
    readonly belt: BeltConfig;
    readonly lane_index: 0 | 1;
    readonly lane_facts: LaneFacts | undefined;
    readonly lane_scope: BeltTargetRateScope;
    readonly source_kind: EntrySourceKind;
    readonly connections: BeltLineConnections | undefined;
    readonly copies: number;
    readonly has_outside_feeder: boolean;
    readonly has_splitter_feed: boolean;
    readonly has_uncounted_drill: boolean;
    readonly has_uncounted_drop_inserter: boolean;
    readonly output_lines_ambiguous_belt: boolean;
}

interface ExitBalanceInput {
    readonly belt: BeltConfig;
    readonly lane_index: 0 | 1;
    readonly lane_facts: LaneFacts | undefined;
    readonly lane_scope: BeltTargetRateScope;
    readonly connections: BeltLineConnections | undefined;
    readonly copies: number;
    readonly has_uncounted_take_inserter: boolean;
}

function isBeltStrategyKnown(strategy: BeltConfig["strategy"]): boolean {
    const resolved = strategy ?? BeltStrategy.NORMAL;
    switch (resolved) {
        case BeltStrategy.NORMAL:
        case BeltStrategy.EXPORT:
            return true;
        default:
            return assertNever(resolved);
    }
}

function isDeadEndKind(kind: LaneEnd["kind"]): boolean {
    switch (kind) {
        case "dead_end":
            return true;
        case "infinite":
        case "unknown":
            return false;
        default:
            return assertNever(kind);
    }
}

function isRoleEntryFromBuild(role: LaneRole | null, source_kind: EntrySourceKind): boolean {
    switch (role) {
        case "output":
        case "buffer":
            return true;
        case "input":
            return false;
        case null:
            // A terminal belt of output_lines whose drops all land upstream of a splitter has no direct sink inserters
            // on the belt itself (so laneRolesOf gives null), yet output_lines accounts for its drops.
            return source_kind === "output_lines";
        default:
            return assertNever(role);
    }
}

function isRoleExitToBuild(role: LaneRole | null): boolean {
    switch (role) {
        case "input":
        case "buffer":
            return true;
        case "output":
        case null:
            return false;
        default:
            return assertNever(role);
    }
}

function scopeOfSharing(sharing: LaneSharing | undefined, copies: number): BeltTargetRateScope {
    const resolved: LaneSharing = sharing ?? "shared";
    switch (resolved) {
        case "per_copy":
            return copies > 1 ? "per_copy" : "whole";
        case "shared":
            return "whole";
        default:
            return assertNever(resolved);
    }
}

function siblingCopyUnitsAccountedFor(
    modeled_units: number,
    sibling_units: number,
    copies: number,
    lane_scope: BeltTargetRateScope,
): boolean {
    if (sibling_units === 0) return true;
    return lane_scope === "whole"
        && modeled_units > 0
        && modeled_units * copies === modeled_units + sibling_units;
}

/**
 * Positive completeness check for the entry (ways-in) side of one lane.
 *
 * Returns true ONLY when picture-level boundary facts (`connections`) are present for this belt, every way items can
 * enter the lane in the picture is counted by the target transfer plan (build drops or drills, sibling copies of an
 * equal-copy part whose exact count matches `copies` on a shared lane, or statically routed output lines), the line
 * does not loop back into itself, and nothing enters from outside the build or from an unmodeled neighbour line.
 * Everything else is incomplete by default (false).
 */
function isEntryBalanceComplete(input: EntryBalanceInput): boolean {
    if (!isBeltStrategyKnown(input.belt.strategy)) return false;
    const lane = input.belt.lanes[input.lane_index];
    if (lane === undefined || input.lane_facts === undefined) return false;
    if (input.connections === undefined) return false;
    if (input.connections.has_self_loop) return false;
    if (lane.supply_rate !== undefined) return false;
    if (!isRoleEntryFromBuild(input.lane_facts.role, input.source_kind)) return false;
    if (input.has_outside_feeder) return false;
    if (input.has_uncounted_drill) return false;
    if (input.has_uncounted_drop_inserter) return false;
    if (input.has_splitter_feed) return false;
    if (input.connections.has_unmodeled_entry) return false;
    if (!siblingCopyUnitsAccountedFor(
        input.connections.modeled_entry_units,
        input.connections.sibling_copy_entry_units,
        input.copies,
        input.lane_scope,
    )) return false;

    switch (input.source_kind) {
        case "direct_drops":
            return !input.connections.has_incoming_line;
        case "output_lines":
            return !(input.copies > 1 && input.lane_scope !== "whole")
                && !input.output_lines_ambiguous_belt
                && !input.connections.has_outside_incoming_line;
        default:
            return assertNever(input.source_kind);
    }
}

/**
 * Positive completeness check for the exit (ways-out) side of one lane.
 *
 * Returns true ONLY when picture-level boundary facts (`connections`) are present for this belt, every way items can
 * leave the lane in the picture is counted by the target transfer plan (build pickup inserters, or sibling copies of
 * an equal-copy part whose exact count matches `copies` on a shared lane), the line does not loop back into itself,
 * the lane's effective end is known to be a dead end, no external consumption is stated, and no outgoing neighbour line
 * or unmodeled exit drains the lane. Everything else is incomplete by default (false).
 */
function isExitBalanceComplete(input: ExitBalanceInput): boolean {
    if (!isBeltStrategyKnown(input.belt.strategy)) return false;
    const lane = input.belt.lanes[input.lane_index];
    if (lane === undefined || input.lane_facts === undefined) return false;
    if (input.connections === undefined) return false;
    if (input.connections.has_self_loop) return false;
    if ("consumption_per_second" in lane && lane.consumption_per_second !== undefined) return false;
    if (!isDeadEndKind(input.lane_facts.lane_end.kind)) return false;
    if (lane.lane_end !== undefined && !isDeadEndKind(lane.lane_end.kind)) return false;
    if (!isRoleExitToBuild(input.lane_facts.role)) return false;
    if (input.connections.has_outgoing_line) return false;
    if (input.connections.has_unmodeled_exit) return false;
    if (!siblingCopyUnitsAccountedFor(
        input.connections.modeled_exit_units,
        input.connections.sibling_copy_exit_units,
        input.copies,
        input.lane_scope,
    )) return false;
    if (input.has_uncounted_take_inserter) return false;
    return true;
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

const laneKeyOf = (belt_id: number, lane_index: 0 | 1): string => `${belt_id}:${lane_index}`;

function markMatchingBeltLanes(
    target: Set<string>,
    belt: BeltConfig | undefined,
    items: readonly ItemRef[] | null,
): void {
    if (belt === undefined) return;
    if (items === null || items.length === 0) {
        target.add(laneKeyOf(belt.id, 0));
        target.add(laneKeyOf(belt.id, 1));
        return;
    }
    let matched = false;
    for (const index of [0, 1] as const) {
        const ingredient = belt.lanes[index]?.ingredient;
        if (ingredient !== null && ingredient !== undefined && items.some(item => sameItem(ingredient, item))) {
            target.add(laneKeyOf(belt.id, index));
            matched = true;
        }
    }
    if (!matched) {
        target.add(laneKeyOf(belt.id, 0));
        target.add(laneKeyOf(belt.id, 1));
    }
}

function addDrillDrops(
    base: SideRates,
    l1_drill: number,
    l2_drill: number,
    mult: readonly [number, number],
): SideRates {
    if (!(l1_drill > EPS) && !(l2_drill > EPS)) return base;
    const d1 = l1_drill * mult[0];
    const d2 = l2_drill * mult[1];
    if (base.total !== null) {
        return mult[0] === mult[1]
            ? { l1: null, l2: null, total: base.total + d1 + d2 }
            : EMPTY_SIDE;
    }
    return {
        l1: d1 > EPS ? (base.l1 ?? 0) + d1 : base.l1,
        l2: d2 > EPS ? (base.l2 ?? 0) + d2 : base.l2,
        total: null,
    };
}

/**
 * Multi-copy shared-drop rule: lane numbers of drops are for one copy only (or per-copy lanes). Where `copies > 1`
 * shares a belt, drops onto it are reported as one belt total — never split by lane — unless the two lanes hold
 * different items (where a combined total is meaningless, returning a dash).
 */
function collapseSharedMultiCopyDrops(
    belt: BeltConfig,
    raw_drops: SideRates,
    lane_scopes: readonly [BeltTargetRateScope, BeltTargetRateScope],
    copies: number,
): { readonly drops: SideRates; readonly collapsed_to_total: boolean } {
    if (!(copies > 1)) return { drops: raw_drops, collapsed_to_total: false };
    const has_drop = raw_drops.total !== null || raw_drops.l1 !== null || raw_drops.l2 !== null;
    if (!has_drop) return { drops: EMPTY_SIDE, collapsed_to_total: false };
    const shared_belt = lane_scopes[0] === "whole" || lane_scopes[1] === "whole";
    if (!shared_belt) return { drops: raw_drops, collapsed_to_total: false };
    const l0 = belt.lanes[0]?.ingredient ?? null;
    const l1 = belt.lanes[1]?.ingredient ?? null;
    if (l0 !== null && l1 !== null && !sameItem(l0, l1)) {
        return { drops: EMPTY_SIDE, collapsed_to_total: false };
    }
    if (lane_scopes[0] !== lane_scopes[1]) {
        return { drops: EMPTY_SIDE, collapsed_to_total: false };
    }
    const sum = raw_drops.total !== null
        ? raw_drops.total
        : (raw_drops.l1 ?? 0) + (raw_drops.l2 ?? 0);
    return sum > EPS
        ? { drops: { l1: null, l2: null, total: sum }, collapsed_to_total: true }
        : { drops: EMPTY_SIDE, collapsed_to_total: false };
}

/**
 * Steady-state items per second carried by each belt and lane of `config` at its target setpoint, running the target
 * transfer plan (`OutputCyclePlan.forRates`) once and reusing `laneLoadsWithSides` and static `output_lines` routing
 * (`outputLineOf`, `endsOfDrops`).
 *
 * Balance completeness: a lane or total gets a number only where `hints` (from `beltRateHintsOf`) supplies picture-level
 * boundary facts for the belt and at least one side of its balance is positively proven complete (`isEntryBalanceComplete`
 * for ways in, `isExitBalanceComplete` for ways out); missing hints, missing belt connections, unknown neighbours,
 * self-loops, or uncounted arms/drills/recyclers/loaders return a dash (`null`) by default.
 *
 * Multi-copy shared-drop scope: lane numbers of drops are for one copy only (or `per_copy` lanes). Where `copies > 1`
 * shares a belt, drops onto it are collapsed to one belt total (or a dash if the two lanes hold different items).
 * Belts that are only taken from keep per-lane numbers by lane item.
 *
 * Drop-lane resolution (for one copy or `per_copy` lanes): known landing on a stretch whose lanes are the belt's own,
 * else the only lane listing the item, else static `output_lines` routing, else the config drop side (never on a
 * pre-side-feed stub), else undecided (reported as a belt total).
 */
export function computeBeltTargetRates(config: Config, hints?: BeltRateHints): BeltTargetRate[] {
    assertRecipesKnown(config);
    assertOutputTransferGenerationSupported(config);
    validateCopies(config);
    assert(isPositiveRate(config.setpoint.items_per_second), "Set a positive setpoint to see at-target rates.");
    assertInserterCoverage(config);

    const engine_config = withByProductLanes(config);
    const registry = createEntityRegistryFromConfig(engine_config);
    const target = TargetProductionRate.fromConfig(engine_config.setpoint);
    const cycle = OutputCyclePlan.forRates(target, registry, engine_config);
    const landing_by_inserter = landingMapOf(hints?.drop_landings);
    const pre_side_feed = hints !== undefined && hints.pre_side_feed_inserters.length > 0
        ? new Set(hints.pre_side_feed_inserters)
        : undefined;
    const connections_by_belt = new Map((hints?.line_connections ?? []).map(conn => [conn.belt_id, conn]));
    const { loads, side_loads } = laneLoadsWithSides(engine_config, cycle, landing_by_inserter, pre_side_feed);
    const facts = laneFactsOfConfig(engine_config);
    const ol_drops = outputLineDropsByBelt(engine_config, cycle, connections_by_belt, landing_by_inserter);
    const copies = engine_config.setpoint.copies;
    const belt_by_id = new Map(engine_config.belts.map(belt => [belt.id, belt]));

    const seconds = cycle.total_duration_ticks.divide(60);
    const planned_inserter_ids = new Set<number>();
    const drill_rate_by_id = new Map<number, number>();
    for (const transfer of cycle.entity_transfer_map.values()) {
        if (Entity.isInserter(transfer.entity)) {
            planned_inserter_ids.add(transfer.entity.entity_id.number);
        } else if (Entity.isDrill(transfer.entity)) {
            let rate = 0;
            for (const item of transfer.item_transfers) {
                rate += item.transfer_count.multiply(transfer.items_per_count).divide(seconds).toDecimal();
            }
            drill_rate_by_id.set(transfer.entity.entity_id.number, rate);
        }
    }

    const drill_drops_by_lane = new Map<string, number>();
    const uncounted_drill_lanes = new Set<string>();
    for (const drill of engine_config.drills?.configs ?? []) {
        if (drill.target.type !== "belt") continue;
        const lane_index = (drill.target.drop.lane - 1) as 0 | 1;
        const key = laneKeyOf(drill.target.id, lane_index);
        const rate = drill_rate_by_id.get(drill.id);
        if (rate === undefined) uncounted_drill_lanes.add(key);
        else drill_drops_by_lane.set(key, (drill_drops_by_lane.get(key) ?? 0) + rate);
    }

    const outside_feeder_lanes = new Set<string>();
    const outside_feeders = feedersFromOutside(engine_config);
    for (const index of outside_feeders.inserters) {
        const ins = engine_config.inserters[index];
        if (ins?.sink.type !== "belt") continue;
        const id = ins.id ?? index + 1;
        const entity = registry.getEntityById(EntityId.forInserter(id));
        const items = entity !== null && Entity.isInserter(entity) && entity.filtered_items.size > 0
            ? [...entity.filtered_items]
            : (ins.filter_mode !== "blacklist" && ins.filters !== undefined && ins.filters.length > 0 ? ins.filters : null);
        markMatchingBeltLanes(outside_feeder_lanes, belt_by_id.get(ins.sink.id), items);
    }

    const splitter_fed_lanes = new Set<string>();
    for (const ins of engine_config.inserters) {
        if (ins.source.type !== "belt" || ins.source.splitter_feeds === undefined || ins.source.splitter_feeds.length === 0) continue;
        markMatchingBeltLanes(splitter_fed_lanes, belt_by_id.get(ins.source.id), ins.source.splitter_feeds.map(feed => feed.item));
    }

    const uncounted_drop_lanes = new Set<string>();
    const uncounted_take_lanes = new Set<string>();
    const fuel_inserter_ids = new Set(fuelOnlyInserters(registry).map(ins => ins.entity_id.number));
    for (const entity of registry.getAll()) {
        if (!Entity.isInserter(entity)) continue;
        const id = entity.entity_id.number;
        if (planned_inserter_ids.has(id)) continue;
        const items = [...entity.filtered_items];
        if (entity.sink.entity_id.type === EntityType.BELT
            && (isByProductOnlyInserter(registry, entity) || fuel_inserter_ids.has(id) || !Entity.isMachine(entity.source))) {
            markMatchingBeltLanes(uncounted_drop_lanes, belt_by_id.get(entity.sink.entity_id.number), items.length > 0 ? items : null);
        }
        if (entity.source.entity_id.type === EntityType.BELT
            && (fuel_inserter_ids.has(id) || isByProductOnlyInserter(registry, entity) || !Entity.isMachine(entity.sink))) {
            markMatchingBeltLanes(uncounted_take_lanes, belt_by_id.get(entity.source.entity_id.number), items.length > 0 ? items : null);
        }
    }

    return engine_config.belts.map(belt => {
        const lane_info = facts.lanesOf(belt.id);
        const conn = connections_by_belt.get(belt.id);
        const lane_scopes: readonly [BeltTargetRateScope, BeltTargetRateScope] = [
            scopeOfSharing(lane_info[0]?.sharing, copies),
            scopeOfSharing(lane_info[1]?.sharing, copies),
        ];
        const mult: readonly [number, number] = [
            lane_scopes[0] === "per_copy" ? 1 : copies,
            lane_scopes[1] === "per_copy" ? 1 : copies,
        ];

        const ol = ol_drops.get(belt.id);
        const source_kind: EntrySourceKind = ol !== undefined ? "output_lines" : "direct_drops";
        const raw_drops: SideRates = ol !== undefined
            ? (ol.both > EPS
                ? { l1: null, l2: null, total: ol.l1 + ol.l2 + ol.both }
                : { l1: ol.l1 > EPS ? ol.l1 : null, l2: ol.l2 > EPS ? ol.l2 : null, total: null })
            : addDrillDrops(
                ratesFromLoads(side_loads.filter(load => load.belt_id === belt.id && load.kind === "drop"), mult),
                drill_drops_by_lane.get(laneKeyOf(belt.id, 0)) ?? 0,
                drill_drops_by_lane.get(laneKeyOf(belt.id, 1)) ?? 0,
                mult,
            );
        const { drops: scoped_drops, collapsed_to_total } = collapseSharedMultiCopyDrops(belt, raw_drops, lane_scopes, copies);
        const isEntryComplete = (lane_index: 0 | 1): boolean => isEntryBalanceComplete({
            belt,
            lane_index,
            lane_facts: lane_info[lane_index],
            lane_scope: lane_scopes[lane_index],
            source_kind,
            connections: conn,
            copies,
            has_outside_feeder: outside_feeder_lanes.has(laneKeyOf(belt.id, lane_index)),
            has_splitter_feed: splitter_fed_lanes.has(laneKeyOf(belt.id, lane_index)),
            has_uncounted_drill: uncounted_drill_lanes.has(laneKeyOf(belt.id, lane_index))
                || (source_kind === "output_lines" && drill_drops_by_lane.has(laneKeyOf(belt.id, lane_index))),
            has_uncounted_drop_inserter: uncounted_drop_lanes.has(laneKeyOf(belt.id, lane_index)),
            output_lines_ambiguous_belt: ol?.ambiguous_belt ?? false,
        });
        const drops = filterSideCompleteness(scoped_drops, isEntryComplete(0), isEntryComplete(1));

        const raw_takes = ratesFromLoads(
            loads.filter(load => load.belt_id === belt.id && load.kind === "take"),
            mult,
        );
        const isExitComplete = (lane_index: 0 | 1): boolean => isExitBalanceComplete({
            belt,
            lane_index,
            lane_facts: lane_info[lane_index],
            lane_scope: lane_scopes[lane_index],
            connections: conn,
            copies,
            has_uncounted_take_inserter: uncounted_take_lanes.has(laneKeyOf(belt.id, lane_index)),
        });
        const takes = filterSideCompleteness(raw_takes, isExitComplete(0), isExitComplete(1));

        const combined = collapsed_to_total && drops.total !== null
            ? {
                l1: null,
                l2: null,
                total: maxNonNull(
                    drops.total,
                    takes.total ?? (takes.l1 !== null || takes.l2 !== null ? (takes.l1 ?? 0) + (takes.l2 ?? 0) : null),
                ),
            }
            : combineDirections(drops, takes);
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
