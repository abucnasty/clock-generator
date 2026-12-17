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
import type { Config, MachineConfiguration } from "../../config/schema";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { machineFuelOf } from "../../config/supplied-fuel";
import { FactorioDataService } from "../../data";
import { itemRef, sameItem, type ItemRef, type ItemSet, type RecipeRef } from "../../data/item-ref";
import { fullResearchHandSize } from "../../entities/inserter/metadata/inserter-spec";
import { machineCraftingRate, machineInputOf } from "../../entities/machine/machine";
import { RecipeMetadata, recipeWithItemQuality } from "../../entities/machine/recipe";
import { OverloadMultiplier } from "../../entities/machine/traits/overload-multiplier";
import { carriedItemsOf } from "../../entities/traits/build-traits";
import { machineLoop } from "../../entities/traits/loop";
import { machineYield } from "../../entities/traits/yield";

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

/**
 * The most steps the walk of what an item spoils into takes. The longest chain of the bundled data is 2 (nutrients →
 * spoilage); a chain cut at the bound counts as reaching the ingredient, so a cut never proves a full hand.
 */
const SPOIL_WALK_LIMIT = 64;

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const byOrder = <T extends string>(order: readonly T[]) => (a: T, b: T): number => order.indexOf(a) - order.indexOf(b);
const byName = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/**
 * Whether an item a feeder holds can spoil, in one step or more, into the ingredient: the walk follows each item's
 * `spoil_result` with the held item's quality (spoilage.ts follows one step), stops on an item it has seen (a cycle), and
 * counts a walk cut at the bound, or an item the data does not have, as reaching it.
 */
export function spoilsInto(held: ItemRef, ingredient: ItemRef): boolean {
    const seen = new Set<string>([held.name]);
    let current = held;
    for (let step = 0; step < SPOIL_WALK_LIMIT; step++) {
        let next: string | undefined;
        try {
            next = FactorioDataService.itemPrototypeFields(current).spoil_result;
        } catch {
            return true;
        }
        if (next === undefined) return false;
        const result = itemRef(next, held.quality);
        if (sameItem(result, ingredient)) return true;
        if (seen.has(next)) return false;
        seen.add(next);
        current = result;
    }
    return true;
}

const gcd = (a: bigint, b: bigint): bigint => b === 0n ? a : gcd(b, a % b);

/** What the derivation of a config reads once: the build without its outside supply, and what each inserter carries */
interface Reading {
    readonly config: Config;
    readonly carried: ((index: number) => ItemSet) | { readonly error: string };
}

/** A feeder of the machine: its config entry, id, and the items it carries */
interface MachineFeeder {
    readonly id: number;
    readonly prototype: string;
    readonly stack_size: number | undefined;
    readonly items: readonly ItemRef[];
}

/** The inserter facts a hand reads: null where the prototype is unknown or a burner (its hand is not vouched for) */
export function inserterFactsOf(prototype: string) {
    try {
        const data = FactorioDataService.findInserterOrThrow(prototype);
        if (data.energy_source.type === "burner") return null;
        return {
            full: fullResearchHandSize(prototype), bulk: data.bulk === true, bonus: data.stack_size_bonus ?? 0,
            waits: data.wait_for_full_hand === true, drops_spoiled: data.enter_drop_mode_if_held_stack_spoiled === true,
        };
    } catch {
        return null;
    }
}

