/** The raw entities of a build's blueprint, and the small helpers that the edits share */
import type { WorldEntity } from "../../import/world";
import type { LayoutBuild } from "../schema";
import type { EditData, Edited, EditPrototype, EditRefusal, EditRefusalCode } from "./types";

/** An entity as the blueprint holds it, with all that the game or a mod wrote */
export type RawEntity = WorldEntity & Record<string, unknown>;

export const CARDINAL: readonly unknown[] = [0, 4, 8, 12];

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

export function prototypeOf(data: EditData, name: string): EditPrototype | undefined {
    return Object.prototype.hasOwnProperty.call(data, name) ? data[name] : undefined;
}

/** The object with these fields: one that is `undefined` is removed */
export function withFields<Value extends object>(value: Value, fields: object): Value {
    return Object.fromEntries(Object.entries({ ...value, ...fields }).filter(([key, field]) => field !== undefined || !(key in fields))) as Value;
}

/** An entity that faces this way: the game leaves north out */
export const facing = (entity: RawEntity, direction: number): RawEntity => withFields(entity, { direction: direction === 0 ? undefined : direction });

export const directionOf = ({ direction }: RawEntity): number => direction ?? 0;

const REASONS: Record<EditRefusalCode, string> = {
    occupied: "Something else stands there.",
    "off-grid": "That is not on the tiles of the grid.",
    "bad-direction": "This can only face north, east, south or west.",
    "not-a-path": "Each tile of the belt has to be beside the one before it.",
    "unknown-entity": "The clock generator does not know this entity.",
    "no-entity": "The blueprint does not have this entity any more.",
    "other-kind": "This is of another kind than what stands there.",
    "not-a-setting": "This entity does not have this setting.",
    "circuit-sets-it": "A circuit sets this, so the blueprint does not hold it.",
    "no-module-room": "The entity does not have enough module slots.",
    "module-not-allowed": "The entity does not take this module.",
    "underground-too-far": "The two ends of an underground belt would not connect any more.",
    "belt-branches": "The belt has more than one way back.",
};

export const refused = (code: EditRefusalCode, entities: Iterable<number>, more: { reason?: string; tile?: EditRefusal["tile"] } = {}): EditRefusal =>
    ({ kind: "refused", code, reason: REASONS[code], entities: [...new Set(entities)], ...more });

export const unchanged = (build: LayoutBuild): Edited => ({ kind: "edited", build, placed: [], belt_notices: [] });

/** The refusal of an edit that names an entity which the blueprint does not have */
export function missingEntity(present: ReadonlyMap<number, unknown>, numbers: Iterable<number>): EditRefusal | undefined {
    const missing = [...new Set(numbers)].filter(number => !present.has(number));
    return missing.length === 0 ? undefined : refused("no-entity", missing);
}

/** The highest entity number of the blueprint: a new entity gets the next one */
export const highestNumber = (build: LayoutBuild): number => entitiesOf(build).reduce((highest, { entity_number }) => Math.max(highest, entity_number), 0);
