/**
 * What a test file can leave behind in its process: read before and after each file of the project `unit-shared`, whose files share
 * their processes (tests/shared-process.setup.ts).
 */
import Module from 'node:module';
import path from 'node:path';
import { types } from 'node:util';

const dist = path.resolve(__dirname, '../dist') + path.sep;

/** The top-level variables and the exports of a built module, by name, as they are now */
type Variables = () => Record<string, unknown>;
const engine_modules = new Map<string, Variables>();

/**
 * The names that the code of a built module declares at its top level, without its imports. A function is not among them: what a
 * module exports is read from its exports. A name inside a text of several lines can be found too, so a reader has to ask whether it exists.
 */
const declaredIn = (code: string) => [...code.matchAll(/^(?:let|const|class) (\w+)(?! = (?:__import\w+\()?require\()/gm)].map(match => match[1]);

/** A module's own exports: what it hands on from another module is an accessor, and is read there */
const ownExports = (exports: object) => Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(exports))
    .flatMap(([name, property]) => 'value' in property ? [[name, property.value as unknown]] : []));

/** Lets processState() read the variables of each module that Node loads from dist/ from now on: a function is added after its code */
export function watchEngineModules(): void {
    type Compile = (this: { exports: object; variables?: Variables }, code: string, file: string, ...rest: unknown[]) => unknown;
    const loader = Module.prototype as unknown as Record<'_compile', Compile>;
    const compile = loader._compile;
    loader._compile = function (code, file, ...rest) {
        if (!file.startsWith(dist)) return compile.call(this, code, file, ...rest);
        const read = declaredIn(code).map(name => `${name}: typeof ${name} === "undefined" ? undefined : ${name}`).join(', ');
        const result = compile.call(this, `${code}\n;module.variables = () => ({ ${read} });`, file, ...rest);
        const declared = this.variables!;
        delete this.variables;
        engine_modules.set(path.relative(dist, file).split(path.sep).join('/'), () => ({ ...declared(), ...ownExports(this.exports) }));
        return result;
    };
}

const identities = new WeakMap<object, number>();
let last_identity = 0;
function identityOf(value: object): number {
    const known = identities.get(value) ?? ++last_identity;
    identities.set(value, known);
    return known;
}

/** Objects that cannot change: they count by identity alone */
const frozen = new WeakSet<object>();

/** Freezes a tree of plain objects and arrays. A write to it then throws where it is made */
export function freezeAll<T>(tree: T): T {
    if (tree === null || typeof tree !== 'object' || frozen.has(tree)) return tree;
    frozen.add(Object.freeze(tree));
    Object.values(tree).forEach(freezeAll);
    return tree;
}

/** The members every function has. A function with no others, and with nothing on its prototype, counts by identity alone */
const plain_members = new Set<PropertyKey>(['length', 'name', 'prototype', 'arguments', 'caller']);
const isPlainFunction = (value: object) => Reflect.ownKeys(value).every(key => plain_members.has(key))
    && Reflect.ownKeys((value as { prototype?: object }).prototype ?? {}).every(key => key === 'constructor');

/**
 * A text for a value and all it holds, which changes when any of it does. `seen` has the objects that are written out already: each
 * counts for the first name that reaches it. The entries of a WeakMap, a closure and a private field cannot be read.
 */
function contentOf(value: unknown, seen: Set<object>): string {
    const parts: string[] = [];
    const add = (part: unknown): void => {
        if (part === null || (typeof part !== 'object' && typeof part !== 'function')) {
            parts.push(typeof part, Object.is(part, -0) ? '-0' : String(part));
            return;
        }
        parts.push(`#${identityOf(part)}`);
        // a schema of zod works out its parts when they are first asked for
        if (seen.has(part) || frozen.has(part) || '_zod' in part || (typeof part === 'function' && isPlainFunction(part))) return;
        seen.add(part);
        if (types.isMap(part)) part.forEach((item, key) => { add(key); add(item); });
        if (types.isSet(part)) part.forEach(add);
        if (types.isDate(part)) add(part.getTime());
        for (const key of Reflect.ownKeys(part)) {
            const property = Object.getOwnPropertyDescriptor(part, key)!;
            parts.push(String(key));
            if ('value' in property) add(property.value);
            else [property.get, property.set].forEach(accessor => parts.push(accessor ? `#${identityOf(accessor)}` : '-'));
        }
        parts.push('}');
    };
    add(value);
    return parts.join('\n');
}

/** The members of an object, by identity: enough to see that a global function was replaced */
const membersOf = (value: object) => Reflect.ownKeys(value).map(key => {
    const { value: member, get, set } = Object.getOwnPropertyDescriptor(value, key)!;
    return [key, ...[member, get, set].map(it => it !== null && (typeof it === 'object' || typeof it === 'function') ? `#${identityOf(it)}` : String(it))].map(String).join(' ');
}).join('\n');

/** What Vitest itself sets anew for each file */
const of_vitest = /^(__vitest|VITEST)/i;

export type ProcessState = ReadonlyMap<string, string>;

/**
 * The state of this process that the next test file would find, by a name for each part. The variables in `left_out` are not read,
 * nor is what only they hold: a timer, a file and a process cannot be seen here either (tests/ci/shared-tests.test.ts).
 */
export function processState(left_out: ReadonlySet<string> = new Set()): ProcessState {
    const state = new Map<string, string>([['the working folder', process.cwd()]]);
    for (const [name, value] of Object.entries(process.env)) if (!of_vitest.test(name)) state.set(`the environment variable ${name}`, value!);
    for (const event of process.eventNames()) state.set(`the listeners of the process to ${String(event)}`, String(process.listenerCount(event)));
    for (const name of Object.getOwnPropertyNames(globalThis)) {
        if (of_vitest.test(name)) continue;
        const property = Object.getOwnPropertyDescriptor(globalThis, name)!;
        const value: unknown = property.value;
        if (value === null || (typeof value !== 'object' && typeof value !== 'function') || value === globalThis) {
            state.set(`the global ${name}`, `${String(value === globalThis ? 'itself' : value)} ${property.get ? identityOf(property.get) : ''}`);
            continue;
        }
        const { prototype } = value as { prototype?: unknown };
        state.set(`the global ${name}`, `#${identityOf(value)}\n${membersOf(value)}\n${prototype !== null && typeof prototype === 'object' ? membersOf(prototype) : ''}`);
    }
    // after the loop: Node adds some globals when others are read
    state.set('the names of the globals', Reflect.ownKeys(globalThis).map(String).filter(name => !of_vitest.test(name)).sort().join('\n'));
    const seen = new Set<object>();
    for (const [file, variables] of engine_modules) {
        for (const [variable, value] of Object.entries(variables())) {
            const name = `${variable} in dist/${file}`;
            if (!left_out.has(name)) state.set(name, contentOf(value, seen));
        }
    }
    return state;
}

/** The names in which two states differ */
export const changesOf = (before: ProcessState, after: ProcessState) =>
    [...new Set([...before.keys(), ...after.keys()])].filter(name => before.get(name) !== after.get(name));