function machineRowOf(machine: MachineConfiguration, reading: Reading): SolidInputConservationMachineRow {
    const { config } = reading;
    const reasons = new Set<SolidInputExclusionReason>();
    const excluded: SolidInputExcluded[] = [];
    let error: string | undefined;
    const fail = (thrown: unknown) => {
        reasons.add("internal_error");
        error ??= messageOf(thrown);
    };
    const recipe: RecipeRef = { name: machine.recipe.name, quality: machine.recipe.quality };

    // the prototype: an assembling machine is set to one recipe; a furnace picks its recipe from what it is given
    const prototype = machine.prototype === undefined ? null : FactorioDataService.findCraftingMachine(machine.prototype);
    if (prototype === null) reasons.add("missing_or_unknown_prototype");
    else if (prototype.type !== "assembling-machine") reasons.add("not_fixed_recipe");

    // the recipe's solid ingredients, qualified with the machine's quality; its fluids never enter an equation
    let solids: { item: ItemRef; amount: number }[] | null = null;
    if (FactorioDataService.findRecipe(machine.recipe) === null) {
        reasons.add("unknown_recipe");
    } else {
        try {
            const enriched = recipeWithItemQuality(FactorioDataService.findRecipeOrThrow(machine.recipe), machine.recipe.quality);
            for (const fluid of enriched.fluid_ingredients) excluded.push({ item: { name: fluid.name.name, quality: fluid.name.quality }, kind: "fluid", reason: "fluid_excluded" });
            solids = enriched.ingredients.filter(it => it.type === "item").map(it => ({ item: { name: it.name.name, quality: it.name.quality }, amount: it.amount }));
            const names = new Set(solids.map(it => it.item.name));
            if (names.size !== solids.length || solids.some(it => !Number.isSafeInteger(it.amount) || it.amount <= 0)) reasons.add("non_integer_ingredient_amount");
            if (solids.length === 0) reasons.add("no_solid_inputs");
        } catch (thrown) {
            fail(thrown);
            solids = null;
        }
    }

    // a burner's fuel: excluded where no solid ingredient burns in its categories, else the fuel may be an ingredient
    if (prototype !== null && prototype.energy_source.type === "burner" && solids !== null) {
        try {
            const categories: readonly string[] = prototype.energy_source.fuel_categories ?? ["chemical"];
            const overlaps = solids.some(({ item }) => {
                const fields = FactorioDataService.itemPrototypeFields(item);
                return fields.fuel_value !== undefined && (fields.fuel_categories ?? []).some(category => categories.includes(category));
            });
            if (overlaps) {
                reasons.add("fuel_overlaps_ingredient");
            } else {
                const fuel = machineFuelOf(machine, config);
                if (fuel !== undefined) excluded.push({ item: { name: fuel.name, quality: fuel.quality }, kind: "fuel", reason: "fuel_excluded" });
            }
        } catch (thrown) {
            fail(thrown);
        }
    }

    // sources the equation does not count
    if ((config.drills?.configs ?? []).some(drill => drill.target.type === "machine" && drill.target.id === machine.id)) reasons.add("unaccounted_drill_source");
    if (config.machines.some(other => other.result_target?.type === "machine" && other.result_target.id === machine.id)) reasons.add("unaccounted_direct_placement");

    if (solids !== null && solids.some(({ item }) => FactorioDataService.itemSpoilTicks(item) !== null)) reasons.add("spoiling_ingredient");

    // a recipe that makes its own ingredient, read as the machine's traits read it (build-traits.ts machineTraitsOf)
    if (solids !== null) {
        try {
            const target = config.setpoint.counts === "destroyed" ? undefined : config.setpoint.item;
            const metadata = RecipeMetadata.fromConfig(machine, target);
            const overload_multiplier = OverloadMultiplier.fromCraftingSpeed(machine.crafting_speed, metadata.energy_required);
            const inputs = metadata.raw.ingredients.map(ingredient => machineInputOf(ingredient, machine.crafting_speed, metadata.energy_required, overload_multiplier));
            const crafting_rate = machineCraftingRate(metadata, machine.crafting_speed);
            const yield_trait = machineYield(metadata, crafting_rate, machine.productivity);
            if (machineLoop(yield_trait.results, inputs).self_ingredients.length > 0) reasons.add("self_ingredient");
        } catch (thrown) {
            fail(thrown);
        }
    }

    // the feeders and the hand each puts in
    const ingredients: SolidInputIngredient[] = [];
    if (solids !== null && solids.length > 0 && !reasons.has("non_integer_ingredient_amount")) {
        if ("error" in reading.carried) {
            fail(reading.carried.error);
        } else {
            const carried = reading.carried;
            const feeders: MachineFeeder[] = config.inserters.flatMap((arm, index) => arm.sink.type === "machine" && arm.sink.id === machine.id
                ? [{ id: arm.id ?? index + 1, prototype: arm.prototype ?? "stack-inserter", stack_size: arm.stack_size, items: [...carried(index).values()] }] : []);
            const research = config.research?.bonuses;
            const data_research = FactorioDataService.inserterResearch();
            for (const { item, amount } of solids) {
                const carriers = feeders.filter(feeder => feeder.items.some(held => sameItem(held, item)));
                if (carriers.length === 0) {
                    reasons.add("missing_feeder");
                    continue;
                }
                let proven = true;
                const rows: SolidInputFeeder[] = [];
                const relax = new Set<SolidInputRelaxReason>();
                const stack = FactorioDataService.findItemOrThrow(item).stack_size;
                for (const feeder of carriers) {
                    const facts = inserterFactsOf(feeder.prototype);
                    if (facts === null) {
                        reasons.add("unverified_feeder_hand");
                        proven = false;
                        continue;
                    }
                    const explicit = feeder.stack_size !== undefined;
                    const nominal = feeder.stack_size ?? facts.full;
                    if (research !== undefined) {
                        const stated = facts.bulk ? research.bulk_inserter_capacity_bonus : research.inserter_stack_size_bonus;
                        const data = facts.bulk ? data_research.bulk_inserter_capacity_bonus : data_research.inserter_stack_size_bonus;
                        if (!explicit && stated !== data) reasons.add("conflicting_research_hand_size");
                        if (explicit && Math.min(255, 1 + facts.bonus + stated) < nominal) reasons.add("conflicting_research_hand_size");
                    }
                    // the game puts in min(override, capacity): an override above the full research hand never sets d
                    if (explicit && nominal > facts.full) {
                        reasons.add("explicit_hand_above_capacity");
                        proven = false;
                        continue;
                    }
                    if (!facts.waits) relax.add("non_full_hand_feeder");
                    rows.push({ inserter_id: feeder.id, prototype: feeder.prototype, hand: Math.min(nominal, facts.full, stack),
                        hand_source: explicit ? "explicit" : "full_research_default", wait_for_full_hand: facts.waits });
                }
                // any feeder of the machine, of this ingredient or another, fuel too, whose held item can spoil into it
                // and that can drop a part hand of it (api-016-033)
                for (const feeder of feeders) {
                    const facts = inserterFactsOf(feeder.prototype);
                    const drops_part = facts === null || facts.drops_spoiled || !facts.waits;
                    if (drops_part && feeder.items.some(held => spoilsInto(held, item))) relax.add("spoiled_hand_feeder");
                }
                if (!proven) continue;
                const relax_reasons = [...relax].sort(byOrder<SolidInputRelaxReason>(["non_full_hand_feeder", "spoiled_hand_feeder"]));
                const modulus = relax_reasons.length > 0 ? 1 : Number(rows.map(row => BigInt(row.hand)).reduce(gcd));
                ingredients.push({
                    item, per_craft: amount, delivery_modulus: modulus,
                    delivery_mode: relax_reasons.length > 0 ? "relaxed_variable_delivery" : "proven_gcd", feeders: rows, relax_reasons,
                });
            }
        }
    }
    // a modular test with every modulus 1 is vacuous; a recipe with no solid input has `no_solid_inputs` instead
    if (ingredients.length > 0 && ingredients.every(it => it.delivery_modulus === 1)) reasons.add("variable_deliveries_unconstrained");

    if (reasons.size > 0) {
        return {
            status: "unknown", machine_id: machine.id, recipe, ...(machine.prototype !== undefined && { prototype: machine.prototype }),
            reasons: [...reasons].sort(byOrder(SOLID_INPUT_EXCLUSION_REASONS)), ...(error !== undefined && { error }), excluded_inputs: excluded,
        };
    }
    const period = ingredients.reduce((lcm, it) => {
        const d = BigInt(it.delivery_modulus);
        const m = d / gcd(d, BigInt(it.per_craft));
        return lcm / gcd(lcm, m) * m;
    }, 1n);
    return {
        status: "awaiting_state", machine_id: machine.id, recipe, prototype: machine.prototype!, ingredients, excluded_inputs: excluded,
        lcm_period: period.toString(),
        premises: {
            fixed_recipe_no_circuit_change: true, no_circuit_stack_size_or_filter_override: true, assumes_full_inserter_research: true,
            requires_known_initial_stock_and_extra_flows: true, independent_start_count_per_copy: config.setpoint.copies > 1,
        },
    };
}

