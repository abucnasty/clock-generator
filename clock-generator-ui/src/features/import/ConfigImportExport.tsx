import ContentPaste from '@mui/icons-material/ContentPaste';
import MoreVert from '@mui/icons-material/MoreVert';
import { Box, Button, Tooltip, IconButton, useMediaQuery, useTheme } from '@mui/material';
import { isItemRef, Option, retiredPeriodSettingsProblem, sameItem, withoutPastedBuild } from 'clock-generator/light';
import { useRef, useState, useCallback, useImperativeHandle, useLayoutEffect } from 'react';
import type { Config, ImportInputs } from 'clock-generator/browser';
import { readConfigFile } from '@/utils/configForm/formConfig';
import { useDismissMessage, useNotify } from '@/hooks/useMessages';
import { useIncomingLoadSlot } from '@/hooks/useIncomingBuildLoad';
import { useGameNames } from '@/hooks/useGameNames';
import { countOf, describePaste, exampleUndoMessage, UNDO_IMPORT_MESSAGE, UNDO_RESET_MESSAGE } from '@/utils/undoSnapshot';
import { isBuildFile } from '@/utils/sidecarExport';
import { exampleOpenProblem, INTRO_BUTTONS, openFileProblem, PASTE_INTO_LAYOUT, PASTE_PROMPTS, type PastePrompt } from '@/utils/wayIn';
import { targetToFill } from '@/utils/pasteTarget';
import { exampleFile, type ExampleBuild, type ExampleMode } from '@/utils/exampleBuilds';
import { focusSetpointHeading } from '@/utils/introCard';
import { configToFormData } from '@/utils/configForm/configMapping';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { isLayoutBuild, layoutForm } from '@/utils/configForm/layoutForm';
import { buildFileName, cleanName } from '@/utils/buildLibrary';
import { downloadText } from '@/utils/downloadText';
import { formatProblemOf, formatSentence } from '@/utils/formatProblem';
import { askEngine } from '@/worker/engineClient';
import { refusedConfigOf, type EngineAnswers } from '@/worker/types';
import { RefusedConfigDialog, type RefusedConfig } from '@/components/RefusedConfigDialog';
import { ConfigImportConfirmDialog } from './ConfigImportConfirmDialog';
import { PasteFromFactorioDialog } from './PasteFromFactorioDialog';
import { useImportPreviewState } from './preview/useImportPreviewState';
import { ExamplesDialog } from './ExamplesDialog';
import { BLUEPRINT_FAILED_PROMPT, BLUEPRINT_PROMPTS, isJsonText } from '@/utils/blueprintPaste';
import { openProfileStore, STARTING_TEMPLATE_ID } from '@/utils/researchProfiles';
import { researchChoiceOf } from '@/utils/researchLine';
import { CONFIG_COPIED_MESSAGE, CONFIG_COPY_FAILED_MESSAGE, EXAMPLE_FAILED_MESSAGE, SAVED_MESSAGE, configurationFileText, editedMeanwhileMessage, isSidecarExportText, leftOutOverridesNotice, withRouteGeometry,
    type ConfigImportExportProps, type EditWatch } from './configImportExportHelpers';
import { hasCurrentProduct, heldSetpoint, pendingBlueprintImport, withPlanOverrides, type BlueprintChange, type BlueprintSession, type PendingImport } from './preview/pendingImport';
import { withoutBoundaryAnswers } from '@/components/questions/answers';
import { focusPictureIfLost, hasNothingToClock, PASTED_MESSAGE, pastedDetails } from './pastedLayout';
import { ConfigImportExportMenu } from './ConfigImportExportMenu';

type HeldSetpoint = ReturnType<typeof heldSetpoint>;
const sameHeld = (a: HeldSetpoint, b: HeldSetpoint) => sameItem(a.item, b.item) && a.copies === b.copies;

/** The row where the paste suggests no setpoint: empty, never the open build's setpoint */
const emptyRow = (copies: number): BlueprintSession['setpoint'] => ({ ...createDefaultConfig().setpoint, copies });

