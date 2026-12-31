/** What refers to the entities of a blueprint. This file loads no zod, since the edits of the page use it. */
import { isRecord, type FieldPath } from "../entities/record/refusal";
import type { WrongValue } from "./rest";

type Json = Record<string, unknown>;

export const isList = (value: unknown): value is unknown[] => Array.isArray(value);

/**
 * The lists of a blueprint or a head without what refers to an entity that is not there, and each such reference with its path.
 * A row that is wrong in another way counts too, also in `blueprint_rest`: a later entity could get the number that it names.
 */
export function keepReferences<Lists extends object>(lists: Lists, isThere: (entity_number: number) => boolean, at: FieldPath = []): { kept: Lists; missing: WrongValue[] } {
    const missing: WrongValue[] = [];
    const isKept = (value: unknown, path: FieldPath): boolean => {
        if (!Number.isInteger(value) || isThere(value as number)) return true;
        missing.push({ path, value });
        return false;
    };
    const keepWire = (wire: unknown, path: FieldPath): unknown[] =>
        // both ends, so that each missing one is told
        !isList(wire) || [0, 2].filter(end => isKept(wire[end], [...path, end])).length === 2 ? [wire] : [];
    const keepCoupling = (row: unknown, path: FieldPath): unknown[] => {
        if (!isRecord(row)) return [row];
        const gone = ["stock", "front", "back"].filter(key => !isKept(row[key], [...path, key]));
        return gone.includes("stock") ? [] : [Object.fromEntries(Object.entries(row).filter(([key]) => !gone.includes(key)))];
    };
    const keepSchedule = (row: unknown, path: FieldPath): unknown[] => {
        if (!isRecord(row) || !isList(row.locomotives)) return [row];
        const locomotives = row.locomotives.filter((locomotive, index) => isKept(locomotive, [...path, "locomotives", index]));
        // a schedule that has lost all its trains goes, and one that the blueprint gives to no train stays
        return locomotives.length === 0 && row.locomotives.length > 0 ? [] : [{ ...row, locomotives }];
    };
    /** A row and what stands in its own rest */
    const keepRow = (keep: typeof keepWire) => (row: unknown, path: FieldPath): unknown[] => keep(row, path).flatMap(kept => {
        if (!isRecord(kept) || !isRecord(kept.blueprint_rest)) return [kept];
        return keep(kept.blueprint_rest, [...path, "blueprint_rest"]).map(blueprint_rest => ({ ...kept, blueprint_rest }));
    });
    const keepLists = (from: Json, path: FieldPath): Json => {
        const kept = { ...from };
        for (const [key, keep] of [["wires", keepWire], ["stock_connections", keepCoupling], ["schedules", keepSchedule]] as const) {
            const list = from[key];
            if (isList(list)) kept[key] = list.flatMap((row, index) => keepRow(keep)(row, [...path, key, index]));
        }
        return kept;
    };
    const kept = keepLists(lists as Json, at);
    if (isRecord(kept.blueprint_rest)) {
        const rest = kept.blueprint_rest;
        // an empty list has no place in the rest
        kept.blueprint_rest = Object.fromEntries(Object.entries(keepLists(rest, [...at, "blueprint_rest"])).filter(([key, value]) => !isList(value) || value.length > 0 || value === rest[key]));
    }
    return { kept: kept as Lists, missing };
}
