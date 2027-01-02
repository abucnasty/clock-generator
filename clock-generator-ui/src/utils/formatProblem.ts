import { BUILD_FORMAT, buildFormatOf, type BuildFormat } from 'clock-generator/light';

// Why the page does not open a build for its `format`, and the sentence that says so. The library, an opened file, a paste
// and the worker all ask here.

export type FormatProblem = Extract<BuildFormat, { kind: 'refused' }>['problem'];

/** Why the page does not open a build: as the engine says, or it is saved as its rows (`form`), which the command line still reads */
export type BuildProblem = FormatProblem | 'form';

/** Why a saved text is not opened: its format, it is no build at all (`damaged`), or the reader refuses it (`unreadable`) */
export type SavedTextProblem = BuildProblem | 'damaged' | 'unreadable';

/** What the engine says of the format; null when it has a reader: a configuration, or a build of the Layout view */
export function formatProblemOf(value: unknown): FormatProblem | null {
    const format = buildFormatOf(value);
    return format.kind === 'refused' ? format.problem : null;
}

/** Why the page does not open a build, by its format alone, before any of its parts is looked at; null for a build of the Layout view */
export function buildProblemOf(value: unknown): BuildProblem | null {
    return buildFormatOf(value).kind === 'configuration' ? 'form' : formatProblemOf(value);
}

/** The same for a saved text. Null says only that its format is right: the worker reads the rest. */
export function savedTextProblem(text: string): Exclude<SavedTextProblem, 'unreadable'> | null {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return 'damaged';
    }
    return typeof value !== 'object' || value === null || Array.isArray(value) ? 'damaged' : buildProblemOf(value);
}

/** What is said of this build alone, before what the user can do; null when its problem has only the general words */
export function formatSentence(value: unknown): string | null {
    const format = buildFormatOf(value);
    if (format.kind !== 'refused' || format.problem === 'old') return null;
    // the page is made newer by a reload, so it says so in words of its own
    return format.problem === 'newer'
        ? `This build was made by a newer version of the site: it has format ${(value as { format: string | number }).format}, and this page opens formats up to ${BUILD_FORMAT}.`
        : format.reason;
}

/** The same for a saved text; null also for a text that is no JSON */
export function formatSentenceOfText(text: string): string | null {
    try {
        return formatSentence(JSON.parse(text));
    } catch {
        return null;
    }
}
