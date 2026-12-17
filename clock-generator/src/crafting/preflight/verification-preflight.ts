/**
 * The verification preflight (roadmap row 8, CEB-1, shadow mode): before a generation spends a tick, what the checker of
 * the shared lanes can and cannot verify for a build, lane by lane. It reports and decides nothing: no search, preview or
 * run is refused, skipped or stopped by it, and no clock, control or result reads it. A required lane that is not verified
 * still blocks Find through the checker itself (Q603, Q604), not through this.
 *
 * It reads the config alone, with the functions the planner and the checker use, and simulates nothing: no tick, no run of
 * the core. The one call that may reach the core is the static preflight of a config's output lines
 * (`outputLinesEligibilityOf`), where the config states them. It needs no file, environment or Node module, so the browser
 * worker runs it as Node does.
 *
 * It is total: it never throws, and an error inside it becomes an `unknown` with the error kept, never an omitted row. It
 * issues no `supported`: that is kept for a completed check with a receipt, and the preflight completes none.
 */
import { ConfigSchema, type Config } from "../../config/schema";
import { outsideSupplyOf, withoutOutsideSupply } from "../../config/outside-supply";
import { assertOutputTransferGenerationSupported } from "../../config/output-transfer-generation";
import { assertInserterCoverage } from "../../config/inserter-coverage-validator";
import { validateCopies } from "../../config/copies-validator";
import { FeasibilityError, type FeasibilityIssue, type FeasibilityRule } from "../../config/errors";
import { laneLoadsWithSides } from "../../config/lane-capacity-validator";
import { endsOfDrops, outputLinesEligibilityOf, type DropEligibility } from "../../config/output-lines-plan";
import type { ItemRef } from "../../data/item-ref";
import { outputLineDropKey, outputLineOf } from "../../entities/belt/join/output-line";
import { dropSpotLaneOf, isEitherLaneBelt } from "../../entities/inserter/inserter";
import { carriedItemsOf } from "../../entities/traits/build-traits";
import { buildLanesOf, sharedLanesOf, type BuildLane } from "../checked-lanes";
import { feasibilityReadingOf, graphOf } from "../feasibility/assert-feasible";
import { assertFlowAlongCopySpacing, droppedOnto, modelLanesOf, pathPositionOf, takenLanesOf, takerSpacingUnknown } from "../shared-lane-lanes";
import { laneFeedersOfConfig } from "../shared-lane-model";
import { assumedCopySpacings, droppedOntoSharedLanes, sharedLaneRunsOf } from "../shared-lane-verdict";
import { solidInputConservationOf, type SolidInputConservationPreflight } from "./solid-input-conservation";
import { inFlightInventoryBoundOf, type InFlightInventoryBoundPreflight, type InFlightInventoryBoundSeams, type InFlightNotComputedReason } from "./in-flight-inventory-bound";
import { terminalCoverageOf, type TerminalCoveragePreflight } from "./terminal-coverage";

/** The most lane-and-copy pairs the preflight lays out; past it the copies stay one `unknown` scope, never a limit on a build */
export const PREFLIGHT_EXPANSION_LIMIT = 4096;

/**
 * What the current checker of the shared lanes can run. A checker that learns a method sets it here; the preflight then
 * names the requirement as a check it waits for instead of a gap.
 */
export interface CheckerCapabilities {
    /** Runs a lane the build itself drops onto (a build-fed lane) */
    readonly build_fed_lanes: boolean;
    /** Runs the takers of one copy together where they have no positions, so no distance between them */
    readonly unplaced_takers: boolean;
}

/** The checker of the shared lanes at the time of CEB-1: neither a build-fed lane nor unplaced takers of one copy */
export const CURRENT_CHECKER_CAPABILITIES: CheckerCapabilities = Object.freeze({ build_fed_lanes: false, unplaced_takers: false });

/** An error kept as found: its class name and message */
export interface PreflightError {
    readonly name: string;
    readonly message: string;
}

/** The structural requirements of a lane: what the checker must know or run beyond its pickup check */
export type LaneNeed = "taker_spacing" | "build_fed_flow";

/**
 * One requirement of a lane obligation, by class:
 * - `needs_input`: a fact the build does not give, and how to recover it;
 * - `unsupported`: a flow the current checker does not run, for TCK;
 * - `unknown`: a check that waits for the candidate's own result (`awaiting_judgement`, `awaiting_rate_comparison`, with its
 *   method), or what is not known (an output that only a judged run decides, a missing transfer, a failed calculation, a lane
 *   the preflight cannot place), with any error kept.
 */
