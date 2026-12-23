/** Node's file reading and environment, which the page's code does not have the types of: the tests run in Node 22 or later */
const { process } = globalThis as unknown as {
    process: {
        cwd(): string;
        env: Record<string, string | undefined>;
        getBuiltinModule(name: 'node:fs'): { existsSync(file: string): boolean; readFileSync(file: string): Uint8Array<ArrayBuffer> };
        getBuiltinModule(name: 'node:path'): { resolve(...paths: string[]): string };
    };
};
const { existsSync, readFileSync } = process.getBuiltinModule('node:fs');
const { resolve } = process.getBuiltinModule('node:path');

const local_wasm = process.env.CLOCK_CORE_WASM;
const file = local_wasm
    ? resolve(process.cwd(), local_wasm)
    : `${process.cwd()}/src/worker/core/engine_wasm_session.wasm`;

if (!existsSync(file)) {
    const command = local_wasm ? 'npm run build:core:local' : 'npm run build:core';
    throw new Error(`The simulator WASM is missing at ${file}. Build it with ${command}.`);
}

export const core_module = new WebAssembly.Module(readFileSync(file));
export const core_assets = { module: core_module };
