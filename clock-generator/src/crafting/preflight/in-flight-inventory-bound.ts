/**
 * The in-flight inventory bound (roadmap row 8, CEB-5, shadow mode): for each fixed-recipe machine of a build, an upper
 * bound on each solid ingredient's stock plus the items its incoming hands hold, and an exact check of a proposed snapshot
 * against it.
 *
 * Under the audited admission path (2026-12-insertion-admission-001 and -004), an arm picks an item up only where the
 * machine's stock of it is below `L = ceil(use × m)` and its main output below `B = amount × m`, read at that arm's visit;
 * the machine takes the held amount at the drop without a second gate. So at a pickup the stock is at most `L − 1`, after
 * it each hand holds at most its capacity `H_i`, a drop keeps `stock + held` and a craft start lowers it: by induction from
 * the origin's total `T0`, every later `T ≤ max(T0, L − 1 + sum H_i)`. With a separate proof that every visit sees an even
 * stock, `L − 1` becomes the largest even integer below L. A total above the bound is ruled out under the premises the
 * row states. It is a necessary condition only: it never says a state is reachable, never says a clock is impossible, and
 * decides nothing. No search, preview or run reads it.
 *
 * It reads the config and the game data only and simulates nothing. It needs no file, environment or Node module, so the
 * browser worker runs it as Node does. Every entry is total: an error becomes an `unknown` with its message, never a throw.
 * Every count it returns from a proposal is a base-10 string, so the result is plain JSON.
 */
import type { Config, MachineConfiguration } from "../../config/schema";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { FactorioDataService } from "../../data";
import { itemRefOf, sameItem, type ItemRef, type ItemSet, type RecipeRef } from "../../data/item-ref";
import { AutomatedInsertionLimit } from "../../entities/machine/input/automated-insertion-limit";
import { OutputBlock } from "../../entities/machine/output/output-block";
import { RecipeMetadata, recipeWithItemQuality } from "../../entities/machine/recipe";
import { OverloadMultiplier } from "../../entities/machine/traits/overload-multiplier";
import { carriedItemsOf } from "../../entities/traits/build-traits";
import { inserterFactsOf, solidInputConservationOf, spoilsInto, type ExactInt, type SolidInputConservationPreflight } from "./solid-input-conservation";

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

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const byOrder = <T extends string>(order: readonly T[]) => (a: T, b: T): number => order.indexOf(a) - order.indexOf(b);
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
/** The result fields a deterministic item product may carry; anything else (a chance, an extra fraction, a temperature) is refused */
const DETERMINISTIC_RESULT_FIELDS = new Set(["type", "name", "amount", "item", "ignored_by_stats", "ignored_by_productivity", "show_details_in_recipe_tooltip",
    "reset_freshness_on_craft", "percent_spoiled"]);

/** What the derivation of a config reads once: the build without its outside supply, what each inserter carries, CEB-3's rows */
interface Reading {
    readonly config: Config;
    readonly carried: ((index: number) => ItemSet) | { readonly error: string };
    readonly conservation: SolidInputConservationPreflight;
}

/** The one deterministic positive integer item product of a recipe, or null */
function mainOutputOf(results: readonly Record<string, unknown>[], fluid_results: readonly unknown[]): { item: ItemRef; amount: number } | null {
    if (results.length !== 1 || fluid_results.length !== 0) return null;
    const result = results[0];
    if (result.type !== "item" || !Number.isSafeInteger(result.amount) || (result.amount as number) <= 0) return null;
    if (Object.keys(result).some(key => !DETERMINISTIC_RESULT_FIELDS.has(key))) return null;
    const name = itemRefOf(result.name, "the recipe's main product");
    return { item: { name: name.name, quality: name.quality }, amount: result.amount as number };
}

/** The largest even integer below `limit` */
const evenBelow = (limit: number): number => limit % 2 === 0 ? limit - 2 : limit - 1;

