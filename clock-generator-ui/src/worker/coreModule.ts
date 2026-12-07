/** Shared simulator module served as a hashed build asset. */
import wasmUrl from './core/engine_wasm_session.wasm?url';
import type { CoreAssets } from './types';

async function fetched(url: string): Promise<Response> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response;
}

export async function loadCoreAssets(): Promise<CoreAssets> {
    const response = await fetched(wasmUrl);
    return { module: await WebAssembly.compile(await response.arrayBuffer()) };
}