export type PreflightRequirement =
    | { readonly class: "needs_input"; readonly code: "taker_spacing_unknown" | "within_copy_order_assumed"; readonly absent: string; readonly recover: string }
    | { readonly class: "unsupported"; readonly code: "build_drops_onto_belt"; readonly flow: "build_fed_flow"; readonly for: "TCK" }
    | {
        readonly class: "unknown";
        readonly code: "awaiting_judgement" | "awaiting_rate_comparison" | "judged_output_required" | "no_matching_transfer"
            | "nonfinite_rate" | "rate_calculation_failed" | "unresolved_lane";
        readonly method?: "shared_pickup" | "returned_load";
        /** The need this unknown stands for, where a lane has one the preflight cannot place */
        readonly need?: LaneNeed;
        readonly error?: PreflightError;
    };

/** A taker of a lane and the evidence of where it stands: its map position, its stated path position on the lane */
export interface PreflightTaker {
    readonly id: number;
    readonly position: { readonly x: number; readonly y: number } | null;
    readonly path: number | null;
}

/** How the order of a lane's takers is known */
export type TakerBasis = "walked_or_stated_path" | "map" | "single_taker_per_copy" | "missing" | "legacy_order";

/** A lane the copies share that the build takes from: its takers, droppers, evidence and requirements */
export interface PreflightLane {
    readonly belt_id: number;
    readonly lane: 1 | 2;
    readonly item: ItemRef | null;
    readonly role: BuildLane["role"];
    readonly copies: number;
    readonly copy_offset: { readonly x: number; readonly y: number } | null;
    readonly taker_ids: readonly number[];
    /** The outside supply (outside-supply.ts) that drops onto the lane, by its stated drop spot; never an inferred one */
    readonly outside_feeder_ids: readonly number[];
    /** The build's inserters that drop onto the lane's belt */
    readonly belt_dropper_ids: readonly number[];
    readonly missing_drop_spot_ids: readonly number[];
    readonly required_checks: readonly ("shared_pickup" | "taker_spacing" | "build_fed_flow")[];
    readonly assumptions: readonly ("within_copy_order_assumed" | "copy_step_assumed")[];
    readonly takers: readonly PreflightTaker[];
    readonly basis: TakerBasis;
    readonly missing_map_ids: readonly number[];
    readonly missing_path_ids: readonly number[];
    /** Whether the checker's model runs the lane with the copies' takers together (`modelLanesOf`) */
    readonly modelled_shared: boolean;
    readonly needs: readonly LaneNeed[];
    /** Every requirement, in order: the first is the one the checker meets first; one never masks another */
    readonly requirements: readonly PreflightRequirement[];
}

/** One lane in one copy of one layout of one reading: the takers the model puts there, where they stand, and its state */
export interface PreflightScopeCheck {
    readonly belt_id: number;
    readonly lane: 1 | 2;
    /** The copy's takers of the lane as the model lays them out; null where a part copy is not laid out */
    readonly taker_ids: readonly number[] | null;
    readonly required_checks: PreflightLane["required_checks"];
    readonly assumptions: PreflightLane["assumptions"];
    /** [inserter id, downstream edge in tiles, reach length in tiles] of each taker, as modelled; never a physical position */
    readonly modelled_positions: readonly (readonly [number, number, number])[] | null;
    readonly status: "needs_input" | "unsupported" | "unknown";
    readonly why: string;
    readonly requirements: readonly PreflightRequirement[];
}

/** A reading, layout and copy of the build: one row per lane in it */
export interface PreflightScope {
    readonly reading: number | null;
    readonly layout: number | null;
    /** From 1 */
    readonly copy: number;
    readonly partial: boolean;
    readonly checks: readonly PreflightScopeCheck[];
}

/** Copies the preflight did not lay out: too many lane-and-copy pairs, or a layout that failed */
export interface PreflightUnresolvedScope {
    readonly status: "unknown";
    readonly reason: "unexpanded_copies" | "layout_failed";
    readonly error?: PreflightError;
}

/** The scopes of a build: every one laid out, or one unresolved scope in their place */
export type PreflightScopes = readonly PreflightScope[] | readonly [PreflightUnresolvedScope];

/** What a shared output lane's drop rate is found from, before a run */
export interface PreflightRateSource {
    readonly belt_id: number;
    readonly lane: 1 | 2;
    readonly requirement: PreflightRequirement & { readonly class: "unknown" };
    /** The inserters of the matching transfers, where there are any */
    readonly inserters?: readonly number[];
}

/**
 * A terminal of the output lines (graph): the drops whose stacks can reach it, by inserter and copy, and the same-belt
 * droppers that a fallback would leave on the belt. Conditional: it is an obligation only where a run routes every one of
 * them by the graph (`terminalRanOnGraph`).
 */
