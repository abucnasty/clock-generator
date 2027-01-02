/**
 * The words of the way in: the intro card and the Paste from Factorio dialog. In one place, so the copy
 * changes together (the glossary in the README: build, blueprint; never "config" or "configuration" in a sentence).
 */

export const INTRO_HEADING = 'Make a clock for your build';
export const INTRO_SENTENCE =
    'This tool makes a circuit clock that switches your inserters and mining drills on only when they have work, so your build holds the rate you want with fewer inserter wakeups.';
export const INTRO_WAYS =
    'Start with a blueprint of your build or with an example. Or put the build on a grid yourself in the Layout view, or type it into the form with Build by hand.';
export const INTRO_WAYS_LAYOUT =
    'Start with a blueprint of your build or with an example. Or put the build on a grid yourself in the Layout view.';
export const INTRO_BUTTONS = {
    paste: 'Paste from Factorio',
    example: 'Try an example',
    byHand: 'Build by hand',
    layout: 'Build in the Layout view',
    hide: 'Hide this introduction',
} as const;

export interface PastePrompt {
    severity: 'info' | 'warning' | 'error';
    text: string;
    /** Said in place of `text` where the text was read from the clipboard, not typed or from a file */
    clipboard_text?: string;
}

/** Why the clipboard gave nothing to read */
type ClipboardProblem = 'unreadable';

/** Why a pasted text is not opened: nothing in it, not JSON, a build file (opened with Open build file), or a blueprint of nothing the site reads */
type PasteProblem = 'empty' | 'not-json' | 'build-file' | 'nothing-known';

/** What the Paste from Factorio dialog says of a text that is neither a blueprint nor a build file */
export const NOT_A_BLUEPRINT_PROMPT: PastePrompt = {
    severity: 'warning',
    text: 'This text is not a blueprint. Copy a blueprint of your build in Factorio as below, then paste it again.',
    clipboard_text: 'Your clipboard does not hold a blueprint. Copy a blueprint of your build in Factorio as below, then paste it again.',
};

/** What the Paste from Factorio dialog says when the clipboard, the box or a text file gave no build, one line per reason */
export const PASTE_PROMPTS: Record<PasteProblem | ClipboardProblem, PastePrompt> = {
    unreadable: {
        severity: 'info',
        text: 'Your browser did not let this page read the clipboard. Copy a blueprint of your build in Factorio as below, then paste it into the box.',
    },
    empty: { severity: 'info', text: 'There is no text to read. Copy a blueprint of your build in Factorio as below, then paste it.',
        clipboard_text: 'Your clipboard has no text. Copy a blueprint of your build in Factorio as below, then paste it.' },
    'not-json': NOT_A_BLUEPRINT_PROMPT,
    'nothing-known': {
        severity: 'warning',
        text: 'That blueprint has no machines, inserters, belts or chests that this site knows. Copy a blueprint of your build in Factorio as below, then paste it again.',
    },
    'build-file': {
        severity: 'warning',
        text: 'That is a build file, not a blueprint. To open it, use Open build file… in the ⋮ menu.',
    },
};

/** The second way to import a blueprint: its entities stay what the build is made of */
export const PASTE_INTO_LAYOUT = {
    button: 'Edit in the Layout view',
    whole: 'The Layout view edits a whole blueprint. Select all of it, all parts and Whole build.',
    products: 'The Layout view cannot open a blueprint with more than one product yet. Import it into the form.',
    failed: 'Could not open the blueprint in the Layout view. Try again.',
} as const;

/** A sentence ends with a full stop, so the next one can follow it */
const asSentence = (text: string) => {
    const trimmed = text.trim();
    return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

export const PASTE_DIALOG = {
    title: 'Paste from Factorio',
    boxStep: 'Paste it into the box below.',
    boxLabel: 'Paste the blueprint here',
    continue: 'Continue',
    cancel: 'Cancel',
} as const;

/** A file that was opened but is not a build file this site can read; never the parser's own words */
export function openFileProblem(error: unknown): string {
    if (error instanceof SyntaxError) {
        return 'Could not open that file: it is not a build file (it does not hold JSON).';
    }
    const reason = error instanceof Error && error.message ? asSentence(error.message) : 'it is not a build file this site can read.';
    return `Could not open that file: ${reason}`;
}

/** An example that downloaded but could not be opened by the engine; never blamed on the connection */
export function exampleOpenProblem(error: unknown): string {
    if (error instanceof Error && error.message && !(error instanceof SyntaxError)) {
        return `Could not open the example: ${asSentence(error.message)}`;
    }
    return 'Could not open the example. Reload the page and try again.';
}
