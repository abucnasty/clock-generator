import { askEngine } from '@/worker/engineClient';
import type { RefusedText } from '@/utils/buildLibrary';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { layoutBuildOfText, layoutForm } from '@/utils/configForm/layoutForm';
import { savedTextProblem } from '@/utils/formatProblem';
import type { BuildStorage } from './savedBuild';

/**
 * The texts under the builds' keys, and the only place that writes or removes one.
 *
 * What is refused: a text that does not open, by its format alone or else by the answer of the reader in the worker.
 * Who may write to a key or remove it: this page, while the key holds nothing or a text that is known to open, since this
 * page opened it, wrote it or had it read. A text that the reader has not answered for yet is not known to open. The
 * exception is the press on Remove (`removeRefused`), and its Undo writes to an empty key only (`putBack`).
 */
export interface SavedTexts {
    /** Null when `text`, saved for `id`, opens; undefined while only the reader could tell */
    refusalOf: (id: string, text: string) => RefusedText | null | undefined;
    /** Reads a saved text as a build, and remembers the reader's answer. `failed` says nothing of the text: there was no answer. */
    check: (id: string, text: string) => Promise<CheckedText>;
    /** This page has `text` open as the build `id` */
    noteOpen: (id: string, text: string) => void;
    /** Whether the key of the build holds a text that is known not to open */
    isRefused: (id: string) => boolean;
    /** Whether the key holds nothing but what this page opened or wrote there last */
    isOwn: (id: string) => boolean;
    /** Whether the key of the build is this page's to write to or to remove right now */
    isOurs: (id: string) => boolean;
    /** Nothing is written for `kept`, where the key holds a text that does not open, and `unknown`, where the reader has not answered for it */
    write: (id: string, text: string) => 'written' | 'unchanged' | 'failed' | 'kept' | 'unknown';
    /** Undoes the last `write` for the build, whose row could not be saved: puts the text `before` it back, or leaves the key empty */
    takeBack: (id: string, before: string | null) => void;
    /** False when something stays under the key */
    remove: (id: string) => boolean;
    /** For the press on Remove: takes a refused build out and gives its text; null when it is not there or opens by now */
    removeRefused: (id: string) => string | null;
    /** For Undo of Remove, only to an empty key: `text` of the build `from`, under that id or a new one */
    putBack: (from: string, id: string, text: string) => 'written' | 'failed' | 'taken';
}

export type CheckedText =
    | { kind: 'ok'; form: ConfigFormData }
    | { kind: 'refused'; refusal: RefusedText }
    | { kind: 'failed'; problem: string };

export function savedTexts(storage: Pick<BuildStorage, 'readBuild' | 'saveBuild' | 'removeBuild'>): SavedTexts {
    // the last text of each build that is open here or was, and the last one that the reader answered for
    const open = new Map<string, string>();
    const open_before = new Map<string, string | undefined>();
    const answers = new Map<string, { text: string; refused: string | null }>();

    const refusalOf: SavedTexts['refusalOf'] = (id, text) => {
        if (open.get(id) === text) return null;
        const problem = savedTextProblem(text);
        if (problem !== null) return { problem };
        const answer = answers.get(id);
        if (answer?.text !== text) return undefined;
        return answer.refused === null ? null : { problem: 'unreadable', reason: answer.refused };
    };
    const isOurs = (id: string) => {
        const there = storage.readBuild(id);
        return there === null || refusalOf(id, there) === null;
    };
    const isRefused = (id: string) => {
        const there = storage.readBuild(id);
        return there !== null && Boolean(refusalOf(id, there));
    };
    return {
        refusalOf,
        isRefused,
        isOurs,
        isOwn: (id) => {
            const there = storage.readBuild(id);
            return there === null || there === open.get(id);
        },
        noteOpen: (id, text) => { open.set(id, text); },
        check: async (id, text) => {
            const build = layoutBuildOfText(text);
            if (build === null) return { kind: 'refused', refusal: { problem: savedTextProblem(text) ?? 'damaged' } };
            try {
                const read = await askEngine({ kind: 'layout-read', build });
                answers.set(id, { text, refused: read.kind === 'refused' ? read.reason : null });
                return read.kind === 'refused' ? { kind: 'refused', refusal: { problem: 'unreadable', reason: read.reason } }
                    : { kind: 'ok', form: layoutForm(build, read) };
            } catch (error) {
                return { kind: 'failed', problem: error instanceof Error ? error.message : 'The build could not be read.' };
            }
        },
        write: (id, text) => {
            if (!isOurs(id) && storage.readBuild(id) !== text) return isRefused(id) ? 'kept' : 'unknown';
            const outcome = storage.saveBuild(id, text);
            if (outcome !== 'failed') {
                open_before.set(id, open.get(id));
                open.set(id, text);
            }
            return outcome;
        },
        takeBack: (id, before) => {
            if (!isOurs(id)) return;
            if (before === null) storage.removeBuild(id);
            else storage.saveBuild(id, before);
            // another tab can bring the text before back, and it still opens
            const known = open_before.get(id);
            if (known !== undefined) open.set(id, known);
        },
        remove: (id) => {
            if (isOurs(id)) storage.removeBuild(id);
            return storage.readBuild(id) === null;
        },
        removeRefused: (id) => {
            const text = storage.readBuild(id);
            if (text === null || !isRefused(id)) return null;
            storage.removeBuild(id);
            return storage.readBuild(id) === null ? text : null;
        },
        putBack: (from, id, text) => {
            if (storage.readBuild(id) !== null) return 'taken';
            const answer = answers.get(from);
            if (answer?.text === text) answers.set(id, answer);
            return storage.saveBuild(id, text) === 'failed' ? 'failed' : 'written';
        },
    };
}
