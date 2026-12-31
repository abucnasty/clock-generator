/**
 * What stands in place of the circuits of a saved build: the import gives other rows where a circuit sets a recipe, filters,
 * requests or an enable condition, so a record says what circuits set, and the reader puts the flags back before the import.
 * A new read of `control_behavior` or `wired` in src/import/ that can change a row needs a flag here.
 */
import type { BlueprintEntityRead } from "../import/blueprint-entities";

/** What a circuit sets, as a record names it in `circuit_set`, with the flag of `control_behavior` that it stands for. `filter` is that of a splitter. */
const FLAG_OF = {
    recipe: "set_recipe", filters: "circuit_set_filters", requests: "set_requests", enabled: "circuit_enabled", filter: "set_filter",
} as const;
type CircuitFlag = keyof typeof FLAG_OF;

export const CIRCUIT_FLAGS = Object.keys(FLAG_OF) as CircuitFlag[];

/** The entities as the import has to see them: with the flags of `circuit_set`, and with no other circuit */
export function withCircuitSet(entities: readonly BlueprintEntityRead[], circuit_set: Readonly<Record<number, readonly CircuitFlag[]>> | undefined): BlueprintEntityRead[] {
    return entities.map(({ control_behavior: _behavior, wired: _wired, ...entity }) => {
        const kinds = circuit_set?.[entity.entity_number] ?? [];
        return kinds.length === 0 ? entity
            : { ...entity, wired: true, control_behavior: Object.fromEntries(kinds.map(kind => [FLAG_OF[kind], true])) };
    });
}