function machineRowOf(machine: MachineConfiguration, reading: Reading): InFlightMachineRow {
    const { config } = reading;
    const reasons = new Set<InFlightExclusionReason>();
    const excluded: InFlightExcluded[] = [];
    let error: string | undefined;
    const fail = (thrown: unknown) => {
        reasons.add("internal_error");
        error ??= messageOf(thrown);
    };
    const recipe: RecipeRef = { name: machine.recipe.name, quality: machine.recipe.quality };

    // 1. a known electric machine set to one recipe; a furnace or a recycler picks its recipe from what it is given
    const prototype = machine.prototype === undefined ? null : FactorioDataService.findCraftingMachine(machine.prototype);
    if (prototype === null) {
        reasons.add("missing_or_unknown_prototype");
    } else {
        if (prototype.type !== "assembling-machine") reasons.add("not_fixed_recipe");
        if (prototype.energy_source.type !== "electric") reasons.add("not_electric");
    }

    // the recipe's solid ingredients at its quality, and its one main item product; fluids are outside every sum
    let solids: { item: ItemRef; amount: number }[] | null = null;
    let main: { item: ItemRef; amount: number } | null = null;
    let energy_required: number | null = null;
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
            main = mainOutputOf(enriched.results as unknown as Record<string, unknown>[], enriched.fluid_results);
            if (main === null) reasons.add("unsupported_output");
            energy_required = enriched.energy_required;
            // a recipe that gives back one of its own solid ingredients
            if (enriched.results.some(result => result.type === "item" && solids!.some(it => sameItem(it.item, result.name)))) reasons.add("self_ingredient");
        } catch (thrown) {
            fail(thrown);
            solids = null;
        }
    }
    if ((prototype !== null && prototype.vector_to_place_result !== undefined) || machine.result_target !== undefined) reasons.add("places_own_results");

    // 2. m with the existing helper and its order of operations; L and B verified positive safe integers
    let multiplier: { ratio: number; m: number; output_threshold: number | null; limits: number[] } | null = null;
    if (solids !== null && !reasons.has("non_integer_ingredient_amount") && solids.length > 0) {
        try {
            const speed = machine.crafting_speed;
            if (!(Number.isFinite(speed) && speed > 0 && energy_required !== null && Number.isFinite(energy_required) && energy_required > 0)) {
                reasons.add("invalid_threshold");
            } else {
                const ratio = 1.166 / (energy_required / speed);
                const overload = OverloadMultiplier.fromCraftingSpeed(speed, energy_required);
                const limits = solids.map(it => AutomatedInsertionLimit.fromIngredient({ type: "item", name: it.item, amount: it.amount }, overload).quantity);
                let output_threshold: number | null = null;
                if (main !== null) {
                    const metadata = RecipeMetadata.fromConfig(machine, main.item);
                    output_threshold = OutputBlock.forMachine(metadata, overload).ingredients_blocked_at;
                    if (output_threshold !== overload.overload_multiplier * main.amount) throw new Error(`the output block ${output_threshold} is not m × ${main.amount}`);
                }
                const valid = (x: number | null) => x === null || (Number.isSafeInteger(x) && x > 0);
                if (!Number.isSafeInteger(overload.overload_multiplier) || !limits.every(valid) || !valid(output_threshold)) reasons.add("invalid_threshold");
                multiplier = { ratio, m: overload.overload_multiplier, output_threshold, limits };
            }
        } catch (thrown) {
            fail(thrown);
        }
    }

    // 5. sources the bound does not count
    if ((config.drills?.configs ?? []).some(drill => drill.target.type === "machine" && drill.target.id === machine.id)) reasons.add("unaccounted_drill_source");
    if (config.machines.some(other => other.result_target?.type === "machine" && other.result_target.id === machine.id)) reasons.add("unaccounted_direct_placement");
    if (solids !== null && solids.some(({ item }) => FactorioDataService.itemSpoilTicks(item) !== null)) reasons.add("spoiling_ingredient");

    // 3. every arm whose sink is this machine, whatever it carries: an arm read wrong makes the row unknown, never leaves the sum
    const ids = config.inserters.map((arm, index) => arm.id ?? index + 1);
    const arms = config.inserters.flatMap((arm, index) => arm.sink.type === "machine" && arm.sink.id === machine.id ? [{ arm, index, id: ids[index] }] : []);
    const inputs: InFlightInput[] = [];
    if (solids !== null && solids.length > 0 && !reasons.has("non_integer_ingredient_amount")) {
        if ("error" in reading.carried) {
            fail(reading.carried.error);
        } else {
            const carried = reading.carried;
            const is_burner = prototype !== null && prototype.energy_source.type === "burner";
            const isSolid = (held: ItemRef) => solids!.some(it => sameItem(it.item, held));
            // a burner's fuel arm carries fuel, not an ingredient; it is outside every sum (the row is not_electric anyway)
            const isFuel = (held: ItemRef) => is_burner && FactorioDataService.itemPrototypeFields(held).fuel_value !== undefined;
            const research = config.research?.bonuses;
            const data_research = FactorioDataService.inserterResearch();
            const feeders: { id: number; prototype: string; source: "belt" | "machine"; explicit: number | undefined; items: ItemRef[];
                facts: ReturnType<typeof inserterFactsOf> }[] = [];
            for (const { arm, index, id } of arms) {
                const items = [...carried(index).values()];
                if (ids.filter(other => other === id).length > 1) reasons.add("ambiguous_feeder_identity");
                if (arm.source.type !== "belt" && arm.source.type !== "machine") reasons.add("unsupported_feeder_source");
                // carriedItemsOf passes a non-belt source's filters through unchecked (the core refuses a blacklist there)
                if (arm.source.type !== "belt" && (arm.filter_mode === "blacklist" || (arm.filters ?? []).some(filter => !isSolid(filter) && !isFuel(filter)))) {
                    reasons.add("unsupported_feeder_filter");
                }
                if (items.some(held => !isSolid(held) && !isFuel(held))) reasons.add("unsupported_feeder_filter");
                for (const held of items) {
                    if (solids.some(({ item }) => spoilsInto(held, item))) reasons.add("spoiled_hand_feeder");
                }
                const prototype_name = arm.prototype ?? "stack-inserter";
                const facts = inserterFactsOf(prototype_name);
                if (facts === null) {
                    reasons.add("unverified_feeder_hand");
                } else {
                    const explicit = arm.stack_size;
                    if (research !== undefined) {
                        const stated = facts.bulk ? research.bulk_inserter_capacity_bonus : research.inserter_stack_size_bonus;
                        const data = facts.bulk ? data_research.bulk_inserter_capacity_bonus : data_research.inserter_stack_size_bonus;
                        if (explicit === undefined && stated !== data) reasons.add("conflicting_research_hand_size");
                        if (explicit !== undefined && Math.min(255, 1 + facts.bonus + stated) < explicit) reasons.add("conflicting_research_hand_size");
                    }
                    if (explicit !== undefined && explicit > facts.full) reasons.add("explicit_hand_above_capacity");
                }
                feeders.push({ id, prototype: prototype_name, source: arm.source.type === "belt" ? "belt" : "machine", explicit: arm.stack_size, items: items.filter(isSolid), facts });
            }
            solids.forEach(({ item, amount }, index) => {
                const carriers = feeders.filter(feeder => feeder.items.some(held => sameItem(held, item)));
                if (carriers.length === 0) {
                    reasons.add("missing_feeder");
                    return;
                }
                if (carriers.some(feeder => feeder.facts === null) || multiplier === null) return;
                const stack = FactorioDataService.findItemOrThrow(item).stack_size;
                const rows: InFlightFeeder[] = carriers.map(feeder => ({
                    inserter_id: feeder.id, prototype: feeder.prototype, source: feeder.source,
                    capacity: Math.min(feeder.explicit ?? feeder.facts!.full, feeder.facts!.full, stack),
                    hand_source: feeder.explicit !== undefined ? "explicit" : "full_research_default", wait_for_full_hand: feeder.facts!.waits,
                    items: feeder.items.map(held => ({ name: held.name, quality: held.quality })),
                }));
                const limit = multiplier.limits[index];
                const sum = rows.reduce((total, feeder) => total + BigInt(feeder.capacity), 0n);
                const refusals: InFlightEvenRefusal[] = [];
                if (amount % 2 !== 0) refusals.push("odd_use");
                if (rows.some(feeder => feeder.capacity % 2 !== 0)) refusals.push("odd_capacity");
                if (rows.some(feeder => !feeder.wait_for_full_hand)) refusals.push("partial_hand_feeder");
                inputs.push({
                    item, per_craft: amount, limit, feeders: rows, capacity_sum: sum.toString(), raw_ceiling: (BigInt(limit) - 1n + sum).toString(),
                    even: refusals.length === 0 ? { eligible: true, ceiling: (BigInt(evenBelow(limit)) + sum).toString() } : { eligible: false, refusals },
                });
            });
        }
    }

    // CEB-3's verified hands of the same machine must be these capacities
    const verified = reading.conservation.status === "computed" ? reading.conservation.machines.find(row => row.machine_id === machine.id) : undefined;
    if (reasons.size === 0 && verified?.status === "awaiting_state") {
        for (const ingredient of verified.ingredients) {
            const own = inputs.find(it => sameItem(it.item, ingredient.item));
            const mine = JSON.stringify(own?.feeders.map(it => [it.inserter_id, it.capacity, it.prototype]));
            const theirs = JSON.stringify(ingredient.feeders.map(it => [it.inserter_id, it.hand, it.prototype]));
            if (own === undefined || own.per_craft !== ingredient.per_craft || mine !== theirs) {
                fail(new Error(`${ingredient.item.name}: the feeders ${mine} disagree with CEB-3's verified hands ${theirs}`));
            }
        }
    }

    if (reasons.size > 0) {
        return {
            status: "unknown", machine_id: machine.id, recipe, ...(machine.prototype !== undefined && { prototype: machine.prototype }),
            reasons: [...reasons].sort(byOrder(IN_FLIGHT_EXCLUSION_REASONS)), ...(error !== undefined && { error }), excluded_inputs: excluded,
        };
    }
    return {
        status: "awaiting_state", machine_id: machine.id, recipe, prototype: machine.prototype!, main_output: main!,
        multiplier_ratio: multiplier!.ratio, overload_multiplier: multiplier!.m, output_threshold: multiplier!.output_threshold!,
        inputs, incoming_arm_ids: [...new Set(arms.map(it => it.id))].sort((a, b) => a - b), excluded_inputs: excluded,
        premises: {
            electric_fixed_recipe: true, audited_pickup_gate: true, complete_feeder_coverage: true, research_as_derived: true, closed_history: true,
            independent_per_copy: config.setpoint.copies > 1,
        },
    };
}