export interface PreflightTerminal {
    readonly belt_id: number;
    readonly lane: 1 | 2;
    readonly line: string;
    readonly contributors: readonly (readonly [number, number])[];
    readonly same: readonly (readonly [number, number])[];
    /** The core's static preflight of the drops; null where no core answered */
    readonly eligibility: readonly DropEligibility[] | null;
}

/** A lane obligation of the build: each lane the copies share, with what checks it and what it needs */
export interface PreflightObligation {
    readonly belt_id: number;
    readonly lane: 1 | 2;
    readonly role: BuildLane["role"];
    readonly item: ItemRef | null;
    readonly requirements: readonly PreflightRequirement[];
    /** True only where the lane is a structural gap: taker spacing the build does not give, or a build-fed flow the checker does not run */
    readonly structural_gap: boolean;
    /** The copy step the checker assumes on the lane where the config gives no `copy_offset`, in tiles */
    readonly assumed_step_tiles?: number;
    readonly takers?: readonly PreflightTaker[];
    readonly droppers: readonly number[];
    readonly transfers?: readonly number[];
    readonly outside_feeder_ids?: readonly number[];
}

/** Where a preflight stopped or what it reached */
export type PreflightStep = "parse" | "guards" | "planner" | "lanes" | "rates" | "scopes" | "terminals";

/** The planner's own refusal, kept whole: every issue in order, the target and the chests a shared-hand issue names */
export interface PlannerRefusal {
    readonly rules: readonly FeasibilityRule[];
    readonly issues: readonly FeasibilityIssue[];
    readonly target: { readonly items_per_second: Config["setpoint"]["items_per_second"]; readonly copies: number };
    readonly shared_hand_chests: readonly { readonly id: number; readonly kind: string; readonly holds: readonly unknown[] }[];
    /** The refusal's text, word for word as the generation throws it (`FeasibilityError`) */
    readonly message: string;
    readonly opening: string;
    readonly problems: readonly string[];
}

/**
 * The preflight of a build. Each carries the solid-input conservation rows (CEB-3), the in-flight inventory bound
 * (CEB-5), and the terminal-coverage obligations (CEB-2), each its own field: computed once the planner reads the build
 * without refusing it, else `not_computed` with where CEB-1 stopped.
 */
export type PreflightResult = PreflightReading & {
    readonly solid_input_conservation: SolidInputConservationPreflight;
    readonly in_flight_inventory_bound: InFlightInventoryBoundPreflight;
    readonly terminal_coverage: TerminalCoveragePreflight;
};

/** What CEB-1 reads of a build */
export type PreflightReading =
    | { readonly status: "planner_refusal"; readonly refusal: PlannerRefusal }
    | {
        readonly status: "unknown";
        readonly reason: "parse_failed" | "guard_failed" | "planner_graph_unavailable" | "internal_error";
        readonly step: PreflightStep;
        /** The guard that refused, for `guard_failed` */
        readonly guard?: string;
        readonly error?: PreflightError;
    }
    | {
        /** `verification_gap` where a lane is a structural gap; `unknown` where a lane cannot be placed; else `defer_to_judge` */
        readonly status: "verification_gap" | "defer_to_judge" | "unknown";
        readonly copies: number;
        readonly outside_supply_ids: readonly number[];
        readonly lanes: readonly PreflightLane[];
        readonly obligations: readonly PreflightObligation[];
        readonly rates: readonly PreflightRateSource[];
        readonly scopes: PreflightScopes;
        readonly terminals: readonly PreflightTerminal[] | { readonly status: "unknown"; readonly error: PreflightError };
    };

/** Test seams: an injected failure at a step, and the lane-load calculation in place of the validator's */
export interface PreflightSeams {
    readonly at?: (step: PreflightStep) => void;
    readonly laneLoads?: (config: Config) => ReturnType<typeof laneLoadsWithSides>;
    /** Stands in for `graphOf`, the planner's facts and graph of the stripped config (null where they cannot be built) */
    readonly graphOf?: (config: Config) => ReturnType<typeof graphOf>;
    /** CEB-5's seams, passed to the in-flight inventory bound */
    readonly in_flight?: InFlightInventoryBoundSeams;
    /** Stands in for `terminalCoverageOf` (CEB-2) in tests */
    readonly terminalCoverage?: (normalized: Config, planned: Config) => TerminalCoveragePreflight;
}

const keyOf = (row: { belt_id: number; lane: 1 | 2 }): string => `${row.belt_id}/${row.lane}`;
const byId = <T extends { id: number }>(a: T, b: T): number => a.id - b.id;
const idOf = (inserter_id: string): number => Number(inserter_id.split(":")[1]);
const errorOf = (error: unknown): PreflightError => error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: typeof error, message: String(error) };

