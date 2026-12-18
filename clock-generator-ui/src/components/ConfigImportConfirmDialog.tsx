import { Alert, Box, Button, Checkbox, FormControlLabel, Typography } from '@mui/material';
import { canonicalRate, Option, sameItem } from 'clock-generator/light';
import type { ItemRef } from 'clock-generator/light';
import { copiesText, formatRateText } from '../utils/numberText';
import type { GameNames } from '../utils/gameNames';
import { setpointRefusalWords } from '../utils/setpointRefusalText';
import { FLUID_SETPOINT_CAPTION, MODELED_FLUID_SETPOINT_CAPTION, maximumTargetNote, NO_TARGET_NOTE, replacesTargetNote, targetRowCaption, targetRowLabel } from '../utils/pasteTarget';
import type { ConfigFormData } from '../utils/configForm/formData';
import type { ImportSelections } from '../utils/pastePreview';
import { InserterDetails } from './InserterDetails';
import { Disclosure } from './Disclosure';
import { chestTypesText } from '../utils/pasteText';
import { entityLabel } from '../utils/entityLabel';
import { GameName } from './GameName';
import { AppDialog } from './AppDialog';
import { ImportSimplification } from './ImportSimplification';
import { PlanAs } from './PlanAs';
import { importReduction } from '../utils/importReduction';
import { GroundInserterList } from './AdvisoryLine';
import { PickupGeometrySummary } from './PickupGeometrySummary';
import { BlueprintImportPanel, BlueprintMachineValues, BlueprintNotes, BlueprintSetpointRow } from './BlueprintImportPanel';
import { CLOCK_CAUSES_HEADING, groundInsertersGuidance, groundInsertersHeading, IMPORT_CAUSES_HEADING } from '../utils/blueprintPaste';
import type { openProfileStore } from '../utils/researchProfiles';
import { CLOCK_CAUSES_ID, GROUND_INSERTERS_ID, IMPORT_CAUSES_ID, IMPORT_LINE_ID, IMPORT_PROGRESS_ID, TARGET_CAPTION_ID, TARGET_MAXIMUM_ID, crossingText, machineNumbersOf, overridesInEveryCopy } from './configImportExportHelpers';
import type { BlueprintSession } from './configImportExportHelpers';
import type { ImportPreviewState } from './useImportPreviewState';

export interface ConfigImportConfirmDialogProps {
    state: ImportPreviewState;
    current_form: ConfigFormData;
    current_target: ConfigFormData['setpoint'];
    profile_store: ReturnType<typeof openProfileStore>;
    mined_item_names?: readonly string[];
    names: GameNames;
    itemLabel: (item: string | ItemRef) => string;
    changeBlueprint: (change: Partial<Pick<BlueprintSession, 'answers' | 'inserter_filters' | 'profile_id' | 'setpoint' | 'item_edited' | 'overrides' | 'selection' | 'product' | 'prefer_whole_section'>>) => void;
    handleConfirmImport: () => void;
    handleCancelImport: () => void;
    handleConfirmExited: () => void;
    handleSelectionChange: (key: keyof ImportSelections) => void;
    toggleBlueprintTarget: () => void;
}

