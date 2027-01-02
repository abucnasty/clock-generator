import { useCallback, useEffect, useRef } from 'react';
import type { ConflictState } from '@/utils/buildLibrary';
import type { CheckedText, SavedTexts } from './savedTexts';

/** A text that another tab saved over the open build `id` */
export interface OtherTabText { id: string; text: string }

interface OtherTabTextOptions {
    texts: SavedTexts;
    /** The open build */
    id: string;
    conflict: ConflictState;
    is_loaded: boolean;
    /** `edit_waits`: an edit is to be saved over the text once it is known to open */
    onAnswer: (asked: OtherTabText, kind: CheckedText['kind'], edit_waits: boolean) => void;
}

/**
 * Has the reader read what another tab saved over the open build, since a text that does not open is never saved over.
 * Gives the function for an edit that has to wait for that answer. A check that failed says nothing of the text, so the
 * next edit asks again.
 */
export function useOtherTabText({ texts, id, conflict, is_loaded, onAnswer }: OtherTabTextOptions): (other: OtherTabText | null) => void {
    const asked_ref = useRef<OtherTabText | null>(null);
    const waits_ref = useRef<OtherTabText | null>(null);
    const ask = useCallback((asked: OtherTabText) => {
        if (asked_ref.current?.id === asked.id && asked_ref.current.text === asked.text) return;
        asked_ref.current = asked;
        const answer = texts.refusalOf(asked.id, asked.text) ? Promise.resolve({ kind: 'refused' as const }) : texts.check(asked.id, asked.text);
        void answer.then(({ kind }) => {
            if (asked_ref.current === asked) asked_ref.current = null;
            const edit_waits = waits_ref.current?.id === asked.id && waits_ref.current.text === asked.text;
            if (edit_waits) waits_ref.current = null;
            onAnswer(asked, kind, edit_waits);
        });
    }, [texts, onAnswer]);

    const other_text = conflict.status === 'none' || conflict.unreadable ? null : conflict.text;
    useEffect(() => {
        if (other_text === null || !is_loaded) return;
        const told = texts.refusalOf(id, other_text);
        if (told === undefined || told?.problem === 'unreadable') ask({ id, text: other_text });
    }, [id, other_text, is_loaded, texts, ask]);

    return useCallback((other: OtherTabText | null) => {
        waits_ref.current = other;
        if (other !== null) ask(other);
    }, [ask]);
}