const TAKER_SPACING: PreflightRequirement = Object.freeze({
    class: "needs_input", code: "taker_spacing_unknown", absent: "taker_positions",
    recover: "a path position on the lane for every taker, or a map position for every taker",
} as const);
const WITHIN_COPY_ORDER: PreflightRequirement = Object.freeze({
    class: "needs_input", code: "within_copy_order_assumed", absent: "within_copy_order",
    recover: "a path position on the lane or a map position for every taker; the input order is not a physical order",
} as const);
const BUILD_FED: PreflightRequirement = Object.freeze({ class: "unsupported", code: "build_drops_onto_belt", flow: "build_fed_flow", for: "TCK" } as const);
const AWAITING_PICKUP: PreflightRequirement = Object.freeze({ class: "unknown", code: "awaiting_judgement", method: "shared_pickup" } as const);
const unresolved = (need?: LaneNeed): PreflightRequirement => need === undefined
    ? { class: "unknown", code: "unresolved_lane" } : { class: "unknown", code: "unresolved_lane", need };

/**
 * The requirements of a lane under the checker's capabilities. Each need is kept: a lane with both missing spacing and a
 * build-fed flow names both, so that resolving the first does not reveal the second only later. A lane whose need the
 * preflight cannot place (output lines, an output role, a lane the model runs shared) stays `unresolved_lane`.
 */
export function laneRequirementsOf(lane: Omit<PreflightLane, "requirements">, config: Config, dropped: boolean, capabilities: CheckerCapabilities): PreflightRequirement[] {
    if (lane.needs.length === 0) {
        if (!lane.modelled_shared) return [unresolved()];
        return lane.assumptions.includes("within_copy_order_assumed") ? [WITHIN_COPY_ORDER] : [AWAITING_PICKUP];
    }
    const placeable = config.output_lines === undefined && config.output_belt === undefined && lane.role !== "output" && !lane.modelled_shared;
    return lane.needs.map(need => {
        if (!placeable) return unresolved(need);
        if (need === "taker_spacing") return capabilities.unplaced_takers ? { ...AWAITING_PICKUP, need } : TAKER_SPACING;
        if (!dropped) return unresolved(need);
        return capabilities.build_fed_lanes ? { ...AWAITING_PICKUP, need } : BUILD_FED;
    });
}

const isStructural = (requirement: PreflightRequirement): boolean =>
    requirement.code === "taker_spacing_unknown" || requirement.code === "build_drops_onto_belt";

