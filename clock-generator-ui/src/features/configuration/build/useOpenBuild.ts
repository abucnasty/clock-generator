import { researchTemplateOf, sameItem } from 'clock-generator/light';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { askEngine } from '@/worker/engineClient';
import { buildFileName, buildKey, buildSyncBanner, buildTitles, CANNOT_READ_BUILD_MESSAGE, classifyStorageEvent, copyName, decideBuildSync, INITIAL_BUILD_SYNC, isEditHeldByConflict, LIBRARY_KEY, mostRecent, newerTextOf, nextConflict, NO_CONFLICT, otherTabProblemMessage, REFUSED_BUILD_DOWNLOAD, refusedOpenNotice, refusedStartNotice, removeBuild, renameBuild as renameIndexBuild, SAVED_AGAIN_MESSAGE, setBuildItem, storedBuildStatus, touchBuild, upsertBuild, type BuildMeta, type BuildSyncBanner, type BuildSyncDecision, type BuildSyncState, type ConflictState, type LibraryIndex, type UnsavedReason, UNTITLED_BUILD } from '@/utils/buildLibrary';
import { useNotify } from '@/hooks/useMessages';
import { useIncomingLoadSlot } from '@/hooks/useIncomingBuildLoad';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { emptyLayoutForm, layoutBuildOfText, layoutForm, readLayoutAgain, withLayoutRead } from '@/utils/configForm/layoutForm';
import { downloadText } from '@/utils/downloadText';
import { formatSentenceOfText, type FormatProblem } from '@/utils/formatProblem';
import { STARTING_TEMPLATE_ID } from '@/utils/researchProfiles';
import type { LayoutBuild } from 'clock-generator/browser';
import type { LayoutRead } from '@/worker/layoutTypes';
import type { BuildLibrary, RefusedBuild } from '../library/libraryTypes';
import { useLayoutReads } from './useLayoutReads';
import { isPreparedForm, isUntouchedForm, isUntouchedLayout, newBuildMeta, prepareSavedConfig, readSavedConfig, readStoredBuild, savedFormatProblem, serializeConfig, uncheckedFormOf, withSavedFormat, type BuildMutationSnapshot, type BuildStorage } from './savedBuild';

const DEFAULT_TEMPLATE = researchTemplateOf(STARTING_TEMPLATE_ID)!;
const defaultEmptyLayout = (): ConfigFormData =>
    emptyLayoutForm({ profile: DEFAULT_TEMPLATE.name, template: DEFAULT_TEMPLATE.id, bonuses: DEFAULT_TEMPLATE.bonuses });

/** The build open in this tab: its id and its form, which always change together */
interface OpenBuild {
    id: string;
    form: ConfigFormData;
    /** Counts the changes of the build in this tab; a read of its rows is none */
    revision: number;
}

type CheckedSavedText =
    | { kind: 'ok'; form: ConfigFormData }
    | { kind: 'refused'; refused: FormatProblem; problem: string }
    | { kind: 'invalid'; problem: string };

/** The form the engine's 'saved-config' check gives back; null when it cannot be loaded */
function checkedForm(answer: { problem: string | null; form: unknown }): ConfigFormData | null {
    return answer.problem === null && isPreparedForm(answer.form) ? answer.form : null;
}

/** A build saved as its entities, opened with the rows that the worker reads from it */
async function readSavedLayout(build: LayoutBuild): Promise<Exclude<CheckedSavedText, { kind: 'refused' }>> {
    const read = await askEngine({ kind: 'layout-read', build });
    return read.kind === 'refused' ? { kind: 'invalid', problem: read.reason } : { kind: 'ok', form: layoutForm(build, read) };
}

