/** Node's file reading, which the page's code does not have the types of: the tests run in Node 22 or later */
const { readFileSync } = (globalThis as unknown as { process: { getBuiltinModule(name: 'node:fs'): { readFileSync(file: URL): Uint8Array<ArrayBuffer> } } })
    .process.getBuiltinModule('node:fs');

/** The Rust core's module as the site's build ships it, compiled once, as the page's main thread compiles it */
export const coreModule = new WebAssembly.Module(readFileSync(new URL('../worker/core/engine_wasm_session.wasm', import.meta.url)));