/** The lanes the copies share that the build takes from, with their evidence (`given`: the normalized config, outside supply kept) */
function lanesOf(given: Config, capabilities: CheckerCapabilities): { outside_supply_ids: number[]; lanes: PreflightLane[] } {
    const outside = outsideSupplyOf(given);
    const config = withoutOutsideSupply(given);
    const outside_supply_ids = [...outside.inserters].map(index => given.inserters[index].id ?? index + 1);
    const feeders = new Map<string, number[]>();
    for (const index of outside.inserters) {
        const arm = given.inserters[index];
        if (arm.sink.type !== "belt") continue;
        const spot = arm.sink.drop;
        // as `laneFeedersOf`: a feeder without a drop spot is assigned to no lane
        if (spot === undefined) continue;
        const key = `${arm.sink.id}/${dropSpotLaneOf(spot)}`;
        feeders.set(key, [...(feeders.get(key) ?? []), arm.id ?? index + 1]);
    }
    const shared = new Map(sharedLanesOf(config).map(row => [keyOf(row), row]));
    const modelled = new Set(modelLanesOf(config).filter(row => row.shared).map(keyOf));
    const dropped = new Set(droppedOntoSharedLanes(config).map(keyOf));
    const own = droppedOnto(config);
    const takers = new Map<string, PreflightTaker[]>();
    const droppers = new Map<number, { id: number; drop: unknown }[]>();
    for (const [index, arm] of config.inserters.entries()) {
        const id = arm.id ?? index + 1;
        if (arm.sink.type === "belt") droppers.set(arm.sink.id, [...(droppers.get(arm.sink.id) ?? []), { id, drop: arm.sink.drop ?? null }]);
        if (arm.source.type !== "belt") continue;
        // the generator's own item and filter matching, blacklist and quality included
        for (const row of takenLanesOf({ ...config, inserters: [arm] })) {
            const position = arm.position === undefined ? null : { x: arm.position.x, y: arm.position.y };
            takers.set(keyOf(row), [...(takers.get(keyOf(row)) ?? []), { id, position, path: pathPositionOf(arm.source, row.lane) ?? null }]);
        }
    }
    const lanes: PreflightLane[] = [];
    for (const taken of takenLanesOf(config)) {
        const key = keyOf(taken), fact = shared.get(key);
        if (fact === undefined) continue;
        const arms = [...(takers.get(key) ?? [])].sort(byId);
        const feeds = [...(droppers.get(taken.belt_id) ?? [])].sort(byId);
        const copies = config.setpoint.copies;
        const missing_map_ids = arms.filter(arm => arm.position === null).map(arm => arm.id);
        const missing_path_ids = arms.filter(arm => arm.path === null).map(arm => arm.id);
        const spacing = takerSpacingUnknown(config, taken.belt_id, taken.lane);
        const fed = own.has(taken.belt_id);
        const basis: TakerBasis = missing_path_ids.length === 0 ? "walked_or_stated_path" : missing_map_ids.length === 0 ? "map"
            : arms.length === 1 ? "single_taker_per_copy" : spacing ? "missing" : "legacy_order";
        const needs: LaneNeed[] = [...(spacing ? ["taker_spacing" as const] : []), ...(fed ? ["build_fed_flow" as const] : [])];
        const assumptions: PreflightLane["assumptions"] = [
            ...(basis === "legacy_order" ? ["within_copy_order_assumed" as const] : []),
            ...(copies > 1 && config.setpoint.copy_offset === undefined ? ["copy_step_assumed" as const] : []),
        ];
        const lane: Omit<PreflightLane, "requirements"> = {
            belt_id: taken.belt_id, lane: taken.lane, item: fact.item, role: fact.role, copies,
            copy_offset: config.setpoint.copy_offset === undefined ? null : { x: config.setpoint.copy_offset.x, y: config.setpoint.copy_offset.y },
            taker_ids: arms.map(arm => arm.id), outside_feeder_ids: feeders.get(key) ?? [], belt_dropper_ids: feeds.map(feed => feed.id),
            missing_drop_spot_ids: feeds.filter(feed => feed.drop === null).map(feed => feed.id),
            required_checks: ["shared_pickup", ...(arms.length > 1 ? ["taker_spacing" as const] : []), ...(fed ? ["build_fed_flow" as const] : [])],
            assumptions, takers: arms, basis, missing_map_ids, missing_path_ids, modelled_shared: modelled.has(key), needs,
        };
        // a build-fed lane is left out of the checker's drops (`droppedOntoSharedLanes`) only while its spacing is unknown:
        // the spacing masks it, and it is the next requirement once the spacing is given
        lanes.push({ ...lane, requirements: laneRequirementsOf(lane, config, dropped.has(key) || (fed && spacing), capabilities) });
    }
    return { outside_supply_ids, lanes };
}

/**
 * Where each shared output lane's drop rate comes from, before any run: a matching transfer of the planner's lane loads
 * (the rate check then waits for the candidate), none, or a calculation that failed. A missing transfer and a failure are
 * different unknowns. It never says whether a rate fits.
 */
function rateSourcesOf(config: Config, outputs: readonly BuildLane[], calculate: (config: Config) => ReturnType<typeof laneLoadsWithSides>): PreflightRateSource[] {
    if (outputs.length === 0) return [];
    const pending = (lane: BuildLane, code: "judged_output_required" | "no_matching_transfer" | "nonfinite_rate"): PreflightRateSource =>
        ({ belt_id: lane.belt_id, lane: lane.lane, requirement: { class: "unknown", code } });
    if (config.output_lines !== undefined || config.output_belt !== undefined) return outputs.map(lane => pending(lane, "judged_output_required"));
    let plan: ReturnType<typeof laneLoadsWithSides>;
    try {
        plan = calculate(config);
    } catch (error) {
        return outputs.map(lane => ({ belt_id: lane.belt_id, lane: lane.lane, requirement: { class: "unknown", code: "rate_calculation_failed", error: errorOf(error) } }));
    }
    return outputs.map(lane => {
        const either = isEitherLaneBelt(config.inserters, lane.belt_id);
        const matches = (either ? plan.side_loads : plan.loads).filter(load => load.kind === "drop" && load.belt_id === lane.belt_id
            && (either || load.lanes.includes(lane.lane)));
        if (matches.length === 0) return pending(lane, "no_matching_transfer");
        if (!matches.every(load => Number.isFinite(load.items_per_second.toDecimal()) && Number.isFinite(load.capacity_per_second.toDecimal()))) {
            return pending(lane, "nonfinite_rate");
        }
        return {
            belt_id: lane.belt_id, lane: lane.lane,
            requirement: { class: "unknown", code: "awaiting_rate_comparison", method: "returned_load" },
            inserters: [...new Set(matches.flatMap(load => load.inserter_ids))],
        };
    });
}

