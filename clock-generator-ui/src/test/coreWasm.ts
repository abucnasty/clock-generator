import radius from '../../../clock-generator-core/data/pickup-radius.json?raw';
/** Node's file reading and environment, which the page's code does not have the types of: the tests run in Node 22 or later */
const { process } = globalThis as unknown as {
    process: {
        cwd(): string;
        getBuiltinModule(name: 'node:fs'): { existsSync(file: string): boolean; readFileSync(file: string): Uint8Array<ArrayBuffer> };
    };
};
const { existsSync, readFileSync } = process.getBuiltinModule('node:fs');

const file = `${process.cwd()}/src/worker/core/engine_wasm_session.wasm`;

if (!existsSync(file)) throw new Error('The simulator WASM is missing. Build it with npm run build:core.');

export const coreModule = new WebAssembly.Module(readFileSync(file));
export const coreAssets = { module: coreModule, radius };
