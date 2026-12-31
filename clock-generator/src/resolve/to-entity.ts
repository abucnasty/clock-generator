/** The first step for every build, of a paste and of a saved one: each entity alone becomes one of its kind. No other entity is looked at. */
import { EDITOR_LOADER, kindOf, type KindName } from "../entities/record/kinds";
import type { EntityRecord } from "../entities/record/all";
import type { BlueprintEntityRead } from "../import/blueprint-entities";
import { EVERY_KIND, OF_KIND, type BuildEntity, type CircuitSettings, type SetByCircuit } from "../import/build-entity";

/** What the circuits of an entity set. Nothing where it has none. */
export interface Circuits { sets(setting: SetByCircuit): boolean; wired: boolean }

/** The import has a note for these two on an entity of any kind */
const ON_ANY_KIND: readonly SetByCircuit[] = ["recipe", "filters"];
const ON_KIND: Readonly<Partial<Record<KindName, SetByCircuit>>> = { chest: "requests", fluid: "enabled", splitter: "filter" };

function circuitSettingsOf(kind: KindName, prototype: string, { sets, wired }: Circuits): CircuitSettings | undefined {
    const of_kind = ON_KIND[kind];
    const settings = [...ON_ANY_KIND, ...(of_kind === undefined ? [] : [of_kind])].filter(sets);
    // the import takes no item from an editor loader with any circuit
    if (prototype === EDITOR_LOADER) settings.push("enabled");
    return settings.length === 0 ? undefined : Object.fromEntries(settings.map(setting => [setting, { wired }]));
}

/** The flag of `control_behavior` for what a circuit sets */
const FLAG_OF: Readonly<Record<Exclude<SetByCircuit, "filter">, string>> = {
    recipe: "set_recipe", filters: "circuit_set_filters", requests: "set_requests", enabled: "circuit_enabled",
};

/** The circuits of an entity of a blueprint. With no wire they set nothing in the game, but the import has a note for some. */
export function circuitsOfPaste({ control_behavior, wired }: BlueprintEntityRead): Circuits | undefined {
    if (control_behavior === undefined) return undefined;
    // the import counts on no filter where a splitter has any circuit
    return { sets: setting => setting === "filter" || control_behavior[FLAG_OF[setting]] === true, wired: wired === true };
}

/** What a record keeps of the circuits: only what they set */
export function circuitsOfRecord(record: EntityRecord): Circuits | undefined {
    const circuit_set = "circuit_set" in record ? record.circuit_set ?? {} : {};
    return Object.keys(circuit_set).length === 0 ? undefined : { sets: setting => setting in circuit_set, wired: true };
}

/** The entity by its kind. `type` is that of its prototype in the game data, `undefined` where the data does not have it. */
export function toEntity(settings: BlueprintEntityRead, circuits: Circuits | undefined, type: string | undefined): BuildEntity {
    const { name } = settings, kind = kindOf(name, type);
    const circuit_set = circuits && circuitSettingsOf(kind, name, circuits);
    const entity: Record<string, unknown> = { kind, prototype: name };
    for (const key of EVERY_KIND) entity[key] = settings[key];
    for (const key of OF_KIND[kind]) if (settings[key] !== undefined) entity[key] = settings[key];
    if (circuit_set !== undefined) entity.circuit_set = circuit_set;
    return entity as BuildEntity;
}
