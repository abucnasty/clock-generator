/** How deep a value may nest to be written: a config is a few levels deep, so more is a value that refers to itself */
const MAX_DEPTH = 64;

/**
 * What a value is, written out as a key, or null where it holds something a key cannot tell apart from another value:
 * a function, a class instance, a number that is not finite, a value that nests without end. Plain objects are written with their members in the
 * order they have (two configs that differ in it are two keys, so a hit never rests on the order not mattering), a
 * member that is undefined apart from one that is not there, and a Map or a Set in the order of its entries.
 */
export function canonicalKey(value: unknown): string | null {
    const out: string[] = [];
    return write(value, out, 0) ? out.join("") : null;
}

function write(value: unknown, out: string[], depth: number): boolean {
    switch (typeof value) {
        case "string":
            out.push(JSON.stringify(value));
            return true;
        case "boolean":
        case "undefined":
            out.push(String(value));
            return true;
        case "number":
            if (!Number.isFinite(value)) return false;
            out.push(Object.is(value, -0) ? "-0" : String(value));
            return true;
        case "object":
            return depth < MAX_DEPTH && writeObject(value, out, depth + 1);
        default:
            return false;
    }
}

function writeObject(value: object | null, out: string[], depth: number): boolean {
    if (value === null) {
        out.push("null");
        return true;
    }
    if (Array.isArray(value)) {
        out.push("[");
        for (let index = 0; index < value.length; index++) {
            if (index > 0) out.push(",");
            if (!write(value[index], out, depth)) return false;
        }
        out.push("]");
        return true;
    }
    if (value instanceof Map || value instanceof Set) {
        out.push(value instanceof Map ? "Map{" : "Set{");
        let first = true;
        for (const entry of value instanceof Map ? value.entries() : value.values()) {
            if (!first) out.push(",");
            first = false;
            if (!write(entry, out, depth)) return false;
        }
        out.push("}");
        return true;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    out.push("{");
    let first = true;
    for (const [member, entry] of Object.entries(value)) {
        if (!first) out.push(",");
        first = false;
        out.push(JSON.stringify(member), ":");
        if (!write(entry, out, depth)) return false;
    }
    out.push("}");
    return true;
}
