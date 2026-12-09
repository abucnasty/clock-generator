/** Full structured-clone messages from the TypeScript worker at 35a53566, including the final ranking.
 * The compressed JSON tags distinguish typed columns and explicit undefined values.
 */
const { process } = globalThis as unknown as { process: {
    getBuiltinModule(name: 'node:fs'): { readFileSync(path: URL): Uint8Array };
    getBuiltinModule(name: 'node:zlib'): { gunzipSync(input: Uint8Array): Uint8Array; inflateSync(input: Uint8Array): Uint8Array };
} };
const { readFileSync } = process.getBuiltinModule('node:fs');
const { gunzipSync, inflateSync } = process.getBuiltinModule('node:zlib');

function restore(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(restore);
    if (value === null || typeof value !== 'object') return value;
    if ('$type' in value) {
        if (value.$type === 'undefined') return undefined;
        if ('values' in value && Array.isArray(value.values)) {
            if (value.$type === 'Int32Array') return Int32Array.from(value.values);
            if (value.$type === 'Uint8Array') return Uint8Array.from(value.values);
            if (value.$type === 'Uint32Array') return Uint32Array.from(value.values);
        }
        throw new Error(`Unknown reference type ${value.$type}`);
    }
    return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, restore(member)]));
}

export function generationReference(science: 'utility' | 'chemical' | 'electromagnetic'): unknown {
    const file = new URL(`./worker-reference/${science}.json.gz`, import.meta.url);
    return restore(JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(file)))));
}

/** The generator's version as a blueprint carries it: the description's "Made by Clock Generator 0.33.0" and the tag's version */
const GENERATOR_VERSION = /(Clock Generator\\?",\\?"version\\?":\\?"|Clock Generator )\d+\.\d+\.\d+/g;

/**
 * The results with each blueprint string read as its JSON text, the generator's version left out: the references keep the
 * version they were made at, and a release bumps it
 */
export function versionFree(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(versionFree);
    if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).map(([key, member]) => [key,
        key === 'blueprintString' && typeof member === 'string' ? blueprintText(member) : versionFree(member)]));
}

function blueprintText(blueprint: string): string {
    const bytes = Uint8Array.from(atob(blueprint.slice(1)), char => char.charCodeAt(0));
    return new TextDecoder().decode(inflateSync(bytes)).replace(GENERATOR_VERSION, '$1<version>');
}
