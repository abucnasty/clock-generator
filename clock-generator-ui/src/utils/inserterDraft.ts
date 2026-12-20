/** JSON of a value with the keys of its objects sorted, so that key order does not count */
export function sortedJson(value: unknown): string | undefined {
    return JSON.stringify(value, (_key, v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
            : v,
    );
}

/**
 * The Config tab's fields that differ in the draft from the saved inserter, with their draft values. A field the draft
 * removed is there with the value undefined, so that the update removes it too.
 */
export function changedFields<T extends object>(draft: Partial<T>, saved: T, fields: readonly (keyof T)[] = Object.keys(draft) as (keyof T)[]): Partial<T> {
    return Object.fromEntries(
        fields
            .filter((key) => sortedJson(draft[key]) !== sortedJson(saved[key]))
            .map((key) => [key, draft[key]]),
    ) as Partial<T>;
}

export const MACHINE_FIELDS = ['recipe', 'productivity', 'crafting_speed', 'prototype', '_prototype_source', 'quality', 'result_target'] as const;
export const BELT_FIELDS = ['type', 'lanes', 'strategy'] as const;
export const CHEST_FIELDS = ['type', 'storage_size', 'item_filter', 'remove_unfiltered_items'] as const;
export const DRILL_FIELDS = ['type', 'mined_item_name', 'speed_bonus', 'target'] as const;
