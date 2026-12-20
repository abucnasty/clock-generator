/** Omitted fields stay untouched. An explicit undefined removes a setting. */
export function applyFields<T extends object>(row: T, patch: Partial<T>): T {
    const next = { ...row, ...patch };
    for (const key of Object.keys(patch) as (keyof T)[]) if (patch[key] === undefined) delete next[key];
    return next;
}
