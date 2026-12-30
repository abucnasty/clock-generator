/** Splits what the game writes into what a record owns and the rest, and puts the two together again */
import type { BlueprintRest, Field, Fields } from "../entities/record/fields";
import { isRecord, type FieldPath } from "../entities/record/refusal";

/** A key that a record owns, with a value that the game does not write there. It stays in the rest and counts as left out. */
export interface WrongValue { path: FieldPath; value: unknown }

type Json = Record<string, unknown>;
interface Owned { value: unknown; wrong: WrongValue[] }

export const withRest = <Own extends object>(own: Own, rest: BlueprintRest): Own & { blueprint_rest?: BlueprintRest } =>
    Object.keys(rest).length === 0 ? own : { ...own, blueprint_rest: rest };

/** The keys of `raw` that these fields own, and all others. An owned key with a wrong value is among the others. */
export function splitKeys(fields: Fields, raw: Readonly<Json>, path: FieldPath = []): { own: Json; rest: Json; wrong: WrongValue[] } {
    const own: [string, unknown][] = [], rest: [string, unknown][] = [], wrong: WrongValue[] = [];
    for (const [key, value] of Object.entries(raw)) {
        const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
        const owned = field && ownedValue(field, value, [...path, key]);
        if (owned === undefined) rest.push([key, value]);
        else own.push([key, owned.value]);
        if (field !== undefined) wrong.push(...owned?.wrong ?? [{ path: [...path, key], value }]);
    }
    // fromEntries, because an assignment to a key `__proto__` would lose it
    return { own: Object.fromEntries(own), rest: Object.fromEntries(rest), wrong };
}

/** A value of the blueprint as the record has it, or nothing where it is not what the game writes */
export function ownedValue(field: Field, value: unknown, path: FieldPath = []): Owned | undefined {
    if (field.form === "value") return field.schema.safeParse(value).success ? { value, wrong: [] } : undefined;
    if (field.form === "rows") {
        if (!Array.isArray(value)) return undefined;
        const rows = value.map((row, index) => ownedValue(field.row, row, [...path, index]));
        return rows.every(row => row !== undefined) ? { value: rows.map(row => row.value), wrong: rows.flatMap(row => row.wrong) } : undefined;
    }
    if (!isRecord(value)) return undefined;
    const { own, rest, wrong } = splitKeys({ ...field.needed, ...field.stated }, value, path);
    return Object.keys(field.needed).every(key => Object.hasOwn(own, key)) ? { value: withRest(own, rest), wrong } : undefined;
}

/** The values of these fields in `record`, as the blueprint has them */
export function writtenKeys(fields: Fields, record: Readonly<Json>): Json {
    return Object.fromEntries(Object.entries(fields).flatMap(([key, field]) => record[key] === undefined ? [] : [[key, writtenValue(field, record[key])]]));
}

export function writtenValue(field: Field, value: unknown): unknown {
    if (field.form === "value") return value;
    if (field.form === "rows") return (value as Json[]).map(row => writtenValue(field.row, row));
    const record = value as Json & { blueprint_rest?: BlueprintRest };
    return { ...record.blueprint_rest, ...writtenKeys({ ...field.needed, ...field.stated }, record) };
}

/** The path of the first key in a `blueprint_rest` that the record owns, with a value that belongs into the record: it would be read by nobody */
export function ownedKeyInRest(fields: Fields, record: Readonly<Json>, path: FieldPath = []): FieldPath | undefined {
    const rest = record.blueprint_rest as BlueprintRest | undefined;
    const key = Object.keys(rest ?? {}).find(key => Object.hasOwn(fields, key) && ownedValue(fields[key], rest![key]) !== undefined);
    if (key !== undefined) return [...path, "blueprint_rest", key];
    for (const [key, field] of Object.entries(fields)) {
        const value = record[key];
        if (value === undefined || field.form === "value") continue;
        const [objects, object] = field.form === "rows" ? [value as Json[], field.row] : [[value as Json], field];
        for (const [index, item] of objects.entries()) {
            const found = ownedKeyInRest({ ...object.needed, ...object.stated }, item, [...path, key, ...(field.form === "rows" ? [index] : [])]);
            if (found !== undefined) return found;
        }
    }
    return undefined;
}
