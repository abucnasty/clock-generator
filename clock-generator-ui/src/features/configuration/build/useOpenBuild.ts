import { sameItem } from 'clock-generator/light';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { buildFileName, buildKey, buildSyncBanner, buildTitles, byRecency, CANNOT_READ_BUILD_MESSAGE, classifyStorageEvent, copyName, decideBuildSync, INITIAL_BUILD_SYNC, isEditHeldByConflict, isToldOnPage, LIBRARY_KEY, newerTextOf, nextConflict, NO_CONFLICT, otherTabProblemMessage, otherTabRefusal, REFUSED_BUILD_DOWNLOAD, refusedOpenNotice, refusedStartNotice, removeBuild, renameBuild as renameIndexBuild, SAVED_AGAIN_MESSAGE, savedAsNewMessage, setBuildItem, storedBuildStatus, touchBuild, uncheckedBuildNotice, upsertBuild, type BuildMeta, type BuildSyncBanner, type BuildSyncDecision, type BuildSyncState, type ConflictState, type LibraryIndex, type UnsavedReason, UNTITLED_BUILD } from '@/utils/buildLibrary';
import { useNotify } from '@/hooks/useMessages';
import { useIncomingLoadSlot } from '@/hooks/useIncomingBuildLoad';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { emptyLayoutForm, layoutForm, readLayoutAgain, withLayoutRead } from '@/utils/configForm/layoutForm';
import { downloadText } from '@/utils/downloadText';
import type { LayoutBuild } from 'clock-generator/browser';
import type { LayoutRead } from '@/worker/layoutTypes';
import type { BuildLibrary } from '../library/libraryTypes';
import { useLayoutReads } from './useLayoutReads';
import { defaultEmptyLayout, isUntouchedForm, isUntouchedLayout, newBuildMeta, readSavedConfig, readStoredBuild, serializeConfig, uncheckedFormOf, type BuildMutationSnapshot, type LoadedBuild, type OpenBuild, type BuildStorage } from './savedBuild';
import { savedTexts, type CheckedText } from './savedTexts';
import { useOtherTabText, type OtherTabText } from './useOtherTabText';
import { useRefusedBuilds } from './useRefusedBuilds';

/**
 * The open build, its edits, and Your builds persisted through the shell's `storage` port.
 *
 * The worker reads the saved build first, so it is loaded (`is_loaded`) once that worker is up. Until then the state is
 * an empty build, nothing is saved, and `exportable_config` still reads the unchecked saved build; if there is no answer,
 * `load_error` says why. A saved build that does not open stays as it is under its id: an empty build opens under a new
 * one, and `load_notice` tells the user so. `savedTexts` has the rule for every write.
 *
 * Cross-tab events from `storage.subscribeOtherTabs` raise `library.conflict` once per episode on edits, warn on
 * deletion elsewhere, and refresh the build list without a reload.
 */
