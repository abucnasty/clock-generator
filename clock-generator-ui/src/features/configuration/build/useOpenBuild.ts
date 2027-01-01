import { sameItem } from 'clock-generator/light';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { askEngine } from '@/worker/engineClient';
import { buildFileName, buildKey, buildTitles, classifyStorageEvent, copyName, decideBuildSync, DELETED_ELSEWHERE_MESSAGE, INITIAL_BUILD_SYNC, LIBRARY_KEY, mostRecent, nextConflict, NO_CONFLICT, otherTabProblemMessage, REFUSED_BUILD_DOWNLOAD, refusedOpenNotice, refusedStartNotice, removeBuild, renameBuild as renameIndexBuild, SAVED_AGAIN_MESSAGE, setBuildItem, STORAGE_FULL_MESSAGE, storedBuildStatus, touchBuild, UNSAVED_BUILD_STAYS_MESSAGE, upsertBuild, type BuildMeta, type BuildSyncDecision, type BuildSyncState, type ConflictState, type LibraryIndex, UNTITLED_BUILD } from '@/utils/buildLibrary';
import { useDismissMessage, useNotify } from '@/hooks/useMessages';
import { createDefaultConfig, type ConfigFormData } from '@/utils/configForm/formData';
import { emptyLayoutForm, layoutBuildOfText, layoutForm, readLayoutAgain, withLayoutRead } from '@/utils/configForm/layoutForm';
import { downloadText } from '@/utils/downloadText';
import { formatSentenceOfText, type FormatProblem } from '@/utils/formatProblem';
import type { LayoutBuild } from 'clock-generator/browser';
import type { LayoutRead } from '@/worker/layoutTypes';
import type { BuildLibrary, RefusedBuild } from '../library/libraryTypes';
import { useLayoutReads } from './useLayoutReads';
import { isPreparedForm, newBuildMeta, prepareSavedConfig, readSavedConfig, readStoredBuild, savedFormatProblem, serializeConfig, uncheckedFormOf, withSavedFormat, type BuildMutationSnapshot, type BuildStorage } from './savedBuild';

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
export function useOpenBuild(storage: BuildStorage) {
    const notify = useNotify();
    const dismiss = useDismissMessage();
    const [opened] = useState(() => storage.openLibrary(Date.now()));
    const writable = opened.writable;
    const [stored] = useState(() => readStoredBuild(storage.readBuild(opened.active_id)));
    const [default_config] = useState(createDefaultConfig);
    // the build the page would open first is not read: a new untitled build opens, and the refused one stays listed
    const [start_meta] = useState(() => (stored?.refused ? newBuildMeta(crypto.randomUUID(), default_config, null, Date.now()) : null));
    const [index, setIndex] = useState(() => (start_meta === null ? opened.index : upsertBuild(opened.index, start_meta)));
    const [current, setCurrent] = useState<OpenBuild>(() => ({ id: start_meta?.id ?? opened.active_id, form: default_config, revision: 0 }));
    const [is_loaded, setIsLoaded] = useState(stored?.config == null && stored?.layout == null);
    // why the saved config could not be checked, e.g. the engine's worker did not start
    const [load_error, setLoadError] = useState<string | null>(null);
    // one that cannot be read at all is backed up at once, before the first save (doing it twice does no harm)
    const [load_notice, setLoadNotice] = useState(() => {
        if (stored?.refused) return refusedStartNotice(stored.refused, stored.text);
        if (stored === null || stored.config !== null || stored.layout !== null) return null;
        console.warn('Saved config in localStorage is not the form state, using defaults');
        return storage.backUpBuild(opened.active_id, stored.text);
    });
    const [conflict, setConflictState] = useState<ConflictState>(NO_CONFLICT);
    const [unsaved_edit, setUnsavedEdit] = useState(false);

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
    // Serialized text of an edit just held back by a conflict warning, so a blur/re-emit of the same text does not overwrite.
    const held_text_ref = useRef<string | null>(null);
    const warning_message_ref = useRef<{ kind: 'deleted' | 'storage-full'; id: number } | null>(null);

    const captureBuildMutation = useCallback((): BuildMutationSnapshot => ({
        build_id: id_ref.current, revision: revision_ref.current, form: form_ref.current,
        name: index_ref.current.builds.find(build => build.id === id_ref.current)?.name ?? null,
    }), []);
    // each change of the build counts a revision; the rows and numbers that the worker reads from it are no change of it
    const matchesBuildMutation = useCallback((expected: BuildMutationSnapshot): boolean =>
        expected.build_id === id_ref.current && expected.revision === revision_ref.current, []);
    const commitBuildReplacement = useCallback((expected: BuildMutationSnapshot, next: ConfigFormData, beforeCommit: () => void): boolean => {
        if (!matchesBuildMutation(expected)) return false;
        // This callback runs once in the continuation, never in a replayable React updater.
        beforeCommit();
        form_ref.current = next;
        setCurrent({ id: expected.build_id, form: next, revision: ++revision_ref.current });
        return true;
    }, [matchesBuildMutation]);

    // Two opens can begin on the same form revision. Only the latest intent may publish its answer.
    const beginLoad = useCallback(() => {
        const intent = ++load_intent_ref.current;
        pending_load_ref.current = intent;
        return { intent, owner: captureBuildMutation() };
    }, [captureBuildMutation]);
    const isCurrentLoad = useCallback((load: ReturnType<typeof beginLoad>) =>
        load.intent === load_intent_ref.current && matchesBuildMutation(load.owner), [matchesBuildMutation]);
    const finishLoad = useCallback((load: ReturnType<typeof beginLoad>) => {
        if (load.intent !== load_intent_ref.current) return;
        pending_load_ref.current = null;
        const complete = initial_completion_ref.current;
        initial_completion_ref.current = null;
        complete?.();
    }, []);
    useEffect(() => () => { load_intent_ref.current++; }, []);

    const setConflict = useCallback((next: (state: ConflictState) => ConflictState) => {
        const value = next(conflict_ref.current);
        conflict_ref.current = value;
        sync_ref.current = { ...sync_ref.current, conflict: value };
        setConflictState(value);
    }, []);

    const readStoredStatus = useCallback(() => storedBuildStatus({
        stored_text: storage.readBuild(id_ref.current),
        stored_index: storage.readIndex(),
        active_id: id_ref.current,
        last_text: sync_ref.current.last_text,
        was_deleted: sync_ref.current.deleted_elsewhere,
    }), [storage]);

    const applySync = useCallback((decision: BuildSyncDecision, failed: boolean) => {
        const prev = sync_ref.current;
        const next = failed ? decision.on_failure.state : decision.next;
        const notice = failed ? decision.on_failure.notice : decision.notice;
        sync_ref.current = next;
        if (next.unsaved_edit !== prev.unsaved_edit) setUnsavedEdit(next.unsaved_edit);
        if (next.conflict !== conflict_ref.current) {
            conflict_ref.current = next.conflict;
            setConflictState(next.conflict);
        }
        if (notice === 'deleted-elsewhere') {
            warning_message_ref.current = { kind: 'deleted', id: notify({ severity: 'warning', text: DELETED_ELSEWHERE_MESSAGE }) };
        } else if (notice === 'saved-again') {
            warning_message_ref.current = null;
            notify({ text: SAVED_AGAIN_MESSAGE });
        } else if (notice === 'storage-full') {
            if (!prev.storage_full) {
                warning_message_ref.current = { kind: 'storage-full', id: notify({ severity: 'warning', text: STORAGE_FULL_MESSAGE }) };
            }
        } else {
            const active = warning_message_ref.current;
            if (active && ((active.kind === 'deleted' && !next.deleted_elsewhere) || (active.kind === 'storage-full' && !next.storage_full))) {
                dismiss(active.id);
                warning_message_ref.current = null;
            }
        }
    }, [notify, dismiss]);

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
        if (!writable) { showIndex(next); return true; }
        const saved = (next === base && !force) || storage.writeIndex(next);
        if (saved) showIndex(next);
        return saved;
    }, [storage, writable, showIndex]);

    /** Opens a build in this tab: the form and its id change together, and any warning about the build before goes */
    const show = useCallback((next: Omit<OpenBuild, 'revision'>, text: string | null) => {
        load_intent_ref.current++;
        pending_load_ref.current = null;
        initial_completion_ref.current = null;
        setIsLoaded(true);
        setLoadError(null);
        const active = warning_message_ref.current;
        if (active) {
            dismiss(active.id);
            warning_message_ref.current = null;
        }
        id_ref.current = next.id;
        form_ref.current = next.form;
        const revision = ++revision_ref.current;
        written_revision_ref.current = text === null ? null : revision;
        held_text_ref.current = null;
        sync_ref.current = { ...INITIAL_BUILD_SYNC, last_text: text };
        setUnsavedEdit(false);
        setCurrent({ ...next, revision });
        setConflict((state) => nextConflict(state, { kind: 'switched' }));
    }, [setConflict, dismiss]);

    useEffect(() => {
        if (stored === null || (stored.config === null && stored.layout === null)) {
            return;
        }
        const load = beginLoad();
        let alive = true;
        const complete = (apply: () => void) => {
            if (!alive) return;
            if (!matchesBuildMutation(load.owner)) { setIsLoaded(true); return; }
            const finish = () => {
                if (!alive || !matchesBuildMutation(load.owner)) return;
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
                    if (load.owner.form === default_config && commitBuildReplacement(load.owner, form, () => {})) written_revision_ref.current = revision_ref.current;
                } else {
                    console.warn('Saved config in localStorage is invalid, using defaults:', 'problem' in answer ? answer.problem : null);
                    setLoadNotice(storage.backUpBuild(opened.active_id, stored.text));
                }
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
    }, [stored, default_config, opened.active_id, storage, beginLoad, matchesBuildMutation, commitBuildReplacement]);

    // the new build opened in place of a refused one is listed at once, as New build lists one (the list shown has it)
    useEffect(() => {
        if (start_meta === null || !writable) return;
        storage.writeIndex(upsertBuild(storage.readIndex() ?? opened.index, start_meta));
    }, [start_meta, writable, opened.index, storage]);

    // the tab remembers its build, so a reload stays on it
    useEffect(() => {
        storage.rememberTabBuild(current.id);
    }, [current.id, storage]);

    /** Saves `text` for `id`, updates the index if needed, and removes newly written text when listing a gone build fails. */
    const saveTextAndIndex = useCallback((id: string, text: string, decision: BuildSyncDecision, writeIndex: (outcome: 'written' | 'unchanged') => boolean): boolean => {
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
        applySync(decision, false);
        return true;
    }, [storage, applySync]);

    // Save the build to its own key whenever it changes, once the saved one is loaded; text equal to what is saved is
    // not written again (one less write, and no storage event in the other tabs).
    useEffect(() => {
        if (!is_loaded) return;
        const text = serializeConfig(current.form);
        const status = readStoredStatus();
        // After a load, read or fallback the page writes on its own, and never over what another tab saved or deleted.
        if (current.revision === written_revision_ref.current) {
            if (status.kind !== 'same' || sync_ref.current.last_text === text) return;
        }
        written_revision_ref.current = current.revision;
        if (held_text_ref.current === text && status.kind !== 'gone' && sync_ref.current.conflict.status !== 'none') return;
        const decision = decideBuildSync(sync_ref.current, status, { kind: 'edit', text });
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
    }, [current, is_loaded, readStoredStatus, applySync, saveTextAndIndex, commitIndex]);

    // the other tabs: the browser tells every tab of this site but the one that wrote
    useEffect(() => storage.subscribeOtherTabs((event) => {
        const saved = event.key === null ? storage.indexNow(index_ref.current) : index_ref.current;
        const change = classifyStorageEvent(event, { active_id: id_ref.current, last_text: sync_ref.current.last_text, index: saved });
        const affects_build = event.key === null || event.key === buildKey(id_ref.current) || event.key === LIBRARY_KEY;
        if (change === 'ignore' && (!affects_build || (!sync_ref.current.deleted_elsewhere && sync_ref.current.conflict.status === 'none'))) return;
        const read = readStoredStatus();
        if (change === 'ignore' && read.kind === 'gone') return;
        applySync(decideBuildSync(sync_ref.current, read, { kind: 'nothing', form_text: serializeConfig(form_ref.current) }), false);
        showIndex(storage.indexNow(index_ref.current));
    }), [storage, readStoredStatus, applySync, showIndex]);

    /** Keeps the id: every edit, Undo and the form's own helpers go through it */
    const setConfig = useCallback<Dispatch<SetStateAction<ConfigFormData>>>((action) => {
        const previous = form_ref.current;
        const form = typeof action === 'function' ? action(previous) : action;
        // the rows of a build saved as its entities are read from it: an edit of a row alone would be gone with the next read
        if (form === previous || (form._layout !== undefined && form._layout === previous._layout)) return;
        form_ref.current = form;
        setCurrent({ id: id_ref.current, form, revision: ++revision_ref.current });
    }, []);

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
    useLayoutReads(current.form, form_ref, applyRead, readAgain);

    // Reset build keeps the build, now empty, in its place: the save writes the default over it
    const resetConfig = useCallback(() => setConfig(({ _layout: layout }) =>
        layout === undefined ? createDefaultConfig() : emptyLayoutForm(layout.build.research)), [setConfig]);

    // the saved config while it waits for the check, unless it was replaced in the meantime
    const [stored_form] = useState(() => uncheckedFormOf(stored));
    const unchecked = !is_loaded && current.form === default_config ? stored_form : null;

    const dismissLoadNotice = useCallback(() => setLoadNotice(null), []);

    /** Read and check a saved build; stale requests have no visible or storage side effects. */
    const loadBuild = useCallback(async function loadBuild(id: string, current: () => boolean): Promise<{ form: ConfigFormData; text: string | null } | null> {
        const text = storage.readBuild(id);
        if (text === null) {
            // listed but never saved: a new build is saved on its first change
            return { form: createDefaultConfig(), text: null };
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
            setLoadNotice(storage.backUpBuild(id, text));
            return null;
        }
        return { form: checked.form, text };
    }, [storage]);

    const ownMeta = useCallback((): BuildMeta => {
        const id = id_ref.current;
        return index_ref.current.builds.find((build) => build.id === id) ?? newBuildMeta(id, form_ref.current, null, 0);
    }, []);

    const hasUnsavedEdit = useCallback(() => sync_ref.current.unsaved_edit, []);
    const suppressAutoUndo = useCallback(() =>
        sync_ref.current.unsaved_edit || sync_ref.current.storage_full || conflict_ref.current.status === 'raised', []);

    const openBuild = useCallback(async (id: string) => {
        if (sync_ref.current.unsaved_edit) {
            if (conflict_ref.current.status === 'none') notify({ severity: 'warning', text: UNSAVED_BUILD_STAYS_MESSAGE });
            return false;
        }
        const load = beginLoad();
        const loaded = await loadBuild(id, () => isCurrentLoad(load));
        if (loaded === null || !isCurrentLoad(load)) { finishLoad(load); return false; }
        show({ id, form: loaded.form }, loaded.text);
        commitIndex((saved) => touchBuild(saved, id, Date.now()));
        return true;
    }, [notify, beginLoad, isCurrentLoad, finishLoad, loadBuild, show, commitIndex]);

    const newBuild = useCallback(() => {
        if (sync_ref.current.unsaved_edit) {
            if (conflict_ref.current.status === 'none') notify({ severity: 'warning', text: UNSAVED_BUILD_STAYS_MESSAGE });
            return null;
        }
        const form = createDefaultConfig();
        const meta = newBuildMeta(crypto.randomUUID(), form, null, Date.now());
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return meta;
    }, [notify, show, commitIndex]);

    const addSavedBuild = useCallback((form: ConfigFormData, name: string | null) => {
        // the last changes of the open build are on the page alone while an edit is unsaved
        if (!writable || sync_ref.current.unsaved_edit) return null;
        const meta = newBuildMeta(crypto.randomUUID(), form, name, Date.now());
        const text = serializeConfig(form);
        if (storage.saveBuild(meta.id, text) === 'failed') return null;
        storage.writeIndex(upsertBuild(storage.readIndex() ?? index_ref.current, meta));
        const listed = storage.readIndex();
        if (!listed?.builds.some(build => build.id === meta.id)) {
            storage.removeBuild(meta.id);
            return null;
        }
        show({ id: meta.id, form }, text);
        showIndex(listed);
        return meta;
    }, [writable, storage, show, showIndex]);

    const duplicateBuild = useCallback(() => {
        if (sync_ref.current.unsaved_edit) {
            if (conflict_ref.current.status === 'none') notify({ severity: 'warning', text: UNSAVED_BUILD_STAYS_MESSAGE });
            return null;
        }
        const source = ownMeta();
        const { _layout: layout } = form_ref.current;
        // fresh _uuids, through the saved text, and no steps of the source
        const form = layout !== undefined ? layoutForm(layout.build, layout.read?.kind === 'failed' ? null : layout.read)
            : readSavedConfig(serializeConfig(form_ref.current)) ?? createDefaultConfig();
        const meta = newBuildMeta(crypto.randomUUID(), form, source.name === null ? null : copyName(source.name), Date.now());
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return meta;
    }, [notify, ownMeta, show, commitIndex]);

    const renameBuild = useCallback((name: string | null): boolean => {
        const own = ownMeta();
        const form_text = serializeConfig(form_ref.current);
        const decision = decideBuildSync(sync_ref.current, readStoredStatus(), { kind: 'rename', form_text });
        if (decision.write === 'text-then-index') {
            return saveTextAndIndex(own.id, form_text, decision, () => commitIndex((saved) => upsertBuild(saved, { ...own, name }), { force: true }));
        }
        const ok = commitIndex((saved) => renameIndexBuild(saved, own.id, name));
        applySync(decision, !ok);
        return ok;
    }, [ownMeta, readStoredStatus, saveTextAndIndex, commitIndex, applySync]);

    const deleteBuild = useCallback(async (beforeApply?: () => void) => {
        const load = beginLoad();
        const deleted = ownMeta();
        const next = mostRecent(index_ref.current, deleted.id);
        // the next build is checked before anything goes, so the page never shows a build that is no longer saved
        const loaded = next ? await loadBuild(next.id, () => isCurrentLoad(load)) : null;
        if (!isCurrentLoad(load)) { finishLoad(load); return null; }
        beforeApply?.();
        storage.removeBuild(deleted.id);
        const now = Date.now();
        if (next && loaded) {
            show({ id: next.id, form: loaded.form }, loaded.text);
            commitIndex((saved) => touchBuild(removeBuild(saved, deleted.id), next.id, now));
            return { deleted, made_id: null };
        }
        const form = createDefaultConfig();
        const meta = newBuildMeta(crypto.randomUUID(), form, null, now);
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(removeBuild(saved, deleted.id), meta));
        return { deleted, made_id: meta.id };
    }, [beginLoad, isCurrentLoad, finishLoad, ownMeta, loadBuild, storage, show, commitIndex]);

    const addBuild = useCallback((form: ConfigFormData, name: string | null, options?: { replace_id?: string }) => {
        const previous = ownMeta();
        const now = Date.now();
        const replaced = options?.replace_id ? index_ref.current.builds.find((build) => build.id === options.replace_id) : undefined;
        const meta = { ...newBuildMeta(replaced?.id ?? crypto.randomUUID(), form, name, now), createdAt: replaced?.createdAt ?? now };
        show({ id: meta.id, form }, replaced?.id === id_ref.current ? sync_ref.current.last_text : null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return { id: meta.id, previous };
    }, [ownMeta, show, commitIndex]);

    const restore = useCallback(({ meta, form, remove_id }: { meta: BuildMeta; form: ConfigFormData; remove_id?: string }) => {
        const form_text = serializeConfig(form);
        const stored_now = storage.readBuild(meta.id);
        const stored_index = storage.readIndex();
        const baseline = meta.id === id_ref.current
            ? sync_ref.current.last_text
            : stored_now === null ? null : form_text;
        const status = storedBuildStatus({ stored_text: stored_now, stored_index, active_id: meta.id, last_text: baseline, was_deleted: false });
        const decision = decideBuildSync({ ...INITIAL_BUILD_SYNC, last_text: baseline }, status, { kind: 'edit', text: form_text });
        if (decision.write !== 'none') {
            const before_state = sync_ref.current;
            // Write the restored build (text, then index) first with rollback; only then remove an untouched blank replacement.
            const saved_ok = saveTextAndIndex(meta.id, form_text, decision, () =>
                commitIndex((saved) => {
                    const existing = saved.builds.find((build) => build.id === meta.id);
                    return upsertBuild(saved, { ...(existing ?? meta), openedAt: Date.now() });
                }, { force: true }));
            if (!saved_ok) {
                sync_ref.current = { ...before_state, storage_full: true };
                setUnsavedEdit(before_state.unsaved_edit);
                return;
            }
        }
        show({ id: meta.id, form }, baseline);
        if (decision.write === 'none') {
            held_text_ref.current = form_text;
            applySync(decision, false);
        } else {
            sync_ref.current = { ...INITIAL_BUILD_SYNC, last_text: form_text };
            written_revision_ref.current = revision_ref.current;
        }
        if (remove_id === undefined) return;
        const blank_text = storage.readBuild(remove_id);
        const blank_row = storage.readIndex()?.builds.find((build) => build.id === remove_id);
        const untouched_blank = (blank_text === null || blank_text === serializeConfig(createDefaultConfig()))
            && blank_row !== undefined && blank_row.name === null && blank_row.item === null;
        if (!untouched_blank) return;
        if (commitIndex((saved) => removeBuild(saved, remove_id))) {
            storage.removeBuild(remove_id);
        }
    }, [storage, saveTextAndIndex, commitIndex, show, applySync]);

    const loadOtherTabVersion = useCallback(async (beforeApply: () => void) => {
        const episode = conflict_ref.current;
        if (episode.status === 'none') return false;
        const load = beginLoad();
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
        show({ id, form: checked.form }, episode.text);
        setConflict((state) => nextConflict(state, { kind: 'loaded' }));
        return true;
    }, [beginLoad, isCurrentLoad, finishLoad, notify, setConflict, show]);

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
        if (id === id_ref.current) return;
        storage.removeBuild(id);
        commitIndex((saved) => removeBuild(saved, id));
    }, [storage, commitIndex]);

    const current_meta = useMemo(
        () => index.builds.find((build) => build.id === current.id) ?? newBuildMeta(current.id, current.form, null, 0),
        [index.builds, current.id, current.form],
    );
    const library = useMemo((): BuildLibrary => ({
        builds: index.builds,
        writable,
        current_id: current.id,
        current_meta,
        openBuild,
        newBuild,
        addSavedBuild,
        duplicateBuild,
        renameBuild,
        deleteBuild,
        addBuild,
        restore,
        refused,
        removeRefused,
        unsaved_edit,
        hasUnsavedEdit,
        suppressAutoUndo,
        conflict,
        loadOtherTabVersion,
        closeConflict,
    }), [index.builds, writable, current.id, current_meta, openBuild, newBuild, addSavedBuild, duplicateBuild, renameBuild, deleteBuild, addBuild, restore, refused, removeRefused, unsaved_edit, hasUnsavedEdit, suppressAutoUndo, conflict, loadOtherTabVersion, closeConflict]);

    return {
        config: current.form, setConfig, resetConfig, readAgain, captureBuildMutation, commitBuildReplacement,
        is_loaded, load_error, unchecked, load_notice, dismissLoadNotice, library,
    };
}