/**
 * The bound of each machine of a normalized config, one row a machine in the order CEB-3 gives them (a machine id named twice
 * once, at its first place with its last entry). The outside supply is left out, as the planner sees the build. Total: an
 * error of a machine is its `internal_error` row, an error before the rows `not_computed`.
 */
export function inFlightInventoryBoundOf(config: Config, options: InFlightInventoryBoundOptions = {}): InFlightInventoryBoundPreflight {
    const seams = options.seams ?? {};
    try {
        seams.rows?.();
        const stripped = withoutOutsideSupply(config);
        let carried: Reading["carried"];
        try {
            carried = carriedItemsOf(stripped);
        } catch (thrown) {
            carried = { error: messageOf(thrown) };
        }
        const reading: Reading = { config: stripped, carried, conservation: options.conservation ?? solidInputConservationOf(config) };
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
                } satisfies InFlightMachineRow;
            }
        });
        return { status: "computed", machines };
    } catch {
        return { status: "not_computed", reason: "internal_error" };
    }
}

/** A checked integer: a bigint, or a number that is a safe integer; null for anything else */
function exactOf(value: unknown): bigint | null {
    if (typeof value === "bigint") return value;
    if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
    return null;
}

type Awaiting = Extract<InFlightMachineRow, { status: "awaiting_state" }>;
interface Snapshot {
    readonly stocks: Map<string, bigint>;
    /** By arm id: the item name and count held, or null */
    readonly hands: Map<number, { name: string; count: bigint } | null>;
}

