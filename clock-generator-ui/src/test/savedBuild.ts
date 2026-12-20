import { readSavedConfig, withSavedFormat } from '@/features/configuration/build/savedBuild';

/** A saved build's text as the worker's 'saved-config' check takes it; null if it is not a build (`readSavedConfig`) */
export function readSavedBuild(stored: string): unknown {
    const form = readSavedConfig(stored);
    return form === null ? null : withSavedFormat(stored, form);
}
