import { ItemSet, sameItem } from "../data/item-ref";
import { z } from "zod";
import { pipe } from "fp-ts/function";
import * as O from "fp-ts/Option";
import { RecipeMetadata } from "../entities/machine/recipe/recipe-metadata";
import { computeMachineFacts } from "../entities/traits/machine-facts-of";
import { highestEqualRateOf, targetRateMaxOf } from "../crafting/plan/max-rate";
import { decimalAtMost } from "../crafting/plan/rate-limits";
import { dropLanesOf, lanesCapacityOf, outputLinesLimitOf, outputLinesLoads } from "./lane-capacity-validator";
import { plannedOutputLinesOf, type PlannedOutputLines } from "./output-lines-plan";
import type { OutputLines } from "./output-lines";
import { fraction } from "../data-types/fraction";
import { fractionOf } from "../entities/traits/ratio";
import { terminalFluidProducts } from "./setpoint-check";
import { setpointOutputOf } from "../data/setpoint-output";
import { fluidSetpointProductOf } from "./setpoint-refusal";
import { compareItems, compareRecipes, RecipeMap, sameRecipe, type ItemRef, type RecipeRef } from "../data/item-ref";
import { BeltConfig, ChestConfig, Config, ConfigSchema } from "./schema";
import { InserterConfig, MachineConfiguration, MiningDrillConfig, TargetProductionRateConfig, TargetProductionRateConfigSchema } from "./schema-entities";

/**
 * The setpoint a paste from the sidecar mod suggests: the product that leaves the selection and what the selected
 * machines make of it together at their maximum, or less where the belt the product is put on carries less, or the
 * build can hold less. A ceiling, not a recommendation: a clock that runs the machines at their maximum has nothing to
 * switch off.
 */
export interface SuggestedTarget {
    target: NumericTarget;
    product_kind?: "fluid";
    /** "mod": the export carried it; "inferred": worked out from the pasted machines */
    source: "mod" | "inferred";
    /**
     * Set where the belt the product is put on carries less than the machines make, and is what decides the rate: that
     * belt, and what the machines make. The target's rate is then what the belt carries.
     */
    belt_limit?: { belt_id: number; machines_per_second: number; lanes?: { belt: number; lane: number; capacity: number }[] };
    /**
     * Set where the engine's most for the pasted build (`targetRateMaxOf`) is below both what the machines make and what
     * the output belt carries: what the machines make, and the engine's words for the limit at that rate (its `limit`,
     * null where it has none). The target's rate is then that most.
     */
    build_limit?: { machines_per_second: number; text: string | null };
}

/** The setpoints that a paste of several products suggests: each product at the highest rate that all of them can have at once */
export interface SuggestedSetpoints {
    /** In an order that a list of setpoints takes: only the first may leave the build into a chest */
    setpoints: { item: ItemRef; items_per_second: number }[];
    copies: 1;
    /** What the limit that decides says of the machines' own rate; null where that passes no limit */
    limit: string | null;
}

/** The inserters and belts of a paste, for the belt the product is put on */
export interface PastedOutputs {
    inserters: readonly InserterConfig[];
    belts: readonly BeltConfig[];
    /** The output lines the import walked for the product: where a part of them may install, the lanes at their ends hold the suggestion */
    output_lines?: OutputLines;
    /** IDs of the producers counted for an explicitly inferred terminal item. */
    target_producers?: ReadonlySet<number>;
}

/** The rest of a paste, for the engine's most for the whole build */
export interface PastedRest {
    chests: readonly ChestConfig[];
    drills: readonly MiningDrillConfig[];
}

type NumericTarget = TargetProductionRateConfig & { items_per_second: number };

const SuggestedTargetSchema = z.object({
    ...TargetProductionRateConfigSchema.shape,
    items_per_second: z.number().positive(),
});

/** The `suggested_target` of a sidecar export, None when it is missing or not a valid target. Never throws. */
export function parseSuggestedTarget(raw: unknown): O.Option<NumericTarget> {
    const result = SuggestedTargetSchema.safeParse(raw);
    return result.success ? O.some(result.data) : O.none;
}

/** One recipe of the selection: its main product, what its machines make of it per second and what it consumes */
interface RecipeGroup {
    readonly recipe: RecipeRef;
    readonly product: ItemRef;
    readonly ingredients: ItemSet;
    readonly items_per_second: number;
    readonly fluid: boolean;
}