/** A complete snapshot of the row's machine: exact keys, every value valid; null for anything else */
function snapshotOf(row: Awaiting, given: unknown): Snapshot | null {
    if (!isRecord(given) || !isRecord(given.stocks) || !isRecord(given.hands)) return null;
    const names = row.inputs.map(it => it.item.name);
    const stock_keys = Object.keys(given.stocks);
    if (stock_keys.length !== names.length || !stock_keys.every(key => names.includes(key))) return null;
    const stocks = new Map<string, bigint>();
    for (const name of names) {
        const value = exactOf(given.stocks[name]);
        if (value === null || value < 0n) return null;
        stocks.set(name, value);
    }
    const ids = row.incoming_arm_ids;
    const hand_keys = Object.keys(given.hands);
    if (hand_keys.length !== ids.length || !hand_keys.every(key => ids.some(id => String(id) === key))) return null;
    const hands = new Map<number, { name: string; count: bigint } | null>();
    for (const id of ids) {
        const value = given.hands[String(id)];
        if (value === null) {
            hands.set(id, null);
            continue;
        }
        if (!isRecord(value) || Object.keys(value).length !== 2 || !isRecord(value.item)) return null;
        const held = value.item;
        const count = exactOf(value.count);
        // the arm's capacity for this item, where the arm carries it into this machine at the recipe's quality
        const input = row.inputs.find(it => it.item.name === held.name && it.item.quality === held.quality && Object.keys(held).length === 2);
        const feeder = input?.feeders.find(it => it.inserter_id === id);
        if (input === undefined || feeder === undefined || count === null || count <= 0n || count > BigInt(feeder.capacity)) return null;
        hands.set(id, { name: input.item.name, count });
    }
    return { stocks, hands };
}

