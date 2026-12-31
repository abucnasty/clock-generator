/** Plain data compared and copied by value, with a property that is present but undefined told apart from one that is absent */

export const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

/** Preserve property presence and ordered arrays; canonicalize only object-key order. */
export function canonical(value: unknown): string {
    if (value === undefined) return 'undefined';
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
}

export function clone<T>(value: T): T {
    if (Array.isArray(value)) return value.map(clone) as T;
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clone(child)])) as T;
    }
    return value;
}

export function equalValues(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a), other = Object.keys(b);
    return keys.length === other.length && keys.every(key => own(b, key)
        && equalValues((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** A copy of a value without each property of the name, at every depth */
export function without(value: unknown, key: string): unknown {
    if (Array.isArray(value)) return value.map(item => without(item, key));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key).map(([name, child]) => [name, without(child, key)]));
}
