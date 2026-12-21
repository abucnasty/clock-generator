/** JSON of a value with the keys of its objects sorted, so that key order does not count */
export function sortedJson(value: unknown): string | undefined {
    return JSON.stringify(value, (_key, v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
            : v,
    );
}