const PREMISES: readonly (keyof InFlightConfirmations)[] = ["unchanged_setup", "research_as_derived", "complete_feeder_coverage", "audited_pickup_gate", "closed_history"];

function checkRow(row: Awaiting, proposal: InFlightProposal, seams: InFlightInventoryBoundSeams): InFlightCheck {
    seams.check?.("validate");
    const given = proposal as unknown;
    if (!isRecord(given)) return { status: "unknown", reasons: ["invalid_proposal_value"] };
    const reasons: InFlightCheckUnknownReason[] = [];
    const proposed = snapshotOf(row, given.proposed);
    const initial_kind = isRecord(given.initial) ? given.initial.kind : undefined;
    const empty: Snapshot = { stocks: new Map(row.inputs.map(it => [it.item.name, 0n])), hands: new Map(row.incoming_arm_ids.map(id => [id, null])) };
    const initial = initial_kind === "empty" ? empty : initial_kind === "known" ? snapshotOf(row, (given.initial as Record<string, unknown>).snapshot) : undefined;
    const even_given = given.even_proof;
    const even_valid = even_given === undefined || (isRecord(even_given) && Object.keys(even_given).length === 1 && typeof even_given.exclusively_even_deliveries === "boolean");
    if (proposed === null || initial === null || !even_valid || (initial === undefined && initial_kind !== "unknown")) reasons.push("invalid_proposal_value");
    if (initial_kind === "unknown") reasons.push("unknown_initial_state");
    const confirmations = given.confirmations;
    if (!isRecord(confirmations) || PREMISES.some(name => confirmations[name] !== true)) reasons.push("premise_not_confirmed");
    if (reasons.length > 0 || proposed === null || initial == null) return { status: "unknown", reasons };

    seams.check?.("bound");
    const even_deliveries = isRecord(even_given) && even_given.exclusively_even_deliveries === true;
    const heldOf = (snapshot: Snapshot, name: string) => [...snapshot.hands.values()].reduce((sum, held) => held !== null && held.name === name ? sum + held.count : sum, 0n);
    const inputs: InFlightCheckedInput[] = row.inputs.map(input => {
        const name = input.item.name;
        const stock = proposed.stocks.get(name)!;
        const held = heldOf(proposed, name);
        const initial_stock = initial.stocks.get(name)!;
        const initial_total = initial_stock + heldOf(initial, name);
        const total = stock + held;
        // the even refinement: the row allows it, the caller proves every delivery even, and the origin's stock and hands are even
        const even_origin = initial_stock % 2n === 0n && [...initial.hands.values()].every(it => it === null || it.name !== name || it.count % 2n === 0n);
        const even = input.even.eligible && even_deliveries && even_origin ? input.even : null;
        const ceiling = BigInt(even !== null ? even.ceiling : input.raw_ceiling);
        const bound = initial_total > ceiling ? initial_total : ceiling;
        return {
            item: name, stock: stock.toString(), held: held.toString(), initial_total: initial_total.toString(), total: total.toString(), limit: input.limit,
            capacities: input.feeders.map(it => ({ inserter_id: it.inserter_id, capacity: it.capacity })),
            raw_ceiling: input.raw_ceiling, even_ceiling: input.even.eligible ? input.even.ceiling : null, proof: even !== null ? "even_stock" : "general",
            ceiling: ceiling.toString(), bound: bound.toString(), excess: total > bound ? (total - bound).toString() : null,
        };
    });
    return { status: inputs.some(it => it.excess !== null) ? "ruled_out" : "not_ruled_out", machine_id: row.machine_id, inputs, premises: row.premises };
}

