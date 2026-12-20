import { useState } from 'react';
import { changedFields } from '../utils/inserterDraft';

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