export function useOpenBuild(
    page_storage: BuildStorage,
    onBeginIncomingLoad?: () => () => void,
    emptyBuild: () => ConfigFormData = defaultEmptyLayout,
) {
    const notify = useNotify();
    // what writes or removes a build's text goes through `texts`
    const storage: Omit<BuildStorage, 'saveBuild' | 'removeBuild'> = page_storage;
    const [texts] = useState(() => savedTexts(page_storage));
    const load_slot = useIncomingLoadSlot(onBeginIncomingLoad);
    const [opened] = useState(() => storage.openLibrary(Date.now()));
    const [initial_unsaved] = useState<UnsavedReason | null>(() => storage.unsavedReason());
    // Once this page enters no-save mode, keep it latched for the page lifetime so an in-place replacement can never
    // overwrite a saved build if storage becomes readable again without a reload.
    const unsaved_reason_ref = useRef<UnsavedReason | null>(initial_unsaved);
    const [unsaved_reason, setUnsavedReason] = useState<UnsavedReason | null>(initial_unsaved);
    /** Source of truth: whether this page can save builds at all (blocked storage or a list written by a newer site). */
    const unsavedReason = useCallback((): UnsavedReason | null =>
        unsaved_reason_ref.current ?? storage.unsavedReason(), [storage]);
    const latchUnsaved = useCallback((reason: UnsavedReason) => {
        unsaved_reason_ref.current ??= reason;
        setUnsavedReason(previous => previous ?? reason);
    }, []);
    const checkUnsaved = useCallback((): UnsavedReason | null => {
        const reason = unsavedReason();
        if (reason !== null) latchUnsaved(reason);
        return reason;
    }, [unsavedReason, latchUnsaved]);
    const [stored] = useState(() => readStoredBuild(storage.readBuild(opened.active_id)));
    const [default_config] = useState(emptyBuild);
    // the build the page would open first is not read: a new untitled build opens, and the refused one stays listed
    const [start_meta] = useState(() => (stored?.refused ? newBuildMeta(crypto.randomUUID(), default_config, null, Date.now()) : null));
    const [index, setIndex] = useState(() => (start_meta === null ? opened.index : upsertBuild(opened.index, start_meta)));
    const [current, setCurrent] = useState<OpenBuild>(() => ({ id: start_meta?.id ?? opened.active_id, form: default_config, revision: 0 }));
    const [is_loaded, setIsLoaded] = useState(stored === null || stored.layout === null);
    const is_loaded_ref = useRef(is_loaded);
    const following_research_ref = useRef(stored === null || stored.layout === null);
    // why the saved config could not be checked, e.g. the engine's worker did not start
    const [load_error, setLoadError] = useState<string | null>(null);
    const [load_notice, setLoadNotice] = useState(() => (stored?.refused ? refusedStartNotice(stored.refused, stored.text) : null));
    /** Whether the page opened an empty build in place of one that it does not open */
    const [started_in_place, setStartedInPlace] = useState(start_meta !== null);
    const [refused_count, setRefusedCount] = useState(0);
    const [conflict_check_failed, setConflictCheckFailed] = useState(0);
    const [conflict, setConflictState] = useState<ConflictState>(NO_CONFLICT);
    const [banner, setBanner] = useState<BuildSyncBanner>(() =>
        initial_unsaved === null ? { kind: 'none' } : { kind: 'not-saving', reason: initial_unsaved });

    // read by the handlers and the storage listener, which may run after an await; the id is set with the state
    const id_ref = useRef(start_meta?.id ?? opened.active_id);
    const form_ref = useRef(current.form);
    const revision_ref = useRef(0);
    // the revision that this tab last loaded or tried to save: writing it again is the page's own doing, not the user's
    const written_revision_ref = useRef<number | null>(0);
    const load_intent_ref = useRef(0);
    const pending_load_ref = useRef<number | null>(null);
    // A checked startup value waits while a newer explicit load owns the decision. If that load fails, it is safe
    // to finish startup on the original owner; until then its placeholder must never be saved over the stored build.
    const initial_completion_ref = useRef<(() => void) | null>(null);
    const index_ref = useRef(index);
    const conflict_ref = useRef(conflict);
    // Single sync state derived from decideBuildSync (deleted elsewhere, conflict, storage full, unsaved edit, last read text).
    const sync_ref = useRef<BuildSyncState>({ ...INITIAL_BUILD_SYNC, last_text: start_meta ? null : stored?.text ?? null });
    // Saved form and name durably stored for `id_ref.current`; null if this build was never saved or replaced in memory.
    const saved_snapshot_ref = useRef<{ serialized: string; name: string | null } | null>(null);
    // Serialized text of an edit just held back by a conflict warning, so a blur/re-emit of the same text does not overwrite.
    const held_text_ref = useRef<string | null>(null);
    // Stored text of the conflict banner last committed to the page; a conflict raised synchronously
    // before a commit (e.g. renameBuild during Undo) must not count as already shown to the user.
    const shown_conflict_ref = useRef<string | null>(null);

    const readStoredStatus = useCallback(() => storedBuildStatus({
        stored_text: storage.readBuild(id_ref.current),
        stored_index: storage.readIndex(),
        active_id: id_ref.current,
        last_text: sync_ref.current.last_text,
        was_deleted: sync_ref.current.deleted_elsewhere,
        form_text: serializeConfig(form_ref.current),
    }), [storage]);

    /** What the browser holds for the open build right now, to compare with later: its text, and whether it is deleted */
    const storedNow = useCallback(() => JSON.stringify([id_ref.current, readStoredStatus().kind === 'gone', storage.readBuild(id_ref.current)]), [readStoredStatus, storage]);
    const toldNow = useCallback(() => (isToldOnPage(readStoredStatus(), sync_ref.current, shown_conflict_ref.current) ? storedNow() : null), [readStoredStatus, storedNow]);
    // What the last edit may replace: what was stored then, if the page had told of it. A save later than its edit writes only while that is still stored.
    const edit_over_ref = useRef<string | null>(null);
    const is_late_ref = useRef(false);

    const captureBuildMutation = useCallback((): BuildMutationSnapshot => ({
        build_id: id_ref.current, revision: revision_ref.current, form: form_ref.current, stored: toldNow(),
        name: index_ref.current.builds.find(build => build.id === id_ref.current)?.name ?? null,
    }), [toldNow]);
    // each change of the build counts a revision; the rows and numbers that the worker reads from it are no change of it
    const matchesBuildMutation = useCallback((expected: BuildMutationSnapshot): boolean =>
        expected.build_id === id_ref.current && expected.revision === revision_ref.current, []);
    /** Invalidates any in-flight explicit load and releases its loading slot, with explicit handling of parked startup completion. */
    const clearPendingLoad = useCallback((startup: 'complete' | 'discard') => {
        load_intent_ref.current++;
        pending_load_ref.current = null;
        load_slot.release();
        const complete = initial_completion_ref.current;
        initial_completion_ref.current = null;
        if (startup === 'complete') complete?.();
    }, [load_slot]);

    const commitBuildReplacement = useCallback((expected: BuildMutationSnapshot, next: ConfigFormData, beforeCommit: () => void): boolean => {
        if (!matchesBuildMutation(expected)) return false;
        // This callback runs once in the continuation, never in a replayable React updater.
        beforeCommit();
        following_research_ref.current = false;
        edit_over_ref.current = expected.stored;
        is_late_ref.current = true;
        form_ref.current = next;
        setCurrent({ id: expected.build_id, form: next, revision: ++revision_ref.current });
        clearPendingLoad('complete');
        return true;
    }, [matchesBuildMutation, clearPendingLoad]);

    // Two opens can begin on the same form revision. Only the latest intent may publish its answer.
    const beginLoad = useCallback((track = false) => {
        const intent = ++load_intent_ref.current;
        pending_load_ref.current = intent;
        if (track) load_slot.start();
        else load_slot.release();
        return { intent, owner: captureBuildMutation() };
    }, [captureBuildMutation, load_slot]);
    const isCurrentLoad = useCallback((load: ReturnType<typeof beginLoad>) =>
        load.intent === load_intent_ref.current && matchesBuildMutation(load.owner), [matchesBuildMutation]);
    const finishLoad = useCallback((load: ReturnType<typeof beginLoad>) => {
        if (load.intent !== load_intent_ref.current) return;
        pending_load_ref.current = null;
        load_slot.release();
        const complete = initial_completion_ref.current;
        initial_completion_ref.current = null;
        complete?.();
    }, [load_slot]);
    const retireLoad = useCallback(() => clearPendingLoad('complete'), [clearPendingLoad]);
    useEffect(() => () => { load_intent_ref.current++; }, []);

    const setConflict = useCallback((next: (state: ConflictState) => ConflictState) => {
        const value = next(conflict_ref.current);
        conflict_ref.current = value;
        sync_ref.current = { ...sync_ref.current, conflict: value };
        setConflictState(value);
        const next_banner = buildSyncBanner(sync_ref.current);
        if (next_banner.kind !== 'conflict' || next_banner.stored_text !== shown_conflict_ref.current) {
            shown_conflict_ref.current = null;
        }
        setBanner(next_banner);
    }, []);

    // once the page has raised its one-time not-saving banner (or a replacement said it), later edits never raise it again
    const told_not_saving_ref = useRef(initial_unsaved !== null);
    const noteNotSaving = useCallback((reason: UnsavedReason) => {
        told_not_saving_ref.current = true;
        latchUnsaved(reason);
    }, [latchUnsaved]);
    const raiseNotSavingOnce = useCallback((reason: UnsavedReason) => {
        if (told_not_saving_ref.current) return;
        told_not_saving_ref.current = true;
        setBanner({ kind: 'not-saving', reason });
    }, []);
    const applySync = useCallback((decision: BuildSyncDecision, failed: boolean) => {
        const next = failed ? decision.on_failure : decision.next;
        sync_ref.current = next;
        if (next.conflict !== conflict_ref.current) {
            conflict_ref.current = next.conflict;
            setConflictState(next.conflict);
        }
        const next_banner = buildSyncBanner(next);
        if (next_banner.kind !== 'conflict' || next_banner.stored_text !== shown_conflict_ref.current) {
            shown_conflict_ref.current = null;
        }
        setBanner(next_banner);
        if (!failed && decision.notice === 'saved-again') notify({ text: SAVED_AGAIN_MESSAGE });
    }, [notify]);

    /** The index to show: as given, with this tab's build also when it is not listed: another tab deleted it, or there was no room */
    const showIndex = useCallback((next: LibraryIndex) => {
        const id = id_ref.current;
        const own = index_ref.current.builds.find((build) => build.id === id);
        const shown = own && !next.builds.some((build) => build.id === id) ? upsertBuild(next, own) : next;
        index_ref.current = shown;
        setIndex(shown);
    }, []);

    /**
     * Changes the index as saved now (another tab may have changed it since this one read it) and saves it; leaves
     * storage and the shown index as before and returns false when the write fails. `force` saves even if unchanged.
     */
    const commitIndex = useCallback((update: (index: LibraryIndex) => LibraryIndex, { force = false } = {}): boolean => {
        const base = storage.readIndex() ?? index_ref.current;
        const next = update(base);
        if (checkUnsaved() !== null) { showIndex(next); return true; }
        const saved = (next === base && !force) || storage.writeIndex(next);
        if (saved) showIndex(next);
        return saved;
    }, [storage, checkUnsaved, showIndex]);

    /** Opens a build in this tab: the form and its id change together, and any warning about the build before goes */
    const show = useCallback((next: Omit<OpenBuild, 'revision'>, text: string | null, saved_snapshot: { serialized: string; name: string | null } | null = null) => {
        clearPendingLoad('discard');
        is_loaded_ref.current = true;
        setIsLoaded(true);
        setLoadError(null);
        id_ref.current = next.id;
        form_ref.current = next.form;
        const revision = ++revision_ref.current;
        written_revision_ref.current = text === null ? null : revision;
        const next_name = saved_snapshot !== null ? saved_snapshot.name
            : index_ref.current.builds.find(build => build.id === next.id)?.name ?? null;
        following_research_ref.current = next_name === null && isUntouchedLayout(next.form, emptyBuild());
        held_text_ref.current = null;
        shown_conflict_ref.current = null;
        sync_ref.current = { ...INITIAL_BUILD_SYNC, last_text: text };
        if (text !== null) texts.noteOpen(next.id, text);
        saved_snapshot_ref.current = saved_snapshot;
        setBanner({ kind: 'none' });
        setCurrent({ ...next, revision });
        setConflict((state) => nextConflict(state, { kind: 'switched' }));
    }, [setConflict, clearPendingLoad, emptyBuild, texts]);

    useEffect(() => {
        if (stored === null || stored.layout === null) return;
        const load = beginLoad();
        let alive = true;
        const complete = (apply: () => void) => {
            if (!alive) return;
            if (!matchesBuildMutation(load.owner)) { is_loaded_ref.current = true; setIsLoaded(true); return; }
            const finish = () => {
                if (!alive) return;
                if (!matchesBuildMutation(load.owner)) { is_loaded_ref.current = true; setIsLoaded(true); return; }
                pending_load_ref.current = null;
                apply();
            };
            if (load.intent !== load_intent_ref.current && pending_load_ref.current !== null) initial_completion_ref.current = finish;
            else finish();
        };
        const { active_id } = opened;
        void texts.check(active_id, stored.text).then(answer => complete(() => {
            if (answer.kind === 'failed') {
                console.warn('Failed to read the saved build:', answer.problem);
                setLoadError(answer.problem);
                return;
            }
            if (answer.kind === 'refused') {
                // its text stays under its id, and the empty build is saved under a new one from its first edit on
                const meta = newBuildMeta(crypto.randomUUID(), default_config, null, Date.now());
                show({ id: meta.id, form: default_config }, null);
                written_revision_ref.current = revision_ref.current;
                if (!commitIndex((saved) => upsertBuild(saved, meta))) showIndex(upsertBuild(index_ref.current, meta));
                setStartedInPlace(true);
                setLoadNotice(refusedStartNotice(answer.refusal, stored.text));
                return;
            }
            // unless the build was replaced (imported or reset) in the meantime
            if (load.owner.form === default_config && commitBuildReplacement(load.owner, answer.form, () => {})) {
                texts.noteOpen(active_id, stored.text);
                written_revision_ref.current = revision_ref.current;
                is_late_ref.current = false;
                const saved_name = opened.index.builds.find(build => build.id === active_id)?.name ?? null;
                saved_snapshot_ref.current = { serialized: serializeConfig(answer.form), name: saved_name };
                following_research_ref.current = saved_name === null && isUntouchedLayout(answer.form, emptyBuild());
            }
            is_loaded_ref.current = true;
            setIsLoaded(true);
        }));
        return () => {
            alive = false;
            initial_completion_ref.current = null;
        };
    }, [stored, default_config, opened, texts, beginLoad, matchesBuildMutation, commitBuildReplacement, show, commitIndex, showIndex, emptyBuild]);

    // the empty build opened in place of a refused one is listed in the index at once (the list shown has it)
    useEffect(() => {
        if (start_meta === null || checkUnsaved() !== null) return;
        storage.writeIndex(upsertBuild(storage.readIndex() ?? opened.index, start_meta));
    }, [start_meta, checkUnsaved, opened.index, storage]);

    // the tab remembers its build, so a reload stays on it
    useEffect(() => {
        storage.rememberTabBuild(current.id);
    }, [current.id, storage]);

    /** The key of the open build holds a text that is not this page's to replace: the open build goes on under a new id, and that text stays */
    const moveToNewId = useCallback((text: string, name: string | null): boolean => {
        // the list can be out of reach since the edit: the build stays on the page, which says that it is not saved
        const unsaved = checkUnsaved();
        if (unsaved !== null) {
            raiseNotSavingOnce(unsaved);
            return false;
        }
        const old_id = id_ref.current;
        const own = index_ref.current.builds.find((build) => build.id === old_id) ?? newBuildMeta(old_id, form_ref.current, null, Date.now());
        const meta = newBuildMeta(crypto.randomUUID(), form_ref.current, name, Date.now());
        const written = texts.write(meta.id, text) === 'written';
        const keepOld = (saved: LibraryIndex) => (saved.builds.some((build) => build.id === old_id) ? saved : upsertBuild(saved, own));
        if (!written || !commitIndex((saved) => upsertBuild(keepOld(saved), meta))) {
            if (written) texts.remove(meta.id);
            applySync(decideBuildSync(sync_ref.current, readStoredStatus(), { kind: 'edit', text }), true);
            return false;
        }
        id_ref.current = meta.id;
        written_revision_ref.current = revision_ref.current;
        held_text_ref.current = null;
        saved_snapshot_ref.current = { serialized: text, name };
        sync_ref.current = { ...INITIAL_BUILD_SYNC, last_text: text };
        setConflict(() => NO_CONFLICT);
        setCurrent({ id: meta.id, form: form_ref.current, revision: revision_ref.current });
        notify({ severity: 'info', text: savedAsNewMessage(buildTitles(index_ref.current.builds).get(meta.id) ?? UNTITLED_BUILD) });
        return true;
    }, [texts, checkUnsaved, raiseNotSavingOnce, commitIndex, applySync, readStoredStatus, setConflict, notify]);

    /** Tries the last edit again */
    const saveLate = useCallback(() => {
        is_late_ref.current = true;
        written_revision_ref.current = null;
        setCurrent((now) => ({ ...now }));
    }, []);
    const takeAnswer = useCallback(({ id, text }: OtherTabText, kind: CheckedText['kind'], edit_waits: boolean) => {
        if (id_ref.current !== id) return;
        // the answer is for this text alone: what another tab did since has a warning and an answer of its own
        const now = conflict_ref.current;
        if (now.status === 'none' || now.text !== text || newerTextOf(readStoredStatus()) !== text) return;
        if (kind === 'failed') { if (edit_waits) setConflictCheckFailed((count) => count + 1); return; }
        if (kind !== 'refused') return kind === 'ok' && edit_waits ? saveLate() : undefined;
        setConflict(() => ({ ...now, unreadable: true }));
        if (sync_ref.current.unsaved_edit) moveToNewId(serializeConfig(form_ref.current), index_ref.current.builds.find((build) => build.id === id)?.name ?? null);
    }, [readStoredStatus, saveLate, setConflict, moveToNewId]);
    const waitForAnswer = useOtherTabText({ texts, id: current.id, conflict, is_loaded, onAnswer: takeAnswer });

    /** Saves `text` for `id`, updates the index if needed, and removes newly written text when listing a gone build fails. `name`: of the build, if it has to move to a new id. */
    const saveTextAndIndex = useCallback((id: string, text: string, name: string | null, decision: BuildSyncDecision, writeIndex: (outcome: 'written' | 'unchanged') => boolean): boolean => {
        if (checkUnsaved() !== null) return false;
        if (decision.write === 'none') {
            applySync(decision, false);
            return true;
        }
        const prev_text = storage.readBuild(id);
        const outcome = texts.write(id, text);
        const { conflict: told } = sync_ref.current;
        if (outcome === 'unknown' && told.status !== 'none') {
            // the page said that this edit saves over the other tab's text, which it does once the reader answers that it opens
            sync_ref.current = { ...sync_ref.current, unsaved_edit: true };
            setConflict((state) => state);
            waitForAnswer({ id, text: told.text });
            return false;
        }
        if (outcome === 'kept' || outcome === 'unknown') return moveToNewId(text, name);
        if (outcome === 'failed') {
            applySync(decision, true);
            return false;
        }
        if (!writeIndex(outcome)) {
            // Undo the text write this try made so storage matches before; if rollback fails too, nothing more to do.
            if (outcome === 'written') texts.takeBack(id, prev_text);
            applySync(decision, true);
            return false;
        }
        const saved_name = index_ref.current.builds.find(build => build.id === id)?.name ?? null;
        saved_snapshot_ref.current = { serialized: text, name: saved_name };
        applySync(decision, false);
        return true;
    }, [storage, texts, checkUnsaved, applySync, moveToNewId, setConflict, waitForAnswer]);

    // Save the build to its own key whenever it changes, once the saved one is loaded; text equal to what is saved is
    // not written again (one less write, and no storage event in the other tabs).
    useEffect(() => {
        if (!is_loaded) return;
        const is_late = is_late_ref.current;
        is_late_ref.current = false;
        const unsaved = checkUnsaved();
        if (unsaved !== null) {
            // keep the title in memory in step with the build on screen (for Save build file), writing nothing to storage
            const own = index_ref.current.builds.find((build) => build.id === current.id);
            const item = current.form.setpoint.item;
            if (own && !sameItem(own.item, item)) showIndex(setBuildItem(index_ref.current, current.id, item));
            raiseNotSavingOnce(unsaved);
            return;
        }
        const text = serializeConfig(current.form);
        const status = readStoredStatus();
        // After a load, read or fallback the page writes on its own, and never over what another tab saved or deleted.
        if (current.revision === written_revision_ref.current) {
            if (status.kind !== 'same' || sync_ref.current.last_text === text) return;
        }
        written_revision_ref.current = current.revision;
        const own = index_ref.current.builds.find((build) => build.id === current.id);
        if (texts.isRefused(current.id)) {
            moveToNewId(text, own?.name ?? null);
            return;
        }
        if (is_late && storedNow() !== edit_over_ref.current) {
            // another tab saved or deleted the build since the edit, which stays on the page until the user edits again
            applySync(decideBuildSync({ ...sync_ref.current, storage_full: false, unsaved_edit: true }, status, { kind: 'nothing', form_text: text }), false);
            return;
        }
        if (!is_late) edit_over_ref.current = toldNow();
        if (held_text_ref.current === text && status.kind !== 'gone' && sync_ref.current.conflict.status !== 'none') return;
        const sync = sync_ref.current;
        // Only a conflict banner already shown on the page counts as warned; one raised synchronously
        // before this commit (such as renameBuild during Undo) must hold back the edit.
        const sync_for_edit = sync.conflict.status !== 'none' && shown_conflict_ref.current !== sync.conflict.text
            ? { ...sync, conflict: NO_CONFLICT }
            : sync;
        const decision = decideBuildSync(sync_for_edit, status, { kind: 'edit', text });
        held_text_ref.current = decision.write === 'none' ? text : null;
        const item = current.form.setpoint.item;
        saveTextAndIndex(current.id, text, own?.name ?? null, decision, (outcome) => {
            if (status.kind === 'gone') {
                const meta = own ? { ...own, item } : newBuildMeta(current.id, current.form, null, Date.now());
                return commitIndex((saved) => upsertBuild(saved, meta), { force: true });
            }
            // opened while the list could not be saved
            const is_listed = storage.readIndex()?.builds.some((build) => build.id === current.id) ?? true;
            if (own && !is_listed) return commitIndex((saved) => upsertBuild(saved, { ...own, item }));
            return outcome === 'unchanged' || !own || sameItem(own.item, item)
                ? true
                : commitIndex((saved) => setBuildItem(saved, current.id, item));
        });
    }, [current, is_loaded, storage, texts, checkUnsaved, showIndex, raiseNotSavingOnce, readStoredStatus, storedNow, toldNow, applySync, moveToNewId, saveTextAndIndex, commitIndex]);

    // Runs after the save effect so a conflict banner only counts as warned once committed to the page.
    useEffect(() => {
        shown_conflict_ref.current = banner.kind === 'conflict' ? banner.stored_text : null;
    }, [banner]);

    // the other tabs: the browser tells every tab of this site but the one that wrote
    useEffect(() => storage.subscribeOtherTabs((event) => {
        const unsaved = checkUnsaved();
        if (unsaved !== null) {
            raiseNotSavingOnce(unsaved);
            return;
        }
        const saved = event.key === null ? storage.indexNow(index_ref.current) : index_ref.current;
        const form_text = serializeConfig(form_ref.current);
        const change = classifyStorageEvent(event, { active_id: id_ref.current, last_text: sync_ref.current.last_text, index: saved, form_text });
        if (sync_ref.current.last_text === null && event.key === buildKey(id_ref.current) && event.newValue === form_text) {
            sync_ref.current = { ...sync_ref.current, last_text: form_text };
            texts.noteOpen(id_ref.current, form_text);
            saved_snapshot_ref.current = { serialized: form_text, name: index_ref.current.builds.find(build => build.id === id_ref.current)?.name ?? null };
        }
        const affects_build = event.key === null || event.key === buildKey(id_ref.current) || event.key === LIBRARY_KEY;
        if (change === 'ignore' && (!affects_build || (!sync_ref.current.deleted_elsewhere && sync_ref.current.conflict.status === 'none'))) return;
        const read = readStoredStatus();
        if (change === 'ignore' && read.kind === 'gone') return;
        applySync(decideBuildSync(sync_ref.current, read, { kind: 'nothing', form_text }), false);
        showIndex(storage.indexNow(index_ref.current));
    }), [storage, texts, checkUnsaved, raiseNotSavingOnce, readStoredStatus, applySync, showIndex]);

    /** Keeps the id: every edit, Undo and the form's own helpers go through it */
    const setConfig = useCallback<Dispatch<SetStateAction<ConfigFormData>>>((action) => {
        const previous = form_ref.current;
        const form = typeof action === 'function' ? action(previous) : action;
        // the rows of a build saved as its entities are read from it: an edit of a row alone would be gone with the next read
        if (form === previous || (form._layout !== undefined && form._layout === previous._layout)) return;
        following_research_ref.current = false;
        form_ref.current = form;
        setCurrent({ id: id_ref.current, form, revision: ++revision_ref.current });
        clearPendingLoad('complete');
    }, [clearPendingLoad]);

    // no step and no revision: the build says what it said before
    const showRead = useCallback((form: ConfigFormData) => {
        if (form === form_ref.current) return;
        form_ref.current = form;
        setCurrent({ id: id_ref.current, form, revision: revision_ref.current });
    }, []);
    const applyRead = useCallback((build: LayoutBuild, read: LayoutRead) => {
        showRead(withLayoutRead(form_ref.current, build, read));
    }, [showRead]);
    const readAgain = useCallback(() => showRead(readLayoutAgain(form_ref.current)), [showRead]);
    useLayoutReads(current.form, form_ref, applyRead, readAgain, is_loaded);

    // Reset build keeps the build, now empty, in its place: the save writes the empty Layout over it
    const resetConfig = useCallback(() => setConfig(({ _layout: layout }) =>
        layout === undefined ? emptyBuild() : emptyLayoutForm(layout.build.research)), [setConfig, emptyBuild]);

    // the saved config while it waits for the check, unless it was replaced in the meantime
    const [stored_form] = useState(() => uncheckedFormOf(stored));
    const unchecked = !is_loaded && current.form === default_config ? stored_form : null;

    const dismissLoadNotice = useCallback(() => setLoadNotice(null), []);

    /** Read and check a saved build; stale requests have no visible or storage side effects. */
    const loadBuild = useCallback(async function loadBuild(id: string, current: () => boolean): Promise<LoadedBuild> {
        const text = storage.readBuild(id);
        // listed but never saved: a new build is saved on its first change
        if (text === null) return storage.unsavedReason() === 'blocked' ? { kind: 'blocked' } : { kind: 'ok', form: emptyBuild(), text: null };
        const checked = await texts.check(id, text);
        if (!current()) return { kind: 'gone' };
        // another tab saved or deleted it meanwhile: this answer is of an earlier build
        const saved = storage.readBuild(id);
        if (saved === null) return { kind: 'gone' };
        if (saved !== text) return loadBuild(id, current);
        // kept as it is, and listed with what the user can do
        if (checked.kind === 'refused') setRefusedCount((count) => count + 1);
        return checked.kind === 'failed' ? checked : { ...checked, text };
    }, [storage, texts, emptyBuild]);

    const ownMeta = useCallback((): BuildMeta => {
        const id = id_ref.current;
        return index_ref.current.builds.find((build) => build.id === id) ?? newBuildMeta(id, form_ref.current, null, 0);
    }, []);

    // An untouched empty Layout follows the chosen starting research without creating an Undo step or revision bump;
    // the normal save effect persists it only while storage still holds what this tab last saw.
    const followResearch = useCallback((next_research: LayoutBuild['research']) => {
        if (!is_loaded_ref.current || !following_research_ref.current) return;
        const form = form_ref.current;
        if (form._layout === undefined || ownMeta().name !== null) return;
        if (form._layout.past.length > 0 || form._layout.future.length > 0) return;
        if (!isUntouchedLayout(form, emptyLayoutForm(form._layout.build.research))) return;
        if (JSON.stringify(form._layout.build.research) === JSON.stringify(next_research)) return;
        const next = emptyLayoutForm(next_research);
        const text = serializeConfig(next);
        if (unsavedReason() !== null) {
            saved_snapshot_ref.current = null;
        } else if (storage.readBuild(id_ref.current) === text) {
            // Another tab on the same untouched draft already saved this exact followed research: adopt it with no conflict.
            sync_ref.current = { ...sync_ref.current, last_text: text };
            texts.noteOpen(id_ref.current, text);
            saved_snapshot_ref.current = { serialized: text, name: null };
            if (conflict_ref.current.status !== 'none' && conflict_ref.current.text === text) {
                setConflict(() => NO_CONFLICT);
            }
        }
        form_ref.current = next;
        setCurrent({ id: id_ref.current, form: next, revision: revision_ref.current });
    }, [ownMeta, unsavedReason, storage, texts, setConflict]);

    const hasUnsavedBuild = useCallback((): boolean => {
        if (unsavedReason() === null) return false;
        const form = form_ref.current;
        const name = ownMeta().name;
        const saved = saved_snapshot_ref.current;
        if (saved !== null) return serializeConfig(form) !== saved.serialized || name !== saved.name;
        return !(name === null && (form._layout === undefined ? isUntouchedForm(form) : isUntouchedLayout(form, emptyBuild())));
    }, [unsavedReason, ownMeta, emptyBuild]);

    const isEditHeld = useCallback(() => checkUnsaved() === null && isEditHeldByConflict(sync_ref.current), [checkUnsaved]);
    const hasOtherTabChange = useCallback(() => newerTextOf(readStoredStatus()) !== null, [readStoredStatus]);
    const isDeletedElsewhere = useCallback((): boolean => {
        const status = readStoredStatus();
        if (status.kind !== 'gone') return false;
        return sync_ref.current.deleted_elsewhere || storage.readIndex() !== null;
    }, [readStoredStatus, storage]);

    const openBuild = useCallback(async (id: string, beforeApply?: () => void) => {
        const load = beginLoad(true);
        const loaded = await loadBuild(id, () => isCurrentLoad(load));
        if (!isCurrentLoad(load)) { finishLoad(load); return false; }
        if (loaded.kind !== 'ok') {
            if (loaded.kind === 'refused') setLoadNotice(refusedOpenNotice(loaded.refusal, loaded.text));
            else if (loaded.kind === 'failed') setLoadNotice(uncheckedBuildNotice(loaded.problem));
            else if (loaded.kind === 'blocked') {
                checkUnsaved();
                notify({ severity: 'warning', text: CANNOT_READ_BUILD_MESSAGE });
            }
            finishLoad(load);
            return false;
        }
        const saved_name = (storage.readIndex() ?? index_ref.current).builds.find(build => build.id === id)?.name ?? null;
        beforeApply?.();
        show({ id, form: loaded.form }, loaded.text, loaded.text === null ? null : { serialized: serializeConfig(loaded.form), name: saved_name });
        commitIndex((saved) => touchBuild(saved, id, Date.now()));
        return true;
    }, [beginLoad, isCurrentLoad, finishLoad, loadBuild, storage, show, commitIndex, checkUnsaved, notify]);

    const addSavedBuild = useCallback((form: ConfigFormData, name: string | null) => {
        // the last changes of the open build are on the page alone while the storage is full
        if (checkUnsaved() !== null || (sync_ref.current.storage_full && sync_ref.current.unsaved_edit)) return null;
        const previous_id = id_ref.current;
        const meta = newBuildMeta(crypto.randomUUID(), form, name, Date.now());
        const text = serializeConfig(form);
        if (texts.write(meta.id, text) !== 'written') return null;
        const base = storage.readIndex() ?? (sync_ref.current.deleted_elsewhere ? removeBuild(index_ref.current, previous_id) : index_ref.current);
        storage.writeIndex(upsertBuild(base, meta));
        const listed = storage.readIndex();
        if (!listed?.builds.some(build => build.id === meta.id)) {
            texts.remove(meta.id);
            return null;
        }
        const previous_stays = listed.builds.some(build => build.id === previous_id);
        show({ id: meta.id, form }, text, { serialized: text, name: meta.name });
        showIndex(listed);
        return { meta, previous_stays };
    }, [checkUnsaved, storage, texts, show, showIndex]);

    const saveInPlace = useCallback((form: ConfigFormData): ReturnType<BuildLibrary['saveInPlace']> => {
        if (checkUnsaved() !== null) return 'saved';
        const id = id_ref.current, item = form.setpoint.item, before = storage.readBuild(id), text = serializeConfig(form);
        // looked at again right before the write: another tab may have saved since the page last asked
        const status = readStoredStatus();
        if (newerTextOf(status) !== null) return 'newer';
        if (sync_ref.current.last_text === null && before !== null && before === serializeConfig(form_ref.current)) texts.noteOpen(id, before);
        const decision = decideBuildSync(sync_ref.current, status, { kind: 'edit', text });
        const outcome = texts.write(id, text);
        if (outcome === 'kept' || outcome === 'unknown') return 'newer';
        if (outcome === 'failed') return 'failed';
        const own = index_ref.current.builds.find((build) => build.id === id) ?? newBuildMeta(id, form, null, Date.now());
        if (!commitIndex((saved) => upsertBuild(saved, { ...(saved.builds.find((build) => build.id === id) ?? own), item }))) {
            // only this text is taken back, never one that another tab saved over it
            if (storage.readBuild(id) === text) texts.takeBack(id, before);
            return 'failed';
        }
        saved_snapshot_ref.current = { serialized: text, name: index_ref.current.builds.find(build => build.id === id)?.name ?? own.name };
        applySync(decision, false);
        return 'saved';
    }, [checkUnsaved, storage, texts, readStoredStatus, commitIndex, applySync]);

    const duplicateBuild = useCallback(() => {
        const source = ownMeta();
        const { _layout: layout } = form_ref.current;
        // fresh _uuids, through the saved text, and no steps of the source
        const form = layout !== undefined ? layoutForm(layout.build, layout.read?.kind === 'failed' ? null : layout.read)
            : readSavedConfig(serializeConfig(form_ref.current)) ?? emptyBuild();
        const meta = newBuildMeta(crypto.randomUUID(), form, source.name === null ? null : copyName(source.name), Date.now());
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return meta;
    }, [ownMeta, show, commitIndex, emptyBuild]);

    const renameBuild = useCallback((name: string | null, options?: { expected_name?: string | null }): boolean => {
        const own = ownMeta();
        if (name !== null) following_research_ref.current = false;
        if (checkUnsaved() !== null) { showIndex(renameIndexBuild(index_ref.current, own.id, name)); return true; }
        if (options?.expected_name !== undefined) {
            const stored_index = storage.readIndex();
            const stored_name = (stored_index ?? index_ref.current).builds.find((build) => build.id === own.id)?.name ?? null;
            if (stored_name !== options.expected_name || newerTextOf(readStoredStatus()) !== null) {
                if (stored_index !== null) showIndex(stored_index);
                return false;
            }
        }
        const form_text = serializeConfig(form_ref.current);
        // the row goes on with the other tab's text, so the new name is not for it
        if (texts.isRefused(own.id)) return moveToNewId(form_text, name);
        const decision = decideBuildSync(sync_ref.current, readStoredStatus(), { kind: 'rename', form_text });
        if (decision.write === 'text-then-index') {
            // the item too: an edit that could not be saved never reached the list
            const { item } = form_ref.current.setpoint;
            return saveTextAndIndex(own.id, form_text, name, decision, () => commitIndex((saved) =>
                upsertBuild(saved, { ...(saved.builds.find((build) => build.id === own.id) ?? own), name, item }), { force: true }));
        }
        const ok = commitIndex((saved) => renameIndexBuild(saved, own.id, name));
        if (ok && saved_snapshot_ref.current !== null) saved_snapshot_ref.current = { ...saved_snapshot_ref.current, name };
        applySync(decision, !ok);
        return ok;
    }, [ownMeta, texts, checkUnsaved, showIndex, storage, readStoredStatus, moveToNewId, saveTextAndIndex, commitIndex, applySync]);

    const deleteBuild = useCallback(async (beforeApply?: (other_stays: boolean) => void) => {
        const load = beginLoad(true);
        const deleted = ownMeta(), at_press = storage.readBuild(deleted.id);
        const last_text = sync_ref.current.last_text;
        // the next build is checked before anything goes, so the page never shows a build that is no longer saved
        let next: BuildMeta | null = null, loaded: LoadedBuild | null = null;
        for (const build of byRecency(index_ref.current.builds)) {
            if (build.id === deleted.id) continue;
            loaded = await loadBuild(build.id, () => isCurrentLoad(load));
            if (!isCurrentLoad(load)) { finishLoad(load); return null; }
            if (loaded.kind === 'blocked') break;
            if (loaded.kind !== 'ok') continue;
            next = build;
            break;
        }
        if (!isCurrentLoad(load)) { finishLoad(load); return null; }
        const unsaved = checkUnsaved();
        if (unsaved !== null) { raiseNotSavingOnce(unsaved); finishLoad(load); return null; }
        // a text that another tab saved here since the press, or that is not known to open, stays with its row
        const is_other = !texts.isOurs(deleted.id) || (storage.readBuild(deleted.id) !== at_press && !texts.isOwn(deleted.id));
        beforeApply?.(is_other);
        const is_gone = !is_other && texts.remove(deleted.id);
        const withoutDeleted = (saved: LibraryIndex) => (is_gone ? removeBuild(saved, deleted.id) : saved);
        const now = Date.now();
        if (next !== null && loaded?.kind === 'ok') {
            const { id, name } = next;
            show({ id, form: loaded.form }, loaded.text, loaded.text === null ? null : { serialized: serializeConfig(loaded.form), name });
            commitIndex((saved) => touchBuild(withoutDeleted(saved), id, now));
            return { deleted, made_id: null, last_text };
        }
        const form = emptyBuild();
        const meta = newBuildMeta(crypto.randomUUID(), form, null, now);
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(withoutDeleted(saved), meta));
        return { deleted, made_id: meta.id, last_text };
    }, [beginLoad, isCurrentLoad, finishLoad, ownMeta, loadBuild, checkUnsaved, raiseNotSavingOnce, storage, texts, show, commitIndex, emptyBuild]);

    const restore = useCallback(({ meta: before, form, remove_id, last_text }: { meta: BuildMeta; form: ConfigFormData; remove_id?: string; last_text?: string | null }) => {
        const unsaved = checkUnsaved() !== null;
        // the build that was made in its place goes, unless another tab saved there
        const is_removed = !unsaved && remove_id !== undefined && texts.isOwn(remove_id) && texts.remove(remove_id);
        // a text that does not open was saved under its id since: that one stays, and this build comes back under a new id
        const meta = !unsaved && texts.isRefused(before.id) ? { ...before, id: crypto.randomUUID(), createdAt: Date.now() } : before;
        const stored_text = unsaved ? null : storage.readBuild(meta.id);
        const form_text = serializeConfig(form);
        // Compare storage against what this tab last read or wrote for `meta.id` (not `form_text`), so an unsaved local
        // edit is not mistaken for another tab's save and an untouched restored build is not mistaken for an unsaved edit.
        const known_text = last_text !== undefined ? last_text : (before.id === id_ref.current ? sync_ref.current.last_text : null);
        const other_tab_saved = !unsaved && stored_text !== null && stored_text !== form_text && stored_text !== known_text;
        show({ id: meta.id, form }, other_tab_saved ? form_text : stored_text, !unsaved && !other_tab_saved && stored_text === form_text ? { serialized: form_text, name: meta.name } : null);
        commitIndex((saved) => {
            const without_added = remove_id !== undefined && (unsaved || is_removed) ? removeBuild(saved, remove_id) : saved;
            const existing = !unsaved ? without_added.builds.find((build) => build.id === meta.id) : undefined;
            return upsertBuild(without_added, { ...(existing ?? meta), openedAt: Date.now() });
        });
        if (other_tab_saved) {
            // what only this page has is an edit that is not saved, so the build stays open until it is
            const action = form_text === known_text ? { kind: 'nothing' as const, form_text } : { kind: 'edit' as const, text: form_text };
            const decision = decideBuildSync(sync_ref.current, readStoredStatus(), action);
            // nothing is written here: a build to write is one that the full storage could not list again
            applySync(decision, decision.write !== 'none');
        }
    }, [checkUnsaved, storage, texts, show, commitIndex, applySync, readStoredStatus]);

    const closeConflict = useCallback(() => { if (!sync_ref.current.unsaved_edit) setConflict((state) => nextConflict(state, { kind: 'closed' })); }, [setConflict]);

    const loadOtherTabVersion = useCallback(async (beforeApply: () => void) => {
        const episode = conflict_ref.current;
        if (episode.status === 'none') return false;
        // pressing Load gives up the edit's pending wait so a late answer does not overwrite what the user chose to load
        waitForAnswer(null);
        const load = beginLoad(true);
        const id = id_ref.current;
        const checked = await texts.check(id, episode.text);
        // the click that starts this load also closes the notice; only a newer save raises another
        const now = conflict_ref.current;
        if (!isCurrentLoad(load) || (now !== episode && now.status !== 'none')) { finishLoad(load); return false; }
        if (checked.kind !== 'ok') {
            closeConflict();
            // the build is open here, so the list does not offer the other text until the next edit moves this build to a new id
            const file_name = buildFileName(buildTitles(index_ref.current.builds).get(id) ?? UNTITLED_BUILD);
            notify({ severity: 'error', text: otherTabProblemMessage(checked.kind === 'refused' ? otherTabRefusal(checked.refusal, episode.text) : checked.problem), ...(checked.kind === 'refused' && {
                action: { label: REFUSED_BUILD_DOWNLOAD, onClick: () => downloadText(storage.readBuild(id) ?? episode.text, file_name) },
            }) });
            finishLoad(load);
            return false;
        }
        beforeApply();
        show({ id, form: checked.form }, episode.text, { serialized: serializeConfig(checked.form), name: ownMeta().name });
        setConflict((state) => nextConflict(state, { kind: 'loaded' }));
        return true;
    }, [waitForAnswer, beginLoad, isCurrentLoad, finishLoad, notify, closeConflict, setConflict, show, ownMeta, storage, texts]);

    const canSave = useCallback(() => checkUnsaved() === null, [checkUnsaved]);
    /** What did not fit before is saved now */
    const saveAgain = useCallback(() => { if (sync_ref.current.storage_full) saveLate(); }, [saveLate]);
    const { builds, refused, readSaved, removeRefused, putBackRefused } = useRefusedBuilds({
        storage, texts, builds: index.builds, current_id: current.id, found_count: refused_count, canSave, commitIndex, onRoom: saveAgain,
    });

    const current_meta = useMemo(
        () => index.builds.find((build) => build.id === current.id) ?? newBuildMeta(current.id, current.form, null, 0),
        [index.builds, current.id, current.form],
    );
    const library = useMemo((): BuildLibrary => ({
        builds, unsaved_reason, unsavedReason, noteNotSaving, hasUnsavedBuild, current_id: current.id, current_meta,
        openBuild, addSavedBuild, saveInPlace, duplicateBuild, renameBuild, deleteBuild, restore,
        refused, readSaved, removeRefused, putBackRefused,
        isEditHeld, hasOtherTabChange, isDeletedElsewhere, banner, conflict, conflict_check_failed, loadOtherTabVersion, retireLoad, closeConflict,
    }), [builds, unsaved_reason, unsavedReason, noteNotSaving, hasUnsavedBuild, current.id, current_meta, openBuild, addSavedBuild, saveInPlace, duplicateBuild, renameBuild, deleteBuild, restore, refused, readSaved, removeRefused, putBackRefused, isEditHeld, hasOtherTabChange, isDeletedElsewhere, banner, conflict, conflict_check_failed, loadOtherTabVersion, retireLoad, closeConflict]);

    return {
        config: current.form, setConfig, resetConfig, followResearch, readAgain, captureBuildMutation, commitBuildReplacement,
        is_loaded, load_error, unchecked, load_notice, dismissLoadNotice, started_in_place, library,
    };
}
