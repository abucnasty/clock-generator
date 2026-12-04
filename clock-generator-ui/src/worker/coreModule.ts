/**
 * The Rust core for the generation workers, loaded on the main thread only where `?core=on` (coreTally.ts): this file is a
 * chunk of its own, imported when the switch is on, so the page's entry holds neither it nor the assets' addresses. The
 * module is compiled once here and given to each generation worker, with the pickup radius table the core opens its job
 * with; both are hashed assets of the build.
 */
import wasmUrl from './core/engine_wasm_session.wasm?url';
import radiusUrl from './core/pickup-radius.json?url';
import type { CoreAssets } from './types';

async function fetched(url: string): Promise<Response> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response;
}

export async function loadCoreAssets(): Promise<CoreAssets> {
    const [module, radius] = await Promise.all([
        fetched(wasmUrl).then(response => response.arrayBuffer()).then(bytes => WebAssembly.compile(bytes)),
        fetched(radiusUrl).then(response => response.text()),
    ]);
    return { module, radius };
}