/**
 * The rule of each machine of a normalized config, one row a machine in the order of `machinesInOrder` (a machine id named
 * twice once, at its first place with its last entry). The outside supply is left out here (`withoutOutsideSupply`), as the
 * planner sees the build. Total: an error of a machine is its `internal_error` row, an error before the rows `not_computed`.
 */
export function solidInputConservationOf(config: Config, seams: SolidInputConservationSeams = {}): SolidInputConservationPreflight {
    try {
        const stripped = withoutOutsideSupply(config);
        let carried: Reading["carried"];
        try {
            carried = carriedItemsOf(stripped);
        } catch (thrown) {
            carried = { error: messageOf(thrown) };
        }
        const reading: Reading = { config: stripped, carried };
        const last = new Map(stripped.machines.map(machine => [machine.id, machine]));
        const machines = [...new Set(stripped.machines.map(machine => machine.id))].map(id => {
            const machine = last.get(id)!;
            try {
                seams.machine?.(id);
                return machineRowOf(machine, reading);
            } catch (thrown) {
                return {
                    status: "unknown", machine_id: id, recipe: { name: machine.recipe.name, quality: machine.recipe.quality },
                    ...(machine.prototype !== undefined && { prototype: machine.prototype }),
                    reasons: ["internal_error"], error: messageOf(thrown), excluded_inputs: [],
                } satisfies SolidInputConservationMachineRow;
            }
        });
        return { status: "computed", machines };
    } catch {
        return { status: "not_computed", reason: "internal_error" };
    }
}

