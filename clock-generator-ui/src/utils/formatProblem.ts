import { BUILD_FORMAT, buildFormatOf, configFormatProblem, type BuildFormat } from 'clock-generator/light';
import { REFUSES_DRAFTS } from './refusesDrafts';

// Why the page does not read a build for its `format`, and the sentence that says so. The library, an opened file, a paste,
// a share link and the worker all ask here.

export type FormatProblem = Extract<BuildFormat, { kind: 'refused' }>['problem'];

/** Null for a build that has a reader: a configuration, or a build of the Layout view (ask `isLayoutBuild` which) */
export function formatProblemOf(value: unknown): FormatProblem | null {
    if (!REFUSES_DRAFTS) return configFormatProblem(value);
    const format = buildFormatOf(value);
    return format.kind === 'refused' ? format.problem : null;
}

/** What is said of this build alone, before what the user can do; null when its problem has only the general words */
export function formatSentence(value: unknown): string | null {
    const format = REFUSES_DRAFTS ? buildFormatOf(value) : null;
    if (format?.kind !== 'refused' || format.problem === 'old') return null;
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
