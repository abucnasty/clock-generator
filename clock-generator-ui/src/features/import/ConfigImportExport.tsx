import ContentPaste from '@mui/icons-material/ContentPaste';
import MoreVert from '@mui/icons-material/MoreVert';
import { Box, Button, Tooltip, IconButton, useMediaQuery, useTheme } from '@mui/material';
import { retiredPeriodSettingsProblem } from 'clock-generator/light';
import { useRef, useState, useCallback, useImperativeHandle, useLayoutEffect } from 'react';
import type { Config } from 'clock-generator/browser';
import { readConfigFile } from '@/utils/configForm/formConfig';
import { useDismissMessage, useNotify } from '@/hooks/useMessages';
import { useIncomingLoadSlot } from '@/hooks/useIncomingBuildLoad';
import { useGameNames } from '@/hooks/useGameNames';
import { exampleUndoMessage, UNDO_IMPORT_MESSAGE, UNDO_RESET_MESSAGE } from '@/utils/undoSnapshot';
import { isBuildFile } from '@/utils/sidecarExport';
import { exampleOpenProblem, INTRO_BUTTONS, openFileProblem, PASTE_PROMPTS, type PastePrompt } from '@/utils/wayIn';
import { focusAfterIntroIfLost } from '@/utils/introCard';
import type { ExampleBuild } from '@/utils/exampleBuilds';
import { configToFormData } from '@/utils/configForm/configMapping';
import { isLayoutBuild, layoutForm } from '@/utils/configForm/layoutForm';
import { buildFileName, cleanName } from '@/utils/buildLibrary';
import { downloadText } from '@/utils/downloadText';
import { formatProblemOf, formatSentence } from '@/utils/formatProblem';
import { askEngine } from '@/worker/engineClient';
import { refusedConfigOf, type EngineAnswers } from '@/worker/types';
import { RefusedConfigDialog, type RefusedConfig } from '@/components/RefusedConfigDialog';
import { PasteFromFactorioDialog } from './PasteFromFactorioDialog';
import { ExamplesDialog } from './ExamplesDialog';
import { BLUEPRINT_FAILED_PROMPT, BLUEPRINT_PROMPTS, isJsonText } from '@/utils/blueprintPaste';
import { openProfileStore, STARTING_TEMPLATE_ID } from '@/utils/researchProfiles';
import { researchChoiceOf } from '@/utils/researchLine';
import {
    CONFIG_COPIED_MESSAGE, CONFIG_COPY_FAILED_MESSAGE, EXAMPLE_FAILED_MESSAGE, SAVED_MESSAGE,
    configurationFileText, editedMeanwhileMessage, isSidecarExportText,
    type ConfigImportExportProps, type EditWatch,
} from './configImportExportHelpers';
import { focusPictureIfLost, hasNothingToClock, PASTED_MESSAGE, pastedDetails } from './pastedLayout';
import { ConfigImportExportMenu } from './ConfigImportExportMenu';

export function ConfigImportExport({
    ref,
    profile_storage,
    onEntryStart,
    onBeginIncomingLoad,
    config,
    onImport,
    layout_build,
    onOpenIncoming,
    watchEdits,
    isOpenBuildDeleted,
    onReset,
    onBuildReplaced,
    onUndoable,
    onShowIntro,
    paste_is_next_step,
    build_title,
    tools_menu_items = [],
    renderControls, onInstall, onCheckOnly, check_disabled, onOpenResearchProfiles,
}: ConfigImportExportProps) {
    const file_input_ref = useRef<HTMLInputElement>(null);
    // below 600px the app bar's Paste button says only "Paste", so the title keeps its room
    const theme = useTheme();
    const narrow = useMediaQuery(theme.breakpoints.down('sm'));
    const compact_toolbar = useMediaQuery(theme.breakpoints.down('lg'));
    const notify = useNotify();
    const { itemLabel } = useGameNames();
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

    // the Paste from Factorio dialog, open when the clipboard could not be used, with why
    const [paste_dialog, setPasteDialog] = useState<{ prompt: PastePrompt | null; id: number; session: number } | null>(null);
    // Source of truth for which entry can still replace this opening, even after Undo restores identical bytes.
    const entry_request_ref = useRef(0);
    // True while an entry action (file, example, clipboard read, or paste submit) has not yet settled or opened a dialog.
    // Separate from entry_load (the visible loading mark), which stays off while awaiting clipboard permission.
    const pending_entry_ref = useRef(false);
    const entry_load = useIncomingLoadSlot(onBeginIncomingLoad);
    // an answer opens in the page as it is when it arrives, not as it was at the press
    const open_incoming_ref = useRef(onOpenIncoming);
    useLayoutEffect(() => { open_incoming_ref.current = onOpenIncoming; }, [onOpenIncoming]);
    // the dialog of a refused file or link, which fades out with the pressed button in it while the paste is read
    const leaving_dialog_ref = useRef<Element | null>(null);
    useLayoutEffect(() => () => { pending_entry_ref.current = false; entry_request_ref.current++; }, []);
    const prompt_count_ref = useRef(0);
    const showPastePrompt = useCallback((prompt: PastePrompt) => {
        const id = ++prompt_count_ref.current;
        const session = entry_request_ref.current;
        setPasteDialog(current => ({ prompt, id, session: current?.session ?? session }));
    }, []);
    const stopImport = useCallback(() => {
        if (pending_entry_ref.current) {
            pending_entry_ref.current = false;
            entry_request_ref.current++;
            entry_load.release();
        }
    }, [entry_load]);
    const retireEntry = useCallback((keep_entry_load = false) => {
        pending_entry_ref.current = false;
        entry_request_ref.current++;
        if (!keep_entry_load) entry_load.release();
        setPasteDialog(null);
    }, [entry_load]);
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
            if (open_incoming_ref.current?.({ kind: 'layout', form: layoutForm(build, read), name: name === undefined ? null : cleanName(name), message: undo_message })) {
                if (source === 'example') focusAfterIntroIfLost(leaving_dialog_ref.current);
            }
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

    // the research profiles, read on each paste so the chosen starting profile is used
    const [profile_store] = useState(() => openProfileStore(profile_storage));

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

    const handlePickExample = (example: ExampleBuild) => {
        leaving_dialog_ref.current = document.activeElement?.closest('[role="dialog"]') ?? document.querySelector('[role="dialog"]');
        setExamplesOpen(false);
        void openBuild(async () => {
            const response = await fetch(`/examples/${example.file}`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.text();
        }, example);
    };

    const openExamples = useCallback(() => setExamplesOpen(true), []);
    const handleCloseExamples = useCallback(() => setExamplesOpen(false), []);

    useImperativeHandle(ref, () => ({ pasteFromFactorio: handlePasteFromFactorio, openExamples, retireEntry: () => retireEntry(), stopImport }), [handlePasteFromFactorio, openExamples, retireEntry, stopImport]);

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
        onBuildReplaced('layout');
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

            {paste_dialog && (
                <PasteFromFactorioDialog
                    key={paste_dialog.session}
                    prompt={paste_dialog.prompt}
                    prompt_id={paste_dialog.id}
                    onSubmit={handlePasteSubmit}
                    onClose={handleClosePasteDialog}
                />
            )}
            {examples_open && <ExamplesDialog onPick={handlePickExample} onClose={handleCloseExamples} open_build_deleted={isOpenBuildDeleted?.() ?? false} />}
            <RefusedConfigDialog refused={refused} onPaste={handlePasteFromFactorio} onClose={closeRefused} />
        </>
    );
}