/**
 * The lanes of every reading, layout and copy (`given`: normalized, outside supply kept; `original`: the config whose
 * outside supply feeds the lanes). Only the takers the model lays out are a copy's members; a part copy the model does not
 * lay out has none. No position is assumed and none is sampled.
 */
function scopesOf(given: Config, lanes: readonly PreflightLane[], original: Config): PreflightScopes {
    if (lanes.length === 0) return [];
    const config = withoutOutsideSupply(given);
    const count = Math.ceil(config.setpoint.copies);
    // the bound is on the diagnostic alone: past it the copies are one unknown scope, and the build is generated as ever
    if (!Number.isSafeInteger(count) || count < 1 || count * lanes.length > PREFLIGHT_EXPANSION_LIMIT) {
        return [{ status: "unknown", reason: "unexpanded_copies" }];
    }
    let readings: ReturnType<typeof sharedLaneRunsOf>["readings"];
    try {
        readings = sharedLaneRunsOf(config, undefined, laneFeedersOfConfig(original)).readings;
    } catch (error) {
        return [{ status: "unknown", reason: "layout_failed", error: errorOf(error) }];
    }
    const layouts = readings.flatMap(({ layouts }, reading) => layouts.map(({ rows }, layout) => ({ rows, reading: reading as number | null, layout: layout as number | null })));
    if (layouts.length === 0) layouts.push({ rows: [], reading: null, layout: null });
    return layouts.flatMap(({ rows, reading, layout }) => Array.from({ length: count }, (_, index): PreflightScope => {
        const partial = index >= Math.floor(config.setpoint.copies);
        const checks = lanes.map((lane): PreflightScopeCheck => {
            const row = rows.find(it => it.belt_id === lane.belt_id && it.lane === lane.lane);
            const members = row?.takers.filter(taker => taker.copy === index) ?? [];
            const known = row !== undefined && lane.modelled_shared && index < row.copies;
            const taker_ids = known ? members.map(taker => idOf(taker.inserter_id)) : partial ? null : lane.taker_ids;
            const modelled_positions = known
                ? members.map(taker => [idOf(taker.inserter_id), taker.edge_tiles, taker.length_tiles] as const) : null;
            const base = { belt_id: lane.belt_id, lane: lane.lane, taker_ids, required_checks: lane.required_checks, assumptions: lane.assumptions, modelled_positions };
            const unknown = (why: "layout_unresolved" | "no_local_taker" | "awaiting_judgement"): PreflightScopeCheck => ({
                ...base, status: "unknown", why,
                requirements: why === "awaiting_judgement" ? [AWAITING_PICKUP] : [{ class: "unknown", code: "unresolved_lane" }],
            });
            if (!known && (partial || lane.modelled_shared)) return unknown("layout_unresolved");
            if (known && members.length === 0) return unknown("no_local_taker");
            // every requirement is read: an unknown first one (a capable checker waiting) never hides a later input or flow
            const open = lane.requirements.find(requirement => requirement.class === "needs_input" || requirement.class === "unsupported");
            if (open !== undefined) return { ...base, status: open.class, why: open.code, requirements: lane.requirements };
            return unknown(known ? "awaiting_judgement" : "layout_unresolved");
        });
        return { reading, layout, copy: index + 1, partial, checks };
    }));
}

/** The terminals of the config's output lines (graph), with each one's contributors and same-belt droppers */
function terminalsOf(config: Config): PreflightTerminal[] {
    if (config.output_lines === undefined) return [];
    const line = outputLineOf(config);
    if (line === null) return [];
    const eligibility = outputLinesEligibilityOf(config);
    const drops = [...line.drops.values()];
    const reach = endsOfDrops({ line, drops });
    const carries = carriedItemsOf(config);
    const copies = Math.ceil(config.setpoint.copies);
    return line.terminal_lanes.map(terminal => ({
        belt_id: terminal.belt, lane: terminal.lane as 1 | 2, line: terminal.line,
        contributors: drops.filter(drop => reach.get(outputLineDropKey(drop.inserter, drop.copy))?.includes(terminal.line) ?? false)
            .map(drop => [drop.inserter, drop.copy] as const),
        same: config.inserters.flatMap((arm, index) => arm.sink.type === "belt" && arm.sink.id === terminal.belt && carries(index).has(config.setpoint.item)
            ? Array.from({ length: copies }, (_, copy) => [arm.id ?? index + 1, copy + 1] as const) : []),
        eligibility: eligibility === null ? null : eligibility.map(drop => ({ ...drop })),
    }));
}

