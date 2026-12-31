/** The raw entities of a build's blueprint, and the small helpers that the edits share */
import type { WorldEntity } from "../../import/world";
import type { LayoutBuild } from "../schema";
import type { Edited } from "./types";

/** An entity as the blueprint holds it, with all that the game or a mod wrote */
export type RawEntity = WorldEntity & Record<string, unknown>;

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function entitiesOf({ blueprint }: LayoutBuild): readonly RawEntity[] {
    return Array.isArray(blueprint.entities) ? blueprint.entities as RawEntity[] : [];
}

/** The entities of these numbers by number, the first where two have one, as in the world */
export function entitiesByNumber(build: LayoutBuild): Map<number, RawEntity> {
    const by_number = new Map<number, RawEntity>();
    for (const entity of entitiesOf(build)) if (!by_number.has(entity.entity_number)) by_number.set(entity.entity_number, entity);
    return by_number;
}

export const unchanged = (build: LayoutBuild): Edited => ({ kind: "edited", build, placed: [], belt_notices: [] });

/** The highest entity number of the blueprint: a new entity gets the next one */
export const highestNumber = (build: LayoutBuild): number => entitiesOf(build).reduce((highest, { entity_number }) => Math.max(highest, entity_number), 0);
