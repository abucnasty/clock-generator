/**
 * The in-flight inventory bound (roadmap row 8, CEB-5, shadow mode): for each fixed-recipe machine of a build, an upper
 * bound on each solid ingredient's stock plus the items the incoming hands hold, and an exact check of a proposed
 * snapshot against it. STUB: types only; every function answers `unknown` or no rows.
 */
import type { Config } from "../../config/schema";
import type { ItemRef, RecipeRef } from "../../data/item-ref";
import type { ExactInt, SolidInputConservationPreflight } from "./solid-input-conservation";

/** Why a machine has no bound: every reason that applies, in this order; one never masks another */
export const IN_FLIGHT_EXCLUSION_REASONS = [
    "missing_or_unknown_prototype",
    "not_fixed_recipe",
    "not_electric",
    "unknown_recipe",
    "non_integer_ingredient_amount",
    "no_solid_inputs",
    "unsupported_output",
    "places_own_results",
    "invalid_threshold",
    "unaccounted_drill_source",
    "unaccounted_direct_placement",
    "spoiling_ingredient",
    "spoiled_hand_feeder",
    "self_ingredient",
    "missing_feeder",
    "ambiguous_feeder_identity",
    "unsupported_feeder_source",
    "unsupported_feeder_filter",
    "unverified_feeder_hand",
    "conflicting_research_hand_size",
    "explicit_hand_above_capacity",
    "internal_error",
] as const;
export type InFlightExclusionReason = typeof IN_FLIGHT_EXCLUSION_REASONS[number];

/** A fluid input: outside every sum */
export interface InFlightExcluded {
    readonly item: ItemRef;
    readonly kind: "fluid";
    readonly reason: "fluid_excluded";
}

/** An arm that puts this ingredient into the machine, and the most of it its hand holds */
export interface InFlightFeeder {
    readonly inserter_id: number;
    readonly prototype: string;
    readonly source: "belt" | "machine";
    /** `H`: `min(nominal, full research hand, item stack size)` */
    readonly capacity: number;
    readonly hand_source: "explicit" | "full_research_default";
    readonly wait_for_full_hand: boolean;
    /** Every item the arm can hold; more than one for a shared arm, counted once in each item's sum */
    readonly items: readonly ItemRef[];
}

export type InFlightEvenRefusal = "odd_use" | "odd_capacity" | "partial_hand_feeder";

/** One solid ingredient of a machine's bound */
export interface InFlightInput {
    readonly item: ItemRef;
    /** What one craft start takes */
    readonly per_craft: number;
    /** `L = ceil(per_craft × m)`: a pickup needs the stock below it */
    readonly limit: number;
    readonly feeders: readonly InFlightFeeder[];
    /** `sum H`, base 10 */
    readonly capacity_sum: string;
    /** `L − 1 + sum H`, base 10 */
    readonly raw_ceiling: string;
    /** The ceiling with the largest even integer below L, where the row allows the even refinement; it still needs its proof */
    readonly even: { readonly eligible: true; readonly ceiling: string } | { readonly eligible: false; readonly refusals: readonly InFlightEvenRefusal[] };
}

/** What the bound assumes; the caller confirms each of them for a proposal */
export interface InFlightPremises {
    readonly electric_fixed_recipe: true;
    readonly audited_pickup_gate: true;
    readonly complete_feeder_coverage: true;
    readonly research_as_derived: true;
    readonly closed_history: true;
    /** True where the build has more than one copy: each copy is its own machine, and its own arms alone count */
    readonly independent_per_copy: boolean;
}

export type InFlightMachineRow =
    | {
        readonly status: "awaiting_state";
        readonly machine_id: number;
        readonly recipe: RecipeRef;
        readonly prototype: string;
        readonly main_output: { readonly item: ItemRef; readonly amount: number };
        /** `1.166 / (recipe_seconds / crafting_speed)`, before the ceiling */
        readonly multiplier_ratio: number;
        /** `m = clamp(ceil(ratio) + 1, 2, 100)` */
        readonly overload_multiplier: number;
        /** `B = main amount × m`: a pickup needs the main output below it */
        readonly output_threshold: number;
        /** In recipe order */
        readonly inputs: readonly InFlightInput[];
        /** Every arm whose sink is this machine, ascending: the keys of a snapshot's hands */
        readonly incoming_arm_ids: readonly number[];
        readonly excluded_inputs: readonly InFlightExcluded[];
        readonly premises: InFlightPremises;
    }
    | {
        readonly status: "unknown";
        readonly machine_id: number;
        readonly recipe?: RecipeRef;
        readonly prototype?: string;
        readonly reasons: readonly InFlightExclusionReason[];
        readonly error?: string;
        readonly excluded_inputs: readonly InFlightExcluded[];
    };

export type InFlightNotComputedReason = "guard_failure" | "null_graph" | "planner_refusal" | "parse_failure" | "internal_error";

