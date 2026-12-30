import type { z } from "zod";

/** Why saved data is not read: one plain sentence for the user, and the field where it is about one */
export interface Refusal { kind: "refused"; reason: string; path?: string }

export type FieldPath = readonly PropertyKey[];

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function refusal(path: FieldPath, reasonOf: (field: string) => string): Refusal {
    const field = path.map(String).join(".");
    return { kind: "refused", reason: reasonOf(field), path: field };
}

export const unknownField = (path: FieldPath) => refusal(path, field => `The build has a field that this version does not know: ${field}.`);

export const missingReason = (field: string): string => `The build does not have the field ${field}.`;

/** The path of the first field of `raw` that the parsed value does not have: a schema of the configuration drops what it does not know */
export function droppedField(raw: unknown, parsed: unknown, path: FieldPath = []): FieldPath | undefined {
    // data that is not ours, such as a blueprint, is the same object after the parse
    if (raw === parsed) return undefined;
    if (Array.isArray(raw) && Array.isArray(parsed)) {
        for (const [index, value] of raw.entries()) {
            const dropped = droppedField(value, parsed[index], [...path, index]);
            if (dropped !== undefined) return dropped;
        }
        return undefined;
    }
    if (!isRecord(raw) || !isRecord(parsed)) return undefined;
    for (const [key, value] of Object.entries(raw)) {
        const at = [...path, key];
        const dropped = Object.hasOwn(parsed, key) ? droppedField(value, parsed[key], at) : at;
        if (dropped !== undefined) return dropped;
    }
    return undefined;
}

function valueAt(value: unknown, path: FieldPath): unknown {
    return path.reduce<unknown>((at, key) => typeof at === "object" && at !== null ? (at as Record<PropertyKey, unknown>)[key] : undefined, value);
}

/** The refusal for an issue of a schema. `own_reasons` are messages of the schema that are sentences for the user; `at` is where `value` stands in the build. */
export function refusalOfIssue(value: unknown, issue: z.core.$ZodIssue, own_reasons: readonly string[] = [], at: FieldPath = []): Refusal {
    const path = [...at, ...issue.path];
    if (issue.code === "unrecognized_keys") return unknownField([...path, issue.keys[0]]);
    if (issue.code === "custom" && own_reasons.includes(issue.message)) return refusal(path, () => issue.message);
    return refusal(path, field => valueAt(value, issue.path) === undefined ? missingReason(field)
        : `The field ${field} has a wrong value.`);
}
