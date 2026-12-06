import type { CoreAssets } from './types';

let assets: Promise<CoreAssets> | undefined;

/** Compile the simulator once and share it across workers. A later attempt can retry a failed load. */
export function generationCore(): Promise<CoreAssets> {
    assets ??= import('./coreModule').then(({ loadCoreAssets }) => loadCoreAssets()).catch((error: unknown) => {
        assets = undefined;
        throw new Error(`Failed to load the simulator: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    });
    return assets;
}
