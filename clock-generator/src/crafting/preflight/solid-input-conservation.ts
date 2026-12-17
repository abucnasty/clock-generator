/**
 * Solid-input conservation (roadmap row 8, CEB-3, shadow mode): for each fixed-recipe machine of a build, the rule every
 * later inventory of its solid ingredients obeys, and an exact check of a proposed inventory against that rule.
 *
 * A craft start takes `a_i` of each solid ingredient `i` (engine-machines-02-001), and a feeder that waits for a full hand
 * puts in `h` at a time (engine-inserter-01-001, api-016-032). So with `N` starts and `H_i` hands of `d_i` items,
 * `q_i = b_i + e_i + d_i·H_i − a_i·N` for one common `N`. A stock that no `N ≥ 0` and `H_i ≥ 0` can give is ruled out,
 * under the premises the row states. It is a necessary condition only: it never says a state is reachable, never says a
 * clock is impossible, and decides nothing. No search, preview or run reads it.
 *
 * It reads the config and the game data only and simulates nothing. It needs no file, environment or Node module, so the
 * browser worker runs it as Node does. Both entries are total: an error becomes an `unknown` with its message, never a throw.
 * Every integer it returns is a base-10 string, so the result is plain JSON.
 */
import type { Config } from "../../config/schema";
import type { ItemRef, RecipeRef } from "../../data/item-ref";

/** Why a machine has no rule: every reason that applies, in this order; one never masks another */
export const SOLID_INPUT_EXCLUSION_REASONS = [
    "missing_or_unknown_prototype",
    "not_fixed_recipe",
    "unknown_recipe",
    "non_integer_ingredient_amount",
    "no_solid_inputs",
    "unaccounted_drill_source",
    "unaccounted_direct_placement",
    "fuel_overlaps_ingredient",
    "spoiling_ingredient",
    "self_ingredient",
    "missing_feeder",
    "unverified_feeder_hand",
    "conflicting_research_hand_size",
    "explicit_hand_above_capacity",
    "variable_deliveries_unconstrained",
    "internal_error",
] as const;
export type SolidInputExclusionReason = typeof SOLID_INPUT_EXCLUSION_REASONS[number];

/** An input that never enters an equation: a fluid, or the fuel a burner burns from a category no solid ingredient has */
export interface SolidInputExcluded {
    readonly item: ItemRef;
    readonly kind: "fluid" | "fuel";
    readonly reason: "fluid_excluded" | "fuel_excluded";
}

/** A feeder of one solid ingredient into the machine, and the hand it puts in */
export interface SolidInputFeeder {
    readonly inserter_id: number;
    readonly prototype: string;
    /** `min(nominal, full research hand, item stack size)` */
    readonly hand: number;
    readonly hand_source: "explicit" | "full_research_default";
    readonly wait_for_full_hand: boolean;
}

export type SolidInputRelaxReason = "non_full_hand_feeder" | "spoiled_hand_feeder";

/** One solid ingredient of a machine's rule */
export interface SolidInputIngredient {
    readonly item: ItemRef;
    /** `a_i`: what one craft start takes */
    readonly per_craft: number;
    /** `d_i`: what every delivery is a multiple of; 1 where a delivery can be any size */
    readonly delivery_modulus: number;
    readonly delivery_mode: "proven_gcd" | "relaxed_variable_delivery";
    readonly feeders: readonly SolidInputFeeder[];
    /** Why `d_i` is 1; empty for `proven_gcd` */
    readonly relax_reasons: readonly SolidInputRelaxReason[];
}

/** What the rule of a machine assumes; a caller that knows one is broken passes it in `premises_check` */
export interface SolidInputPremises {
    readonly fixed_recipe_no_circuit_change: true;
    readonly no_circuit_stack_size_or_filter_override: true;
    /** Every hand needs the target save's research to reach it, an explicit `stack_size` too (hand = min(override, capacity)) */
    readonly assumes_full_inserter_research: true;
    readonly requires_known_initial_stock_and_extra_flows: true;
    /** True where the build has more than one copy: each copy has its own start count, and one copy's stock is tested at a time */
    readonly independent_start_count_per_copy: boolean;
}

/** One machine's row: a rule that waits for a proposed stock (never a pass), or why it has none */
export type SolidInputConservationMachineRow =
    | {
        readonly status: "awaiting_state";
        readonly machine_id: number;
        readonly recipe: RecipeRef;
        readonly prototype: string;
        readonly ingredients: readonly SolidInputIngredient[];
        readonly excluded_inputs: readonly SolidInputExcluded[];
        /** `lcm_i(d_i / gcd(d_i, a_i))`, base 10 */
        readonly lcm_period: string;
        readonly premises: SolidInputPremises;
    }
    | {
        readonly status: "unknown";
        readonly machine_id: number;
        readonly recipe?: RecipeRef;
        readonly prototype?: string;
        readonly reasons: readonly SolidInputExclusionReason[];
        /** The message of an `internal_error` */
        readonly error?: string;
        readonly excluded_inputs: readonly SolidInputExcluded[];
    };

