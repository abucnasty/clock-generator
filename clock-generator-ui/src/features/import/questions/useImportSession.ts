import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ImportInputs, ImportQuestion } from 'clock-generator/browser';
import type { ItemRef } from 'clock-generator/light';
import {
    advance, blockingDraftKeys, canGoBack, draftKey, goBack, jump, nextStop, openVisit, reconcileSeen, sessionRows, withLanesSeenElsewhere, stopsOf, updateVisit, withDraft, withoutDraft,
    type DraftStore, type RateDraft, type SessionSource, type Stop,
} from '@/utils/importSessionModel';
import { pictureOf } from '@/utils/questionLayoutFeed';
import type { PastedBlueprint } from '@/worker/types';

const NO_ROWS: ReadonlyMap<string, ImportQuestion> = new Map();
const NO_KEYS: readonly string[] = [];

const sameRows = (a: ReadonlyMap<string, ImportQuestion>, b: ReadonlyMap<string, ImportQuestion>) =>
    a.size === b.size && [...a].every(([key, question]) => b.get(key) === question);

interface UseImportSessionArgs {
    pasted: PastedBlueprint;
    answers: ImportInputs['answers'];
    /** The selection the rows belong to: the rows of each selection are kept apart and come back with it */
    selection_key: string;
    /** The paste the rate entries belong to */
    paste_key: string;
    /** Where the dialog starts: the scope where sections or products are offered, else the first open subject, else Ready */
    starts_at_scope: boolean;
    /** The number of rate fields whose kept entry keeps Import off; 0 once the session is gone */
    onRateDraftsChange?: (count: number) => void;
    /**
     * Takes away answers whose question no longer applies (its belt, drill, entrance or lane item is gone, or its supply lane
     * left this selection), so the next ask does not send them
     */
    onStaleAnswers?: (keys: readonly string[]) => void;
    /** The setpoint's copies the import is asked with: at one, no belt is shared and a sharing answer is dropped */
    copies?: number;
}

/**
 * The confirm dialog's session over the import's replies: the shown questions kept per selection and reconciled with each
 * reply, the one table of keys, the stops Next visits, the visits Back returns to and the rate entries kept per field.
 * Nothing here answers a question or moves on its own: a move is the user's.
 */
export function useImportSession({ pasted, answers, selection_key, paste_key, starts_at_scope, copies, onRateDraftsChange, onStaleAnswers }: UseImportSessionArgs) {
    const picture = pictureOf(pasted);
    const source: SessionSource = {
        layout: pasted.layout, belts: pasted.belts, questions: pasted.questions, selection: pasted.selection ?? null,
        picture: { layout: picture.layout, belts: picture.belts },
    };
    const [seen_by, setSeenBy] = useState<ReadonlyMap<string, ReadonlyMap<string, ImportQuestion>>>(new Map());
    const own = seen_by.get(selection_key) ?? NO_ROWS;
    const seen = withLanesSeenElsewhere(own, seen_by.values(), source, answers);
    const [supplies_by, setSuppliesBy] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
    const supplies = supplies_by.get(selection_key) ?? NO_KEYS;
    const { seen: reconciled, stale } = reconcileSeen(seen, source, answers, supplies, copies);
    const kept = sameRows(reconciled, own) ? own : reconciled;
    if (kept !== own) setSeenBy(new Map(seen_by).set(selection_key, kept));
    const supplies_now = (source.selection?.lanes ?? []).flatMap(lane => lane.supply_key === undefined ? [] : [lane.supply_key]);
    if (supplies_now.join() !== supplies.join()) setSuppliesBy(new Map(supplies_by).set(selection_key, supplies_now));
    // the stale keys are found in the one render that reconciles the rows; each list of them is passed on once, after it
    const [dropping, setDropping] = useState<readonly string[]>(NO_KEYS);
    const [last_stale, setLastStale] = useState('');
    const stale_text = stale.join('\0');
    if (stale_text !== last_stale) {
        setLastStale(stale_text);
        if (stale.length > 0) setDropping(stale);
    }
    const passed = useRef(dropping);
    useEffect(() => {
        if (dropping === passed.current) return;
        passed.current = dropping;
        onStaleAnswers?.(dropping);
    }, [dropping, onStaleAnswers]);
    const rows = sessionRows(source, kept, answers);

    const [drafts, setDrafts] = useState<DraftStore>(new Map());
    const context = useMemo(() => ({ paste: paste_key, scope: selection_key }), [paste_key, selection_key]);
    const blocking_drafts = blockingDraftKeys(drafts, context, rows);
    const draft_count = blocking_drafts.length;
    useEffect(() => { onRateDraftsChange?.(draft_count); }, [draft_count, onRateDraftsChange]);
    useEffect(() => () => onRateDraftsChange?.(0), [onRateDraftsChange]);
    const draftOf = useCallback((key: string, item: ItemRef | null): RateDraft | null => drafts.get(draftKey(context, key, item)) ?? null, [drafts, context]);
    const setDraft = useCallback((key: string, item: ItemRef | null, draft: RateDraft | null) =>
        setDrafts(store => draft === null ? withoutDraft(store, context, key, item) : withDraft(store, context, key, item, draft)), [context]);

    const stops = stopsOf(rows, blocking_drafts);
    const [navigation, setNavigation] = useState(() => openVisit(starts_at_scope ? { kind: 'scope' } : nextStop(stops, null)?.stop ?? { kind: 'settings' }));
    const next = nextStop(stops, navigation.current.stop);
    const current_open = stops.some(state => state.open && JSON.stringify(state.stop) === JSON.stringify(navigation.current.stop));
    return {
        source, rows, stops, blocking_drafts, navigation,
        drafts: { get: draftOf, set: setDraft },
        /** Where Next goes, and whether it waits on this stop */
        next, current_open,
        goNext: () => setNavigation(current => advance(current, stops)),
        goTo: (stop: Stop) => setNavigation(current => jump(current, stop)),
        back: canGoBack(navigation) ? () => setNavigation(goBack) : null,
        update: (patch: Parameters<typeof updateVisit>[1]) => setNavigation(current => updateVisit(current, patch)),
        first_open: nextStop(stops, null)?.stop ?? null,
    };
}
