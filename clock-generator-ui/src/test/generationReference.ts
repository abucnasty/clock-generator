import { withFindExpectations } from './findExpectations';
import { decompressed, readCommittedJson, writeCommitted } from '../../../clock-generator/tests/committed-data.cjs';

/** The worker references (`worker-reference/`): every result the worker posts for one generation of an example, then the
 * page's choice of clock, and the example's Check. The compressed JSON tags typed columns and explicit undefined values.
 * How to refresh them: "The UI's worker references" in CONTRIBUTING.md.
 */
const { process } = globalThis as unknown as { process: {
    getBuiltinModule(name: 'node:zlib'): { inflateSync(input: Uint8Array): Uint8Array };
    getBuiltinModule(name: 'node:fs'): { readFileSync(file: string, encoding: 'utf8'): string; writeFileSync(file: string, text: string): void };
} };
const { inflateSync } = process.getBuiltinModule('node:zlib');
const fs = process.getBuiltinModule('node:fs');

/** The typed arrays `restore` reads */
const TYPED = ['Int32Array', 'Uint8Array', 'Uint32Array'];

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
    return restore(readCommittedJson(new URL(`./worker-reference/${science}.json.zst`, import.meta.url)));
}

/** The generator's version as a blueprint carries it: the description's "Made by Clock Generator <version>" and the tag's version */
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

/**
 * The tagged form `restore` reads: `undefined` and the typed arrays it knows tagged, everything else as JSON. Throws on a
 * value it could not read back: -0, NaN, an infinity, an array with a hole or with a member that is not an index, a `Map`, a `Set`, another typed array or any
 * other object that is not plain, and a plain object with a `$type` member
 */
/** Throws where a Check (the plain JSON of an answer) holds undefined in an array, which JSON would write as null */
export function checkJsonProblem(value: unknown, at = '$'): void {
    if (Array.isArray(value)) {
        value.forEach((member, index) => {
            if (member === undefined) throw new Error(`${at}[${index}]: a Check cannot hold undefined in an array`);
            checkJsonProblem(member, `${at}[${index}]`);
        });
    } else if (typeof value === 'object' && value !== null) {
        for (const [key, member] of Object.entries(value)) checkJsonProblem(member, `${at}.${key}`);
    }
}

export function frozen(value: unknown, at = '$'): unknown {
    if (value === undefined) return { $type: 'undefined' };
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || Object.is(value, -0)) throw new Error(`${at}: the reference cannot hold the number ${Object.is(value, -0) ? '-0' : value}`);
        return value;
    }
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value !== 'object') throw new Error(`${at}: the reference cannot hold a ${typeof value}`);
    if (Array.isArray(value)) {
        // JSON writes a hole as null, and `restore` would read null back
        // an index that is not own and enumerable is a hole to the reference too
        const hole = Array.from(value.keys()).find(index => !Object.prototype.propertyIsEnumerable.call(value, index));
        if (hole !== undefined) throw new Error(`${at}[${hole}]: the reference cannot hold an array with a hole`);
        // its own enumerable keys must be exactly its indices: JSON drops any other member, and structured clone keeps a
        // string-keyed one
        const extra = Reflect.ownKeys(value).find(key => Object.prototype.propertyIsEnumerable.call(value, key)
            && !(typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) && Number(key) < value.length));
        if (extra !== undefined) throw new Error(`${at}.${String(extra)}: the reference cannot hold an array member that is not an index`);
        return value.map((member, index) => frozen(member, `${at}[${index}]`));
    }
    const tag = Object.prototype.toString.call(value).slice(8, -1);
    if (ArrayBuffer.isView(value)) {
        if (!TYPED.includes(tag)) throw new Error(`${at}: the reference cannot hold a ${tag}`);
        return { $type: tag, values: Array.from(value as unknown as ArrayLike<number>) };
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new Error(`${at}: the reference cannot hold a ${tag}`);
    if ('$type' in value) throw new Error(`${at}: a member named $type would be read as a tag`);
    return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, frozen(member, `${at}.${key}`)]));
}

