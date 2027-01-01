import { sameItem } from 'clock-generator/light';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { askEngine } from '@/worker/engineClient';
import { buildFileName, buildTitles, classifyStorageEvent, copyName, DELETED_ELSEWHERE_MESSAGE, SAVED_AGAIN_MESSAGE, mostRecent, nextConflict, NO_CONFLICT, otherTabProblemMessage, REFUSED_BUILD_DOWNLOAD, refusedOpenNotice, refusedStartNotice, removeBuild, renameBuild as renameIndexBuild, setBuildItem, STORAGE_FULL_MESSAGE, touchBuild, upsertBuild, type BuildMeta, type ConflictState, type LibraryIndex, UNTITLED_BUILD } from '@/utils/buildLibrary';
import { useNotify } from '@/hooks/useMessages';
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
    // the text this tab last wrote or loaded for its build, which another tab's save is told from
    const last_text_ref = useRef<string | null>(start_meta ? null : stored?.text ?? null);
    // this tab's build was deleted in another tab: it stays open here, and the next save lists it again
    const deleted_elsewhere_ref = useRef(false);
    // a save failed: the warning shows once, until a save works again
    const storage_full_ref = useRef(false);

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
        setConflictState(value);
    }, []);

    /** The index to show: as given, with this tab's build kept while it is open here after another tab deleted it */
    const showIndex = useCallback((next: LibraryIndex) => {
        const id = id_ref.current;
        const own = index_ref.current.builds.find((build) => build.id === id);
        const shown = deleted_elsewhere_ref.current && own && !next.builds.some((build) => build.id === id) ? upsertBuild(next, own) : next;
        index_ref.current = shown;
        setIndex(shown);
    }, []);

    /**
     * Changes the index as saved now (another tab may have changed it since this one read it) and saves it; one that
     * cannot be saved is kept in memory, and the answer is then false. `force` saves it even when the change gives the
     * same index.
     */
    const commitIndex = useCallback((update: (index: LibraryIndex) => LibraryIndex, { force = false } = {}): boolean => {
        const base = storage.readIndex() ?? index_ref.current;
        const next = update(base);
        const saved = next === base && !force || writable && storage.writeIndex(next);
        showIndex(next);
        return saved;
    }, [storage, writable, showIndex]);

    /**
     * Ends the mark of a deletion once another tab has the build back, its text and its line in the list: what is saved is
     * then that tab's, and only an edit here may save over it.
     */
    const noticeRestored = useCallback(() => {
        const id = id_ref.current;
        if (!deleted_elsewhere_ref.current || storage.readBuild(id) === null) return;
        if (storage.readIndex()?.builds.some((build) => build.id === id)) deleted_elsewhere_ref.current = false;
    }, [storage]);

    /**
     * Lists this tab's build again after another tab deleted it, once its own text is saved. While the list cannot be
     * saved, a reload would not find the build: it stays marked as deleted, so the next edit or name tries again.
     */
    const listAgain = useCallback((meta: BuildMeta): boolean => {
        if (!commitIndex((saved) => upsertBuild(saved, meta), { force: true })) return false;
        deleted_elsewhere_ref.current = false;
        storage_full_ref.current = false;
        // in the place of the message that it was deleted
        notify({ text: SAVED_AGAIN_MESSAGE });
        return true;
    }, [commitIndex, notify]);

    /** Opens a build in this tab: the form and its id change together, and any warning about the build before goes */
    const show = useCallback((next: Omit<OpenBuild, 'revision'>, text: string | null) => {
        load_intent_ref.current++;
        pending_load_ref.current = null;
        initial_completion_ref.current = null;
        setIsLoaded(true);
        setLoadError(null);
        if (next.id !== id_ref.current) {
            deleted_elsewhere_ref.current = false;
        }
        id_ref.current = next.id;
        form_ref.current = next.form;
        const revision = ++revision_ref.current;
        written_revision_ref.current = text === null ? null : revision;
        last_text_ref.current = text;
        setCurrent({ ...next, revision });
        setConflict((state) => nextConflict(state, { kind: 'switched' }));
    }, [setConflict]);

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

    // Save the build to its own key whenever it changes, once the saved one is loaded; text equal to what is saved is
    // not written again (one less write, and no storage event in the other tabs)
    useEffect(() => {
        if (!is_loaded) return;
        noticeRestored();
        // Each change by the user is written once, over whatever is saved. After a load, a read or a fallback to the defaults
        // the page writes on its own, and never over what another tab saved or deleted since.
        if (current.revision === written_revision_ref.current
            && (deleted_elsewhere_ref.current || storage.readBuild(current.id) !== last_text_ref.current)) return;
        written_revision_ref.current = current.revision;
        const text = serializeConfig(current.form);
        const warnOnce = () => {
            if (storage_full_ref.current) return;
            storage_full_ref.current = true;
            notify({ severity: 'warning', text: STORAGE_FULL_MESSAGE });
        };
        const outcome = storage.saveBuild(current.id, text);
        if (outcome === 'failed') {
            warnOnce();
            return;
        }
        last_text_ref.current = text;
        // text saved before, while the list could not be, still has to be listed
        const lists_again = deleted_elsewhere_ref.current;
        if (!lists_again) storage_full_ref.current = false;
        if (outcome === 'unchanged' && !lists_again) return;
        setConflict((state) => nextConflict(state, { kind: 'saved-here' }));
        const own = index_ref.current.builds.find((build) => build.id === current.id);
        const item = current.form.setpoint.item;
        if (lists_again && own) {
            // deleted in another tab: this edit lists it again
            if (!listAgain({ ...own, item })) warnOnce();
        } else if (own && !sameItem(own.item, item)) {
            // the menu names a build after its target recipe without reading it: the index keeps a copy
            commitIndex((saved) => setBuildItem(saved, current.id, item));
        }
    }, [current, is_loaded, storage, notify, setConflict, commitIndex, listAgain, noticeRestored]);

    // the other tabs: the browser tells every tab of this site but the one that wrote
    useEffect(() => storage.subscribeOtherTabs((event) => {
        noticeRestored();
        const saved = event.key === null ? storage.indexNow(index_ref.current) : index_ref.current;
        const change = classifyStorageEvent(event, { active_id: id_ref.current, last_text: last_text_ref.current, index: saved });
        if (change === 'ignore') return;
        if (change === 'changed-elsewhere') {
            setConflict((state) => nextConflict(state, { kind: 'event', text: event.newValue ?? '' }));
            return;
        }
        if (change === 'deleted-elsewhere' && !deleted_elsewhere_ref.current) {
            // the build's key and the index both go: one warning
            deleted_elsewhere_ref.current = true;
            last_text_ref.current = null;
            notify({ severity: 'warning', text: DELETED_ELSEWHERE_MESSAGE });
        }
        showIndex(storage.indexNow(index_ref.current));
    }), [storage, notify, setConflict, showIndex, noticeRestored]);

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

    const openBuild = useCallback(async (id: string) => {
        const load = beginLoad();
        const loaded = await loadBuild(id, () => isCurrentLoad(load));
        if (loaded === null || !isCurrentLoad(load)) { finishLoad(load); return false; }
        show({ id, form: loaded.form }, loaded.text);
        commitIndex((saved) => touchBuild(saved, id, Date.now()));
        return true;
    }, [beginLoad, isCurrentLoad, finishLoad, loadBuild, show, commitIndex]);

    const newBuild = useCallback(() => {
        const form = createDefaultConfig();
        const meta = newBuildMeta(crypto.randomUUID(), form, null, Date.now());
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return meta;
    }, [show, commitIndex]);

    const addSavedBuild = useCallback((form: ConfigFormData, name: string | null) => {
        // the last changes of the open build are on the page alone while the storage is full
        if (!writable || storage_full_ref.current) return null;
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
        const source = ownMeta();
        const { _layout: layout } = form_ref.current;
        // fresh _uuids, through the saved text, and no steps of the source
        const form = layout !== undefined ? layoutForm(layout.build, layout.read?.kind === 'failed' ? null : layout.read)
            : readSavedConfig(serializeConfig(form_ref.current)) ?? createDefaultConfig();
        const meta = newBuildMeta(crypto.randomUUID(), form, source.name === null ? null : copyName(source.name), Date.now());
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return meta;
    }, [ownMeta, show, commitIndex]);

    const renameBuild = useCallback((name: string | null) => {
        const own = ownMeta();
        noticeRestored();
        if (deleted_elsewhere_ref.current) {
            // deleted in another tab: naming it keeps it, as an edit does
            const text = serializeConfig(form_ref.current);
            const named = { ...own, name };
            const is_saved = storage.saveBuild(own.id, text) !== 'failed';
            if (is_saved) last_text_ref.current = text;
            // the name stays on the page for the next try; the list never names a build whose text is not saved
            else showIndex(upsertBuild(index_ref.current, named));
            if (is_saved && listAgain(named)) return;
            storage_full_ref.current = true;
            notify({ severity: 'warning', text: STORAGE_FULL_MESSAGE });
            return;
        }
        commitIndex((saved) => renameIndexBuild(saved, own.id, name));
    }, [ownMeta, storage, notify, commitIndex, listAgain, noticeRestored, showIndex]);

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
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(saved, meta));
        return { id: meta.id, previous };
    }, [ownMeta, show, commitIndex]);

    const restore = useCallback(({ meta, form, remove_id }: { meta: BuildMeta; form: ConfigFormData; remove_id?: string }) => {
        if (remove_id !== undefined) storage.removeBuild(remove_id);
        show({ id: meta.id, form }, null);
        commitIndex((saved) => upsertBuild(remove_id === undefined ? saved : removeBuild(saved, remove_id), { ...meta, openedAt: Date.now() }));
    }, [storage, show, commitIndex]);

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
        conflict,
        loadOtherTabVersion,
        closeConflict,
    }), [index.builds, writable, current.id, current_meta, openBuild, newBuild, addSavedBuild, duplicateBuild, renameBuild, deleteBuild, addBuild, restore, refused, removeRefused, conflict, loadOtherTabVersion, closeConflict]);

    return {
        config: current.form, setConfig, resetConfig, readAgain, captureBuildMutation, commitBuildReplacement,
        is_loaded, load_error, unchecked, load_notice, dismissLoadNotice, library,
    };
}