export function pastedMachineFacts(machine: MachineConfiguration, target?: ItemRef): ReturnType<typeof computeMachineFacts> | null {
    try {
        return computeMachineFacts(machine, target);
    } catch {
        return null;
    }
}

/** The recipe of these machines with its main product and their total rate, or null when there is nothing to count */
function recipeGroupOf(machines: readonly MachineConfiguration[], target?: ItemRef): RecipeGroup | null {
    const machine = machines[0];
    let metadata: RecipeMetadata;
    try {
        metadata = RecipeMetadata.fromRecipeName(machine.recipe, target);
    } catch {
        // an unknown recipe, or one with no countable product
        return null;
    }
    const rates = machines.flatMap(machine => {
        const rate = pastedMachineFacts(machine, target)?.output_rate_per_second;
        return rate !== undefined && Number.isFinite(rate) && rate > 0 ? [rate] : [];
    });
    if (rates.length === 0) {
        return null;
    }
    return {
        recipe: machine.recipe,
        product: metadata.output.name,
        ingredients: new ItemSet(metadata.raw.ingredients.map(ingredient => ingredient.name)),
        items_per_second: rates.reduce((sum, rate) => sum + rate, 0),
        fluid: metadata.output.type === "fluid",
    };
}

/**
 * The final product of these machines and what they make of it at their maximum. The recipe-only rule is mirrored
 * in the recorder mod (`clock-generator-recorder/scripts/describe/suggested-target.lua`). A raw paste can also prove internal items.
 *
 * 1. The machines are grouped by recipe. Skip unknown recipes and recipes without a countable product.
 * 2. A recipe's product is its main product (`RecipeMetadata.output`).
 * 3. A recipe is intermediate when another recipe of the selection has its product as an ingredient. By-products do
 *    not count, nor does a recipe consuming its own product.
 * 4. A final item recipe has no intermediate or proved internal main product. A fluid product must be eligible and
 *    terminal. Prefer an explicitly picked eligible fluid, then final item recipes, then terminal fluids.
 * 5. Of several final recipes, the one whose machines make the most per second; on an exact tie, the one whose product
 *    name sorts first, then the one whose recipe name does.
 * 6. Sum the rates of the recipe's machines, or of all recipes making the selected fluid. Copies is 1.
 */
export function inferSuggestedTarget(
    machines: readonly MachineConfiguration[], internal_items?: ItemSet, picked?: ItemRef,
    fluids = terminalFluidProducts(machines.map(machine => machine.recipe.name)),
): O.Option<NumericTarget> {
    const by_recipe = new RecipeMap<MachineConfiguration[]>();
    for (const machine of machines) {
        const group = machine.recipe;
        by_recipe.set(group, [...(by_recipe.get(group) ?? []), machine]);
    }
    const target = picked !== undefined && fluids.some(entry => sameItem(entry, picked)) ? picked : undefined;
    const groups = [...by_recipe.values()]
        .map(of_recipe => recipeGroupOf(of_recipe, target))
        .filter((group): group is RecipeGroup => group !== null);

    const terminal = eligibleRecipeGroups(groups, internal_items, fluids);
    const selected = terminal.filter(group => group.fluid && sameItem(group.product, picked));
    const items = terminal.filter(group => !group.fluid);
    const final = selected.length > 0 ? selected : items.length > 0 ? items : terminal;
    if (final.length === 0) {
        return O.none;
    }
    const best = final.reduce((best, group) => {
        if (group.items_per_second !== best.items_per_second) {
            return group.items_per_second > best.items_per_second ? group : best;
        }
        const order = compareItems(group.product, best.product);
        if (order !== 0) return order < 0 ? group : best;
        return compareRecipes(group.recipe, best.recipe) < 0 ? group : best;
    });
    const rate = best.fluid ? final.filter(group => sameItem(group.product, best.product)).reduce((sum, group) => sum + group.items_per_second, 0) : best.items_per_second;
    return O.some({ item: best.product, items_per_second: rate, copies: 1 });
}

function eligibleRecipeGroups(groups: readonly RecipeGroup[], internal_items: ItemSet | undefined, fluids: readonly ItemRef[]): RecipeGroup[] {
    return groups.filter(group => group.fluid ? fluids.some(fluid => sameItem(fluid, group.product)) :
        !internal_items?.has(group.product) && !groups.some(other => !sameRecipe(other.recipe, group.recipe) && other.ingredients.has(group.product)));
}