/** The Euclidean remainder: in [0, m) for m > 0 */
const mod = (x: bigint, m: bigint): bigint => ((x % m) + m) % m;

/** `[g, x, y]` with `a·x + b·y = g = gcd(a, b)`, for a, b > 0 */
function extGcd(a: bigint, b: bigint): [bigint, bigint, bigint] {
    let [old_r, r] = [a, b];
    let [old_s, s] = [1n, 0n];
    let [old_t, t] = [0n, 1n];
    while (r !== 0n) {
        const q = old_r / r;
        [old_r, r] = [r, old_r - q * r];
        [old_s, s] = [s, old_s - q * s];
        [old_t, t] = [t, old_t - q * t];
    }
    return [old_r, old_s, old_t];
}

/** A checked integer: a bigint, or a number that is a safe integer; null for anything else */
function exactOf(value: unknown): bigint | null {
    if (typeof value === "bigint") return value;
    if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
    return null;
}

/** The values of a map keyed by item name, for exactly these names; null where one is missing, extra, invalid or below `min` */
function valuesOf(map: unknown, names: readonly string[], min: bigint | null): Map<string, bigint> | null {
    if (map === null || typeof map !== "object" || Array.isArray(map)) return null;
    const keys = Object.keys(map);
    if (keys.length !== names.length || !keys.every(key => names.includes(key))) return null;
    const values = new Map<string, bigint>();
    for (const name of names) {
        const value = exactOf((map as Record<string, unknown>)[name]);
        if (value === null || (min !== null && value < min)) return null;
        values.set(name, value);
    }
    return values;
}