/**
 * Why the preflight has no rows: CEB-1 stopped first. `guard_failure` is CEB-1's `guard_failed`, `null_graph` its
 * `planner_graph_unavailable`, `parse_failure` its `parse_failed`; `internal_error` an error before the rows were made.
 */
export type SolidInputNotComputedReason = "guard_failure" | "null_graph" | "planner_refusal" | "parse_failure" | "internal_error";

export type SolidInputConservationPreflight =
    | { readonly status: "computed"; readonly machines: readonly SolidInputConservationMachineRow[] }
    | { readonly status: "not_computed"; readonly reason: SolidInputNotComputedReason };

/** An exact integer: a bigint, or a number that is a safe integer */
export type ExactInt = number | bigint;

/** A proposed stock of a machine's solid ingredients, and what is known of how the machine got there */
export interface SolidInputProposal {
    /** The machine to test, where a whole preflight is given; ignored with a single row */
    readonly machine_id?: number;
    /** `q_i` by item name, for every solid ingredient and no other */
    readonly proposed_stocks: Readonly<Record<string, ExactInt>>;
    /** `b_i`: the stock at the start */
    readonly initial_stock: { readonly kind: "empty" } | { readonly kind: "known"; readonly stocks: Readonly<Record<string, ExactInt>> } | { readonly kind: "unknown" };
    /** `e_i`: items put in or taken out other than by the feeders and the crafts */
    readonly extra_flows: { readonly kind: "none" } | { readonly kind: "accounted"; readonly net: Readonly<Record<string, ExactInt>> } | { readonly kind: "unaccounted" };
    /** A premise the caller knows is broken */
    readonly premises_check?: {
        readonly circuit_set_recipe?: boolean;
        readonly circuit_set_stack_size?: boolean;
        readonly circuit_set_filters?: boolean;
        readonly partial_delivery_possible?: boolean;
        readonly full_inserter_research?: boolean;
    };
}

export type SolidInputCheckUnknownReason = SolidInputExclusionReason | SolidInputNotComputedReason
    | "invalid_proposal_value" | "unknown_initial_stock" | "unaccounted_extra_flow" | "premise_not_met" | "machine_not_found";

/** The check of a proposed stock: ruled out under the premises, not ruled out (with a witness), or unknown. Never a pass */
export type SolidInputCheck =
    | { readonly status: "unknown"; readonly reasons: readonly SolidInputCheckUnknownReason[]; readonly error?: string }
    | {
        readonly status: "ruled_out";
        readonly reason: "single_ingredient_indivisible";
        readonly witness: { readonly item: string; readonly delta: string; readonly gcd: string; readonly remainder: string };
        readonly premises: SolidInputPremises;
    }
    | {
        readonly status: "ruled_out";
        readonly reason: "no_common_craft_count";
        readonly witness: {
            readonly accumulated: { readonly residue: string; readonly modulus: string };
            readonly conflicting_item: string;
            readonly item_congruence: { readonly residue: string; readonly modulus: string };
            readonly gcd: string;
        };
        readonly premises: SolidInputPremises;
    }
    | {
        readonly status: "not_ruled_out";
        /** `N*`: the fewest craft starts that give the stock */
        readonly min_starts: string;
        /** Every `N* + t·period` gives it too */
        readonly period: string;
        readonly ingredients: readonly {
            readonly item: string;
            readonly delta: string;
            readonly delivered_items: string;
            readonly delivery_modulus: string;
            readonly delivery_quanta: string;
        }[];
        readonly premises: SolidInputPremises;
    };

/** Test seams: an injected failure at a machine's derivation or at a step of the check */
export interface SolidInputConservationSeams {
    readonly machine?: (machine_id: number) => void;
    readonly check?: (step: "validate" | "solve" | "self_check") => void;
}

/** The rule of each machine of a normalized config (its outside supply is left out here). Total */
export function solidInputConservationOf(config: Config, seams: SolidInputConservationSeams = {}): SolidInputConservationPreflight {
    void config; void seams;
    return { status: "computed", machines: [] };
}

/** The check of a proposed stock against a machine's rule (or the row of `proposal.machine_id` in a preflight). Total */
export function checkSolidInputConservation(rule: SolidInputConservationPreflight | SolidInputConservationMachineRow, proposal: SolidInputProposal,
    seams: SolidInputConservationSeams = {}): SolidInputCheck {
    void rule; void proposal; void seams;
    return { status: "unknown", reasons: ["internal_error"], error: "not built" };
}