export function ConfigImportExport({
    ref,
    profile_storage,
    onEntryStart,
    onBeginIncomingLoad,
    config,
    current_form,
    target: current_target,
    onImport,
    layout_build,
    onOpenIncoming,
    watchEdits,
    isOpenBuildDeleted,
    onApplyPaste,
    onReset,
    onBuildReplaced,
    onUndoable,
    onShowIntro,
    paste_is_next_step,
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
        pending_import, setPendingImport, import_selections, setImportSelections, reset, toggleSelection, plan_overrides, awaited,
        blueprint_ask_out, setBlueprintAskOut, live_blueprint_ref, selected_incoming, selected_selections, selected_preview,
        can_import, importedForm, pasteToStore,
    } = preview_state;

    // the Paste from Factorio dialog, open when the clipboard could not be used, with why
    const [paste_dialog, setPasteDialog] = useState<{ prompt: PastePrompt | null; id: number; session: number } | null>(null);
    // Source of truth for which entry can still replace this opening, even after Undo restores identical bytes.
    const entry_request_ref = useRef(0);
    // True while an entry action (file, example, clipboard read, or paste submit) has not yet settled or opened a dialog.
    // Separate from entry_load (the visible loading mark), which stays off while awaiting clipboard permission.
    const pending_entry_ref = useRef(false);
    // the press of Import that waits for its stored blueprint, with what it imports; null once anything stops it
    const waiting_import_ref = useRef<{ state: string } | null>(null);
    const entry_load = useIncomingLoadSlot(onBeginIncomingLoad);
    const waiting_load = useIncomingLoadSlot(onBeginIncomingLoad);
    // an answer opens in the page as it is when it arrives, not as it was at the press
    const open_incoming_ref = useRef(onOpenIncoming);
    useLayoutEffect(() => { open_incoming_ref.current = onOpenIncoming; }, [onOpenIncoming]);
    // the dialog of a refused file or link, which fades out with the pressed button in it while the paste is read
    const leaving_dialog_ref = useRef<Element | null>(null);
    useLayoutEffect(() => () => { pending_entry_ref.current = false; entry_request_ref.current++; waiting_import_ref.current = null; }, []);
    const prompt_count_ref = useRef(0);
    const showPastePrompt = useCallback((prompt: PastePrompt) => {
        const id = ++prompt_count_ref.current;
        const session = entry_request_ref.current;
        setPasteDialog(current => ({ prompt, id, session: current?.session ?? session }));
    }, []);
    const stopWaitingImport = useCallback(() => {
        waiting_import_ref.current = null;
        waiting_load.release();
    }, [waiting_load]);
    const stopImport = useCallback(() => {
        stopWaitingImport();
        if (pending_entry_ref.current) {
            pending_entry_ref.current = false;
            entry_request_ref.current++;
            entry_load.release();
        }
    }, [entry_load, stopWaitingImport]);
    const retireEntry = useCallback((keep_entry_load = false) => {
        pending_entry_ref.current = false;
        entry_request_ref.current++;
        if (!keep_entry_load) entry_load.release();
        stopWaitingImport();
        setPasteDialog(null);
        reset();
    }, [entry_load, reset, stopWaitingImport]);
    // what had the focus when the confirm dialog opened, for it to go back to; see handleConfirmExited
    const confirm_opener_ref = useRef<Element | null>(null);
    const [examples_open, setExamplesOpen] = useState(false);

    const handleExport = useCallback(() => {
        if (!config) return;
        downloadText(configurationFileText(config, layout_build), buildFileName(build_title));
        notify({ severity: 'success', text: SAVED_MESSAGE });
    }, [config, layout_build, build_title, notify]);

    const handleCopyConfiguration = useCallback(() => {
        if (!config) return;
        let writing: Promise<void>;
        try {
            writing = navigator.clipboard.writeText(configurationFileText(config, layout_build));
        } catch (error) {
            // no clipboard API: a page not served over https, or an old browser
            writing = Promise.reject(error);
        }
        writing.then(
            () => notify({ severity: 'success', text: CONFIG_COPIED_MESSAGE }),
            () => notify({ severity: 'error', text: CONFIG_COPY_FAILED_MESSAGE }),
        );
    }, [config, layout_build, notify]);

    const handleImportClick = useCallback(() => {
        file_input_ref.current?.click();
    }, []);

    // a file, paste or example whose configuration the site does not read: the message, with Paste a blueprint
    const [refused, setRefused] = useState<RefusedConfig | null>(null);
    const closeRefused = useCallback(() => setRefused(null), []);

    /** Check both success and refusal against the opening that asked for the file. */
    const importConfigText = useCallback(async (request: number, text: string, undo_message: string, watch: EditWatch | undefined, prototype_source?: 'sample') => {
        const source = prototype_source === 'sample' ? 'example' : 'file';
        const tellEdited = () => { error_id_ref.current = notify({ severity: 'warning', text: editedMeanwhileMessage(source) }); };
        const value = readConfigFile(text);
        if (onOpenIncoming !== undefined && isLayoutBuild(value)) {
            const { name, ...build } = value;
            const read = await askEngine({ kind: 'layout-read', build: value });
            if (request !== entry_request_ref.current) return;
            if (read.kind === 'refused') throw new Error(read.reason);
            if (watch?.wasEdited()) return tellEdited();
            open_incoming_ref.current?.({ kind: 'layout', form: layoutForm(build, read), name: name === undefined ? null : cleanName(name), message: undo_message });
            return;
        }
        // values out of bounds are kept, for the form to show; only a broken file is rejected
        let parsed_config: Config;
        try {
            parsed_config = await askEngine({ kind: 'config-file', config: value });
        } catch (error) {
            if (request !== entry_request_ref.current) return;
            const refusal = refusedConfigOf(error);
            if (refusal === null) throw error;
            setRefused({ kind: refusal, sentence: formatSentence(value) });
            return;
        }
        if (request !== entry_request_ref.current) return;
        if (watch?.is_layout && watch.wasEdited()) return tellEdited();
        if (onOpenIncoming !== undefined) {
            open_incoming_ref.current?.({
                kind: 'form',
                form: configToFormData(parsed_config, prototype_source),
                name: null,
                message: undo_message,
                apply: () => onImport(parsed_config, prototype_source),
            });
            return;
        }
        // its Undo message says what replaced the build
        onUndoable(undo_message);
        onImport(parsed_config, prototype_source);
        onBuildReplaced();
    }, [onImport, onOpenIncoming, onBuildReplaced, onUndoable, notify]);

    // the research profiles, for the chooser of a pasted blueprint; the choice is remembered on commit and restored on Undo
    const [profile_store] = useState(() => openProfileStore(profile_storage));
    const previous_profile_id_ref = useRef<string | null>(null);
    const blueprint_ask_ref = useRef(0);
    /** What the import is asked with for the session: the item and copies are those of the setpoint that holds after import */
    const importInputs = useCallback((session: Pick<BlueprintSession, 'answers' | 'circuit_recipes' | 'inserter_filters' | 'profile_id' | 'selection' | 'product'>, { item, copies }: HeldSetpoint) => {
        const entry = profile_store.find(session.profile_id) ?? profile_store.find(STARTING_TEMPLATE_ID)!;
        const research: ImportInputs['research'] = researchChoiceOf(entry);
        const inputs: ImportInputs = {
            research, answers: session.answers, setpoint: {
                ...(item !== null && !(session.selection.length > 0 && session.product !== undefined) && { item }),
                copies,
            },
            ...(session.circuit_recipes && { circuit_recipes: session.circuit_recipes }),
            ...(Object.keys(session.inserter_filters).length > 0 && { inserterFilters: session.inserter_filters }),
            ...(session.selection.length > 0 && { selection: session.selection }),
            ...(isItemRef(session.product) && (session.selection.length > 0
                ? { sectionProduct: session.product } : { product: session.product })),
        };
        return inputs;
    }, [profile_store]);
    const askBlueprint = useCallback((session: Parameters<typeof importInputs>[0] & Pick<BlueprintSession, 'text' | 'route_pieces'>, setpoint: HeldSetpoint) =>
        askEngine({ kind: 'pasted-blueprint', text: session.text, inputs: {
            ...importInputs(session, setpoint),
            // the pieces of this text are kept from its first reply: they are not sent again for each answer
            ...(session.route_pieces !== undefined && { omitRouteGeometry: true as const }),
        } }), [importInputs]);

    const held = useCallback((session: Pick<BlueprintSession, 'setpoint' | 'product'>, ticked: boolean) =>
        heldSetpoint(session, ticked, current_target), [current_target]);

    /**
     * Asks the import for the session's inputs, with the item that holds after import (`ticked`: the setpoint row is ticked).
     * While the row's setpoint is the import's suggestion (the user typed none), it follows the suggestion, which an answer
     * can change, and is emptied where the answer suggests none; the import is asked once more where that changes the item
     * that holds, which can settle a drill's ore. Gives the setpoint the answer was asked with.
     */
    const settle = useCallback(async (
        session: Omit<BlueprintSession, 'pasted' | 'failed'>, ticked: boolean, followSuggestion: () => boolean = () => true,
    ): Promise<{ session: Omit<BlueprintSession, 'pasted' | 'failed'>; answer: Awaited<ReturnType<typeof askBlueprint>>; asked: HeldSetpoint }> => {
        let asked = held(session, ticked);
        let answer = await askBlueprint(session, asked);
        if (answer.kind !== 'build') return { session, answer, asked };
        if ((answer.products?.length ?? 0) <= 1 && session.product !== undefined) {
            const had_product = session.product !== null;
            session = { ...session, product: undefined, suggested: true, item_edited: false,
                setpoint: emptyRow(session.setpoint.copies) };
            if (had_product) {
                // An explicit product request can still return a cut when only one product remains.
                asked = held(session, ticked);
                answer = await askBlueprint(session, asked);
                if (answer.kind !== 'build') return { session, answer, asked };
            }
        }
        if ((answer.products?.length ?? 0) <= 1 && session.suggested && followSuggestion()) {
            const suggestion = Option.toNullable(answer.suggested_target);
            if (session.item_edited && !sameItem(suggestion?.target.item, asked.item)) return { session, answer, asked };
            const filled = suggestion === null ? null : targetToFill(suggestion);
            const setpoint = filled === null ? emptyRow(session.setpoint.copies)
                : { item: filled.item, items_per_second: filled.items_per_second, copies: session.setpoint.copies };
            session = { ...session, setpoint };
            const moved = held(session, ticked);
            if (!sameHeld(moved, asked)) {
                asked = moved;
                answer = await askBlueprint(session, asked);
                if (answer.kind !== 'build') return { session, answer, asked };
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
                answer, asked: { ...asked, item: product } };
        }
        return { session, answer, asked };
    }, [askBlueprint, held]);

    /** Reads a pasted blueprint and opens it in the Layout view, or says why it could not */
    const startBlueprintPaste = useCallback(async (text: string, request: number, watch: EditWatch | undefined): Promise<PastePrompt | null> => {
        // the profiles as the profiles dialog left them
        profile_store.reload();
        const research = researchChoiceOf(profile_store.find(profile_store.startingId()) ?? profile_store.find(STARTING_TEMPLATE_ID)!);
        let pasted: EngineAnswers['layout-paste'];
        try {
            pasted = await askEngine({ kind: 'layout-paste', text, research });
        } catch (error) {
            if (request !== entry_request_ref.current) return null;
            console.error('Blueprint paste error:', error);
            return BLUEPRINT_FAILED_PROMPT;
        }
        if (request !== entry_request_ref.current) return null;
        if (pasted.kind === 'problem') return BLUEPRINT_PROMPTS[pasted.problem];
        if (hasNothingToClock(pasted)) return PASTE_PROMPTS['nothing-known'];
        if (watch?.wasEdited()) {
            error_id_ref.current = notify({ severity: 'warning', text: editedMeanwhileMessage('blueprint') });
            return null;
        }
        const form = layoutForm(pasted.build, pasted.read);
        if (open_incoming_ref.current?.({ kind: 'layout', form, name: null, message: PASTED_MESSAGE, details: pastedDetails(pasted), must_be_saved: true })) focusPictureIfLost(leaving_dialog_ref.current);
        return null;
    }, [profile_store, notify]);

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
                return { ...answered, overrides: live.overrides, typed_before_split: live.typed_before_split, suggested: !sameItem(live.product, answered.product) || live.suggested,
                    setpoint: { ...answered.setpoint, items_per_second: rate } };
            }
            if (live.product !== undefined) return { ...answered, overrides: live.overrides, typed_before_split: live.typed_before_split };
            // the rate follows the suggestion only while the live setpoint still does
            const rate = live.suggested ? answered.setpoint.items_per_second : live.setpoint.items_per_second;
            const item = live.item_edited ? live.setpoint.item : answered.setpoint.item;
            return { ...answered, overrides: live.overrides, typed_before_split: live.typed_before_split, suggested: live.suggested, item_edited: live.item_edited,
                setpoint: { ...answered.setpoint, item, items_per_second: rate } };
        };
        const keepTyped = (answered: BlueprintSession) => (previous: PendingImport | null): PendingImport => pendingBlueprintImport(withTyped(answered, previous?.blueprint));
        const run = (next: BlueprintSession, ticked: boolean) => {
            // the dialog keeps the values this ask tried, and says it failed
            const fail = () => {
                setBlueprintAskOut(false);
                setPendingImport(previous => pendingBlueprintImport({ ...(previous?.blueprint ?? next), failed: true }));
            };
            settle(next, ticked, followSuggestion).then(({ session, answer, asked }) => {
                if (!isCurrent()) return;
                if (answer.kind !== 'build') {
                    fail();
                    return;
                }
                const selection = answer.selection?.product === undefined ? answer.selection?.units ?? [] : session.selection;
                const routed = withRouteGeometry(answer, session.route_pieces);
                const answered: BlueprintSession = { ...session, selection, pasted: routed.pasted, route_pieces: routed.route_pieces, failed: false };
                setPendingImport(keepTyped(answered));
                // an edit made while the ask was out can change the setpoint that holds after import (a typed rate ticks the row,
                // which then holds the answer's item): the import is asked once more with that setpoint, and Import stays off till then
                const live = live_blueprint_ref.current;
                const shown = withTyped(answered, live.session);
                if (!sameHeld(held(shown, live.ticked), asked)) {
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
    }, [settle, held, live_blueprint_ref, setBlueprintAskOut, setPendingImport]);

    /** A change in the dialog of a pasted blueprint; the import is asked again where the change can move what it gives */
    const changeBlueprint = useCallback((change: BlueprintChange) => {
        const current = pending_import?.blueprint;
        if (!current) return;
        const fluids = current.pasted.fluid_products ?? [];
        // Switching between product units updates an auto-filled rate. A typed rate stays with the user's edit.
        const changed_target = change.setpoint;
        const follows = current.suggested && change.item_edited === true && changed_target !== undefined
            && fluids.some(entry => sameItem(entry, current.setpoint.item) || sameItem(entry, changed_target.item));
        // values typed under a split stay with their machines, as those typed under Whole build do, also where the split goes
        // a setpoint the user typed is theirs: it no longer follows the suggestion, and the row is ticked for it
        const next: BlueprintSession = { ...withPlanOverrides(current, plan_overrides, awaited), ...change, ...(change.setpoint && { suggested: follows }),
            ...(change.prefer_whole_section && { typed_before_split: undefined }),
            ...(change.selection !== undefined && { prefer_whole_section: false }),
            ...((change.product !== undefined || (change.selection !== undefined && current.product !== undefined)) && {
                // A shared boundary can carry a different item in the next selection.
                answers: withoutBoundaryAnswers(current.answers),
                product: change.product, setpoint: emptyRow(current.setpoint.copies), suggested: true, item_edited: false,
            }) };
        if (change.setpoint) setImportSelections(selections => selections.target ? selections : { ...selections, target: true });
        const ticked = change.setpoint !== undefined || import_selections.target;
        // a rate typed in an empty row while an ask is out: its answer can still give the row an item, and asks again if so
        const awaits_item = blueprint_ask_out && current.setpoint.item === null && !change.item_edited && change.setpoint?.copies === current.setpoint.copies;
        const asks = change.circuit_recipes !== undefined || change.answers !== undefined || change.inserter_filters !== undefined || change.profile_id !== undefined || change.selection !== undefined
            || change.product !== undefined
            || (!awaits_item && !sameHeld(held(next, ticked), held(current, import_selections.target)));
        setPendingImport(pendingBlueprintImport(next));
        if (asks) askAgain(next, ticked);
    }, [pending_import, blueprint_ask_out, askAgain, held, import_selections.target, setImportSelections, setPendingImport, plan_overrides, awaited]);

    /** Retry after a failed ask: the import is asked again with the values that ask tried */
    const retryBlueprint = useCallback(() => {
        const current = pending_import?.blueprint;
        if (current?.failed) askAgain(current, import_selections.target);
    }, [pending_import, askAgain, import_selections.target]);

    /**
     * Reads a paste: a blueprint opens in the Layout view; JSON is a build file, to open with Open, or an export of the
     * Sidecar mod, which gets its message. `watch` is from the press. Returns why it could not, for the Paste from Factorio
     * dialog to say, or null once the build or a message is there.
     */
    const startPaste = useCallback(async (text: string, request: number, watch: EditWatch | undefined): Promise<PastePrompt | null> => {
        if (request !== entry_request_ref.current) return null;
        if (text.trim() === '') return PASTE_PROMPTS.empty;
        if (!isJsonText(text)) return startBlueprintPaste(text.trim(), request, watch);
        // a build file of another format is refused here as when it is opened; one of this format is opened with Open
        let value: unknown;
        try {
            value = JSON.parse(text);
        } catch {
            value = undefined;
        }
        const format = isBuildFile(value) ? formatProblemOf(value) : null;
        if (format !== null) {
            setRefused({ kind: format, sentence: formatSentence(value) });
            return null;
        }
        // a build file of this format is opened with Open, unless it states a retired setting, which Open refuses too: its
        // message names the field. Any other JSON is an export of the Sidecar mod, no longer read
        if (value === undefined) return PASTE_PROMPTS['not-json'];
        if (isBuildFile(value)) {
            const retired = retiredPeriodSettingsProblem(value);
            return retired === null ? PASTE_PROMPTS['build-file'] : { severity: 'warning', text: retired };
        }
        setRefused({ kind: 'sidecar' });
        return null;
    }, [startBlueprintPaste]);

    const beginEntry = useCallback((track_load = true) => {
        const endLoad = track_load ? entry_load.start() : (() => {});
        onEntryStart?.();
        closeLastError();
        retireEntry(track_load);
        pending_entry_ref.current = true;
        return { request: entry_request_ref.current, endLoad };
    }, [entry_load, onEntryStart, closeLastError, retireEntry]);

    const openBuild = useCallback(async (read: () => Promise<string>, example?: ExampleBuild) => {
        const { request, endLoad } = beginEntry();
        const watch = watchEdits?.();
        try {
            let content: string;
            try { content = await read(); } catch (error) {
                if (request !== entry_request_ref.current) return;
                console.error(example ? 'Example error:' : 'Open build file error:', error);
                error_id_ref.current = notify({ severity: 'error', text: example ? EXAMPLE_FAILED_MESSAGE : openFileProblem(error) });
                return;
            }
            if (request !== entry_request_ref.current) return;
            try {
                if (example) await importConfigText(request, content, exampleUndoMessage(example, itemLabel), watch, 'sample');
                else if (!isJsonText(content)) {
                    const prompt = await startPaste(content, request, watch);
                    if (request === entry_request_ref.current && prompt) showPastePrompt(prompt);
                } else if (isSidecarExportText(content)) setRefused({ kind: 'sidecar' });
                else await importConfigText(request, content, UNDO_IMPORT_MESSAGE, watch);
            } catch (error) {
                if (request !== entry_request_ref.current) return;
                console.error(example ? 'Example error:' : 'Open build file error:', error);
                error_id_ref.current = notify({ severity: 'error', text: example ? exampleOpenProblem(error) : openFileProblem(error) });
            }
        } finally {
            watch?.end();
            if (request === entry_request_ref.current) pending_entry_ref.current = false;
            endLoad();
        }
    }, [beginEntry, watchEdits, itemLabel, startPaste, importConfigText, notify, showPastePrompt]);

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        // Allow another choice of the same file while this read is pending.
        event.target.value = '';
        void openBuild(() => file.text());
    };

    // the clipboard is read in the click itself: a browser refuses a read after an await or a timer;
    // the loading mark starts only once the text has arrived and this press is still the newest
    const handlePasteFromFactorio = useCallback(() => {
        const { request } = beginEntry(false);
        const watch = watchEdits?.();
        leaving_dialog_ref.current = document.activeElement?.closest('[role="dialog"]') ?? null;
        let reading: Promise<string>;
        try { reading = navigator.clipboard.readText(); } catch (error) { reading = Promise.reject(error); }
        void reading.then(
            async (text) => {
                if (request !== entry_request_ref.current) return;
                const endLoad = entry_load.start();
                try {
                    const prompt = await startPaste(text, request, watch);
                    if (request === entry_request_ref.current && prompt) showPastePrompt({ ...prompt, text: prompt.clipboard_text ?? prompt.text });
                } finally {
                    if (request === entry_request_ref.current) pending_entry_ref.current = false;
                    endLoad();
                }
            },
            () => {
                if (request !== entry_request_ref.current) return;
                pending_entry_ref.current = false;
                showPastePrompt(PASTE_PROMPTS.unreadable);
            },
        ).finally(() => watch?.end());
    }, [beginEntry, watchEdits, entry_load, startPaste, showPastePrompt]);

    // a paste into the dialog's box, or Continue: a press of its own each time, so the newest text wins
    const handlePasteSubmit = useCallback(async (text: string) => {
        const request = ++entry_request_ref.current;
        pending_entry_ref.current = true;
        const endLoad = entry_load.start();
        onEntryStart?.();
        const watch = watchEdits?.();
        try {
            const prompt = await startPaste(text, request, watch);
            if (request !== entry_request_ref.current) return;
            if (prompt) showPastePrompt(prompt);
            else setPasteDialog(null);
        } finally {
            watch?.end();
            if (request === entry_request_ref.current) pending_entry_ref.current = false;
            endLoad();
        }
    }, [entry_load, onEntryStart, watchEdits, startPaste, showPastePrompt]);

    const handleClosePasteDialog = useCallback(() => retireEntry(), [retireEntry]);

    const handlePickExample = (example: ExampleBuild, mode: ExampleMode = 'form') => {
        setExamplesOpen(false);
        const file = exampleFile(example, mode);
        void openBuild(async () => {
            const response = await fetch(`/examples/${file}`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.text();
        }, example);
    };

    const openExamples = useCallback(() => setExamplesOpen(true), []);
    const handleCloseExamples = useCallback(() => setExamplesOpen(false), []);

    useImperativeHandle(ref, () => ({ pasteFromFactorio: handlePasteFromFactorio, openExamples, retireEntry: () => retireEntry(), stopImport }), [handlePasteFromFactorio, openExamples, retireEntry, stopImport]);

    /** What a press of Import would import of the dialog as it is now; null while Import is off */
    const importNow = () => {
        // the one list of causes the button reads: Import applies nothing while it has any
        if (!selected_incoming || !selected_preview || !can_import) return null;
        const imported = importedForm();
        if (imported === null) return null;
        const parts = selected_preview.counts.filter(row => row.replacing && row.incoming > 0)
            .map(row => countOf(row.incoming, row.category.slice(0, -1), row.category));
        if (selected_selections.target && selected_incoming.fill !== null) parts.unshift('Setpoint');
        return { imported, parts, paste: pasteToStore() };
    };
    // the rows get new form keys each time they are made
    const stateOf = (now: ReturnType<typeof importNow>) => JSON.stringify(now, (key, value: unknown) => key === '_uuid' ? undefined : value);
    // whatever changed it, a dialog that would import something else stops the waiting import
    useLayoutEffect(() => {
        if (waiting_import_ref.current !== null && waiting_import_ref.current.state !== stateOf(importNow())) stopWaitingImport();
    });
    // a plain function: what it applies is made anew at each render
    const handleConfirmImport = async () => {
        const now = importNow();
        // another press of the same import asks nothing
        if (now === null || waiting_import_ref.current !== null) return;
        onEntryStart?.();
        const { imported, parts, paste } = now;

        // the numbers of the rows and the blueprint they are of come and go together
        let next = withoutPastedBuild(imported);
        if (paste !== null) {
            const waiting = { state: stateOf(now) };
            waiting_import_ref.current = waiting;
            const endWait = waiting_load.start();
            try {
                const blueprint = await askEngine({ kind: 'stored-blueprint', text: paste.text, removed_entities: paste.removed_entities });
                next = { ...imported, pasted_build: { blueprint, ...(paste.changed && { changed: true }) } };
            } catch (error) { console.error('Stored blueprint error:', error); } finally { endWait(); }
            // the dialog was edited or closed, or the user went to another build, meanwhile
            if (waiting_import_ref.current !== waiting) return;
        }

        const chosen_profile = pending_import?.blueprint?.profile_id;
        const previous_profile = previous_profile_id_ref.current;
        const restoreProfile = chosen_profile !== undefined && previous_profile !== null && chosen_profile !== previous_profile
            ? () => profile_store.select(previous_profile)
            : undefined;

        retireEntry();

        if (onOpenIncoming !== undefined) {
            if (onOpenIncoming({ kind: 'form', form: next, name: null, message: describePaste(parts), apply: () => onApplyPaste(next), onUndo: restoreProfile }) !== false && chosen_profile !== undefined) {
                profile_store.select(chosen_profile);
            }
            return;
        }
        if (chosen_profile !== undefined) profile_store.select(chosen_profile);
        // one Undo for the whole paste, taken before any of it is applied; its message says what was imported
        onUndoable(describePaste(parts), restoreProfile === undefined ? undefined : {
            revert: before => {
                restoreProfile();
                onApplyPaste(before);
            },
        });
        onApplyPaste(next);
        onBuildReplaced();
    };

    /** The paste as a build whose entities are edited, in place of the open build; what was answered and typed goes along */
    const handleEditInLayout = async () => {
        const now = importNow();
        const session = pending_import?.blueprint;
        if (now === null || !session || onOpenIncoming === undefined || waiting_import_ref.current !== null) return;
        onEntryStart?.();
        const { setpoint, overrides } = now.imported;
        const waiting = { state: stateOf(now) };
        waiting_import_ref.current = waiting;
        const endWait = waiting_load.start();
        const opened = await askEngine({
            kind: 'layout-of-paste', text: session.text, inputs: importInputs(session, setpoint),
            choices: { items_per_second: setpoint.items_per_second, counts: setpoint.counts, advanced: overrides, machines: session.overrides },
        }).catch((error: unknown) => { console.error('Layout of a paste error:', error); return null; }).finally(endWait);
        if (waiting_import_ref.current !== waiting) return;
        waiting_import_ref.current = null;
        if (opened === null || 'kind' in opened) {
            error_id_ref.current = notify({ severity: 'error', text: PASTE_INTO_LAYOUT.failed });
            return;
        }
        const previous_profile = previous_profile_id_ref.current;
        const restoreProfile = previous_profile !== null && session.profile_id !== previous_profile
            ? () => profile_store.select(previous_profile)
            : undefined;
        retireEntry();
        if (onOpenIncoming({ kind: 'layout', form: layoutForm(opened, null), name: null, message: describePaste(now.parts), notice: leftOutOverridesNotice(overrides, opened.advanced), onUndo: restoreProfile }) !== false) {
            profile_store.select(session.profile_id);
        }
    };

    const handleCancelImport = useCallback(() => retireEntry(), [retireEntry]);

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

    /** Ticks or unticks the setpoint row of a pasted blueprint; the import is asked again where that changes the setpoint that holds after import */
    const toggleBlueprintTarget = useCallback(() => {
        toggleSelection('target');
        const current = pending_import?.blueprint;
        const ticked = !import_selections.target;
        if (current && !sameHeld(held(current, ticked), held(current, import_selections.target))) askAgain(current, ticked);
    }, [toggleSelection, pending_import, import_selections.target, held, askAgain]);

    const handleMenuOpen = useCallback((event: React.MouseEvent<HTMLElement>) => setMenuAnchorEl(event.currentTarget), []);
    const handleMenuClose = useCallback(() => setMenuAnchorEl(null), []);
    // Also anchors the help/tool actions opened from More options.
    const menu_button_ref = useRef<HTMLButtonElement>(null);
    // the file picker and the download are only allowed from the click itself: no await or timer before them
    const handleMenuImport = useCallback(() => { handleMenuClose(); handleImportClick(); }, [handleMenuClose, handleImportClick]);
    const handleMenuExport = useCallback(() => { handleMenuClose(); handleExport(); }, [handleMenuClose, handleExport]);
    const handleMenuCopyConfiguration = useCallback(() => { handleMenuClose(); handleCopyConfiguration(); }, [handleMenuClose, handleCopyConfiguration]);
    const handleMenuResearchProfiles = useCallback(() => { handleMenuClose(); onOpenResearchProfiles?.(); }, [handleMenuClose, onOpenResearchProfiles]);
    const handleMenuExamples = useCallback(() => { handleMenuClose(); openExamples(); }, [handleMenuClose, openExamples]);
    const handleMenuGettingStarted = useCallback(() => { handleMenuClose(); onShowIntro(); }, [handleMenuClose, onShowIntro]);
    const handleMenuReset = useCallback(() => {
        handleMenuClose();
        onEntryStart?.();
        onUndoable(UNDO_RESET_MESSAGE);
        onReset();
        onBuildReplaced();
    }, [handleMenuClose, onEntryStart, onReset, onBuildReplaced, onUndoable]);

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
                handleMenuResearchProfiles={handleMenuResearchProfiles}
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
            <Box sx={{ display: 'contents' }} onChange={stopWaitingImport}>
                <ConfigImportConfirmDialog
                    state={preview_state} current_form={current_form} current_target={current_target}
                    profile_store={profile_store} mined_item_names={mined_item_names}
                    names={names} itemLabel={itemLabel} changeBlueprint={changeBlueprint} retryBlueprint={retryBlueprint}
                    handleConfirmImport={handleConfirmImport} handleEditInLayout={onOpenIncoming && handleEditInLayout} handleCancelImport={handleCancelImport}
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
            {examples_open && <ExamplesDialog onPick={handlePickExample} onClose={handleCloseExamples} allow_layout={onOpenIncoming !== undefined} open_build_deleted={isOpenBuildDeleted?.() ?? false} />}
            <RefusedConfigDialog refused={refused} onPaste={handlePasteFromFactorio} onClose={closeRefused} />
        </>
    );
}
