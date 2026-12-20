/** JSON of a value with the keys of its objects sorted, so that key order does not count */
export function sortedJson(value: unknown): string | undefined {
    return JSON.stringify(value, (_key, v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
            : v,
    );
}

/**
 * The edited fields that differ from the saved row, with their draft values. A field the draft
 * removed is there with the value undefined, so that the update removes it too.
 */
export function changedFields<T extends object>(draft: Partial<T>, saved: T, fields: readonly (keyof T)[] = Object.keys(draft) as (keyof T)[]): Partial<T> {
    return Object.fromEntries(
        fields
            .filter((key) => sortedJson(draft[key]) !== sortedJson(saved[key]))
            .map((key) => [key, draft[key]]),
    ) as Partial<T>;
}
