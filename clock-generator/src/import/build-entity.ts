/**
 * An entity as the calculation of a build takes it: by its kind, with only what the import reads of that kind, and with none
 * of the raw blueprint. `toEntity` in src/resolve/ makes it, for a pasted blueprint and for a saved build.
 */
import type { KindName } from "../entities/record/kinds";
import type { BlueprintEntityRead } from "./blueprint-entities";

type ReadKey = keyof BlueprintEntityRead;

/** What the import reads of an entity of every kind */
export const EVERY_KIND = ["entity_number", "position", "direction", "mirror", "quality"] as const satisfies readonly ReadKey[];
/** What the import reads of an entity of one kind */
export const OF_KIND = {
    belt: [],
    "underground-belt": ["type"],
    splitter: ["input_priority", "output_priority", "filter"],
    loader: ["type", "use_filters", "filters", "filter_mode", "explicit_filter_qualities"],
    fluid: ["infinity_fluid"],
    machine: ["recipe", "recipe_quality", "requests"],
    inserter: ["use_filters", "filters", "filter_mode", "spoil_priority", "override_stack_size", "requests"],
    drill: ["requests"],
    beacon: ["requests"],
    chest: ["bar", "link_id", "infinity", "request_filters", "requests"],
    // a tank has logistic requests
    vehicle: ["orientation", "inventory", "request_filters", "requests"],
    "rocket-silo": ["recipe", "recipe_quality", "use_transitional_requests", "requests"],
    // the import counts each entity of type "output" as a source of its belt, also one that the game data does not have
    other: ["orientation", "type"],
} as const satisfies Readonly<Record<KindName, readonly ReadKey[]>>;

/** What a circuit sets on an entity. With no wire it sets nothing in the game, but the import has a note for some of these. */
export type SetByCircuit = "recipe" | "filters" | "requests" | "enabled" | "filter";
export type CircuitSettings = { [Setting in SetByCircuit]?: { wired: boolean } };

type EntityOfKind<Kind extends KindName> = Pick<BlueprintEntityRead, (typeof EVERY_KIND)[number] | (typeof OF_KIND)[Kind][number]>
    & { kind: Kind; prototype: string; circuit_set?: CircuitSettings };
export type BuildEntity = { [Kind in KindName]: EntityOfKind<Kind> }[KindName];

/** The entities by their number. Of two with one number the first counts, as in the world. */
export function entitiesByNumber(entities: Iterable<BuildEntity>): ReadonlyMap<number, BuildEntity> {
    const by_number = new Map<number, BuildEntity>();
    for (const entity of entities) if (!by_number.has(entity.entity_number)) by_number.set(entity.entity_number, entity);
    return by_number;
}

/** The entity if it is of one of these kinds, so that a step reads only settings that the kinds have */
export const ofKind = <Kind extends KindName>(entity: BuildEntity | undefined, ...kinds: readonly Kind[]): Extract<BuildEntity, { kind: Kind }> | undefined =>
    entity !== undefined && (kinds as readonly KindName[]).includes(entity.kind) ? entity as Extract<BuildEntity, { kind: Kind }> : undefined;

/** `input` or `output` of an entity that has it. One that the game data does not have can be a loader of a mod. */
export const endTypeOf = (entity: BuildEntity | undefined): string | undefined => ofKind(entity, "loader", "underground-belt", "other")?.type;