interface ReferenceDifference {
    path: string;
    kind: 'added' | 'removed' | 'changed';
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';

/** Two blueprint strings that differ only by the generator's version count as the same */
function sameBlueprint(at: string, old: unknown, fresh: unknown): boolean | undefined {
    if (!at.endsWith('.blueprintString') || typeof old !== 'string' || typeof fresh !== 'string') return undefined;
    return old === fresh || blueprintText(old) === blueprintText(fresh);
}

function differences(old: unknown, fresh: unknown, at: string, found: ReferenceDifference[]): ReferenceDifference[] {
    const blueprint = sameBlueprint(at, old, fresh);
    if (blueprint !== undefined) {
        if (!blueprint) found.push({ path: at, kind: 'changed' });
    } else if (isObject(old) && isObject(fresh) && Array.isArray(old) === Array.isArray(fresh)) {
        for (const key of new Set([...Object.keys(old), ...Object.keys(fresh)])) {
            const path = Array.isArray(old) ? `${at}[${key}]` : `${at}.${key}`;
            if (!Object.hasOwn(fresh, key)) found.push({ path, kind: 'removed' });
            else if (!Object.hasOwn(old, key)) found.push({ path, kind: 'added' });
            else differences(old[key], fresh[key], path, found);
        }
    } else if (!Object.is(old, fresh)) found.push({ path: at, kind: 'changed' });
    return found;
}

/**
 * The paths at which two references differ, compared in their tagged form with the browser check's equality
 * (scripts/generate-in-browser.mjs): an explicit `undefined` against a missing member is a difference, and a blueprint
 * string differs only when its text without the generator's version does
 */
export function referenceDifferences(old: unknown, fresh: unknown): ReferenceDifference[] {
    return differences(frozen(old), frozen(fresh), '$', []);
}

function merged(old: unknown, fresh: unknown, at: string): unknown {
    if (sameBlueprint(at, old, fresh) === true) return old;
    if (Array.isArray(old) && Array.isArray(fresh))
        return fresh.map((member, index) => index < old.length ? merged(old[index], member, `${at}[${index}]`) : member);
    if (!isObject(old) || !isObject(fresh) || Array.isArray(old) || Array.isArray(fresh)) return fresh;
    return Object.fromEntries(Object.entries(fresh).map(([key, member]) => [key, Object.hasOwn(old, key) ? merged(old[key], member, `${at}.${key}`) : member]));
}

/**
 * The tagged form to write in place of the reference `old`: `undefined` when `referenceDifferences` finds nothing, else
 * the fresh value with each old blueprint string kept whose text without the generator's version is the same
 */
export function refreshedReference(old: unknown, fresh: unknown): unknown {
    const before = frozen(old);
    const after = frozen(fresh);
    return differences(before, after, '$', []).length === 0 ? undefined : merged(before, after, '$');
}

/** The JSON text of `value` in the form of the file's text `oldText`: minified, or indented by two spaces with a final newline */
export function referenceText(value: unknown, old_text: string): string {
    return /^\s*[[{]\s*\n/.test(old_text) ? `${JSON.stringify(value, null, 2)}\n` : JSON.stringify(value);
}

/** The freshly made values of one example: its generation, as `generate(...).results[0]` gives it, and its Check */
export interface FreshReference {
    name: string;
    generation: unknown;
    check: unknown;
}

/** How the refresh writes: a generation reference compressed, a Check as plain text */
interface ReferenceWriter {
    committed(file: string, text: string): void;
    plain(file: string, text: string): void;
}

const file_writer: ReferenceWriter = {
    committed: (file, text) => writeCommitted(file, text),
    plain: (file, text) => fs.writeFileSync(file, text),
};

function report(file: string, found: ReferenceDifference[]): string[] {
    if (found.length === 0) return [`${file}: unchanged`];
    return [`${file}: ${found.length} difference${found.length === 1 ? '' : 's'}`, ...found.map(it => `  ${it.kind} ${it.path}`)];
}

/**
 * Compares each example's fresh values with its two files in `folder` (`<name>.json.zst` and `<name>-check.json`), and
 * writes a file only when its values changed: a generation through `refreshedReference` in the old file's text form, a
 * Check as JSON indented by two spaces. It checks every example before it writes any file, so a value the reference
 * cannot hold leaves every file as it was. Gives the lines to print: per file `unchanged`, or each path that differs
 */
export function refreshReferenceFiles(folder: string, fresh: FreshReference[], write: ReferenceWriter = file_writer): string[] {
    const printed: string[] = [];
    const writes: (() => void)[] = [];
    for (const { name, generation, check } of fresh) {
        const generation_file = `${folder}/${name}.json.zst`;
        const old_text = decompressed(generation_file);
        const old = withFindExpectations(name, restore(JSON.parse(old_text)));
        printed.push(...report(`${name}.json.zst`, referenceDifferences(old, generation)));
        const refreshed = refreshedReference(old, generation);
        if (refreshed !== undefined) {
            const text = referenceText(refreshed, old_text);
            writes.push(() => write.committed(generation_file, text));
        }

        const check_file = `${folder}/${name}-check.json`;
        const old_check: unknown = JSON.parse(fs.readFileSync(check_file, 'utf8'));
        // a Check file holds the JSON of the answer: a member whose value is undefined is not written. The answer must
        // hold nothing else that JSON would change (a hole, an array member that is not an index, -0, NaN, ...)
        frozen(check);
        checkJsonProblem(check);
        const fresh_check: unknown = JSON.parse(JSON.stringify(check));
        const found = referenceDifferences(old_check, fresh_check);
        printed.push(...report(`${name}-check.json`, found));
        if (found.length > 0) {
            const text = `${JSON.stringify(fresh_check, null, 2)}\n`;
            writes.push(() => write.plain(check_file, text));
        }
    }
    for (const it of writes) it();
    return printed;
}
