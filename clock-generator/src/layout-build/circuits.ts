/**
 * What stands in place of the circuits of a saved build: the import gives other rows where a circuit sets a recipe, filters,
 * requests or an enable condition, so a build names each such entity, and the reader puts the flags back before the import.
 * A new read of `control_behavior` or `wired` in src/import/ that can change a row needs a kind here.
 */
import type { FactorioData } from "../data/factorio-data-types";
import { EDITOR_LOADER } from "../entities/record/kinds";
import { own, worldDataOf } from "../import/assemble-data";
import type { BlueprintEntityRead } from "../import/blueprint-entities";
import { isCombinator } from "../import/stored-blueprint";
import { CIRCUIT_KINDS, type CircuitKind, type LayoutBuild } from "./schema";

/** `filter` is that of a splitter. Only a build of records has it: the draft reads such a splitter as one with its filter. */
type CircuitFlag = CircuitKind | "filter";

/** The flag of `control_behavior` that each kind stands for */
const FLAG_OF: Record<CircuitFlag, string> = {
    recipe: "set_recipe", filters: "circuit_set_filters", requests: "set_requests", enabled: "circuit_enabled", filter: "set_filter",
};

export const CIRCUIT_FLAGS = Object.keys(FLAG_OF) as CircuitFlag[];

/** The kinds that a pasted entity has. A flag with no wire does nothing in the game, but for the filters, which the import reads without one. */
function kindsOf(entity: BlueprintEntityRead, isPump: (name: string) => boolean): CircuitKind[] {
    const { control_behavior, wired, name } = entity;
    if (control_behavior === undefined || isCombinator(entity)) return [];
    return CIRCUIT_KINDS.filter(kind => {
        // the import takes no item from an editor loader with any condition
        if (kind === "enabled" && name === EDITOR_LOADER) return true;
        return control_behavior[FLAG_OF[kind]] === true && (kind === "filters" || wired === true) && (kind !== "enabled" || isPump(name));
    });
}

/** The `circuit_set` of a pasted blueprint */
export function circuitSetOf(entities: readonly BlueprintEntityRead[], data: FactorioData): NonNullable<LayoutBuild["circuit_set"]> {
    const rows = worldDataOf(data);
    const isPump = (name: string) => name === "pump" || own(rows, name)?.type === "pump";
    return Object.fromEntries(entities.flatMap(entity => {
        const kinds = kindsOf(entity, isPump);
        return kinds.length === 0 ? [] : [[entity.entity_number, kinds]];
    }));
}

/** The entities as the import has to see them: with the flags of `circuit_set`, and with no other circuit */
export function withCircuitSet(entities: readonly BlueprintEntityRead[], circuit_set: Readonly<Record<number, readonly CircuitFlag[]>> | undefined): BlueprintEntityRead[] {
    return entities.map(({ control_behavior: _behavior, wired: _wired, ...entity }) => {
        const kinds = circuit_set?.[entity.entity_number] ?? [];
        return kinds.length === 0 ? entity
            : { ...entity, wired: true, control_behavior: Object.fromEntries(kinds.map(kind => [FLAG_OF[kind], true])) };
    });
}