/**
 * Whether a run routed a terminal's obligation by the graph: every contributor and every same-belt dropper has exactly one
 * status, and it is `graph`. A missing, duplicate, other-copy or fallback status leaves the terminal without the obligation.
 */
export function terminalRanOnGraph(terminal: Pick<PreflightTerminal, "contributors" | "same">,
    statuses: readonly { inserter: number; copy: number; status: string }[] | undefined): boolean {
    if (statuses === undefined || terminal.contributors.length === 0) return false;
    return [...terminal.contributors, ...terminal.same].every(([inserter, copy]) => {
        const matches = statuses.filter(status => status.inserter === inserter && status.copy === copy);
        return matches.length === 1 && matches[0].status === "graph";
    });
}

/** The obligations of the build: each lane the copies share, in the order of `sharedLanesOf` */
function obligationsOf(config: Config, shared: readonly BuildLane[], lanes: readonly PreflightLane[], rates: readonly PreflightRateSource[]): PreflightObligation[] {
    const steps = assumedCopySpacings(config);
    return shared.map(row => {
        const key = keyOf(row);
        const input = lanes.find(lane => keyOf(lane) === key);
        const rate = rates.find(source => keyOf(source) === key);
        const requirements: readonly PreflightRequirement[] = row.role === "output"
            ? (rate === undefined ? [unresolved()] : [rate.requirement])
            : input?.requirements ?? [unresolved()];
        const step = steps.find(spacing => keyOf(spacing) === key)?.tiles;
        const droppers = config.inserters.flatMap((arm, index) => arm.sink.type === "belt" && arm.sink.id === row.belt_id ? [arm.id ?? index + 1] : []);
        return {
            belt_id: row.belt_id, lane: row.lane, role: row.role, item: row.item, requirements,
            structural_gap: requirements.some(isStructural),
            ...(step !== undefined && { assumed_step_tiles: step }),
            ...(input !== undefined && { takers: input.takers }),
            droppers,
            ...(rate?.inserters !== undefined && { transfers: rate.inserters }),
            ...(input !== undefined && { outside_feeder_ids: input.outside_feeder_ids }),
        };
    });
}

/**
 * The lanes and scopes of a config as the preflight reads them, without the generation's guards or the planner (`given`:
 * normalized, outside supply kept). For the tests and the comparison of an edited build that the guards would refuse; it
 * is not total: an error is thrown, not kept. `preflightOf` is the preflight.
 */
export function laneRowsOf(given: Config, capabilities: CheckerCapabilities = CURRENT_CHECKER_CAPABILITIES): {
    outside_supply_ids: number[]; lanes: PreflightLane[]; scopes: PreflightScopes;
} {
    const { outside_supply_ids, lanes } = lanesOf(given, capabilities);
    return { outside_supply_ids, lanes, scopes: scopesOf(given, lanes, given) };
}

/** The guards the generation runs before its feasibility pass, in its order (`assertTheRunChecks`) */
const GUARDS: readonly [string, (config: Config) => void][] = [
    ["output_transfer_generation", assertOutputTransferGenerationSupported],
    ["inserter_coverage", assertInserterCoverage],
    ["copies", validateCopies],
    ["flow_along_copy_spacing", assertFlowAlongCopySpacing],
];

/**
 * The preflight of a submitted config (`given`: as submitted, its outside supply kept). It normalizes a copy of its own and
 * leaves `given` as it was. The planner's reading is of the build the planner sees, the copy without its outside supply; the
 * outside supply is read only as the lanes' feeders. Total: it returns, whatever the config.
 */
export function preflightOf(given: unknown, capabilities: CheckerCapabilities = CURRENT_CHECKER_CAPABILITIES, seams: PreflightSeams = {}): PreflightResult {
    // CEB-3's and CEB-2's rows, or where CEB-1 stopped before them; an error before they are made leaves `internal_error`
    let conservation: SolidInputConservationPreflight = { status: "not_computed", reason: "internal_error" };
    // CEB-5's and CEB-2's rows, or where CEB-1 stopped before them; an error before they are made leaves `internal_error`
    let in_flight: InFlightInventoryBoundPreflight = { status: "not_computed", reason: "internal_error" };
    let coverage: TerminalCoveragePreflight = { status: "not_computed", reason: "internal_error" };
    const reading = preflightReadingOf(
        given,
        capabilities,
        seams,
        rows => { conservation = rows; },
        rows => { in_flight = rows; },
        rows => { coverage = rows; },
    );
    return { ...reading, solid_input_conservation: conservation, in_flight_inventory_bound: in_flight, terminal_coverage: coverage };
}