export type InFlightInventoryBoundPreflight =
    | { readonly status: "computed"; readonly machines: readonly InFlightMachineRow[] }
    | { readonly status: "not_computed"; readonly reason: InFlightNotComputedReason };

/** A hand of an incoming arm: one item at the recipe's quality, a positive count within the arm's capacity */
export interface InFlightHand {
    readonly item: ItemRef;
    readonly count: ExactInt;
}

/** A complete snapshot of a machine: every solid ingredient's stock by name, every incoming arm's hand by its id */
export interface InFlightSnapshot {
    readonly stocks: Readonly<Record<string, ExactInt>>;
    readonly hands: Readonly<Record<string, InFlightHand | null>>;
}

/** The premises a caller confirms; anything but `true` leaves the check unknown */
export interface InFlightConfirmations {
    readonly unchanged_setup?: boolean;
    readonly research_as_derived?: boolean;
    readonly complete_feeder_coverage?: boolean;
    readonly audited_pickup_gate?: boolean;
    readonly closed_history?: boolean;
}

export interface InFlightProposal {
    /** The machine to test, where a whole preflight is given; ignored with a single row */
    readonly machine_id?: number;
    readonly initial: { readonly kind: "empty" } | { readonly kind: "known"; readonly snapshot: InFlightSnapshot } | { readonly kind: "unknown" };
    readonly proposed: InFlightSnapshot;
    readonly confirmations: InFlightConfirmations;
    /** The separate proof of the even refinement: every completed delivery throughout was even */
    readonly even_proof?: { readonly exclusively_even_deliveries: boolean };
}

export type InFlightCheckUnknownReason = InFlightExclusionReason | InFlightNotComputedReason
    | "invalid_proposal_value" | "unknown_initial_state" | "premise_not_confirmed" | "machine_not_found";

/** One input's figures in a check: every count and bound exact, base 10 */
export interface InFlightCheckedInput {
    readonly item: string;
    readonly stock: string;
    readonly held: string;
    /** `T0`: the initial stock and the initial hands holding this item */
    readonly initial_total: string;
    /** `T`: the proposed stock and the proposed hands holding this item */
    readonly total: string;
    readonly limit: number;
    readonly capacities: readonly { readonly inserter_id: number; readonly capacity: number }[];
    readonly raw_ceiling: string;
    readonly even_ceiling: string | null;
    readonly proof: "general" | "even_stock";
    /** `C`, the ceiling the proof gives */
    readonly ceiling: string;
    /** `U = max(T0, C)` */
    readonly bound: string;
    /** `T − U` where it is positive */
    readonly excess: string | null;
}

export type InFlightCheck =
    | { readonly status: "unknown"; readonly reasons: readonly InFlightCheckUnknownReason[]; readonly error?: string }
    | {
        readonly status: "ruled_out" | "not_ruled_out";
        readonly machine_id: number;
        readonly inputs: readonly InFlightCheckedInput[];
        readonly premises: InFlightPremises;
    };

/** One explicit pickup visit: the item the arm chooses or holds, the destination's stock of it and its main output */
export interface PickupVisit {
    readonly item: ItemRef;
    readonly stock: ExactInt;
    readonly output: ExactInt;
}

export type PickupGateFailure = "stock_at_limit" | "output_at_threshold";
export type PickupVisitUnknownReason = InFlightExclusionReason | "input_not_found" | "wrong_item" | "invalid_visit_value";

export type PickupAdmission =
    | { readonly status: "admitted" | "blocked"; readonly item: string; readonly stock: string; readonly output: string; readonly limit: number;
        readonly output_threshold: number; readonly failing: readonly PickupGateFailure[] }
    | { readonly status: "unknown"; readonly reasons: readonly PickupVisitUnknownReason[]; readonly error?: string };

/** Test seams: an injected failure at a machine's derivation or at a step of the check */
export interface InFlightInventoryBoundSeams {
    /** Before any row is made */
    readonly rows?: () => void;
    readonly machine?: (machine_id: number) => void;
    readonly check?: (step: "validate" | "bound") => void;
}

export interface InFlightInventoryBoundOptions {
    /** CEB-3's rows of the same config, where the caller has them: their verified feeders are checked against these */
    readonly conservation?: SolidInputConservationPreflight;
    readonly seams?: InFlightInventoryBoundSeams;
}

export function inFlightInventoryBoundOf(_config: Config, _options: InFlightInventoryBoundOptions = {}): InFlightInventoryBoundPreflight {
    return { status: "computed", machines: [] };
}

export function checkInFlightInventoryBound(_rule: InFlightInventoryBoundPreflight | InFlightMachineRow, _proposal: InFlightProposal,
    _seams: InFlightInventoryBoundSeams = {}): InFlightCheck {
    return { status: "unknown", reasons: ["internal_error"], error: "stub" };
}

export function pickupAdmittedAtVisit(_row: InFlightMachineRow, _input: ItemRef, _visit: PickupVisit): PickupAdmission {
    return { status: "unknown", reasons: ["internal_error"], error: "stub" };
}