/** Prepares and asks the worker to validate saved build text for open/delete/cross-tab loads. */
async function checkSavedText(text: string, invalid_problem: string, failed_problem: string): Promise<CheckedSavedText> {
    // nothing is read from a text that this version refuses
    const format = savedFormatProblem(text), sentence = formatSentenceOfText(text);
    if (format !== null && format !== 'retired' && sentence !== null) return { kind: 'refused', refused: format, problem: sentence };
    const layout = layoutBuildOfText(text);
    try {
        if (layout !== null) return await readSavedLayout(layout);
        const prepared = prepareSavedConfig(text);
        if (prepared === null) return { kind: 'invalid', problem: invalid_problem };
        const checked = await askEngine({ kind: 'saved-config', config: withSavedFormat(text, prepared) });
        if (checked.refused !== undefined) return { kind: 'refused', refused: checked.refused, problem: checked.problem ?? invalid_problem };
        const form = checkedForm(checked);
        return form !== null ? { kind: 'ok', form } : { kind: 'invalid', problem: checked.problem ?? invalid_problem };
    } catch (e) {
        return { kind: 'invalid', problem: e instanceof Error ? e.message : failed_problem };
    }
}

/**
 * The open build, its edits, and Your builds persisted through the shell's `storage` port.
 *
 * The engine's worker checks the saved build against the config schema first, so it is loaded (`is_loaded`) once that
 * worker is up. Until then the state is the default config, nothing is saved, and `exportable_config` still reads the
 * unchecked saved build; if the check fails, `load_error` says why. A saved build that cannot be loaded is backed up
 * before the defaults are saved over it, and `load_notice` tells the user so.
 *
 * Cross-tab events from `storage.subscribeOtherTabs` raise `library.conflict` once per episode on edits, warn on
 * deletion elsewhere, and refresh the build list without a reload.
 */
