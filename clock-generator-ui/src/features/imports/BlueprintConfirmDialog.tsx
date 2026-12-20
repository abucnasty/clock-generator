import { Alert, Box, Typography, useMediaQuery } from '@mui/material';
import { Option } from 'clock-generator/light';
import { useEffect, useRef, useState } from 'react';
import { focusSubject } from '@/utils/subjectFocus';
import { AppDialog } from '@/controls/AppDialog';
import { BlueprintImportPanel, BlueprintNotes } from './BlueprintImportPanel';
import { ImportProvider } from './ImportProvider';
import { ImportActions, PasteAlerts, type ConfigImportConfirmDialogProps } from './ImportDialogParts';
import { ImportChoices } from './ImportSettingsPanel';
import { SUBJECT_HEADING } from './importPicture';
import { PlanAs } from './PlanAs';
import { machineNumbersOf, overridesInEveryCopy, withoutAnswer } from './configImportExportHelpers';

/** A window this narrow takes the whole screen for the dialog */
const NARROW = '(max-width: 699.95px)';
/** Below this height (a phone held sideways, a big zoom, an open keyboard) the picture folds to a strip */
const SHORT_PX = 560;

/** Whether the visible part of the window is short, following the visual viewport (an open keyboard shrinks it) */
function useShortWindow(): boolean {
    const [short, setShort] = useState(false);
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const viewport = window.visualViewport;
        const check = () => {
            setShort((viewport?.height ?? window.innerHeight) < SHORT_PX);
            // the field in focus stays in sight above the footer
            const focused = document.activeElement;
            if (focused instanceof HTMLElement && focused.closest('[data-blueprint-import]')) focused.scrollIntoView?.({ block: 'nearest' });
        };
        check();
        viewport?.addEventListener('resize', check);
        window.addEventListener('resize', check);
        return () => { viewport?.removeEventListener('resize', check); window.removeEventListener('resize', check); };
    }, []);
    return short;
}


/**
 * The confirm dialog of a pasted blueprint: wide and bounded (the whole screen on a phone), with the refusals and ground
 * inserter warnings in sight above the picture, the panel taking the rest and Cancel, Review all, Next and Import Selected
 * in fixed places. Nothing imports on a pick, on Enter or on a recheck.
 */
