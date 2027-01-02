import { canonicalRate, type ItemRef } from 'clock-generator/light';
import { itemTitle } from './buildLibrary';
import type { ConfigFormData } from './configForm/formData';
import type { MessageInput } from './messages';
import type { ExampleBuild } from './exampleBuilds';

// Every text of the Undo messages, so that the copy changes in one place. An Undo message has no timer: it stays until
// the build is edited, another action offers Undo, or it is closed. The notice after it has one.
const UNDO_NOTICE_DURATION_MS = 8_000;
const UNDO_LABEL = 'Undo';
export const UNDO_RESET_MESSAGE = 'Build reset.';
export const UNDO_EMPTY_LAYOUT_MESSAGE = 'Empty layout opened.';
export const UNDO_IMPORT_MESSAGE = 'Build file opened.';
/** Read out when an editing dialog opening takes the offer away */
export const UNDO_WITHDRAWN_MESSAGE = 'Undo is no longer offered.';
/** Read out after an Undo message: the key that undoes too, on a Mac and elsewhere */
export const UNDO_KEY_HINT = { mac: 'Or press Cmd+Z to undo.', other: 'Or press Ctrl+Z to undo.' };
/** The same keys, for the Undo button's `aria-keyshortcuts` */
const UNDO_KEY_SHORTCUTS = 'Control+Z Meta+Z';

/**
 * What one Undo message is about. `before` is the form when it was made; `snapshot` is that form when the message
 * offers Undo, and null when it does not (before the saved build is loaded, or the notice after an Undo). `settled`
 * records that the action has been observed, even if another build has identical values.
 */
export interface UndoEntry {
    id: number;
    message: string;
    before: ConfigFormData;
    snapshot: ConfigFormData | null;
    settled: boolean;
}

export function createUndoEntry(id: number, message: string, before: ConfigFormData, can_undo: boolean): UndoEntry {
    return { id, message, before, settled: false, snapshot: can_undo ? before : null };
}

/** Equal by value: a field that commits on blur may give a new object with the same values */
export function sameForm(a: ConfigFormData, b: ConfigFormData): boolean {
    // the rows of a build saved as its entities follow from it, and can still be on their way
    if (a._layout !== undefined || b._layout !== undefined) {
        return a._layout?.build === b._layout?.build || JSON.stringify(a._layout?.build) === JSON.stringify(b._layout?.build);
    }
    return a === b || JSON.stringify(canonicalRate(a)) === JSON.stringify(canonicalRate(b));
}

/**
 * The message of an entry: with Undo and no timer while it offers Undo, or a notice for 8 seconds. Its hint names the
 * Undo key; `onClose` hears when it goes, and `returnFocus` says where focus goes from inside it.
 */
export function undoMessageInput(
    entry: UndoEntry,
    { hint, onUndo, onClose, returnFocus }: { hint: string; onUndo: () => void; onClose: () => void; returnFocus: () => HTMLElement | null },
): MessageInput {
    const can_undo = entry.snapshot !== null;
    return {
        severity: 'info',
        text: entry.message,
        duration_ms: can_undo ? null : UNDO_NOTICE_DURATION_MS,
        action: can_undo ? { label: UNDO_LABEL, onClick: onUndo, key_shortcuts: UNDO_KEY_SHORTCUTS } : undefined,
        hint: can_undo ? hint : undefined,
        onClose,
        returnFocus,
    };
}

/**
 * The form an Undo puts back, and the message that follows it (none: an Undo of Import, Paste or Reset brings the
 * clocks back with the build, by its key); null for an entry without Undo
 */
export function undoOutcome(entry: UndoEntry): { form: ConfigFormData; next: UndoEntry | null } | null {
    if (entry.snapshot === null) {
        return null;
    }
    return { form: entry.snapshot, next: null };
}

/** The Undo message after an example replaced the build: "Example loaded: Logistic science pack." */
export function exampleUndoMessage(example: Pick<ExampleBuild, 'item'>, name: (item: ItemRef) => string): string {
    return `Example loaded: ${itemTitle(example.item, name)}.`;
}

/** "3 machines", "1 machine" */
export const countOf = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
