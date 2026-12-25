import { Alert, Box, useMediaQuery } from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { focusSubject } from '@/utils/subjectFocus';
import { AppDialog } from '@/controls/AppDialog';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { BlueprintImportPanel, BlueprintNotes } from './questions/BlueprintImportPanel';
import { ImportProvider } from './questions/ImportProvider';
import { withoutAnswer, withoutAnswers } from './questions/answers';
import { LinkedText, PictureLinks } from './questions/PictureLink';
import { entityLabel } from 'clock-generator/light';
import { beltLaneLabel } from '@/utils/entityLabel';
import { CIRCUITS_REMOVED, otherLanesText, sharedLaneText, singleItemLaneTexts } from '@/utils/blueprintPaste';
import { pictureNumberOf } from '@/utils/selectionIds';
import { SUBJECT_HEADING } from './questions/importPicture';
import { ChooseWhatToImport, CopyFallbackLine, ImportActions, PasteAlerts, PasteGuidance, type ConfigImportConfirmDialogProps } from './preview/ImportDialogParts';
import { DENSE_ALERT } from './preview/denseAlert';
import { ImportChoices } from './preview/ImportChoices';
import { PlanAs } from './preview/PlanAs';
import { machineNumbersOf, overridesInEveryCopy } from './preview/pendingImport';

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
    changeBlueprint, handleConfirmImport, handleCancelImport, handleConfirmExited, toggleBlueprintTarget, retryBlueprint,
}: ConfigImportConfirmDialogProps) {
    const {
        pending_import, setPlanned, blueprint, product_mode, section_product_mode, blueprint_ask_out, section_copies,
        structure, plan_as, plan_preview, setpoint_prompt, manual_plan, selected_plan,
        notes_shown_as_causes, ground_inserters, imported_copies, asked_copies, paste_item_names, unit_outline, setLaneRateDrafts,
    } = state;
    const narrow = useMediaQuery(NARROW);
    const short = useShortWindow();
    const [footer, setFooter] = useState<HTMLElement | null>(null);
    const session = pending_import?.blueprint;
    const imports_belts = state.selected_preview?.counts.some(row => row.category === 'belts' && row.replacing) === true;
    const shared_lanes = imports_belts ? session?.pasted.shared_lanes ?? [] : [];
    const single_item_lanes = imports_belts && session ? singleItemLaneTexts(session.pasted.single_item_lanes ?? [], session.pasted.research.bonuses, itemLabel) : [];
    const first_blocker = useRef<(() => void) | null>(null);
    return (
        <AppDialog open={pending_import !== null} bounded full_screen={narrow} onClose={handleCancelImport} title="Confirm Import from Factorio" disable_restore_focus
            onEntered={() => focusSubject(SUBJECT_HEADING)} onExited={handleConfirmExited}
            cancel="Cancel" actions={<ImportActions state={state} handleConfirmImport={handleConfirmImport} first_blocker={first_blocker}
                slot={<Box component="span" ref={setFooter} data-import-moves="" sx={{ display: 'contents' }} />} />}>
            <PictureLinks pasted={session && !pending_import?.reduction ? session.pasted : null} ground={ground_inserters}>
            {/* a short window's 30% has no room for the sentence on circuits and a warning on a lane under it */}
            <Box sx={{ flex: '0 0 auto', maxHeight: shared_lanes.length + single_item_lanes.length > 0 ? 'max(30%, 132px)' : '30%', overflowY: 'auto', '& > .MuiAlert-root:last-of-type': { mb: 1 } }}>
                {/* first, so that no longer alert below pushes it out of this box, which scrolls */}
                {session?.pasted.notes.some(note => note.code === 'circuit:removed') && <Alert severity="info" sx={{ mb: 1, ...(short && DENSE_ALERT) }}>{CIRCUITS_REMOVED}</Alert>}
                {shared_lanes.length > 0 && <Alert severity="warning" sx={{ mb: 1, ...(short && DENSE_ALERT) }}>
                    {shared_lanes.map(row => <Box key={`${row.line}:${row.lane}`}>
                        <LinkedText text={sharedLaneText(row, itemLabel)} names={[{ name: beltLaneLabel(row.place, row.lane), entity: { line: row.line } }]} /></Box>)}
                </Alert>}
                {session && single_item_lanes.length > 0 && <Alert severity="info" sx={{ mb: 1, ...(short && DENSE_ALERT) }}>
                    {single_item_lanes.map(({ line, place, text }) => <Box key={text}>
                        <LinkedText text={text} names={[{ name: entityLabel('belt', place), entity: { line } }]} /></Box>)}
                    {otherLanesText(session.pasted.research.bonuses)}
                </Alert>}
                {session?.pasted.circuit_recipe_choices && <Alert severity="warning" sx={{ mb: 1 }}>
                    The model uses a fixed recipe for each machine below. The circuit may change the recipe in game.
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5 }}>
                        {session.pasted.circuit_recipe_choices.map(({ entity_number, options }) => {
                            const label = `Machine ${pictureNumberOf(session.pasted, entity_number)} recipe`;
                            return <ItemPickerField key={entity_number} kind="recipe" label={label}
                                input_aria_label={label} options={options} sx={{ width: 260, maxWidth: '100%' }}
                                value={session.circuit_recipes?.[entity_number] ?? null}
                                onChange={recipe => changeBlueprint({ circuit_recipes: { ...session.circuit_recipes, [entity_number]: recipe } })} />;
                        })}
                    </Box>
                </Alert>}
                <PasteAlerts state={state} onRetry={retryBlueprint} dense={short} />
                <PasteGuidance state={state} sx={{ mb: 1 }} />
            </Box>
            {session && pending_import && !pending_import.reduction && (
                <ImportProvider key={session.text} state={{ pasted: session.pasted, paste_key: session.text, ground_inserters, profiles: profile_store.entries(),
                    profile_id: session.profile_id, answers: session.answers, copies: asked_copies, first_blocker, blocked: state.import_errors.length > 0,
                    filter_edits: session.inserter_filters, item_names: paste_item_names, mined_item_names, unit_outline,
                    product_scope: section_product_mode ? blueprint?.selection : undefined, requested_product: blueprint?.product, checking: blueprint_ask_out }}
                actions={{
                    onProfileChange: id => { profile_store.select(id); changeBlueprint({ profile_id: id }); },
                    onAnswer: (key, value) => changeBlueprint({ answers: { ...session.answers, [key]: value } }),
                    onClearAnswer: key => changeBlueprint({ answers: withoutAnswer(session.answers, key) }),
                    onStaleAnswers: keys => changeBlueprint({ answers: withoutAnswers(session.answers, keys) }),
                    onFilterEdit: (entity, items) => changeBlueprint({ inserter_filters: { ...session.inserter_filters, [entity]: items } }),
                    onSelectUnits: product_mode && !section_product_mode ? undefined : units => changeBlueprint({ selection: units }),
                    onSelectProduct: product_mode ? product => changeBlueprint({ product }) : undefined,
                    onRateDraftsChange: setLaneRateDrafts,
                }}>
                <BlueprintImportPanel footer={footer} narrow={narrow} short={short}
                    settings={<>
                        <ChooseWhatToImport />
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
                        <CopyFallbackLine state={state} />
                        <ImportChoices state={state} current_form={current_form} current_target={current_target} names={names} itemLabel={itemLabel}
                            changeBlueprint={changeBlueprint} toggleBlueprintTarget={toggleBlueprintTarget} />
                        <BlueprintNotes pasted={session.pasted} copies={imported_copies} shown_as_causes={notes_shown_as_causes} collapsed />
                    </>} />
                </ImportProvider>
            )}
            </PictureLinks>
        </AppDialog>
    );
}
