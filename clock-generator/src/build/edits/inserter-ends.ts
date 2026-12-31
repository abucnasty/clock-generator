/** What an inserter would take from and drop into in a saved build, for the page's main thread */
import { collisionBox, endFinderOf, reachedFrom, VEHICLE_TYPES } from "../../import/inserter-ends";
import { prototypeVectorOf, worldOf, type Point } from "../../import/world";
import type { StoredBuild } from "../build";
import { standingOf } from "./records";
import { CARDINAL, prototypeOf } from "./standing";
import type { EditData } from "./types";

/** The entity numbers at the two ends: none on the ground, and more than one where the import cannot tell which it is */
export interface InserterEndsInBuild { from: number[]; to: number[] }

/** No entity can have it, and a blueprint can have one with any whole number: the inserter asked about does not stand there yet */
const NOT_PLACED = Number.NaN;

/**
 * The answer of the import for an inserter at this place, before it is placed. `without` are entities that leave the build
 * with the same edit. Null for a prototype without a reach, and for a direction that no inserter faces.
 */
export function inserterEndsIn(build: StoredBuild, data: EditData, inserter: { name: string; position: Point; direction?: number }, without: ReadonlySet<number> = new Set()): InserterEndsInBuild | null {
    const { name, position, direction = 0 } = inserter;
    const rowOf = (of: string) => prototypeOf(data, of);
    const pickup = prototypeVectorOf(rowOf(name)?.pickup_position), drop = prototypeVectorOf(rowOf(name)?.insert_position);
    if (pickup === null || drop === null || !CARDINAL.includes(direction)) return null;
    const entities = build.entities.filter(({ entity_number }) => !without.has(entity_number)).map(standingOf);
    const vehicles = entities.filter(entity => VEHICLE_TYPES.includes(rowOf(entity.name)?.type ?? "")).map(({ entity_number, name: vehicle, position: at, orientation }) =>
        ({ entity_number, name: vehicle, box: collisionBox(at, rowOf(vehicle)?.collision_box, typeof orientation === "number" ? orientation : 0) }));
    const endAt = endFinderOf(worldOf(entities, data), vehicles, rowOf);
    const numbersAt = (vector: Point, side: "pickup" | "drop") => {
        const { end, candidates } = endAt(reachedFrom({ position, direction }, vector), NOT_PLACED, side);
        return end === null ? candidates : [end.entity_number];
    };
    return { from: numbersAt(pickup, "pickup"), to: numbersAt(drop, "drop") };
}
