import type { ImportBuild } from 'clock-generator/browser';
import { BLUEPRINT_FAILED_PROMPT, IMPORT_CAUSE_WORDS } from './blueprintPaste';

/** A reason Import stays off, in its words; `progress` where it is a wait, not a fault */
interface ImportCause {
    code: 'failed' | 'circuit-recipe' | 'requester' | 'questions' | 'product' | 'asking' | 'geometry' | 'crossings' | 'nothing';
    text: string;
    progress: boolean;
}

/** What decides whether a paste can be imported: the preview of what Import would apply, and the state of the paste */
export interface PasteState {
    preview: { counts: readonly { replacing: boolean }[]; crossings: readonly unknown[]; geometryProblem: string | null };
    /** The setpoint row is checked and has a setpoint to write */
    writesSetpoint: boolean;
    /** A pasted blueprint's state; null for any other paste */
    blueprint: {
        questions: number;
        failed: boolean;
        asking: boolean;
        missingCircuitRecipes?: readonly number[];
        requesterBlockers?: ImportBuild['requester_blockers'];
        choosingProduct?: boolean;
    } | null;
    itemLabel?: (item: string) => string;
    /** The crossings of this preview are acknowledged */
    acknowledged: boolean;
}

/**
 * Why a paste cannot be imported yet, in the order the dialog lists them; none where Import can apply it. The dialog's
 * button, its handler and what it draws all read this one list.
 */
export function pasteBlockers({ preview, writesSetpoint, blueprint, acknowledged, itemLabel = item => item }: PasteState): ImportCause[] {
    const causes: ImportCause[] = [];
    if (blueprint?.failed) causes.push({ code: 'failed', text: BLUEPRINT_FAILED_PROMPT.text, progress: false });
    for (const number of blueprint?.missingCircuitRecipes ?? []) {
        causes.push({ code: 'circuit-recipe', text: IMPORT_CAUSE_WORDS.missingCircuitRecipe(number), progress: false });
    }
    for (const blocker of blueprint?.requesterBlockers ?? []) {
        causes.push({ code: 'requester', text: IMPORT_CAUSE_WORDS.requester(blocker, itemLabel), progress: false });
    }
    if (blueprint !== null && blueprint.questions > 0) causes.push({ code: 'questions', text: IMPORT_CAUSE_WORDS.questions(blueprint.questions), progress: false });
    if (blueprint?.choosingProduct) causes.push({ code: 'product', text: IMPORT_CAUSE_WORDS.product, progress: false });
    if (blueprint?.asking) causes.push({ code: 'asking', text: IMPORT_CAUSE_WORDS.asking, progress: true });
    if (preview.geometryProblem) causes.push({ code: 'geometry', text: preview.geometryProblem, progress: false });
    if (preview.crossings.length > 0 && !acknowledged) causes.push({ code: 'crossings', text: IMPORT_CAUSE_WORDS.crossings, progress: false });
    if (!writesSetpoint && !preview.counts.some(row => row.replacing)) causes.push({ code: 'nothing', text: IMPORT_CAUSE_WORDS.nothing, progress: false });
    return causes;
}