/** CEB-5's rows of the build the planner read, beside CEB-3's; an error of its own stays in its field */
function inFlightOf(planned: Config, conservation: SolidInputConservationPreflight, seams: InFlightInventoryBoundSeams | undefined): InFlightInventoryBoundPreflight {
    try {
        return inFlightInventoryBoundOf(planned, { conservation, ...(seams !== undefined && { seams }) });
    } catch {
        return { status: "not_computed", reason: "internal_error" };
    }
}

/** CEB-1's reading of the build; it hands CEB-3's rows to `conserve`, CEB-5's to `bound`, and CEB-2's to `cover` */
function preflightReadingOf(given: unknown, capabilities: CheckerCapabilities, seams: PreflightSeams,
    conserve: (rows: SolidInputConservationPreflight) => void,
    bound: (rows: InFlightInventoryBoundPreflight) => void,
    cover: (rows: TerminalCoveragePreflight) => void): PreflightReading {
    const stopped = (reason: InFlightNotComputedReason) => {
        conserve({ status: "not_computed", reason });
        bound({ status: "not_computed", reason });
        cover({ status: "not_computed", reason });
    };
    let step: PreflightStep = "parse";
    const at = (next: PreflightStep) => {
        step = next;
        seams.at?.(next);
    };
    try {
        at("parse");
        let normalized: Config;
        try {
            normalized = ConfigSchema.parse(given) as Config;
        } catch (error) {
            stopped("parse_failure");
            return { status: "unknown", reason: "parse_failed", step, error: errorOf(error) };
        }
        const planned = withoutOutsideSupply(normalized);
        at("guards");
        for (const [guard, check] of GUARDS) {
            try {
                check(planned);
            } catch (error) {
                stopped("guard_failure");
                return { status: "unknown", reason: "guard_failed", step, guard, error: errorOf(error) };
            }
        }
        at("planner");
        const built = (seams.graphOf ?? graphOf)(planned);
        // a graph that cannot be built proves nothing: the generation refuses such a config elsewhere, as it does today
        if (built === null) {
            stopped("null_graph");
            return { status: "unknown", reason: "planner_graph_unavailable", step };
        }
        const reading = feasibilityReadingOf(planned, built);
        if (reading.issues.length > 0) {
            stopped("planner_refusal");
            const error = new FeasibilityError([...reading.issues], reading.target, reading.shared_hand_chests);
            return {
                status: "planner_refusal",
                refusal: {
                    rules: reading.issues.map(issue => issue.rule), issues: structuredClone(reading.issues) as FeasibilityIssue[],
                    target: structuredClone(reading.target), shared_hand_chests: structuredClone(reading.shared_hand_chests),
                    message: error.message, opening: error.opening, problems: error.problems,
                },
            };
        }
        // CEB-3 and CEB-5: once, on the build the planner read, before CEB-1's lanes; both are total, and nothing below reads them
        const conservation = solidInputConservationOf(planned);
        conserve(conservation);
        bound(inFlightOf(planned, conservation, seams.in_flight));
        at("lanes");
        const { outside_supply_ids, lanes } = lanesOf(normalized, capabilities);
        at("rates");
        const shared = sharedLanesOf(planned, buildLanesOf(planned));
        const rates = rateSourcesOf(planned, shared.filter(lane => lane.role === "output"), seams.laneLoads ?? laneLoadsWithSides);
        at("scopes");
        const scopes = scopesOf(normalized, lanes, normalized);
        const obligations = obligationsOf(planned, shared, lanes, rates);
        at("terminals");
        let terminals: Extract<PreflightResult, { scopes: unknown }>["terminals"];
        try {
            terminals = terminalsOf(planned);
        } catch (error) {
            terminals = { status: "unknown", error: errorOf(error) };
        }
        // CEB-2: after CEB-1's terminals step, in its own try/catch so a fault here can never alter CEB-1 or any sibling
        try {
            const buildCoverage = seams.terminalCoverage
                ?? ((norm: Config, plan: Config) => terminalCoverageOf(norm, plan, PREFLIGHT_EXPANSION_LIMIT));
            cover(buildCoverage(normalized, planned));
        } catch (error) {
            cover({ status: "not_computed", reason: "internal_error", error: errorOf(error) });
        }
        const status = obligations.some(obligation => obligation.structural_gap) ? "verification_gap"
            : lanes.some(lane => lane.requirements.some(requirement => requirement.code === "unresolved_lane")) ? "unknown" : "defer_to_judge";
        return { status, copies: planned.setpoint.copies, outside_supply_ids, lanes, obligations, rates, scopes, terminals };
    } catch (error) {
        // an error of the preflight's own is never a refusal, a waiver or a pass, and never an omitted row
        return { status: "unknown", reason: "internal_error", step, error: errorOf(error) };
    }
}
