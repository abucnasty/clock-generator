import ContentPaste from '@mui/icons-material/ContentPaste';
import MoreVert from '@mui/icons-material/MoreVert';
import { Alert, Box, Button, Tooltip, Typography, IconButton, TextField, useMediaQuery, useTheme } from '@mui/material';
import { configFormatProblem, isItemRef, Option, retiredPeriodSettingsProblem, sameItem, withoutPastedBuild, type ItemRef } from 'clock-generator/light';
import { useRef, useState, useCallback, useImperativeHandle, useLayoutEffect } from 'react';
import type { Config, ImportInputs } from 'clock-generator/browser';
import { readConfigFile } from '@/utils/configForm/formConfig';
import { useDismissMessage, useNotify } from '@/hooks/useMessages';
import { useGameNames } from '@/hooks/useGameNames';
import { countOf, describePaste, exampleUndoMessage, UNDO_IMPORT_MESSAGE, UNDO_RESET_MESSAGE } from '@/utils/undoSnapshot';
import { isBuildFile } from '@/utils/sidecarExport';
import { INTRO_BUTTONS, openFileProblem, PASTE_PROMPTS, type PastePrompt } from '@/utils/wayIn';
import { targetToFill } from '@/utils/pasteTarget';
import type { ExampleBuild } from '@/utils/exampleBuilds';
import { focusSetpointHeading } from '@/utils/introCard';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { buildFileName } from '@/utils/buildLibrary';
import { configKeyOf } from '@/utils/resultsStaleness';
import { canShare, encodeShareLink, SHARE_COPIED_MESSAGE, SHARE_FALLBACK_TEXT, SHARE_TOO_BIG_MESSAGE, SHARE_UNSUPPORTED_MESSAGE, shareLinkNotice, shareLongLinkWarning, shareLongMessage } from '@/utils/shareLink';
import { askEngine } from '@/worker/engineClient';
import { refusedConfigOf } from '@/worker/types';
import { AppDialog } from '@/controls/AppDialog';
import { RefusedConfigDialog, type RefusedKind } from '@/components/RefusedConfigDialog';
import { ConfigImportConfirmDialog } from './ConfigImportConfirmDialog';
import { PasteFromFactorioDialog } from './PasteFromFactorioDialog';
import { useImportPreviewState } from './preview/useImportPreviewState';
import { ExamplesDialog } from './ExamplesDialog';
import { BLUEPRINT_FAILED_PROMPT, BLUEPRINT_PROMPTS, isJsonText } from '@/utils/blueprintPaste';
import { openProfileStore, STARTING_TEMPLATE_ID } from '@/utils/researchProfiles';
import { researchChoiceOf } from '@/utils/researchLine';
import { CONFIG_COPIED_MESSAGE, CONFIG_COPY_FAILED_MESSAGE, EXAMPLE_FAILED_MESSAGE, SAVED_MESSAGE, configurationFileText, isSidecarExportText, withRouteGeometry,
    type ConfigImportExportProps, type PreparedLink } from './configImportExportHelpers';
import { freshImportSelections, hasCurrentProduct, pendingBlueprintImport, type BlueprintChange, type BlueprintSession, type PendingImport } from './preview/pendingImport';
import { withoutBoundaryAnswers } from './questions/answers';
import { ConfigImportExportMenu } from './ConfigImportExportMenu';