/**
 * The belt that every machine making the product puts it on, and what the lanes the product can land on carry at
 * most; null where the product does not all go onto one belt of the paste. The machines making it are the pasted
 * machines whose main product it is. Each must have an output inserter that carries the product, and every such
 * inserter drops onto the same belt: a machine that places its results itself, an inserter into a chest or a machine,
 * or a second belt leaves the product off this belt. The lanes are those of the lane rule of one unit's drops
 * (`dropLanesOf`), each at its own stack size.
 *
 * The rule is mirrored in the recorder mod (`clock-generator-recorder/scripts/describe/suggested-target.lua`); change both together.
 */
function outputBeltOf(product: ItemRef, machines: readonly MachineConfiguration[], outputs: PastedOutputs): { belt_id: number; items_per_second: number } | null {
    const making = machines.filter(machine => outputs.target_producers?.has(machine.id) ?? sameItem(pastedMachineFacts(machine)?.output_item, product));
    if (making.length === 0 || making.some(machine => machine.result_target !== undefined)) return null;
    const ids = new Set(making.map(machine => machine.id));
    const carrying = outputs.inserters.filter(inserter => inserter.source.type === "machine" && ids.has(inserter.source.id)
        && (inserter.filters === undefined || inserter.filters.length === 0 || inserter.filters.some(entry => sameItem(entry, product))));
    const fed = new Set(carrying.map(inserter => inserter.source.id));
    if (making.some(machine => !fed.has(machine.id))) return null;
    const belt_ids = new Set(carrying.map(inserter => inserter.sink.type === "belt" ? inserter.sink.id : null));
    if (belt_ids.size !== 1 || belt_ids.has(null)) return null;
    const belt = outputs.belts.find(it => belt_ids.has(it.id));
    if (belt === undefined) return null;
    const lanes = [...new Set(carrying.flatMap(inserter => inserter.sink.type === "belt" ? dropLanesOf(belt, inserter.sink, product) : []))];
    if (lanes.length === 0) return null;
    try {
        return { belt_id: belt.id, items_per_second: lanesCapacityOf(belt, lanes).toDecimal() };
    } catch {
        // a belt the engine has no speed for
        return null;
    }
}

/**
 * A suggestion held to the belt its product is put on: the lower of what the machines make and what that belt carries.
 * The rate is the total for all the copies (the setpoint's `items_per_second`); a suggestion is always for copies 1 with
 * every selected machine in it, and the conversion to copies keeps the rate, so the total is what the belt takes.
 */
function heldToOutputBelt(suggestion: SuggestedTarget, machines: readonly MachineConfiguration[], outputs: PastedOutputs, planned: Planned | null): SuggestedTarget {
    const product = suggestion.target.item;
    // the output lines hold the drops they plan to the lanes at their ends: the belt the drops are put on does not
    const belt = planned !== null && planned.lines.inserters.size > 0 && outputs.inserters.every((inserter, index) =>
        inserter.sink.type !== "belt" || inserter.source.type !== "machine" || planned.lines.inserters.has(inserter.id ?? index + 1))
        ? null : outputBeltOf(product, machines, outputs);
    // what the machines make, from their facts too: a sidecar that holds its suggestion to the belt exports the belt's rate
    const made = Math.max(suggestion.target.items_per_second, machinesRateOf(product, machines, outputs));
    // a suggestion below the belt's rate is not the belt's doing, and stays as it is
    if (belt === null || !(made > belt.items_per_second) || suggestion.target.items_per_second < belt.items_per_second) return suggestion;
    return {
        ...suggestion,
        target: { ...suggestion.target, items_per_second: belt.items_per_second },
        belt_limit: { belt_id: belt.belt_id, machines_per_second: made },
    };
}

/** The paste as a config at what the machines make, with the output lines it was walked for, and what of them may install */
interface Planned {
    config: Config;
    lines: PlannedOutputLines;
}

/**
 * The paste at the machines' rate with its output lines, where the core finds a drop of them eligible (output-lines-plan.ts);
 * null where it states none, the schema refuses it, or no drop is eligible
 */
