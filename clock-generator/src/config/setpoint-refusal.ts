import type { SetpointOutput } from "../data/setpoint-output";
import type { FluidTopology } from "./fluid-topology";
import { isItemRef, itemRef, itemLabelInError, sameItem, type ItemRef } from "../data/item-ref";

/** Which product of this recipe a made setpoint can count as fluid. */
export function fluidSetpointProductOf(output: SetpointOutput | null): ItemRef | undefined {
    if (output?.kind !== "output") return undefined;
    return output.product_kind === "fluid" ? output.item : output.fluid_choice;
}

/** Molten setpoints backed by a consumer or an external boundary in the topology. */
export function modeledFluidProducts(topology: FluidTopology | undefined): ItemRef[] {
    if (topology === undefined) return [];
    const boxes = topology.machines.flatMap(machine => machine.boxes);
    const inputs = new Set(boxes.filter(box => box.role === "input").map(box => box.fluid));
    const boundarySegments = new Set(topology.boundaries.map(boundary => boundary.segment));
    const boundaryPools = new Set([
        ...(topology.declared_boundaries ?? []).map(boundary => boundary.pool),
        ...topology.segments.filter(segment => boundarySegments.has(segment.id)).map(segment => segment.system),
    ]);
    const melters = topology.machines.filter(machine => machine.recipe === "iron-ore-melting" || machine.recipe === "copper-ore-melting");
    return [...new Set(melters.flatMap(machine => machine.boxes
        .filter(box => box.role === "output" && (inputs.has(box.fluid) || boundaryPools.has(box.system)))
        .map(box => box.fluid)))].map(name => itemRef(name));
}

/**
 * Why the engine refuses what a setpoint names. The code and its data travel with the issue (`params.reason`); the page words
 * them, the engine's message is the technical string of {@link reasonString}.
 * - `not-counted-yet`: the item is an output of a recipe of the build that the engine does not count yet; `choice` is the
 *   output it counts, where there is one.
 * - `no-countable-output`: the name is a recipe with no item result, so no setpoint can count anything of it.
 * - `unsupported-fluid-output`: the setpoint names a fluid made by an unsupported recipe.
 * - `unsupported-fluid-recipe`: a fluid conversion in the build prevents simulation.
 */
export type SetpointReason =
    | { code: "not-counted-yet"; item: ItemRef; choice?: ItemRef }
    | { code: "no-countable-output"; recipe: string }
    | { code: "unsupported-fluid-recipe"; recipe: string }
    | { code: "unsupported-fluid-output"; recipe: string; item: ItemRef }
    | { code: "not-an-item-or-fluid"; name: string };

export function setpointReasonOf(value: unknown): SetpointReason | undefined {
    if (value === null || typeof value !== "object" || !("code" in value)) return undefined;
    switch (value.code) {
        case "not-counted-yet": {
            if (!("item" in value) || !isItemRef(value.item)) return undefined;
            const choice = "choice" in value ? value.choice : undefined;
            if (choice !== undefined && !isItemRef(choice)) return undefined;
            return { code: value.code, item: value.item, ...(choice !== undefined && { choice }) };
        }
        case "no-countable-output":
        case "unsupported-fluid-recipe":
            return "recipe" in value && typeof value.recipe === "string" ? { code: value.code, recipe: value.recipe } : undefined;
        case "unsupported-fluid-output":
            return "recipe" in value && typeof value.recipe === "string" && "item" in value && isItemRef(value.item)
                ? { code: value.code, recipe: value.recipe, item: value.item } : undefined;
        case "not-an-item-or-fluid":
            return "name" in value && typeof value.name === "string" ? { code: value.code, name: value.name } : undefined;
        default:
            return undefined;
    }
}

/** The reason as the engine's message gives it: `not-counted-yet: item=jellynut-seed choice=jelly` */
export function reasonString(reason: SetpointReason, itemLabel = itemLabelInError): string {
    switch (reason.code) {
        case "not-counted-yet":
            return `not-counted-yet: ${itemLabel(reason.item)}${reason.choice === undefined ? "" : ` choice=${itemLabel(reason.choice)}`}`;
        case "no-countable-output":
        case "unsupported-fluid-recipe": return `${reason.code}: recipe=${reason.recipe}`;
        case "unsupported-fluid-output": return `unsupported-fluid-output: recipe=${reason.recipe} ${itemLabel(reason.item)}`;
        case "not-an-item-or-fluid": return `not-an-item-or-fluid: "${reason.name}"`;
    }
}

/**
 * The refusal of an item that is picked as a recipe's output, from the outputs of the recipes (data only: the page calls it
 * with the outputs its lookups carry). It refuses an item that is a choice of one of the recipes, not that recipe's
 * preselected output, where no recipe of the list makes it as its own output; the recipe is the first of the list with the
 * item so, and `choice` is its preselected output.
 */
export function refusalOfPickIn(item: ItemRef, recipes: readonly string[], outputOf: (recipe: string) => SetpointOutput | null): SetpointReason | null {
    let choice: ItemRef | null = null;
    for (const recipe of recipes) {
        const output = outputOf(recipe);
        if (output?.kind !== "output") {
            continue;
        }
        if (sameItem(output.item, item) || sameItem(output.fluid_choice, item)) {
            return null;
        }
        if (choice === null && output.choices.some(choice => sameItem(choice, item))) {
            choice = output.item;
        }
    }
    return choice === null ? null : { code: "not-counted-yet", item, choice };
}
