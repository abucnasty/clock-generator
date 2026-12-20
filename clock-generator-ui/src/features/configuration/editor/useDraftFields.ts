import { useState } from 'react';
import { sortedJson } from '../../../utils/sortedJson';

/** Keep just the settings edited in this opening. Once the row catches up, future refreshes own that setting again. */
export function useDraftFields<T extends object>(saved: T | null, opening: string | null) {
    const [pending, setPending] = useState<{ opening: string | null; fields: Partial<T> }>({ opening, fields: {} });
    const fields = pending.opening === opening ? pending.fields : {};
    const edits = saved ? changedFields(fields, saved) : {};
    if (pending.opening !== opening || Object.keys(edits).length !== Object.keys(fields).length) {
        setPending({ opening, fields: edits });
    }
    const update = (patch: Partial<T>) => setPending(previous => ({ opening, fields: { ...previous.fields, ...patch } }));
    const replace = (patch: Partial<T>) => setPending({ opening, fields: patch });
    return { fields, update, replace };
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