function plannedOf(suggestion: SuggestedTarget, machines: readonly MachineConfiguration[], outputs: PastedOutputs, rest: PastedRest | undefined): Planned | null {
    if (outputs.output_lines === undefined || outputs.belts.length === 0) return null;
    const product = suggestion.target.item;
    const made = Math.max(suggestion.target.items_per_second, machinesRateOf(product, machines, outputs));
    const parsed = ConfigSchema.safeParse({
        setpoint: { item: product, items_per_second: made, copies: suggestion.target.copies }, overrides: {},
        machines, inserters: outputs.inserters, belts: outputs.belts, chests: rest?.chests ?? [],
        ...(rest !== undefined && rest.drills.length > 0 && { drills: { configs: rest.drills } }),
        output_lines: outputs.output_lines,
    });
    if (!parsed.success) return null;
    const config = parsed.data as Config;
    const lines = plannedOutputLinesOf(config);
    return lines === null ? null : { config, lines };
}

/**
 * A suggestion held to the lanes at the ends of the output lines: the rate at which the drops the lines plan fill the set
 * of ends they reach that is fullest (`outputLinesLoads`: each end lane once, a shut end carrying nothing), where that is
 * below the suggestion. The belt named is the one of that set's first end.
 */
function heldToOutputLines(suggestion: SuggestedTarget, planned: Planned | null): SuggestedTarget {
    if (planned === null) return suggestion;
    let limit;
    try {
        limit = outputLinesLimitOf(planned.config, outputLinesLoads(planned.config, planned.lines));
    } catch {
        // a paste the planner cannot plan
        return suggestion;
    }
    if (limit === null) return suggestion;
    const made = planned.config.setpoint.items_per_second as number;
    const carried = limit.ratio.multiply(fraction(made)).toDecimal();
    if (carried > suggestion.target.items_per_second || (carried === suggestion.target.items_per_second && made <= carried)) return suggestion;
    const { build_limit: _build, ...rest_of } = suggestion;
    return { ...rest_of, target: { ...suggestion.target, items_per_second: carried },
        belt_limit: { belt_id: limit.belt_id, machines_per_second: suggestion.belt_limit?.machines_per_second ?? made,
            ...(limit.lanes.length > 0 && { lanes: limit.lanes }) } };
}

/** What the pasted machines whose main product it is make of a product together at their maximum (rule 6 above) */
function machinesRateOf(product: ItemRef, machines: readonly MachineConfiguration[], outputs: PastedOutputs): number {
    const producers = outputs.target_producers;
    if (producers !== undefined) return machines.reduce((sum, machine) => sum + (producers.has(machine.id)
        ? pastedMachineFacts(machine)?.outputs?.find(output => sameItem(output.item_name, product))?.rate_per_second ?? 0 : 0), 0);
    return machines.reduce((sum, machine) => {
        const facts = pastedMachineFacts(machine);
        return sum + (facts !== null && sameItem(facts.output_item, product) ? facts.output_rate_per_second : 0);
    }, 0);
}

/**
 * A suggestion held to the engine's most for the pasted build (`targetRateMaxOf`: the cuts of the feasibility pass and
 * the lanes the copies share, the same figure as the page's "At most N/s"), where that is below the suggestion. The
 * build is the paste with the machines' rate as its setpoint, so the engine's words say what stops that rate. A paste
 * with no belts is left as it is for item products. The fluid rate can also be limited by item feeds from chests.
 */
function heldToBuild(suggestion: SuggestedTarget, machines: readonly MachineConfiguration[], outputs: PastedOutputs, rest: PastedRest): SuggestedTarget {
    if (outputs.belts.length === 0 && suggestion.product_kind !== "fluid") return suggestion;
    const product = suggestion.target.item;
    const made = suggestion.belt_limit?.machines_per_second ?? Math.max(suggestion.target.items_per_second, machinesRateOf(product, machines, outputs));
    const parsed = ConfigSchema.safeParse({
        setpoint: { item: product, items_per_second: made, copies: suggestion.target.copies }, overrides: {},
        machines, inserters: outputs.inserters, belts: outputs.belts, chests: rest.chests, output_lines: outputs.output_lines,
        ...(rest.drills.length > 0 && { drills: { configs: rest.drills } }),
    });
    if (!parsed.success) return suggestion;
    const most = targetRateMaxOf(parsed.data as Config);
    // the most is for one copy; a suggestion is for copies 1, so it is the total
    if (most === null || !(most.per_copy_per_second < suggestion.target.items_per_second)) return suggestion;
    const items_per_second = decimalAtMost(fractionOf(most.per_copy));
    // no target holds: there is no rate to suggest for the build
    if (!(items_per_second > 0)) return suggestion;
    const { belt_limit: _belt, ...rest_of } = suggestion;
    return {
        ...rest_of,
        target: { ...suggestion.target, items_per_second },
        build_limit: { machines_per_second: made, text: most.limit },
    };
}

