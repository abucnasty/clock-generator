/**
 * The main thread's side of the Rust core's switch (coreTally.ts): what the address asks for, and the core for the
 * generation pool's workers. With no `core` in the address, neither loads anything.
 */
import type { CoreAssets } from './types';
import { CORE_LOG_PREFIX, coreSwitchOf, type CoreSwitch } from './coreTally';

/** The switch of the Rust core in the address; null, as on every page that names none, leaves it all out */
export function coreSwitch(): CoreSwitch | null {
    return coreSwitchOf(globalThis.location?.search ?? '');
}

let coreAssets: Promise<CoreAssets | null> | null = null;

/**
 * The Rust core for the generation pool's workers: null unless `?core=on`, and then loaded and compiled once, on the first
 * call. A core that fails to load is null as well: the workers then make every run in TypeScript, and the console says why.
 * The query worker and the timeline workers are never given it.
 */
export function generationCore(): Promise<CoreAssets | null> | null {
    if (coreSwitch() !== 'on') return null;
    coreAssets ??= (async () => {
        const started = performance.now();
        try {
            const { loadCoreAssets } = await import('./coreModule');
            const assets = await loadCoreAssets();
            console.info(`${CORE_LOG_PREFIX} ${JSON.stringify({ loaded_seconds: Math.round(performance.now() - started) / 1000 })}`);
            return assets;
        } catch (error) {
            console.warn(`${CORE_LOG_PREFIX} ${JSON.stringify({ not_loaded: error instanceof Error ? error.message : String(error) })}`);
            return null;
        }
    })();
    return coreAssets;
}
