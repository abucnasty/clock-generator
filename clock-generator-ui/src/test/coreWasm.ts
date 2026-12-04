/** Node's file reading and environment, which the page's code does not have the types of: the tests run in Node 22 or later */
const { process } = globalThis as unknown as {
    process: {
        env: Record<string, string | undefined>;
        getBuiltinModule(name: 'node:fs'): { existsSync(file: URL): boolean; readFileSync(file: URL): Uint8Array<ArrayBuffer> };
    };
};
const { existsSync, readFileSync } = process.getBuiltinModule('node:fs');

const file = new URL('../worker/core/engine_wasm_session.wasm', import.meta.url);

/**
 * Why the core's tests skip, or undefined: the module is built from clock-generator-core by `npm run build:core`, which
 * needs Rust. CI builds it before the tests, so there a missing module fails instead of skipping.
 */
export const coreMissing = existsSync(file) ? undefined : 'the Rust core is not built: `npm run build:core` builds it (clock-generator-core/README.md)';
if (coreMissing !== undefined && process.env.CI) throw new Error(coreMissing);

/** The Rust core's module as the site's build ships it, compiled once, as the page's main thread compiles it */
export const coreModule = coreMissing === undefined ? new WebAssembly.Module(readFileSync(file)) : undefined;
