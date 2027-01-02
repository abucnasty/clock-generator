import { readSavedConfig } from '@/features/configuration/build/savedBuild';

/** `form`, read from the saved `text`, as the worker's 'saved-config' check takes it: with the `format` the text holds */
function withSavedFormat(text: string, form: object): unknown {
    let format: unknown;
    try {
        format = (JSON.parse(text) as { format?: unknown }).format;
    } catch {
        format = undefined;
    }
    return format === undefined ? form : { format, ...form };
}

/** A saved build's text as the worker's 'saved-config' check takes it; null if it is not a build (`readSavedConfig`) */
export function readSavedBuild(stored: string): unknown {
    const form = readSavedConfig(stored);
    return form === null ? null : withSavedFormat(stored, form);
}