export function useOpenBuild(
    storage: BuildStorage,
    onBeginIncomingLoad?: () => () => void,
    emptyBuild: () => ConfigFormData = defaultEmptyLayout,
) {
    const notify = useNotify();
    const load_slot = useIncomingLoadSlot(onBeginIncomingLoad);
    const [opened] = useState(() => storage.openLibrary(Date.now()));
    const writable = opened.writable;
    const [initial_unsaved] = useState<UnsavedReason | null>(() => !opened.writable ? 'newer-site' : storage.unsavedReason());
    // Once this page enters no-save mode, keep it latched for the page lifetime so an in-place replacement can never
    // overwrite a saved build if storage becomes readable again without a reload.
    const unsaved_reason_ref = useRef<UnsavedReason | null>(initial_unsaved);
    const [unsaved_reason, setUnsavedReason] = useState<UnsavedReason | null>(initial_unsaved);
    /** Source of truth: whether this page can save builds at all (blocked storage or a list written by a newer site). */
    const unsavedReason = useCallback((): UnsavedReason | null =>
        unsaved_reason_ref.current ?? (!writable ? 'newer-site' : storage.unsavedReason()), [writable, storage]);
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
    const [is_loaded, setIsLoaded] = useState(stored?.config == null && stored?.layout == null);
    const is_loaded_ref = useRef(is_loaded);
    const following_research_ref = useRef(stored === null || stored.refused !== null || (stored.config === null && stored.layout === null));
    const skip_save_ref = useRef<{ id: string; revision: number } | null>(null);
    // why the saved config could not be checked, e.g. the engine's worker did not start
    const [load_error, setLoadError] = useState<string | null>(null);
    // one that cannot be read at all is backed up at once, before the first save (never written when a newer site owns storage)
    const [load_notice, setLoadNotice] = useState(() => {
        if (stored?.refused) return refusedStartNotice(stored.refused, stored.text);
        if (stored === null || stored.config !== null || stored.layout !== null) return null;
        console.warn('Saved config in localStorage is not the form state, using defaults');
        return initial_unsaved === null ? storage.backUpBuild(opened.active_id, stored.text) : 'Your saved build could not be loaded.';
    });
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

    const captureBuildMutation = useCallback((): BuildMutationSnapshot => ({
        build_id: id_ref.current, revision: revision_ref.current, form: form_ref.current,
        name: index_ref.current.builds.find(build => build.id === id_ref.current)?.name ?? null,
    }), []);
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
        skip_save_ref.current = null;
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

    const readStoredStatus = useCallback(() => storedBuildStatus({
        stored_text: storage.readBuild(id_ref.current),
        stored_index: storage.readIndex(),
        active_id: id_ref.current,
        last_text: sync_ref.current.last_text,
        was_deleted: sync_ref.current.deleted_elsewhere,
    }), [storage]);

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

    /** The index to show: as given, with this tab's build kept while it is open here after another tab deleted it */
    const showIndex = useCallback((next: LibraryIndex) => {
        const id = id_ref.current;
        const own = index_ref.current.builds.find((build) => build.id === id);
        const shown = sync_ref.current.deleted_elsewhere && own && !next.builds.some((build) => build.id === id) ? upsertBuild(next, own) : next;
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
        skip_save_ref.current = null;
        held_text_ref.current = null;
        shown_conflict_ref.current = null;
        sync_ref.current = { ...INITIAL_BUILD_SYNC, last_text: text };
        saved_snapshot_ref.current = saved_snapshot;
        setBanner({ kind: 'none' });
        setCurrent({ ...next, revision });
        setConflict((state) => nextConflict(state, { kind: 'switched' }));
    }, [setConflict, clearPendingLoad, emptyBuild]);

    useEffect(() => {
        if (stored === null || (stored.config === null && stored.layout === null)) {
            return;
        }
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
        const opening = stored.layout !== null ? readSavedLayout(stored.layout)
            : askEngine({ kind: 'saved-config', config: withSavedFormat(stored.text, stored.config!) }).then(answer => ({ form: checkedForm(answer), problem: answer.problem }));
        opening.then(
            (answer) => complete(() => {
                const form = 'form' in answer ? answer.form : null;
                if (form !== null) {
                    // unless the config was replaced (imported or reset) in the meantime
                    if (load.owner.form === default_config && commitBuildReplacement(load.owner, form, () => {})) {
                        written_revision_ref.current = revision_ref.current;
                        const saved_name = opened.index.builds.find(build => build.id === opened.active_id)?.name ?? null;
                        saved_snapshot_ref.current = { serialized: serializeConfig(form), name: saved_name };
                        following_research_ref.current = saved_name === null && isUntouchedLayout(form, emptyBuild());
                    }
                } else {
                    console.warn('Saved config in localStorage is invalid, using defaults:', 'problem' in answer ? answer.problem : null);
                    setLoadNotice(checkUnsaved() === null ? storage.backUpBuild(opened.active_id, stored.text) : 'Your saved build could not be loaded.');
                }
                is_loaded_ref.current = true;
                setIsLoaded(true);
            }),
            (e) => complete(() => {
                console.warn('Failed to check the config from localStorage:', e);
                setLoadError(e instanceof Error ? e.message : 'Failed to check the saved build');
            }),
        );
        return () => {
            alive = false;
            initial_completion_ref.current = null;
        };
    }, [stored, default_config, opened.active_id, opened.index.builds, checkUnsaved, storage, beginLoad, matchesBuildMutation, commitBuildReplacement, emptyBuild]);

    // the empty form build opened in place of a refused one is listed in the index at once (the list shown has it)
    useEffect(() => {
        if (start_meta === null || checkUnsaved() !== null) return;
        storage.writeIndex(upsertBuild(storage.readIndex() ?? opened.index, start_meta));
    }, [start_meta, checkUnsaved, opened.index, storage]);

    // the tab remembers its build, so a reload stays on it
    useEffect(() => {
        storage.rememberTabBuild(current.id);
    }, [current.id, storage]);

    /** Saves `text` for `id`, updates the index if needed, and removes newly written text when listing a gone build fails. */
    const saveTextAndIndex = useCallback((id: string, text: string, decision: BuildSyncDecision, writeIndex: (outcome: 'written' | 'unchanged') => boolean): boolean => {
        if (checkUnsaved() !== null) return false;
        if (decision.write === 'none') {
            applySync(decision, false);
            return true;
        }
        const prev_text = storage.readBuild(id);
        const outcome = storage.saveBuild(id, text);
        if (outcome === 'failed') {
            applySync(decision, true);
            return false;
        }
        if (!writeIndex(outcome)) {
            // Undo the text write this try made so storage matches before; if rollback fails too, nothing more to do.
            if (outcome === 'written') {
                if (prev_text === null) storage.removeBuild(id);
                else storage.saveBuild(id, prev_text);
            }
            applySync(decision, true);
            return false;
        }
        const saved_name = index_ref.current.builds.find(build => build.id === id)?.name ?? null;
        saved_snapshot_ref.current = { serialized: text, name: saved_name };
        applySync(decision, false);
        return true;
    }, [storage, checkUnsaved, applySync]);

    // Save the build to its own key whenever it changes, once the saved one is loaded; text equal to what is saved is
    // not written again (one less write, and no storage event in the other tabs).
    useEffect(() => {
        if (!is_loaded) return;
        if (skip_save_ref.current?.id === current.id && skip_save_ref.current.revision === current.revision) return;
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
        if (held_text_ref.current === text && status.kind !== 'gone' && sync_ref.current.conflict.status !== 'none') return;
        const sync = sync_ref.current;
        // Only a conflict banner already shown on the page counts as warned; one raised synchronously
        // before this commit (such as renameBuild during Undo) must hold back the edit.
        const sync_for_edit = sync.conflict.status !== 'none' && shown_conflict_ref.current !== sync.conflict.text
            ? { ...sync, conflict: NO_CONFLICT }
            : sync;
        const decision = decideBuildSync(sync_for_edit, status, { kind: 'edit', text });
        held_text_ref.current = decision.write === 'none' ? text : null;
        const own = index_ref.current.builds.find((build) => build.id === current.id);
        const item = current.form.setpoint.item;
        saveTextAndIndex(current.id, text, decision, (outcome) => {
            if (status.kind === 'gone') {
                const meta = own ? { ...own, item } : newBuildMeta(current.id, current.form, null, Date.now());
                return commitIndex((saved) => upsertBuild(saved, meta), { force: true });
            }
            return outcome === 'unchanged' || !own || sameItem(own.item, item)
                ? true
                : commitIndex((saved) => setBuildItem(saved, current.id, item));
        });
    }, [current, is_loaded, checkUnsaved, showIndex, raiseNotSavingOnce, readStoredStatus, applySync, saveTextAndIndex, commitIndex]);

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
        const change = classifyStorageEvent(event, { active_id: id_ref.current, last_text: sync_ref.current.last_text, index: saved });
        const affects_build = event.key === null || event.key === buildKey(id_ref.current) || event.key === LIBRARY_KEY;
        if (change === 'ignore' && (!affects_build || (!sync_ref.current.deleted_elsewhere && sync_ref.current.conflict.status === 'none'))) return;
        const read = readStoredStatus();
        if (change === 'ignore' && read.kind === 'gone') return;
        applySync(decideBuildSync(sync_ref.current, read, { kind: 'nothing', form_text: serializeConfig(form_ref.current) }), false);
        showIndex(storage.indexNow(index_ref.current));
    }), [storage, checkUnsaved, raiseNotSavingOnce, readStoredStatus, applySync, showIndex]);

    /** Keeps the id: every edit, Undo and the form's own helpers go through it */
    const setConfig = useCallback<Dispatch<SetStateAction<ConfigFormData>>>((action) => {
        const previous = form_ref.current;
        const form = typeof action === 'function' ? action(previous) : action;
        // the rows of a build saved as its entities are read from it: an edit of a row alone would be gone with the next read
        if (form === previous || (form._layout !== undefined && form._layout === previous._layout)) return;
        following_research_ref.current = false;
        skip_save_ref.current = null;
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
    const loadBuild = useCallback(async function loadBuild(id: string, current: () => boolean): Promise<{ form: ConfigFormData; text: string | null } | null> {
        const text = storage.readBuild(id);
        if (text === null) {
            if (storage.unsavedReason() === 'blocked') {
                checkUnsaved();
                if (current()) notify({ severity: 'warning', text: CANNOT_READ_BUILD_MESSAGE });
                return null;
            }
            // listed but never saved: a new build is saved on its first change
            return { form: emptyBuild(), text: null };
        }
        // not read for its format or a removed setting: kept as it is, never backed up or saved over
        const format = savedFormatProblem(text);
        if (format !== null) {
            if (current()) setLoadNotice(refusedOpenNotice(format, text));
            return null;
        }
        const checked = await checkSavedText(text, 'not the form state', 'the check failed');
        if (!current()) return null;
        // another tab saved or deleted it meanwhile: this answer is of an earlier build
        const saved = storage.readBuild(id);
        if (saved === null) return null;
        if (saved !== text) return loadBuild(id, current);
        if (checked.kind === 'refused') {
            setLoadNotice(refusedOpenNotice(checked.refused, text));
            return null;
        }
        if (checked.kind === 'invalid') {
            console.warn('A saved build cannot be loaded:', checked.problem);
            setLoadNotice(checkUnsaved() === null ? storage.backUpBuild(id, text) : 'Your saved build could not be loaded.');
            return null;
        }
        return { form: checked.form, text };
    }, [storage, checkUnsaved, notify, emptyBuild]);

    const ownMeta = useCallback((): BuildMeta => {
        const id = id_ref.current;
        return index_ref.current.builds.find((build) => build.id === id) ?? newBuildMeta(id, form_ref.current, null, 0);
    }, []);

    // An untouched empty Layout follows the chosen starting research without creating an Undo step or writing storage.
    const followResearch = useCallback((next_research: LayoutBuild['research']) => {
        if (!is_loaded_ref.current || !following_research_ref.current) return;
        const form = form_ref.current;
        if (form._layout === undefined || ownMeta().name !== null) return;
        if (form._layout.past.length > 0 || form._layout.future.length > 0) return;
        if (!isUntouchedLayout(form, emptyLayoutForm(form._layout.build.research))) return;
        if (JSON.stringify(form._layout.build.research) === JSON.stringify(next_research)) return;
        const next = emptyLayoutForm(next_research);
        skip_save_ref.current = { id: id_ref.current, revision: revision_ref.current };
        saved_snapshot_ref.current = null;
        form_ref.current = next;
        setCurrent({ id: id_ref.current, form: next, revision: revision_ref.current });
    }, [ownMeta]);

    const hasUnsavedBuild = useCallback((): boolean => {
        if (unsavedReason() === null) return false;
        const form = form_ref.current;
        const name = ownMeta().name;
        const saved = saved_snapshot_ref.current;
        if (saved !== null) return serializeConfig(form) !== saved.serialized || name !== saved.name;
        return !(name === null && (form._layout === undefined ? isUntouchedForm(form) : isUntouchedLayout(form, emptyBuild())));
    }, [unsavedReason, ownMeta, emptyBuild]);

    const isEditHeld = useCallback(() => isEditHeldByConflict(sync_ref.current), []);
    const hasOtherTabChange = useCallback(() => newerTextOf(readStoredStatus()) !== null, [readStoredStatus]);
    const isDeletedElsewhere = useCallback((): boolean => {
        const status = readStoredStatus();
        if (status.kind !== 'gone') return false;
        return sync_ref.current.deleted_elsewhere || storage.readIndex() !== null;
    }, [readStoredStatus, storage]);

    const openBuild = useCallback(async (id: string, beforeApply?: () => void) => {
        const load = beginLoad(true);
        const loaded = await loadBuild(id, () => isCurrentLoad(load));
        if (loaded === null || !isCurrentLoad(load)) { finishLoad(load); return false; }
        const saved_name = (storage.readIndex() ?? index_ref.current).builds.find(build => build.id === id)?.name ?? null;
        beforeApply?.();
        show({ id, form: loaded.form }, loaded.text, loaded.text === null ? null : { serialized: serializeConfig(loaded.form), name: saved_name });
        commitIndex((saved) => touchBuild(saved, id, Date.now()));
        return true;
    }, [beginLoad, isCurrentLoad, finishLoad, loadBuild, storage, show, commitIndex]);

    const addSavedBuild = useCallback((form: ConfigFormData, name: string | null) => {
        // the last changes of the open build are on the page alone while the storage is full
        if (checkUnsaved() !== null || (sync_ref.current.storage_full && sync_ref.current.unsaved_edit)) return null;
        const previous_id = id_ref.current;
        const meta = newBuildMeta(crypto.randomUUID(), form, name, Date.now());
        const text = serializeConfig(form);
        if (storage.saveBuild(meta.id, text) === 'failed') return null;
        const base = storage.readIndex() ?? (sync_ref.current.deleted_elsewhere ? removeBuild(index_ref.current, previous_id) : index_ref.current);
        storage.writeIndex(upsertBuild(base, meta));
        const listed = storage.readIndex();
        if (!listed?.builds.some(build => build.id === meta.id)) {
            storage.removeBuild(meta.id);
            return null;
        }
        const previous_stays = listed.builds.some(build => build.id === previous_id);
        show({ id: meta.id, form }, text, { serialized: text, name: meta.name });
        showIndex(listed);
        return { meta, previous_stays };
    }, [checkUnsaved, storage, show, showIndex]);

    const saveInPlace = useCallback((form: ConfigFormData): ReturnType<BuildLibrary['saveInPlace']> => {
        if (checkUnsaved() !== null) return 'saved';
        const id = id_ref.current, item = form.setpoint.item, before = storage.readBuild(id), text = serializeConfig(form);
        // looked at again right before the write: another tab may have saved since the page last asked
        const status = readStoredStatus();
        if (newerTextOf(status) !== null) return 'newer';
        const decision = decideBuildSync(sync_ref.current, status, { kind: 'edit', text });
        if (storage.saveBuild(id, text) === 'failed') return 'failed';
        const own = index_ref.current.builds.find((build) => build.id === id) ?? newBuildMeta(id, form, null, Date.now());
        if (!commitIndex((saved) => upsertBuild(saved, { ...(saved.builds.find((build) => build.id === id) ?? own), item }))) {
            // only this text is taken back, never one that another tab saved over it
            if (storage.readBuild(id) === text) {
                if (before === null) storage.removeBuild(id);
                else storage.saveBuild(id, before);
            }
            return 'failed';
        }
        saved_snapshot_ref.current = { serialized: text, name: index_ref.current.builds.find(build => build.id === id)?.name ?? own.name };
        applySync(decision, false);
        return 'saved';
    }, [checkUnsaved, storage, readStoredStatus, commitIndex, applySync]);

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

    const renameBuild = useCallback((name: string | null): boolean => {
        const own = ownMeta();
        const had_skipped_follow = skip_save_ref.current?.id === own.id && skip_save_ref.current.revision === revision_ref.current;
        if (checkUnsaved() !== null) {
            if (name !== null) {
                following_research_ref.current = false;
                skip_save_ref.current = null;
            }
            showIndex(renameIndexBuild(index_ref.current, own.id, name));
            return true;
        }
        const form_text = serializeConfig(form_ref.current);
        const status = readStoredStatus();
        const decision = decideBuildSync(sync_ref.current, status, { kind: 'rename', form_text });
        // Naming an empty draft whose research followed a profile in memory must persist that visible research too.
        const persist_followed = had_skipped_follow && name !== null && status.kind === 'same' && decision.write === 'index';
        if (decision.write === 'text-then-index' || persist_followed) {
            const write_decision = persist_followed
                ? {
                    ...decision,
                    write: 'text-then-index' as const,
                    next: { ...decision.next, last_text: form_text },
                    on_failure: { ...decision.on_failure, unsaved_edit: true },
                }
                : decision;
            // the item too: an edit that could not be saved never reached the list
            const { item } = form_ref.current.setpoint;
            const saved = saveTextAndIndex(own.id, form_text, write_decision, () => commitIndex((saved_index) =>
                upsertBuild(saved_index, { ...(saved_index.builds.find((build) => build.id === own.id) ?? own), name, item }), { force: true }));
            if (saved && name !== null) {
                following_research_ref.current = false;
                skip_save_ref.current = null;
            }
            return saved;
        }
        const ok = commitIndex((saved) => renameIndexBuild(saved, own.id, name));
        if (ok && name !== null) {
            following_research_ref.current = false;
            skip_save_ref.current = null;
        }
        if (ok && saved_snapshot_ref.current !== null) saved_snapshot_ref.current = { ...saved_snapshot_ref.current, name };
        applySync(decision, !ok);
        return ok;
    }, [ownMeta, checkUnsaved, showIndex, readStoredStatus, saveTextAndIndex, commitIndex, applySync]);

    const deleteBuild = useCallback(async (beforeApply?: () => void) => {
        const load = beginLoad(true);
        const deleted = ownMeta();
        const next = mostRecent(index_ref.current, deleted.id);
        // the next build is checked before anything goes, so the page never shows a build that is no longer saved
        const loaded = next ? await loadBuild(next.id, () => isCurrentLoad(load)) : null;
        if (!isCurrentLoad(load)) { finishLoad(load); return null; }
        beforeApply?.();
        if (checkUnsaved() === null) storage.removeBuild(deleted.id);
        const now = Date.now();
        if (next && loaded) {
            show({ id: next.id, form: loaded.form }, loaded.text, loaded.text === null ? null : { serialized: serializeConfig(loaded.form), name: next.name });
            commitIndex((saved) => touchBuild(removeBuild(saved, deleted.id), next.id, now));
            return { deleted, made_id: null };
        }
        const form = emptyBuild();
        const meta = newBuildMeta(crypto.randomUUID(), form, null, now);
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(removeBuild(saved, deleted.id), meta));
        return { deleted, made_id: meta.id };
    }, [beginLoad, isCurrentLoad, finishLoad, ownMeta, loadBuild, checkUnsaved, storage, show, commitIndex, emptyBuild]);

    const addBuild = useCallback((form: ConfigFormData, name: string | null, options?: { replace_id?: string }) => {
        const previous = ownMeta();
        const previous_last_text = sync_ref.current.last_text;
        const now = Date.now();
        const replaced = options?.replace_id ? index_ref.current.builds.find((build) => build.id === options.replace_id) : undefined;
        const meta = { ...newBuildMeta(replaced?.id ?? crypto.randomUUID(), form, name, now), createdAt: replaced?.createdAt ?? now };
        show({ id: meta.id, form }, replaced?.id === id_ref.current ? previous_last_text : null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return { id: meta.id, previous, last_text: previous_last_text };
    }, [ownMeta, show, commitIndex]);

    const restore = useCallback(({ meta, form, remove_id, last_text }: { meta: BuildMeta; form: ConfigFormData; remove_id?: string; last_text?: string | null }) => {
        const unsaved = checkUnsaved() !== null;
        if (!unsaved && remove_id !== undefined) storage.removeBuild(remove_id);
        const stored_text = unsaved ? null : storage.readBuild(meta.id);
        const form_text = serializeConfig(form);
        // Compare storage against what this tab last read or wrote for `meta.id` (not `form_text`),
        // so an unsaved local edit after full storage is not mistaken for another tab's save.
        const known_text = remove_id === undefined ? sync_ref.current.last_text : (last_text ?? null);
        const other_tab_saved = !unsaved && stored_text !== null && stored_text !== form_text && stored_text !== known_text;
        show({ id: meta.id, form }, other_tab_saved ? form_text : stored_text, !unsaved && !other_tab_saved && stored_text === form_text ? { serialized: form_text, name: meta.name } : null);
        commitIndex((saved) => {
            const without_added = remove_id === undefined ? saved : removeBuild(saved, remove_id);
            const existing = other_tab_saved ? without_added.builds.find((build) => build.id === meta.id) : undefined;
            return upsertBuild(without_added, { ...(existing ?? meta), openedAt: Date.now() });
        });
        if (other_tab_saved) {
            const action = known_text !== null && form_text !== known_text
                ? { kind: 'edit' as const, text: form_text }
                : { kind: 'nothing' as const, form_text };
            applySync(decideBuildSync(sync_ref.current, readStoredStatus(), action), false);
        }
    }, [checkUnsaved, storage, show, commitIndex, applySync, readStoredStatus]);

    const loadOtherTabVersion = useCallback(async (beforeApply: () => void) => {
        const episode = conflict_ref.current;
        if (episode.status === 'none') return false;
        const load = beginLoad(true);
        const id = id_ref.current;
        const checked = await checkSavedText(episode.text, 'It is not a build.', 'The check failed.');
        // the click that starts this load also closes the notice, which ends the episode: only a newer save raises another
        const now = conflict_ref.current;
        if (!isCurrentLoad(load) || (now !== episode && now.status !== 'none')) { finishLoad(load); return false; }
        if (checked.kind !== 'ok') {
            setConflict((state) => nextConflict(state, { kind: 'closed' }));
            // the build is open here, so the list does not offer the refused text, and the next edit saves over it
            const file_name = buildFileName(buildTitles(index_ref.current.builds).get(id) ?? UNTITLED_BUILD);
            notify({ severity: 'error', text: otherTabProblemMessage(checked.problem), ...(checked.kind === 'refused' && {
                action: { label: REFUSED_BUILD_DOWNLOAD, onClick: () => downloadText(episode.text, file_name) },
            }) });
            finishLoad(load);
            return false;
        }
        beforeApply();
        show({ id, form: checked.form }, episode.text, { serialized: serializeConfig(checked.form), name: ownMeta().name });
        setConflict((state) => nextConflict(state, { kind: 'loaded' }));
        return true;
    }, [beginLoad, isCurrentLoad, finishLoad, notify, setConflict, show, ownMeta]);

    const closeConflict = useCallback(() => setConflict((state) => nextConflict(state, { kind: 'closed' })), [setConflict]);

    // the listed builds whose saved text is not read for its format; read again whenever the list changes
    const refused = useMemo(() => {
        const found = new Map<string, RefusedBuild>();
        for (const build of index.builds) {
            if (build.id === current.id) continue;
            const text = storage.readBuild(build.id);
            const problem = text === null ? null : savedFormatProblem(text);
            if (text !== null && problem !== null) found.set(build.id, { problem, text });
        }
        return found;
    }, [index.builds, current.id, storage]);

    const removeRefused = useCallback((id: string) => {
        if (id === id_ref.current || checkUnsaved() !== null) return;
        storage.removeBuild(id);
        commitIndex((saved) => removeBuild(saved, id));
    }, [checkUnsaved, storage, commitIndex]);

    const current_meta = useMemo(
        () => index.builds.find((build) => build.id === current.id) ?? newBuildMeta(current.id, current.form, null, 0),
        [index.builds, current.id, current.form],
    );
    const library = useMemo((): BuildLibrary => ({
        builds: index.builds,
        writable,
        unsaved_reason,
        unsavedReason,
        noteNotSaving,
        hasUnsavedBuild,
        current_id: current.id,
        current_meta,
        openBuild,
        addSavedBuild,
        saveInPlace,
        duplicateBuild,
        renameBuild,
        deleteBuild,
        addBuild,
        restore,
        refused,
        removeRefused,
        isEditHeld,
        hasOtherTabChange,
        isDeletedElsewhere,
        banner,
        conflict,
        loadOtherTabVersion,
        retireLoad,
        closeConflict,
    }), [index.builds, writable, unsaved_reason, unsavedReason, noteNotSaving, hasUnsavedBuild, current.id, current_meta, openBuild, addSavedBuild, saveInPlace, duplicateBuild, renameBuild, deleteBuild, addBuild, restore, refused, removeRefused, isEditHeld, hasOtherTabChange, isDeletedElsewhere, banner, conflict, loadOtherTabVersion, retireLoad, closeConflict]);

    return {
        config: current.form, setConfig, resetConfig, followResearch, readAgain, captureBuildMutation, commitBuildReplacement,
        is_loaded, load_error, unchecked, load_notice, dismissLoadNotice, library,
    };
}
