/**
 * An entity as the calculation of a build takes it: by its kind, with only what the import reads of that kind, and with none
 * of the raw blueprint. The steps of the import change from `BlueprintEntityRead` to this type one after the other. Until all
 * have, a step that has changed takes both: it calls `buildEntitiesOf` at its start and works with this type alone.
 */
import { EDITOR_LOADER, kindOf, type KindName } from "../entities/record/kinds";
import type { BlueprintEntityRead } from "./blueprint-entities";
import type { BuildWorld } from "./world";

type ReadKey = keyof BlueprintEntityRead;

const EVERY_KIND = ["entity_number", "position", "direction", "mirror", "quality"] as const satisfies readonly ReadKey[];
const OF_KIND = {
    belt: [],
    "underground-belt": ["type"],
    splitter: ["input_priority", "output_priority", "filter"],
    loader: ["type", "use_filters", "filters", "filter_mode", "explicit_filter_qualities"],
    fluid: ["infinity_fluid"],
    machine: ["recipe", "recipe_quality", "requests"],
    inserter: ["use_filters", "filters", "filter_mode", "spoil_priority", "override_stack_size", "requests"],
    drill: ["requests"],
    beacon: ["requests"],
    chest: ["bar", "infinity", "request_filters", "requests"],
    // a tank has logistic requests
    vehicle: ["orientation", "inventory", "request_filters", "requests"],
    "rocket-silo": ["recipe", "recipe_quality", "use_transitional_requests", "requests"],
    // the import counts each entity of type "output" as a source of its belt, also one that the game data does not have
    other: ["orientation", "type"],
} as const satisfies Readonly<Record<KindName, readonly ReadKey[]>>;

/** What a circuit sets on an entity. With no wire it sets nothing in the game, but the import has a note for some of these. */
type SetByCircuit = "recipe" | "filters" | "requests" | "enabled" | "filter";
export type CircuitSettings = { [Setting in SetByCircuit]?: { wired: boolean } };

type EntityOfKind<Kind extends KindName> = Pick<BlueprintEntityRead, (typeof EVERY_KIND)[number] | (typeof OF_KIND)[Kind][number]>
    & { kind: Kind; prototype: string; circuit_set?: CircuitSettings };
export type BuildEntity = { [Kind in KindName]: EntityOfKind<Kind> }[KindName];

const isAnyCircuit = () => true;
const hasFlag = (flag: string) => (control: Record<string, unknown>): boolean => control[flag] === true;
/** The import has a note for these two on an entity of any kind */
const OF_ANY_KIND = { recipe: hasFlag("set_recipe"), filters: hasFlag("circuit_set_filters") };
const SETTINGS: Readonly<Partial<Record<KindName, { [Setting in SetByCircuit]?: (control: Record<string, unknown>, name: string) => boolean }>>> = {
    // the import takes no item from an editor loader with any circuit
    loader: { enabled: (_control, name) => name === EDITOR_LOADER },
    chest: { requests: hasFlag("set_requests") },
    fluid: { enabled: hasFlag("circuit_enabled") },
    // the import counts on no filter where a splitter has any circuit
    splitter: { filter: isAnyCircuit },
};

function circuitSettingsOf(kind: KindName, { name, control_behavior, wired }: BlueprintEntityRead): CircuitSettings | undefined {
    const set = control_behavior === undefined ? [] : Object.entries({ ...OF_ANY_KIND, ...SETTINGS[kind] }).filter(([, isSet]) => isSet(control_behavior, name));
    return set.length === 0 ? undefined : Object.fromEntries(set.map(([setting]) => [setting, { wired: wired === true }]));
}

/** The entity of what the decoder read. `type` is that of its prototype in the game data, `undefined` where the data does not have it. */
export function buildEntityOf(read: BlueprintEntityRead, type: string | undefined): BuildEntity {
    const kind = kindOf(read.name, type);
    const circuit_set = circuitSettingsOf(kind, read);
    // each step does this for each entity of a paste, so it makes no lists
    const entity: Record<string, unknown> = { kind, prototype: read.name };
    for (const key of EVERY_KIND) entity[key] = read[key];
    for (const key of OF_KIND[kind]) if (read[key] !== undefined) entity[key] = read[key];
    if (circuit_set !== undefined) entity.circuit_set = circuit_set;
    return entity as BuildEntity;
}

/** What a step takes that has changed to `BuildEntity`: also the entities of a caller that has not */
export type EntityInput = BuildEntity | BlueprintEntityRead;

export const isBuildEntity = (entity: EntityInput): entity is BuildEntity => "kind" in entity;

/** The entity by its kind. `type` is as in `buildEntityOf`. */
export const byKind = (entity: EntityInput, type: string | undefined): BuildEntity => isBuildEntity(entity) ? entity : buildEntityOf(entity, type);

/** The entities of a world by their number, each by its kind. Of two with one number the first counts, as in the world. */
export function buildEntitiesOf(world: BuildWorld, entities: Iterable<EntityInput>): ReadonlyMap<number, BuildEntity> {
    const by_number = new Map<number, BuildEntity>();
    for (const entity of entities) {
        const { entity_number } = entity;
        if (by_number.has(entity_number)) continue;
        by_number.set(entity_number, byKind(entity, world.entity(entity_number)?.prototype ?? undefined));
    }
    return by_number;
}

/** The entity if it is of one of these kinds, so that a step reads only settings that the kinds have */
export const ofKind = <Kind extends KindName>(entity: BuildEntity | undefined, ...kinds: readonly Kind[]): Extract<BuildEntity, { kind: Kind }> | undefined =>
    entity !== undefined && (kinds as readonly KindName[]).includes(entity.kind) ? entity as Extract<BuildEntity, { kind: Kind }> : undefined;

/** `input` or `output` of an entity that has it. One that the game data does not have can be a loader of a mod. */
export const endTypeOf = (entity: BuildEntity | undefined): string | undefined => ofKind(entity, "loader", "underground-belt", "other")?.type;
