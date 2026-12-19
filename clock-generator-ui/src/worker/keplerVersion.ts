import type { Config, KeplerVersions } from 'clock-generator/browser';

export async function digest(text: string) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function versions(data: string): Promise<KeplerVersions> {
    return { engine: KEPLER_ENGINE, data: await digest(data), options: 'periodic_stock=true;default-swings',
        planning: KEPLER_PLANNING };
}

// The page never imports the simulator. Match canonicalVerificationJson, preserving ordered arrays.
export function pageKey(config: Config, versions: KeplerVersions) {
    return digest(JSON.stringify({ config, versions }, (_key, entry) =>
        entry !== null && typeof entry === 'object' && !Array.isArray(entry)
            ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry));
}