export function ConfigImportExport({
    ref,
    profile_storage,
    onEntryStart,
    config,
    current_form,
    target: current_target,
    onImport,
    onApplyPaste,
    onReset,
    onBuildReplaced,
    onUndoable,
    onShowIntro,
    paste_is_next_step,
    build_name,
    build_title,
    tools_menu_items = [],
    renderControls, onInstall, onCheckOnly, check_disabled, onOpenResearchProfiles, item_names = [], mined_item_names,
}: ConfigImportExportProps) {
    const file_input_ref = useRef<HTMLInputElement>(null);
    // below 600px the app bar's Paste button says only "Paste", so the title keeps its room
    const theme = useTheme();
    const narrow = useMediaQuery(theme.breakpoints.down('sm'));
    const compact_toolbar = useMediaQuery(theme.breakpoints.down('lg'));
    const notify = useNotify();
    const { itemLabel, names } = useGameNames();
    const dismiss = useDismissMessage();
    // the last error of opening a build file or loading an example, which goes as soon as the player tries again
    const error_id_ref = useRef<number | null>(null);
    const closeLastError = useCallback(() => {
        if (error_id_ref.current !== null) {
            dismiss(error_id_ref.current);
            error_id_ref.current = null;
        }
    }, [dismiss]);

    // State for the hamburger menu
    const [menu_anchor_el, setMenuAnchorEl] = useState<null | HTMLElement>(null);
    const menu_open = Boolean(menu_anchor_el);

    const preview_state = useImportPreviewState({ current_form, current_target, item_names, itemLabel });
    const {
        pending_import, setPendingImport, import_selections, setImportSelections, reset, toggleSelection,
        setBlueprintAskOut, live_blueprint_ref, selected_incoming, selected_selections, selected_preview,
        can_import, importedForm, pasteToStore,
    } = preview_state;

    // the Paste from Factorio dialog, open when the clipboard could not be used, with why
    const [paste_dialog, setPasteDialog] = useState<{ prompt: PastePrompt | null; id: number; session: number } | null>(null);
    // Source of truth for which entry can still replace this opening, even after Undo restores identical bytes.
    const entry_request_ref = useRef(0);
    // the press of Import that waits for its stored blueprint, with what it imports; null once anything stops it
    const waiting_import_ref = useRef<{ state: string } | null>(null);
    useLayoutEffect(() => () => { entry_request_ref.current++; waiting_import_ref.current = null; }, []);
    const paste_busy_ref = useRef(false);
    const prompt_count_ref = useRef(0);
    const showPastePrompt = useCallback((prompt: PastePrompt) => {
        const id = ++prompt_count_ref.current;
        const session = entry_request_ref.current;
        setPasteDialog(current => ({ prompt, id, session: current?.session ?? session }));
    }, []);
    const stopImport = useCallback(() => { waiting_import_ref.current = null; }, []);
    const retireEntry = useCallback(() => {
        entry_request_ref.current++;
        stopImport();
        paste_busy_ref.current = false;
        setPasteDialog(null);
        reset();
    }, [reset, stopImport]);
    // what had the focus when the confirm dialog opened, for it to go back to; see handleConfirmExited
    const confirm_opener_ref = useRef<Element | null>(null);
    const [examples_open, setExamplesOpen] = useState(false);

    const handleExport = useCallback(() => {
        if (!config) return;
        const json_string = configurationFileText(config);
        const blob = new Blob([json_string], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = buildFileName(build_title);
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        notify({ severity: 'success', text: SAVED_MESSAGE });
    }, [config, build_title, notify]);

    const handleCopyConfiguration = useCallback(() => {
        if (!config) return;
        let writing: Promise<void>;
        try {
            writing = navigator.clipboard.writeText(configurationFileText(config));
        } catch (error) {
            // no clipboard API: a page not served over https, or an old browser
            writing = Promise.reject(error);
        }
        writing.then(
            () => notify({ severity: 'success', text: CONFIG_COPIED_MESSAGE }),
            () => notify({ severity: 'error', text: CONFIG_COPY_FAILED_MESSAGE }),
        );
    }, [config, notify]);

    // the share link, made when the menu opens: the copy then runs inside the click, which a browser asks of it
    const prepared_link_ref = useRef<PreparedLink | null>(null);
    const [fallback_link, setFallbackLink] = useState<string | null>(null);
    const prepareShareLink = useCallback((): PreparedLink | null => {
        if (!config || !canShare()) return null;
        const tag = `${configKeyOf(config)}\n${build_name ?? ''}`;
        if (prepared_link_ref.current?.tag === tag) return prepared_link_ref.current;
        const prepared: PreparedLink = {
            tag,
            promise: encodeShareLink({ name: build_name, config }, window.location.origin + window.location.pathname),
            link: null,
        };
        prepared.promise.then((link) => { prepared.link = link; }, () => {});
        prepared_link_ref.current = prepared;
        return prepared;
    }, [config, build_name]);

    const handleCopyShareLink = useCallback(() => {
        const prepared = prepareShareLink();
        if (!prepared) {
            notify({ severity: 'error', text: SHARE_UNSUPPORTED_MESSAGE });
            return;
        }
        const copy = (link: string) => {
            const notice = shareLinkNotice(link.length);
            if (notice === 'too-long') {
                notify({ severity: 'error', text: SHARE_TOO_BIG_MESSAGE });
                return;
            }
            const copied = () => notify(notice === 'long'
                ? { severity: 'warning', text: shareLongMessage(link.length) }
                : { severity: 'success', text: SHARE_COPIED_MESSAGE });
            let writing: Promise<void>;
            try {
                writing = navigator.clipboard.writeText(link);
            } catch (error) {
                // no clipboard API: a page not served over https, or an old browser
                writing = Promise.reject(error);
            }
            writing.then(copied, () => setFallbackLink(link));
        };
        if (prepared.link !== null) {
            copy(prepared.link);
        } else {
            prepared.promise.then(copy, (error) => {
                console.error('Share link error:', error);
                notify({ severity: 'error', text: SHARE_UNSUPPORTED_MESSAGE });
            });
        }
    }, [prepareShareLink, notify]);

    const handleImportClick = useCallback(() => {
        file_input_ref.current?.click();
    }, []);

    // a file, paste or example whose configuration the site does not read: the message, with Paste a blueprint
    const [refused, setRefused] = useState<RefusedKind | null>(null);
    const closeRefused = useCallback(() => setRefused(null), []);

    /** Check both success and refusal against the opening that asked for the file. */
    const importConfigText = useCallback(async (request: number, text: string, undo_message: string, prototype_source?: 'sample') => {
        // values out of bounds are kept, for the form to show; only a broken file is rejected
        let parsed_config: Config;
        try {
            parsed_config = await askEngine({ kind: 'config-file', config: readConfigFile(text) });
        } catch (error) {
            if (request !== entry_request_ref.current) return;
            const refusal = refusedConfigOf(error);
            if (refusal === null) throw error;
            setRefused(refusal);
            return;
        }
        if (request !== entry_request_ref.current) return;
        // its Undo message says what replaced the build
        onUndoable(undo_message);
        onImport(parsed_config, prototype_source);
        onBuildReplaced();
    }, [onImport, onBuildReplaced, onUndoable]);

    // the research profiles, for the chooser of a pasted blueprint; the choice is remembered
    const [profile_store] = useState(() => openProfileStore(profile_storage));
    const blueprint_ask_ref = useRef(0);
    /** Asks the import for the session, with `item`: the item of the setpoint that holds after import */
    const askBlueprint = useCallback((session: Pick<BlueprintSession, 'text' | 'answers' | 'circuit_recipes' | 'inserter_filters' | 'profile_id' | 'setpoint' | 'selection' | 'product' | 'route_pieces'>, item: ItemRef | null) => {
        const entry = profile_store.find(session.profile_id) ?? profile_store.find(STARTING_TEMPLATE_ID)!;
        const research: ImportInputs['research'] = researchChoiceOf(entry);
        return askEngine({ kind: 'pasted-blueprint', text: session.text, inputs: {
            research, answers: session.answers, setpoint: {
                ...(item !== null && !(session.selection.length > 0 && session.product !== undefined) && { item }),
                copies: session.setpoint.copies,
            },
            ...(session.circuit_recipes && { circuit_recipes: session.circuit_recipes }),
            ...(Object.keys(session.inserter_filters).length > 0 && { inserterFilters: session.inserter_filters }),
            // the pieces of this text are kept from its first reply: they are not sent again for each answer
            ...(session.route_pieces !== undefined && { omitRouteGeometry: true as const }),
            ...(session.selection.length > 0 && { selection: session.selection }),
            ...(isItemRef(session.product) && (session.selection.length > 0
                ? { sectionProduct: session.product } : { product: session.product })),
        } });
    }, [profile_store]);

    /**
     * The item of the setpoint that holds after import: the row's where it is ticked and has an item (Apply writes a row
     * with no item nowhere), or where the user's build has none; else the user's build's, which the import keeps
     */
    const heldItem = useCallback((session: Pick<BlueprintSession, 'setpoint' | 'product'>, ticked: boolean) => {
        if (session.product !== undefined) return session.product;
        return (ticked && session.setpoint.item !== null) || current_target.item === null ? session.setpoint.item : current_target.item;
    }, [current_target.item]);

    /**
     * The row where the paste suggests no setpoint: empty, as over a build with no setpoint, never the user's build's setpoint;
     * the copies are kept
     */
    const emptyRow = useCallback((copies: number): BlueprintSession['setpoint'] => {
        const empty = current_target.item === null ? current_target : createDefaultConfig().setpoint;
        return { item: empty.item, items_per_second: empty.items_per_second, copies };
    }, [current_target]);

    /**
     * Asks the import for the session's inputs, with the item that holds after import (`ticked`: the setpoint row is ticked).
     * While the row's setpoint is the import's suggestion (the user typed none), it follows the suggestion, which an answer
     * can change, and is emptied where the answer suggests none; the import is asked once more where that changes the item
     * that holds, which can settle a drill's ore. Gives the item the answer was asked with.
     */
    const settle = useCallback(async (
        session: Omit<BlueprintSession, 'pasted' | 'failed'>, ticked: boolean, followSuggestion: () => boolean = () => true,
    ): Promise<{ session: Omit<BlueprintSession, 'pasted' | 'failed'>; answer: Awaited<ReturnType<typeof askBlueprint>>; item: ItemRef | null }> => {
        let item = heldItem(session, ticked);
        let answer = await askBlueprint(session, item);
        if (answer.kind !== 'build') return { session, answer, item };
        if ((answer.products?.length ?? 0) <= 1 && session.product !== undefined) {
            const had_product = session.product !== null;
            session = { ...session, product: undefined, suggested: true, item_edited: false,
                setpoint: emptyRow(session.setpoint.copies) };
            if (had_product) {
                // An explicit product request can still return a cut when only one product remains.
                item = heldItem(session, ticked);
                answer = await askBlueprint(session, item);
                if (answer.kind !== 'build') return { session, answer, item };
            }
        }
        if ((answer.products?.length ?? 0) <= 1 && session.suggested && followSuggestion()) {
            const suggestion = Option.toNullable(answer.suggested_target);
            if (session.item_edited && !sameItem(suggestion?.target.item, item)) return { session, answer, item };
            const filled = suggestion === null ? null : targetToFill(suggestion);
            const setpoint = filled === null ? emptyRow(session.setpoint.copies)
                : { item: filled.item, items_per_second: filled.items_per_second, copies: session.setpoint.copies };
            session = { ...session, setpoint };
            const moved_item = heldItem(session, ticked);
            if (!sameItem(moved_item, item)) {
                item = moved_item;
                answer = await askBlueprint(session, item);
                if (answer.kind !== 'build') return { session, answer, item };
            }
        }
        if ((answer.products?.length ?? 0) > 1) {
            const suggestion = Option.toNullable(answer.suggested_target);
            const product = session.product ?? null;
            const valid = product !== null && suggestion !== null && sameItem(answer.selection?.product, product) && sameItem(suggestion.target.item, product);
            const setpoint = valid
                ? { ...session.setpoint, item: product, items_per_second: session.suggested ? targetToFill(suggestion).items_per_second : session.setpoint.items_per_second }
                : emptyRow(session.setpoint.copies);
            return { session: { ...session, product, setpoint, suggested: session.product === undefined || session.suggested, item_edited: false },
                answer, item: product };
        }
        return { session, answer, item };
    }, [askBlueprint, heldItem, emptyRow]);

    /** Reads a pasted blueprint through the import and opens the confirm dialog for it, or says why it could not */
    const startBlueprintPaste = useCallback(async (text: string, request: number): Promise<PastePrompt | null> => {
        // the profiles as the profiles dialog left them
        profile_store.reload();
        const profile_id = profile_store.startingId();
        // the row is ticked where the user's build has no setpoint; it always starts from the paste's own suggestion, and is
        // empty, as over a build with no setpoint, where the paste suggests none; the copies start from the user's build
        const ticked = current_target.item === null;
        const asked = { text, answers: {}, inserter_filters: {}, profile_id, overrides: {}, selection: [], suggested: true, item_edited: false, setpoint: emptyRow(current_target.copies) };
        const ask = ++blueprint_ask_ref.current;
        let settled: Awaited<ReturnType<typeof settle>>;
        try {
            settled = await settle(asked, ticked);
        } catch (error) {
            if (request !== entry_request_ref.current) return null;
            console.error('Blueprint paste error:', error);
            return BLUEPRINT_FAILED_PROMPT;
        }
        if (request !== entry_request_ref.current || ask !== blueprint_ask_ref.current) return null;
        const { answer } = settled;
        if (answer.kind === 'problem') return BLUEPRINT_PROMPTS[answer.problem];
        confirm_opener_ref.current = document.activeElement;
        setBlueprintAskOut(false);
        const routed = withRouteGeometry(answer, undefined);
        setPendingImport(pendingBlueprintImport({ ...settled.session, pasted: routed.pasted, route_pieces: routed.route_pieces, failed: false }));
        // everything there is; the setpoint only where the user's build has none
        setImportSelections({ ...freshImportSelections(), target: ticked });
        return null;
    }, [settle, current_target, emptyRow, profile_store, setBlueprintAskOut, setImportSelections, setPendingImport]);

    /** Asks the import again for a changed session (`ticked`: the setpoint row is ticked), and shows its answer once it is in */
    const askAgain = useCallback((first: BlueprintSession, first_ticked: boolean) => {
        const ask = ++blueprint_ask_ref.current;
        const request = entry_request_ref.current;
        const isCurrent = () => ask === blueprint_ask_ref.current && request === entry_request_ref.current;
        // A pick can keep the item already asked for. Use that answer without asking for its suggestion's item.
        const followSuggestion = () => {
            const live = live_blueprint_ref.current.session;
            return isCurrent() && (!live?.item_edited || (live.suggested && sameItem(live.setpoint.item, first.setpoint.item)));
        };
        setBlueprintAskOut(true);
        // Edits made while the ask was out are in the live session.
        const withTyped = (answered: BlueprintSession, live: BlueprintSession | undefined): BlueprintSession => {
            if (!live) return answered;
            if (answered.product !== undefined) {
                const rate = hasCurrentProduct(answered) && sameItem(live.product, answered.product) && !live.suggested
                    ? live.setpoint.items_per_second : answered.setpoint.items_per_second;
                return { ...answered, overrides: live.overrides, suggested: !sameItem(live.product, answered.product) || live.suggested,
                    setpoint: { ...answered.setpoint, items_per_second: rate } };
            }
            if (live.product !== undefined) return { ...answered, overrides: live.overrides };
            // the rate follows the suggestion only while the live setpoint still does
            const rate = live.suggested ? answered.setpoint.items_per_second : live.setpoint.items_per_second;
            const item = live.item_edited ? live.setpoint.item : answered.setpoint.item;
            return { ...answered, overrides: live.overrides, suggested: live.suggested, item_edited: live.item_edited,
                setpoint: { ...answered.setpoint, item, items_per_second: rate } };
        };
        const keepTyped = (answered: BlueprintSession) => (previous: PendingImport | null): PendingImport => pendingBlueprintImport(withTyped(answered, previous?.blueprint));
        const run = (next: BlueprintSession, ticked: boolean) => {
            // the dialog keeps the values this ask tried, and says it failed
            const fail = () => {
                setBlueprintAskOut(false);
                setPendingImport(previous => pendingBlueprintImport({ ...(previous?.blueprint ?? next), failed: true }));
            };
            settle(next, ticked, followSuggestion).then(({ session, answer, item }) => {
                if (!isCurrent()) return;
                if (answer.kind !== 'build') {
                    fail();
                    return;
                }
                const selection = answer.selection?.product === undefined ? answer.selection?.units ?? [] : session.selection;
                const routed = withRouteGeometry(answer, session.route_pieces);
                const answered: BlueprintSession = { ...session, selection, pasted: routed.pasted, route_pieces: routed.route_pieces, failed: false };
                setPendingImport(keepTyped(answered));
                // an edit made while the ask was out can change the item that holds after import (a typed rate ticks the row,
                // which then holds the answer's item): the import is asked once more with that item, and Import stays off till then
                const live = live_blueprint_ref.current;
                const shown = withTyped(answered, live.session);
                if (!sameItem(heldItem(shown, live.ticked), item)) {
                    run(shown, live.ticked);
                    return;
                }
                setBlueprintAskOut(false);
            }, error => {
                if (!isCurrent()) return;
                console.error('Blueprint paste error:', error);
                fail();
            });
        };
        run(first, first_ticked);
    }, [settle, heldItem, live_blueprint_ref, setBlueprintAskOut, setPendingImport]);

    /** A change in the dialog of a pasted blueprint; the import is asked again where the change can move what it gives */
    const changeBlueprint = useCallback((change: BlueprintChange) => {
        const current = pending_import?.blueprint;
        if (!current) return;
        const fluids = current.pasted.fluid_products ?? [];
        // Switching between product units updates an auto-filled rate. A typed rate stays with the user's edit.
        const changed_target = change.setpoint;
        const follows = current.suggested && change.item_edited === true && changed_target !== undefined
            && fluids.some(entry => sameItem(entry, current.setpoint.item) || sameItem(entry, changed_target.item));
        // a setpoint the user typed is theirs: it no longer follows the suggestion, and the row is ticked for it
        const next: BlueprintSession = { ...current, ...change, ...(change.setpoint && { suggested: follows }),
            ...(change.selection !== undefined && { prefer_whole_section: false }),
            ...((change.product !== undefined || (change.selection !== undefined && current.product !== undefined)) && {
                // A shared boundary can carry a different item in the next selection.
                answers: withoutBoundaryAnswers(current.answers),
                product: change.product, setpoint: emptyRow(current.setpoint.copies), suggested: true, item_edited: false,
            }) };
        if (change.setpoint) setImportSelections(selections => selections.target ? selections : { ...selections, target: true });
        const ticked = change.setpoint !== undefined || import_selections.target;
        const asks = change.circuit_recipes !== undefined || change.answers !== undefined || change.inserter_filters !== undefined || change.profile_id !== undefined || change.selection !== undefined
            || change.product !== undefined
            || (change.setpoint !== undefined && change.setpoint.copies !== current.setpoint.copies)
            || !sameItem(heldItem(next, ticked), heldItem(current, import_selections.target));
        setPendingImport(pendingBlueprintImport(next));
        if (asks) askAgain(next, ticked);
    }, [pending_import, askAgain, heldItem, emptyRow, import_selections.target, setImportSelections, setPendingImport]);

    /** Retry after a failed ask: the import is asked again with the values that ask tried */
    const retryBlueprint = useCallback(() => {
        const current = pending_import?.blueprint;
        if (current?.failed) askAgain(current, import_selections.target);
    }, [pending_import, askAgain, import_selections.target]);

    /**
     * Reads a paste and opens the confirm dialog for it: a blueprint goes through the import; JSON is a build file, to open
     * with Open, or an export of the Sidecar mod, which gets its message. Returns why it could not, for the Paste from
     * Factorio dialog to say, or null once the confirm dialog or a message is open.
     */
    const startPaste = useCallback(async (text: string, request: number): Promise<PastePrompt | null> => {
        if (request !== entry_request_ref.current) return null;
        if (text.trim() === '') return PASTE_PROMPTS.empty;
        if (!isJsonText(text)) return startBlueprintPaste(text.trim(), request);
        // a build file of another format is refused here as when it is opened; one of this format is opened with Open
        let value: unknown;
        try {
            value = JSON.parse(text);
        } catch {
            value = undefined;
        }
        const format = isBuildFile(value) ? configFormatProblem(value) : null;
        if (format !== null) {
            setRefused(format);
            return null;
        }
        // a build file of this format is opened with Open, unless it states a retired setting, which Open refuses too: its
        // message names the field. Any other JSON is an export of the Sidecar mod, no longer read
        if (value === undefined) return PASTE_PROMPTS['not-json'];
        if (isBuildFile(value)) {
            const retired = retiredPeriodSettingsProblem(value);
            return retired === null ? PASTE_PROMPTS['build-file'] : { severity: 'warning', text: retired };
        }
        setRefused('sidecar');
        return null;
    }, [startBlueprintPaste]);

    const beginEntry = useCallback(() => {
        onEntryStart?.();
        closeLastError();
        retireEntry();
        return entry_request_ref.current;
    }, [onEntryStart, closeLastError, retireEntry]);

    const openBuild = useCallback(async (read: () => Promise<string>, example?: ExampleBuild) => {
        const request = beginEntry();
        try {
            const content = await read();
            if (request !== entry_request_ref.current) return;
            if (example) {
                await importConfigText(request, content, exampleUndoMessage(example, itemLabel), 'sample');
            } else if (!isJsonText(content)) {
                const prompt = await startPaste(content, request);
                if (request === entry_request_ref.current && prompt) showPastePrompt(prompt);
            } else if (isSidecarExportText(content)) {
                setRefused('sidecar');
            } else {
                await importConfigText(request, content, UNDO_IMPORT_MESSAGE);
            }
        } catch (error) {
            if (request !== entry_request_ref.current) return;
            console.error(example ? 'Example error:' : 'Open configuration file error:', error);
            error_id_ref.current = notify({ severity: 'error', text: example ? EXAMPLE_FAILED_MESSAGE : openFileProblem(error) });
        }
    }, [beginEntry, itemLabel, startPaste, importConfigText, notify, showPastePrompt]);

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        // Allow another choice of the same file while this read is pending.
        event.target.value = '';
        void openBuild(() => file.text());
    };

    // the clipboard is read in the click itself: a browser refuses a read after an await or a timer
    const handlePasteFromFactorio = useCallback(() => {
        const request = beginEntry();
        let reading: Promise<string>;
        try {
            reading = navigator.clipboard.readText();
        } catch (error) {
            // no clipboard API: a page not served over https, or an old browser
            reading = Promise.reject(error);
        }
        reading.then(
            async (text) => {
                if (request !== entry_request_ref.current) return;
                const prompt = await startPaste(text, request);
                if (request === entry_request_ref.current && prompt) showPastePrompt(prompt);
            },
            () => { if (request === entry_request_ref.current) showPastePrompt(PASTE_PROMPTS.unreadable); },
        );
    }, [beginEntry, startPaste, showPastePrompt]);

    // a paste into the dialog's box, or Continue; one at a time
    const handlePasteSubmit = useCallback(async (text: string) => {
        if (paste_busy_ref.current) return;
        paste_busy_ref.current = true;
        const request = ++entry_request_ref.current;
        const prompt = await startPaste(text, request);
        if (request !== entry_request_ref.current) return;
        paste_busy_ref.current = false;
        if (prompt) {
            showPastePrompt(prompt);
        } else {
            setPasteDialog(null);
        }
    }, [startPaste, showPastePrompt]);

    const handleClosePasteDialog = retireEntry;

    const handlePickExample = (example: ExampleBuild) => {
        setExamplesOpen(false);
        void openBuild(async () => {
            const response = await fetch(`/examples/${example.file}`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.text();
        }, example);
    };

    const openExamples = useCallback(() => setExamplesOpen(true), []);
    const handleCloseExamples = useCallback(() => setExamplesOpen(false), []);

    useImperativeHandle(ref, () => ({ pasteFromFactorio: handlePasteFromFactorio, openExamples, retireEntry, stopImport }), [handlePasteFromFactorio, openExamples, retireEntry, stopImport]);

    /** What a press of Import would import of the dialog as it is now; null while Import is off */
    const importNow = () => {
        // the one list of causes the button reads: Import applies nothing while it has any
        if (!selected_incoming || !selected_preview || !can_import) return null;
        const imported = importedForm();
        if (imported === null) return null;
        const parts = selected_preview.counts.filter(row => row.replacing)
            .map(row => countOf(row.incoming, row.category.slice(0, -1), row.category));
        if (selected_selections.target && selected_incoming.fill !== null) parts.unshift('Setpoint');
        return { imported, parts, paste: pasteToStore() };
    };
    // the rows get new form keys each time they are made
    const stateOf = (now: ReturnType<typeof importNow>) => JSON.stringify(now, (key, value: unknown) => key === '_uuid' ? undefined : value);
    // whatever changed it, a dialog that would import something else stops the waiting import
    useLayoutEffect(() => {
        if (waiting_import_ref.current !== null && waiting_import_ref.current.state !== stateOf(importNow())) stopImport();
    });
    // a plain function: what it applies is made anew at each render
    const handleConfirmImport = async () => {
        const now = importNow();
        // another press of the same import asks nothing
        if (now === null || waiting_import_ref.current !== null) return;
        const { imported, parts, paste } = now;

        // the numbers of the rows and the blueprint they are of come and go together
        let next = withoutPastedBuild(imported);
        if (paste !== null) {
            const waiting = { state: stateOf(now) };
            waiting_import_ref.current = waiting;
            try {
                const blueprint = await askEngine({ kind: 'stored-blueprint', text: paste.text, removed_entities: paste.removed_entities });
                next = { ...imported, pasted_build: { blueprint, ...(paste.changed && { changed: true }) } };
            } catch (error) {
                console.error('Stored blueprint error:', error);
            }
            // the dialog was edited or closed, or the user went to another build, meanwhile
            if (waiting_import_ref.current !== waiting) return;
        }

        retireEntry();

        // one Undo for the whole paste, taken before any of it is applied; its message says what was imported
        onUndoable(describePaste(parts));
        onApplyPaste(next);
        onBuildReplaced();
    };

    const handleCancelImport = retireEntry;

    // the dialog puts the focus back itself: on its opener, unless an import took that off the page (the intro card's
    // Paste button, or the paste box), then on the Target Output heading rather than the page's body
    const handleConfirmExited = useCallback(() => {
        const opener = confirm_opener_ref.current;
        confirm_opener_ref.current = null;
        if (opener instanceof HTMLElement && opener.isConnected) {
            opener.focus();
        } else {
            focusSetpointHeading();
        }
    }, []);

    /** Ticks or unticks the setpoint row of a pasted blueprint; the import is asked again where that changes the item that holds after import */
    const toggleBlueprintTarget = useCallback(() => {
        toggleSelection('target');
        const current = pending_import?.blueprint;
        const ticked = !import_selections.target;
        if (current && !sameItem(heldItem(current, ticked), heldItem(current, import_selections.target))) askAgain(current, ticked);
    }, [toggleSelection, pending_import, import_selections.target, heldItem, askAgain]);

    const handleMenuOpen = useCallback((event: React.MouseEvent<HTMLElement>) => {
        setMenuAnchorEl(event.currentTarget);
        prepareShareLink();
    }, [prepareShareLink]);

    const handleMenuClose = useCallback(() => {
        setMenuAnchorEl(null);
    }, []);

    // Also anchors the help/tool actions opened from More options.
    const menu_button_ref = useRef<HTMLButtonElement>(null);

    // the file picker and the download are only allowed from the click itself: no await or timer before them
    const handleMenuImport = useCallback(() => {
        handleMenuClose();
        handleImportClick();
    }, [handleMenuClose, handleImportClick]);

    const handleMenuExport = useCallback(() => {
        handleMenuClose();
        handleExport();
    }, [handleMenuClose, handleExport]);

    const handleMenuCopyConfiguration = useCallback(() => {
        handleMenuClose();
        handleCopyConfiguration();
    }, [handleMenuClose, handleCopyConfiguration]);

    const handleMenuShare = useCallback(() => {
        handleMenuClose();
        handleCopyShareLink();
    }, [handleMenuClose, handleCopyShareLink]);

    const handleMenuResearchProfiles = useCallback(() => {
        handleMenuClose();
        onOpenResearchProfiles?.();
    }, [handleMenuClose, onOpenResearchProfiles]);

    const handleMenuExamples = useCallback(() => {
        handleMenuClose();
        openExamples();
    }, [handleMenuClose, openExamples]);

    const handleMenuGettingStarted = useCallback(() => {
        handleMenuClose();
        onShowIntro();
    }, [handleMenuClose, onShowIntro]);

    const handleMenuReset = useCallback(() => {
        handleMenuClose();
        onUndoable(UNDO_RESET_MESSAGE);
        onReset();
        onBuildReplaced();
    }, [handleMenuClose, onReset, onBuildReplaced, onUndoable]);

    const paste_button = <>
        {/* the way in: below 600px it says only "Paste", and keeps its full name */}
        <Button
            onClick={handlePasteFromFactorio}
            variant={paste_is_next_step ? 'contained' : 'outlined'}
            color={paste_is_next_step ? 'secondary' : 'inherit'}
            size="small"
            startIcon={narrow ? undefined : <ContentPaste />}
            aria-label={narrow ? INTRO_BUTTONS.paste : undefined}
            sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}
        >
            {narrow ? 'Paste' : INTRO_BUTTONS.paste}
        </Button>
    </>;
    const menu_button = <>
        {/* the tooltip stays in the header, so its text is inside the banner landmark */}
        <Tooltip title="More options" slotProps={{ popper: { disablePortal: true } }}>
            <IconButton
                ref={menu_button_ref}
                onClick={handleMenuOpen}
                size="small"
                color="inherit"
                aria-haspopup="menu"
                aria-expanded={menu_open}
            >
                <MoreVert />
            </IconButton>
        </Tooltip>
    </>;

    return (
        <>
            {renderControls ? renderControls(paste_button, menu_button) : (
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>{paste_button}{menu_button}</Box>
            )}
            <ConfigImportExportMenu
                menu_anchor_el={menu_anchor_el} menu_open={menu_open} menu_button_ref={menu_button_ref}
                compact_toolbar={compact_toolbar} config={config} check_disabled={check_disabled}
                tools_menu_items={tools_menu_items} onCheckOnly={onCheckOnly}
                onOpenResearchProfiles={onOpenResearchProfiles} onInstall={onInstall}
                handleMenuClose={handleMenuClose} handleMenuImport={handleMenuImport}
                handleMenuExport={handleMenuExport} handleMenuCopyConfiguration={handleMenuCopyConfiguration}
                handleMenuShare={handleMenuShare} handleMenuResearchProfiles={handleMenuResearchProfiles}
                handleMenuExamples={handleMenuExamples} handleMenuGettingStarted={handleMenuGettingStarted}
                handleMenuReset={handleMenuReset}
            />

            <input
                ref={file_input_ref}
                type="file"
                accept=".json,.txt,application/json,text/plain"
                style={{ display: 'none' }}
                onChange={handleFileChange}
            />

            {/* a value still being typed is in its field only: its change event stops the waiting import */}
            <Box sx={{ display: 'contents' }} onChange={stopImport}>
                <ConfigImportConfirmDialog
                    state={preview_state} current_form={current_form} current_target={current_target}
                    profile_store={profile_store} mined_item_names={mined_item_names}
                    names={names} itemLabel={itemLabel} changeBlueprint={changeBlueprint} retryBlueprint={retryBlueprint}
                    handleConfirmImport={handleConfirmImport} handleCancelImport={handleCancelImport}
                    handleConfirmExited={handleConfirmExited}
                    toggleBlueprintTarget={toggleBlueprintTarget}
                />
            </Box>

            {paste_dialog && (
                <PasteFromFactorioDialog
                    key={paste_dialog.session}
                    prompt={paste_dialog.prompt}
                    prompt_id={paste_dialog.id}
                    onSubmit={handlePasteSubmit}
                    onClose={handleClosePasteDialog}
                />
            )}
            {examples_open && <ExamplesDialog onPick={handlePickExample} onClose={handleCloseExamples} />}
            <RefusedConfigDialog kind={refused} onPaste={handlePasteFromFactorio} onClose={closeRefused} />

            {/* the browser did not let the page copy: the link to copy by hand */}
            <AppDialog open={fallback_link !== null} onClose={() => setFallbackLink(null)} title="Share link" described_by="share-link-fallback-text" cancel="Close">
                <Typography id="share-link-fallback-text" variant="body2" sx={{ mb: 1 }}>
                    {SHARE_FALLBACK_TEXT}
                </Typography>
                {fallback_link !== null && shareLinkNotice(fallback_link.length) === 'long' && (
                    <Alert severity="warning" sx={{ mb: 2 }}>{shareLongLinkWarning(fallback_link.length)}</Alert>
                )}
                <TextField
                    value={fallback_link ?? ''}
                    label="Share link"
                    fullWidth
                    autoFocus
                    onFocus={(event) => event.target.select()}
                    slotProps={{ htmlInput: { readOnly: true } }}
                />
            </AppDialog>
        </>
    );
}