/**
 * The check of a proposed snapshot against a machine's bound, or against the row of `proposal.machine_id` in a whole
 * preflight: ruled out where a total is above its bound, else not ruled out, or unknown. The whole proposal is validated
 * before any total is compared. All its arithmetic is exact (bigint). Total: an error is an `internal_error`, never a throw.
 */
export function checkInFlightInventoryBound(rule: InFlightInventoryBoundPreflight | InFlightMachineRow, proposal: InFlightProposal,
    seams: InFlightInventoryBoundSeams = {}): InFlightCheck {
    try {
        if (rule.status === "not_computed") return { status: "unknown", reasons: [rule.reason] };
        let row: InFlightMachineRow | undefined;
        if (rule.status === "computed") {
            const id = isRecord(proposal) ? proposal.machine_id : undefined;
            row = id === undefined ? undefined : rule.machines.find(it => it.machine_id === id);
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

/**
 * The pickup gate at one explicit visit of one solid input: admitted where the destination's stock X of the item is below L
 * and its main output O below B, else blocked with each failing side. X and O are what the arm sees at its visit (the
 * stock alone; the output after any earlier take). It schedules nothing, reads no earlier frame and assumes no order of
 * arms or machines. Total: unknown with its reasons, never a throw.
 */
export function pickupAdmittedAtVisit(row: InFlightMachineRow, input: ItemRef, visit: PickupVisit): PickupAdmission {
    try {
        const given = visit as unknown;
        const valid_visit = isRecord(given) && exactOf(given.stock) !== null && exactOf(given.stock)! >= 0n && exactOf(given.output) !== null && exactOf(given.output)! >= 0n;
        if (row.status === "unknown") {
            return { status: "unknown", reasons: [...row.reasons, ...(valid_visit ? [] : ["invalid_visit_value" as const])], ...(row.error !== undefined && { error: row.error }) };
        }
        if (!isRecord(given)) return { status: "unknown", reasons: ["invalid_visit_value"] };
        const reasons: PickupVisitUnknownReason[] = [];
        const found = row.inputs.find(it => sameItem(it.item, input));
        if (found === undefined) reasons.push("input_not_found");
        const chosen = given.item;
        if (!isRecord(chosen) || chosen.name !== input?.name || chosen.quality !== input?.quality) reasons.push("wrong_item");
        if (!valid_visit) reasons.push("invalid_visit_value");
        if (reasons.length > 0 || found === undefined) return { status: "unknown", reasons };
        const stock = exactOf(given.stock)!;
        const output = exactOf(given.output)!;
        const failing: PickupGateFailure[] = [];
        if (stock >= BigInt(found.limit)) failing.push("stock_at_limit");
        if (output >= BigInt(row.output_threshold)) failing.push("output_at_threshold");
        return {
            status: failing.length === 0 ? "admitted" : "blocked", item: found.item.name, stock: stock.toString(), output: output.toString(),
            limit: found.limit, output_threshold: row.output_threshold, failing,
        };
    } catch (thrown) {
        return { status: "unknown", reasons: ["internal_error"], error: messageOf(thrown) };
    }
}
