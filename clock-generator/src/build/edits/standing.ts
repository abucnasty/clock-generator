/** An entity as it stands on the grid, and the small helpers that all edits share */
import type { WorldEntity } from "../../import/world";
import type { EditData, EditPrototype } from "./types";

/** `name` is its prototype. A vehicle has an `orientation` in place of a direction. */
export type StandingEntity = WorldEntity & { orientation?: unknown };

export const CARDINAL: readonly unknown[] = [0, 4, 8, 12];

export function prototypeOf(data: EditData, name: string): EditPrototype | undefined {
    return Object.prototype.hasOwnProperty.call(data, name) ? data[name] : undefined;
}

/** The object with these fields: one that is `undefined` is removed */
export function withFields<Value extends object>(value: Value, fields: object): Value {
    return Object.fromEntries(Object.entries({ ...value, ...fields }).filter(([key, field]) => field !== undefined || !(key in fields))) as Value;
}

/** An entity that faces this way: the game leaves north out */
export const facing = <Entity extends StandingEntity>(entity: Entity, direction: number): Entity => withFields(entity, { direction: direction === 0 ? undefined : direction });

export const directionOf = ({ direction }: StandingEntity): number => direction ?? 0;
