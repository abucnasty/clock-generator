/** JSON of a value with the keys of its objects sorted, so that key order does not count; `omit` drops matching keys at every depth */
export function sortedJson(value: unknown, omit?: readonly string[]): string | undefined {
    return JSON.stringify(value, (key, v: unknown) => {
        if (omit?.includes(key)) return undefined;
        return v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
            : v;
    });
}