export function ConfigImportConfirmDialog({
    state, current_form, current_target, profile_store, mined_item_names, names, itemLabel,
    changeBlueprint, handleConfirmImport, handleCancelImport, handleConfirmExited,
    handleSelectionChange, toggleBlueprintTarget,
}: ConfigImportConfirmDialogProps) {
    const {
        pending_import, setPendingImport, import_selections, setImportSelections, setSetpointDraft,
        setPlanned, setAcknowledged, acknowledged_current, blueprint, product_mode, section_product_mode,
        current_product, blueprint_ask_out, blueprint_asked, complete_preview, section_copies,
        simplification_config, structure, plan_as, checking_plan, plan_preview, setpoint_prompt,
        manual_plan, default_copy_plan, selected_plan, copy_fallback_reason, kept_of, candidate,
        selected_incoming, selected_selections, selected_preview, import_causes, can_import,
        notes_shown_as_causes, ground_inserters, requester_notes, clock_causes, import_errors,
        later_progress, left_out, displayed_setpoint, imported_copies, paste_setpoint_refusal,
        show_paste_setpoint_refusal, paste_item_names, paste_setpoint_items, fluid_selected,
        modeled_fluid, selected_inserters, selected_machines, unit_outline, force_full_import,
    } = state;
    return (
        <AppDialog open={pending_import !== null} max_width={pending_import?.blueprint ? 'lg' : blueprint_asked ? 'md' : undefined} onClose={handleCancelImport} title="Confirm Import from Factorio" disable_restore_focus onExited={handleConfirmExited}
            cancel="Cancel" actions={<>
                {/* the first cause beside the button it keeps off: the one cause said twice */}
                {import_causes.length > 0 && <Typography id={IMPORT_LINE_ID} variant="body2" color={import_causes[0].progress ? 'text.secondary' : 'error'}
                    role={import_causes[0].progress ? 'status' : undefined} sx={{ mr: 1 }}>
                    {import_causes[0].text}
                </Typography>}
                {later_progress && <Typography id={IMPORT_PROGRESS_ID} variant="body2" color="text.secondary" role="status" sx={{ mr: 1 }}>
                    {later_progress.text}
                </Typography>}
                <Button
                    id="confirm-factorio-import"
                    onClick={handleConfirmImport}
                    variant={force_full_import ? 'outlined' : 'contained'}
                    color={force_full_import ? 'inherit' : 'secondary'}
                    disabled={!can_import}
                    // the causes once: the progress lines and the alert's list, not the footer line where it repeats the list's first error
                    aria-describedby={import_causes.length === 0 ? undefined : [...(import_causes[0].progress ? [IMPORT_LINE_ID] : []), ...(later_progress ? [IMPORT_PROGRESS_ID] : []), ...(import_errors.length > 0 ? [IMPORT_CAUSES_ID] : [])].join(' ')}
                >
                    {pending_import?.reduction ? 'Import simpler build' : force_full_import ? 'Force import full pasted build' : 'Import Selected'}
                </Button>
            </>}>
            {/* why the paste stops, first: what keeps Import off, then what the clock generator refuses after import */}
            {import_errors.length > 0 && <Alert severity="error" sx={{ mb: 2 }} aria-labelledby={`${IMPORT_CAUSES_ID}-heading`}>
                <Typography id={`${IMPORT_CAUSES_ID}-heading`} variant="subtitle2">{IMPORT_CAUSES_HEADING}</Typography>
                <Box component="ul" id={IMPORT_CAUSES_ID} sx={{ pl: 2.5, my: 0 }}>
                    {import_errors.map(cause => <li key={cause.text}>{cause.text}</li>)}
                </Box>
            </Alert>}
            {clock_causes.length > 0 && <Alert severity="error" sx={{ mb: 2 }} aria-labelledby={`${CLOCK_CAUSES_ID}-heading`}>
                <Typography id={`${CLOCK_CAUSES_ID}-heading`} variant="subtitle2">{CLOCK_CAUSES_HEADING}</Typography>
                <Box component="ul" sx={{ pl: 2.5, my: 0 }}>
                    {clock_causes.map((text, index) => <li key={index}>{text}</li>)}
                </Box>
            </Alert>}
            {ground_inserters.length > 0 && <Alert severity="warning" sx={{ mb: 2 }} role="region" aria-labelledby={GROUND_INSERTERS_ID}>
                <Typography id={GROUND_INSERTERS_ID} variant="subtitle2">{groundInsertersHeading(ground_inserters)}:</Typography>
                <GroundInserterList inserters={ground_inserters} />
                <Typography variant="body2">{groundInsertersGuidance(ground_inserters)}</Typography>
            </Alert>}
            <Typography variant="body2" sx={{ mb: 2 }}>
                Choose what to import. Selected parts replace those in your current build; unselected parts stay as they are.
            </Typography>
            
            {pending_import?.guidance && Option.match(
                () => null,
                (message: string) => <Alert severity="warning" sx={{ mb: 2 }}>{message}</Alert>,
            )(pending_import.guidance)}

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
            {default_copy_plan && complete_preview && !checking_plan && !selected_plan && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                {copy_fallback_reason} This section will import with all its machines.
            </Typography>}
            {pending_import && !pending_import.blueprint && <ImportSimplification config={simplification_config} applied={pending_import.reduction}
                onRepeated={source_key => {
                    if (simplification_config && source_key === JSON.stringify(canonicalRate(simplification_config)) && pending_import.repeated_source_key !== source_key)
                        setPendingImport(current => current === pending_import ? { ...current, repeated_source_key: source_key } : current);
                }}
                onRestore={() => {
                    if (pending_import.original) setPendingImport(pending_import.original);
                    if (pending_import.original_selections) setImportSelections(pending_import.original_selections);
                }}
                onSimplify={plan => {
                    if (!simplification_config || plan.source_config_key !== JSON.stringify(canonicalRate(simplification_config))) return;
                    const candidate = plan.candidate;
                    setPendingImport({
                        ...pending_import,
                        original: pending_import,
                        original_selections: import_selections,
                        reduction: importReduction(simplification_config, candidate),
                        machines: candidate.machines,
                        inserters: candidate.inserters,
                        belts: candidate.belts,
                        chests: candidate.chests ?? [],
                        drills: candidate.drills?.configs ?? [],
                        fluid_topology: candidate.fluid_topology,
                        fill: { ...pending_import.fill!, values: candidate.setpoint },
                    });
                    // The explicit simplify action also accepts its displayed Copies change.
                    setImportSelections(current => ({ ...current, target: true }));
                }} />}
            {pending_import?.blueprint && !pending_import.reduction && (
                <BlueprintImportPanel pasted={pending_import.blueprint.pasted} ground_inserters={ground_inserters}
                    profiles={profile_store.entries()} profile_id={pending_import.blueprint.profile_id}
                    onProfileChange={id => { profile_store.select(id); changeBlueprint({ profile_id: id }); }}
                    answers={pending_import.blueprint.answers}
                    onAnswer={(key, value) => changeBlueprint({ answers: { ...pending_import.blueprint!.answers, [key]: value } })}
                    filter_edits={pending_import.blueprint.inserter_filters}
                    onFilterEdit={(entity, items) => changeBlueprint({ inserter_filters: { ...pending_import.blueprint!.inserter_filters, [entity]: items } })}
                    item_names={paste_item_names} mined_item_names={mined_item_names} show_layout={plan_as !== null || structure !== null} unit_outline={unit_outline}
                    onSelectUnits={product_mode && !section_product_mode ? undefined : units => changeBlueprint({ selection: units })}
                    product_scope={section_product_mode ? blueprint?.selection : undefined}
                    onSelectProduct={product_mode ? product => changeBlueprint({ product }) : undefined}
                    requested_product={blueprint?.product} />
            )}
            {pending_import && !pending_import.reduction && (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <PickupGeometrySummary build={{ inserters: selected_inserters }} backed_up={null} />
                    {(!product_mode || current_product) && (pending_import.fill || pending_import.blueprint) ? (
                        <Box>
                            {pending_import.blueprint
                                ? <BlueprintSetpointRow setpoint={displayed_setpoint!} onSetpointChange={setpoint => {
                                    const item_changed = !sameItem(setpoint.item, displayed_setpoint!.item);
                                    changeBlueprint({
                                        ...(item_changed && { item_edited: true }),
                                        setpoint: {
                                            ...pending_import.blueprint!.setpoint,
                                            ...(item_changed && { item: setpoint.item }),
                                            ...(setpoint.items_per_second !== displayed_setpoint!.items_per_second && { items_per_second: setpoint.items_per_second }),
                                            ...(setpoint.copies !== displayed_setpoint!.copies && { copies: setpoint.copies }),
                                        },
                                    });
                                }} item_names={paste_setpoint_items} fluid={fluid_selected}
                                    checked={selected_selections.target} locked={candidate !== undefined || product_mode}
                                    copies_locked={section_copies !== undefined && candidate !== undefined} fixed_item={product_mode} onToggle={toggleBlueprintTarget}
                                    onDraftProblem={setSetpointDraft}
                                    described_by={pending_import.fill ? (!candidate && maximumTargetNote(pending_import.fill.source) ? `${TARGET_CAPTION_ID} ${TARGET_MAXIMUM_ID}` : TARGET_CAPTION_ID) : undefined} />
                                : pending_import.fill && <FormControlLabel
                                    control={
                                        <Checkbox
                                            checked={import_selections.target}
                                            onChange={() => handleSelectionChange('target')}
                                            slotProps={{ input: { 'aria-describedby': maximumTargetNote(pending_import.fill.source) ? `${TARGET_CAPTION_ID} ${TARGET_MAXIMUM_ID}` : TARGET_CAPTION_ID } }}
                                        />
                                    }
                                    label={targetRowLabel(pending_import.fill.values, itemLabel)}
                                />}
                            {pending_import.fill && <>
                                <Typography id={TARGET_CAPTION_ID} variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                    {fluid_selected ? (modeled_fluid ? MODELED_FLUID_SETPOINT_CAPTION : FLUID_SETPOINT_CAPTION) : candidate
                                        ? `Imports ${copiesText(candidate.setpoint.copies)} at ${formatRateText(candidate.setpoint.items_per_second)} total.`
                                        : targetRowCaption(pending_import.fill.source, pending_import.fill.belt_limit, pending_import.fill.build_limit)}
                                    {current_target.item !== null && ` ${candidate ? 'The chosen split replaces your current target.' : replacesTargetNote(current_target, itemLabel)}`}
                                </Typography>
                                {!candidate && maximumTargetNote(pending_import.fill.source) && <Typography id={TARGET_MAXIMUM_ID} variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                    {maximumTargetNote(pending_import.fill.source)}
                                </Typography>}
                            </>}
                            {!blueprint_ask_out && (show_paste_setpoint_refusal || (!pending_import.fill && current_target.item === null)) && <Typography variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                {show_paste_setpoint_refusal && paste_setpoint_refusal ? setpointRefusalWords(paste_setpoint_refusal, names) : NO_TARGET_NOTE}
                            </Typography>}
                        </Box>
                    ) : (
                        !product_mode && current_target.item === null && (
                            <Typography variant="body2" color="text.secondary">
                                {NO_TARGET_NOTE}
                            </Typography>
                        )
                    )}
                    {selected_preview?.counts.map(row => {
                        const title = row.category[0].toUpperCase() + row.category.slice(1);
                        const counted = row.replacing
                            ? `${row.current} in your build → ${row.incoming} after import.`
                            : row.incoming === 0 ? row.current === 0 ? 'None in this export.' : `None in this export. Your ${row.current} stay unchanged.`
                                : `Not selected. Keep the ${row.current} in your build.`;
                        // the chests are named by what they are: a car and an infinity chest are both "chests" here
                        const consequence = row.category === 'chests' && row.incoming > 0 ? `${chestTypesText(selected_incoming!.chests)}. ${counted}` : counted;
                        return (
                            <Box key={row.category} data-paste-category={row.category}>
                                <FormControlLabel
                                    control={<Checkbox checked={selected_selections[row.category]}
                                        onChange={() => handleSelectionChange(row.category)} disabled={row.incoming === 0}
                                        slotProps={{ input: { 'aria-describedby': `paste-${row.category}-counts` } }} />}
                                    label={`${title} (${row.incoming})`}
                                />
                                <Typography id={`paste-${row.category}-counts`} variant="body2" color="text.secondary" sx={{ ml: 4 }}>
                                    {consequence}
                                </Typography>
                                {left_out[row.category] && <Typography variant="body2" color="text.secondary" sx={{ ml: 4 }}>{left_out[row.category]}</Typography>}
                                {row.category === 'machines' && row.replacing && pending_import.blueprint
                                    && <>{candidate && <Typography variant="body2" color="text.secondary">Machine values after import. A change applies to that machine in every copy.</Typography>}
                                        {candidate && selected_plan && kept_of
                                            // a unit plan's value is the unit's: it stays with the plan and imports on that machine, which every copy repeats
                                            ? <BlueprintMachineValues pasted={pending_import.blueprint.pasted} machines={candidate.machines} kept={kept_of}
                                                onOverride={(number, field, value) => setPlanned(current => {
                                                    const overrides = current?.source === pending_import && current.plan === selected_plan ? current.overrides : {};
                                                    return { source: pending_import, plan: selected_plan, overrides: { ...overrides, [number]: { ...overrides[number], [field]: value } } };
                                                })} />
                                            : <BlueprintMachineValues pasted={pending_import.blueprint.pasted} machines={pending_import.machines}
                                                onOverride={(number, field, value) => changeBlueprint({ overrides: { ...pending_import.blueprint!.overrides,
                                                    [number]: { ...pending_import.blueprint!.overrides[number], [field]: value } } })} />}</>}
                            </Box>
                        );
                    })}
                    {!!selected_preview?.crossings.length && (
                        <>
                            <Alert severity="warning" role="region" aria-label="Cross-category references">
                                <Typography variant="body2">These parts will be combined using their entity numbers. A matching number can refer to a different entity.</Typography>
                                <Box component="ul" sx={{ pl: 2.5, mb: 0 }}>
                                    {selected_preview.crossings.map(warning => (
                                        <li key={`${warning.owner_type}-${warning.owner_id}-${warning.slot}`}>
                                            {crossingText(warning)}
                                        </li>
                                    ))}
                                </Box>
                            </Alert>
                            <FormControlLabel
                                control={<Checkbox checked={acknowledged_current} onChange={(_, checked) => setAcknowledged(checked ? {
                                    incoming: pending_import, current: current_form, selections: import_selections,
                                } : null)} />}
                                label="I understand these parts will be combined using their entity numbers."
                            />
                        </>
                    )}
                    <Disclosure summary="Import details" data-import-assumptions="" sx={{ mt: 1 }}>
                        <Box sx={{ mt: 1 }}>
                            <InserterDetails inserters={selected_inserters} />
                            {selected_inserters.flatMap((inserter, i) => inserter.sink.type === 'belt' && inserter.sink.drop
                                ? [<Typography key={`drop-${i}`} variant="body2">{entityLabel('inserter', inserter.id ?? i + 1)}: imported drop on {entityLabel('belt', inserter.sink.id)}, {inserter.sink.drop.lane === undefined ? 'either lane' : `lane ${inserter.sink.drop.lane}`}, position {inserter.sink.drop.position} (read-only).</Typography>] : [])}
                            {selected_machines.flatMap(machine => machine.fuel === undefined ? [] : [<Typography key={`fuel-${machine.id}`} variant="body2">{entityLabel('machine', machine.id)}: imported fuel <GameName id={machine.fuel} icon_size={16} in_sentence /> (read-only).</Typography>])}
                            {current_form.overrides && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>Retained run overrides: {JSON.stringify(current_form.overrides)}.</Typography>}
                        </Box>
                    </Disclosure>
                    {requester_notes.map(note => <Typography key={note.entity_number} variant="body2">
                        Requester chest {note.entity_number} is treated as having its requested items available.
                    </Typography>)}
                    {pending_import.blueprint && <BlueprintNotes pasted={pending_import.blueprint.pasted} copies={imported_copies} shown_as_causes={notes_shown_as_causes} />}
                </Box>
            )}
        </AppDialog>
    );
}
