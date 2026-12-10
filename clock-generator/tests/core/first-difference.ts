// The first difference of two answers by value, for the tests that compare answers of the core (frozen-answers.test.ts)

/** The first difference of two decoded values by its path, or undefined where they are the same value (`sameCodecValue`'s rule) */
export function firstDifference(a: unknown, b: unknown, at = '$'): string | undefined {
    if (Object.is(a, b) || (typeof a === 'function' && typeof b === 'function')) return undefined;
    const shown = (x: unknown) => (typeof x === 'number' || x === undefined ? String(x) : JSON.stringify(x)?.slice(0, 80));
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return `${at}: ${shown(a)} against ${shown(b)}`;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b)) return `${at}: an array against no array`;
        for (let index = 0; index < Math.min(a.length, b.length); index++) {
            const found = firstDifference(a[index], b[index], `${at}[${index}]`);
            if (found !== undefined) return found;
        }
        return a.length === b.length ? undefined : `${at}: length ${a.length} against ${b.length}`;
    }
    if (a instanceof Map || b instanceof Map || a instanceof Set || b instanceof Set) {
        if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return `${at}: ${a.constructor.name} against ${b.constructor.name}`;
        return firstDifference([...(a as Map<unknown, unknown>).entries()], [...(b as Map<unknown, unknown>).entries()], `${at}<${a.constructor.name}>`);
    }
    const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
    for (const key of Object.keys(x)) if (!Object.prototype.hasOwnProperty.call(y, key)) return `${at}.${key}: only in the frozen answer`;
    for (const key of Object.keys(y)) if (!Object.prototype.hasOwnProperty.call(x, key)) return `${at}.${key}: only in the answer now`;
    for (const key of Object.keys(x)) {
        const found = firstDifference(x[key], y[key], `${at}.${key}`);
        if (found !== undefined) return found;
    }
    return undefined;
}