export function BlueprintConfirmDialog({
    state, current_form, current_target, profile_store, mined_item_names, names, itemLabel,
    changeBlueprint, handleConfirmImport, handleCancelImport, handleConfirmExited, handleSelectionChange, toggleBlueprintTarget, retryBlueprint,
}: ConfigImportConfirmDialogProps) {
    const {
        pending_import, setPlanned, blueprint, product_mode, section_product_mode, blueprint_ask_out, complete_preview, section_copies,
        structure, plan_as, checking_plan, plan_preview, setpoint_prompt, manual_plan, default_copy_plan, selected_plan, copy_fallback_reason,
        notes_shown_as_causes, ground_inserters, imported_copies, paste_item_names, unit_outline, setLaneRateDrafts,
    } = state;
    const narrow = useMediaQuery(NARROW);
    const short = useShortWindow();
    const [footer, setFooter] = useState<HTMLElement | null>(null);
    const session = pending_import?.blueprint;
    const first_blocker = useRef<(() => void) | null>(null);
    return (
        <AppDialog open={pending_import !== null} bounded full_screen={narrow} onClose={handleCancelImport} title="Confirm Import from Factorio" disable_restore_focus
            onEntered={() => focusSubject(SUBJECT_HEADING)} onExited={handleConfirmExited}
            cancel="Cancel" actions={<ImportActions state={state} handleConfirmImport={handleConfirmImport} first_blocker={first_blocker}
                slot={<Box component="span" ref={setFooter} data-import-moves="" sx={{ display: 'contents' }} />} />}>
            <Box sx={{ flex: '0 0 auto', maxHeight: '30%', overflowY: 'auto', '& > .MuiAlert-root:last-of-type': { mb: 1 } }}>
                <PasteAlerts state={state} onRetry={retryBlueprint} dense={short} />
                {pending_import?.guidance && Option.match(
                    () => null,
                    (message: string) => <Alert severity="warning" sx={{ mb: 1 }}>{message}</Alert>,
                )(pending_import.guidance)}
            </Box>
            {session && pending_import && !pending_import.reduction && (
                <ImportProvider key={session.text} state={{ pasted: session.pasted, paste_key: session.text, ground_inserters, profiles: profile_store.entries(),
                    profile_id: session.profile_id, answers: session.answers, copies: session.setpoint.copies, first_blocker, blocked: state.import_errors.length > 0,
                    filter_edits: session.inserter_filters, item_names: paste_item_names, mined_item_names, unit_outline,
                    product_scope: section_product_mode ? blueprint?.selection : undefined, requested_product: blueprint?.product, checking: blueprint_ask_out }}
                actions={{
                    onProfileChange: id => { profile_store.select(id); changeBlueprint({ profile_id: id }); },
                    onAnswer: (key, value) => changeBlueprint({ answers: { ...session.answers, [key]: value } }),
                    onClearAnswer: key => changeBlueprint({ answers: withoutAnswer(session.answers, key) }),
                    onStaleAnswers: keys => changeBlueprint({ answers: keys.reduce(withoutAnswer, session.answers) }),
                    onFilterEdit: (entity, items) => changeBlueprint({ inserter_filters: { ...session.inserter_filters, [entity]: items } }),
                    onSelectUnits: product_mode && !section_product_mode ? undefined : units => changeBlueprint({ selection: units }),
                    onSelectProduct: product_mode ? product => changeBlueprint({ product }) : undefined,
                    onRateDraftsChange: setLaneRateDrafts,
                }}>
                <BlueprintImportPanel footer={footer} narrow={narrow} short={short}
                    settings={<>
                        <Typography variant="body2">
                            Choose what to import. Selected parts replace those in your current build; unselected parts stay as they are.
                        </Typography>
                    {pending_import?.blueprint && plan_preview && (plan_as || structure) && <PlanAs config={plan_preview} checked={plan_as}
                        structure={structure} setpoint_prompt={setpoint_prompt} selected={selected_plan}
                        onSelect={plan => {
                            // back to Whole build, a value typed under the plan goes to that machine in every copy; any other change of the plan drops it
                            if (plan === null && pending_import.blueprint) {
                                const { overrides: current, pasted } = pending_import.blueprint;
                                const carried = selected_plan && manual_plan && Object.keys(manual_plan.overrides).length > 0
                                    ? overridesInEveryCopy(selected_plan, manual_plan.overrides, pending_import.machines, machineNumbersOf(pasted)) : null;
                                if (carried || section_copies !== undefined) changeBlueprint({
                                    ...(section_copies !== undefined && { prefer_whole_section: true }),
                                    ...(carried && { overrides: { ...current, ...Object.fromEntries(Object.entries(carried).map(([number, values]) =>
                                        [number, { ...current[Number(number)], ...values }])) } }),
                                });
                            }
                            setPlanned(plan ? { source: pending_import, plan, overrides: {} } : null);
                        }} />}
                        {default_copy_plan && complete_preview && !checking_plan && !selected_plan && <Typography variant="body2" color="text.secondary">
                            {copy_fallback_reason} This section will import with all its machines.
                        </Typography>}
                        <ImportChoices state={state} current_form={current_form} current_target={current_target} names={names} itemLabel={itemLabel}
                            changeBlueprint={changeBlueprint} handleSelectionChange={handleSelectionChange} toggleBlueprintTarget={toggleBlueprintTarget} />
                        <BlueprintNotes pasted={session.pasted} copies={imported_copies} shown_as_causes={notes_shown_as_causes} collapsed />
                    </>} />
                </ImportProvider>
            )}
        </AppDialog>
    );
}