function checkRow(row: Extract<SolidInputConservationMachineRow, { status: "awaiting_state" }>, proposal: SolidInputProposal, seams: SolidInputConservationSeams): SolidInputCheck {
    seams.check?.("validate");
    const ingredients = [...row.ingredients].sort((a, b) => byName(a.item.name, b.item.name));
    const names = ingredients.map(it => it.item.name);
    const reasons: SolidInputCheckUnknownReason[] = [];
    const q = valuesOf(proposal.proposed_stocks, names, 0n);
    const initial = proposal.initial_stock?.kind === "empty" ? new Map(names.map(name => [name, 0n]))
        : proposal.initial_stock?.kind === "known" ? valuesOf(proposal.initial_stock.stocks, names, 0n) : undefined;
    const flows = proposal.extra_flows?.kind === "none" ? new Map(names.map(name => [name, 0n]))
        : proposal.extra_flows?.kind === "accounted" ? valuesOf(proposal.extra_flows.net, names, null) : undefined;
    if (q === null || initial === null || flows === null) reasons.push("invalid_proposal_value");
    if (initial === undefined) reasons.push(proposal.initial_stock?.kind === "unknown" ? "unknown_initial_stock" : "invalid_proposal_value");
    if (flows === undefined) reasons.push(proposal.extra_flows?.kind === "unaccounted" ? "unaccounted_extra_flow" : "invalid_proposal_value");
    const premises = proposal.premises_check;
    if (premises !== undefined && (premises.circuit_set_recipe === true || premises.circuit_set_stack_size === true || premises.circuit_set_filters === true
        || premises.partial_delivery_possible === true || premises.full_inserter_research === false)) reasons.push("premise_not_met");
    if (reasons.length > 0 || q === null || initial == null || flows == null) return { status: "unknown", reasons: [...new Set(reasons)] };

    seams.check?.("solve");
    const terms = ingredients.map(it => {
        const name = it.item.name;
        return { name, a: BigInt(it.per_craft), d: BigInt(it.delivery_modulus), q: q.get(name)!, b: initial.get(name)!, e: flows.get(name)!, delta: q.get(name)! - initial.get(name)! - flows.get(name)! };
    });
    // 1. each ingredient alone: a·N ≡ −Δ (mod d) has a solution only where gcd(a, d) divides Δ; it is N ≡ r (mod d / g)
    const congruences: { name: string; r: bigint; m: bigint }[] = [];
    for (const { name, a, d, delta } of terms) {
        const [g, u] = extGcd(a, d);
        if (mod(-delta, g) !== 0n) {
            return { status: "ruled_out", reason: "single_ingredient_indivisible",
                witness: { item: name, delta: delta.toString(), gcd: g.toString(), remainder: mod(delta, g).toString() }, premises: row.premises };
        }
        const m = d / g;
        const r = mod(u * (-delta / g), m);
        if (mod(a * r + delta, d) !== 0n) throw new Error(`the congruence of ${name} does not hold`);
        congruences.push({ name, r, m });
    }
    // 2. one common N: the congruences folded in item-name order (general CRT)
    let [R, M] = [0n, 1n];
    for (const { name, r, m } of congruences) {
        const [g, s] = extGcd(M, m);
        if (mod(r - R, g) !== 0n) {
            return { status: "ruled_out", reason: "no_common_craft_count",
                witness: { accumulated: { residue: R.toString(), modulus: M.toString() }, conflicting_item: name,
                    item_congruence: { residue: r.toString(), modulus: m.toString() }, gcd: g.toString() }, premises: row.premises };
        }
        const next = M / g * m;
        const k = mod((r - R) / g * s, m / g);
        R = mod(R + M * k, next);
        M = next;
    }
    // 3. the fewest starts N* ≥ 0 that keeps every delivered amount Δ + a·N* at least 0
    const n_min = terms.reduce((most, { a, delta }) => {
        const need = delta >= 0n ? 0n : (-delta + a - 1n) / a;
        return need > most ? need : most;
    }, 0n);
    const n = n_min + mod(R - n_min, M);
    const rows = terms.map(term => {
        const delivered = term.delta + term.a * n;
        return { ...term, delivered, quanta: delivered / term.d };
    });
    // 4. the witness checked in exact integers before it is returned
    seams.check?.("self_check");
    if (n < 0n || !rows.every(it => it.delivered >= 0n && it.delivered % it.d === 0n && it.b + it.e + it.d * it.quanta - it.a * n === it.q)) {
        return { status: "unknown", reasons: ["internal_error"], error: "the witness does not hold" };
    }
    return {
        status: "not_ruled_out", min_starts: n.toString(), period: M.toString(),
        ingredients: rows.map(it => ({ item: it.name, delta: it.delta.toString(), delivered_items: it.delivered.toString(),
            delivery_modulus: it.d.toString(), delivery_quanta: it.quanta.toString() })),
        premises: row.premises,
    };
}

/**
 * The check of a proposed stock against a machine's rule, or against the row of `proposal.machine_id` in a whole
 * preflight: ruled out under the row's premises, not ruled out with the fewest starts that give it, or unknown. All its
 * arithmetic is exact (bigint). Total: an error is an `internal_error`, never a throw.
 */
export function checkSolidInputConservation(rule: SolidInputConservationPreflight | SolidInputConservationMachineRow, proposal: SolidInputProposal,
    seams: SolidInputConservationSeams = {}): SolidInputCheck {
    try {
        if (rule.status === "not_computed") return { status: "unknown", reasons: [rule.reason] };
        let row: SolidInputConservationMachineRow | undefined;
        if (rule.status === "computed") {
            row = proposal.machine_id === undefined ? undefined : rule.machines.find(it => it.machine_id === proposal.machine_id);
            if (row === undefined) return { status: "unknown", reasons: ["machine_not_found"] };
        } else {
            row = rule;
        }
        if (row.status === "unknown") return { status: "unknown", reasons: [...row.reasons], ...(row.error !== undefined && { error: row.error }) };
        return checkRow(row, proposal, seams);
    } catch (thrown) {
        return { status: "unknown", reasons: ["internal_error"], error: messageOf(thrown) };
    }
}