/** The belts without the rates on lanes of these items, which a list of setpoints refuses. A belt with no rate left is no export belt. */
function withoutRatesOf(items: readonly ItemRef[], belts: readonly BeltConfig[]): object[] {
    return belts.map(belt => {
        const { strategy: _strategy, ...rest } = belt;
        const lanes = belt.lanes.map((lane): object => {
            const { consumption_per_second: _rate, ...kept } = lane as typeof lane & { consumption_per_second?: number };
            return items.some(item => sameItem(item, lane.ingredient)) ? kept : lane;
        });
        return lanes.some(lane => "consumption_per_second" in lane) ? { ...belt, lanes } : { ...rest, lanes };
    });
}

/**
 * The setpoints to suggest for a paste of several products: all at the highest equal rate of the build (`highestEqualRateOf`),
 * rounded down to a decimal. The build states each product at the most that the machines of one product make, so the engine's words
 * say what stops that rate. Only the first setpoint may leave the build into a chest, so where a list is refused, another product
 * is stated first. None where no list is accepted or no rate above 0 holds. Never throws.
 */
export function suggestedSetpointsOf(products: readonly { item: ItemRef; producers: readonly { rate: number }[] }[], machines: readonly MachineConfiguration[],
    outputs: PastedOutputs, rest: PastedRest): { suggested_setpoints?: SuggestedSetpoints } {
    const items = products.map(product => product.item);
    const items_per_second = Math.max(...products.map(product => product.producers.reduce((sum, { rate }) => sum + rate, 0)));
    try {
        const belts = withoutRatesOf(items, outputs.belts);
        for (const first of items) {
            const order = [first, ...items.filter(item => !sameItem(item, first))];
            const parsed = ConfigSchema.safeParse({
                setpoints: order.map(item => ({ item, items_per_second })), copies: 1, overrides: {},
                machines, inserters: outputs.inserters, belts, chests: rest.chests, output_lines: outputs.output_lines,
                ...(rest.drills.length > 0 && { drills: { configs: rest.drills } }),
            });
            if (!parsed.success) continue;
            const most = highestEqualRateOf(parsed.data as Config, order);
            const rate = most === null ? 0 : decimalAtMost(fractionOf(most.per_copy));
            return most !== null && rate > 0 ? { suggested_setpoints: { setpoints: order.map(item => ({ item, items_per_second: rate })), copies: 1, limit: most.limit } } : {};
        }
    } catch {
        // a paste that the engine cannot read
    }
    return {};
}

/**
 * The setpoint to suggest for a paste from the sidecar mod: the export's own `suggested_target` when it is valid, else
 * the one worked out from the machines (an export from a mod), else None. With the paste's inserters and
 * belts, it is held to the belt the product is put on; with the rest of the paste too, to the engine's most for the
 * whole build. The lowest of the three is the suggestion, and the one that decides it is named.
 */
export function suggestedTargetOf(
    raw: unknown, machines: readonly MachineConfiguration[], outputs?: PastedOutputs, rest?: PastedRest,
    internal_items?: ItemSet, picked?: ItemRef, terminal?: NumericTarget, fluids?: ItemRef[],
): O.Option<SuggestedTarget> {
    return pipe(
        parseSuggestedTarget(raw),
        O.map((target): SuggestedTarget => ({ target, source: "mod" })),
        O.alt(() => pipe(
            terminal === undefined ? inferSuggestedTarget(machines, internal_items, picked, fluids) : O.some(terminal),
            O.map((target): SuggestedTarget => ({
                target, source: "inferred",
                ...(machines.some(machine => sameItem(fluidSetpointProductOf(setpointOutputOf(machine.recipe.name)), target.item))
                    && { product_kind: "fluid" }),
            })),
        )),
        O.map(suggestion => {
            if (outputs === undefined || suggestion.product_kind === "fluid") return suggestion;
            const planned = plannedOf(suggestion, machines, outputs, rest);
            return heldToOutputLines(heldToOutputBelt(suggestion, machines, outputs, planned), planned);
        }),
        O.map(suggestion => outputs === undefined || rest === undefined ? suggestion : heldToBuild(suggestion, machines, outputs, rest)),
    );
}
