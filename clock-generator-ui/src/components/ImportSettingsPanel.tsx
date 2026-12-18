import { Alert, Badge, Box, Button, Checkbox, Chip, FormControlLabel, Typography } from '@mui/material';
import { sameItem, type ItemRef } from 'clock-generator/light';
import type { ImportInputs } from 'clock-generator/browser';
import type { ReactNode } from 'react';
import { useGameNames } from '../hooks/useGameNames';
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
import { PickupGeometrySummary } from './PickupGeometrySummary';
import { FilterSlotSelector } from './FilterSlotSelector';
import { BlueprintMachineValues, BlueprintSetpointRow } from './BlueprintImportPanel';
import {
    circuitFilterCheck, circuitFilterLabel, entitiesByNumber, GROUPED_NOTE, leftOutRows, notReadText, numbersUsedText, PLEASE_CHECK, readText,
} from '../utils/blueprintPaste';
import { removeFilterSlot, setFilterSlot } from '../utils/inserterFilters';
import { TARGET_CAPTION_ID, TARGET_MAXIMUM_ID, crossingText } from './configImportExportHelpers';
import type { BlueprintSession } from './configImportExportHelpers';
import type { ImportPreviewState } from './useImportPreviewState';
import type { PastedBlueprint } from '../worker/types';
import { circuitFilterRows } from './importPanelWords';

interface ImportChoicesProps {
    state: ImportPreviewState;
    current_form: ConfigFormData;
    current_target: ConfigFormData['setpoint'];
    names: GameNames;
    itemLabel: (item: string | ItemRef) => string;
    changeBlueprint: (change: Partial<Pick<BlueprintSession, 'answers' | 'inserter_filters' | 'profile_id' | 'setpoint' | 'item_edited' | 'overrides' | 'selection' | 'product' | 'prefer_whole_section'>>) => void;
    handleSelectionChange: (key: keyof ImportSelections) => void;
    toggleBlueprintTarget: () => void;
}

/**
 * What Import writes, for every paste: the pickup geometry, the setpoint row, each list with its counts and Keep, the
 * machine values of a blueprint, the crossings to acknowledge and the import details
 */
export function ImportChoices({ state, current_form, current_target, names, itemLabel, changeBlueprint, handleSelectionChange, toggleBlueprintTarget }: ImportChoicesProps) {
    const {
        pending_import, import_selections, setSetpointDraft, setPlanned, setAcknowledged, acknowledged_current, product_mode, current_product,
        blueprint_ask_out, section_copies, selected_plan, kept_of, candidate, selected_incoming, selected_selections, selected_preview,
        requester_notes, left_out, displayed_setpoint, paste_setpoint_refusal, show_paste_setpoint_refusal, paste_setpoint_items, fluid_selected,
        modeled_fluid, selected_inserters, selected_machines,
    } = state;
    if (!pending_import || pending_import.reduction) return null;
    return (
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
        </Box>
    );
}

/** The Import settings button: a warning count where circuit filters wait to be checked, so they are never hidden */
export function ImportSettingsButton({ checks, open, onClick }: { checks: number; open: boolean; onClick: () => void }) {
    return <Badge color="warning" badgeContent={checks} invisible={checks === 0}>
        <Button size="small" variant={open ? 'contained' : 'outlined'} color="inherit" aria-pressed={open} onClick={onClick}
            aria-label={checks === 0 ? 'Import settings' : `Import settings, ${checks} to check`}>Import settings</Button>
    </Badge>;
}

interface ImportSettingsPanelProps {
    pasted: PastedBlueprint;
    filter_edits?: ImportInputs['inserterFilters'];
    onFilterEdit?: (entity: number, items: ItemRef[]) => void;
    item_names: readonly string[];
    /** The heading: Import settings, or Ready to import where nothing is left to answer */
    heading: ReactNode;
    /** The machines of the paste that are not clocked, each with its reason, as the drawing marks them */
    not_clocked?: readonly { entity_number: number; words: string }[];
    /** The dialog's own rows: Plan as, the setpoint, the lists and the notes */
    children?: ReactNode;
}

/**
 * Import settings, below the drawing: the research profile's details, the circuit filters to check, then the dialog's rows
 * (Plan as, the setpoint, each list with its counts, machine values, crossings, details and notes). The controls are the
 * dialog's own, moved here, not copies.
 */
export function ImportSettingsPanel({ pasted, filter_edits, onFilterEdit, item_names, heading, not_clocked = [], children }: ImportSettingsPanelProps) {
    const { itemLabel } = useGameNames();
    const entity_of = entitiesByNumber(pasted.entities);
    const not_read_names = new Set(pasted.notes.filter(note => note.code === GROUPED_NOTE).map(note => entity_of.get(note.entity_number)?.name).filter(name => name !== undefined));
    const not_read = notReadText(pasted.ignored, itemLabel, leftOutRows(pasted.notes, pasted.entities));
    const filter_rows = circuitFilterRows(pasted, filter_edits);
    const filter_items = filter_rows.length > 0 ? [...item_names] : [];
    return <Box role="region" aria-label="Import settings" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {heading}
        <Box data-research-details="">
            <Typography variant="body2" color="text.secondary">Numbers used: {numbersUsedText(pasted.research.bonuses)}</Typography>
            <Typography variant="body2">
                {readText(pasted.read)}{not_read && ` ${not_read}`}
                {not_read_names.size > 0 && ` The site has no data for ${[...not_read_names].map(name => itemLabel(name)).join(', ')}.`}
            </Typography>
        </Box>
        {not_clocked.length > 0 && <Box component="ul" aria-label="Not clocked" sx={{ m: 0, pl: 2.5 }}>
            {not_clocked.map(row => <Typography key={row.entity_number} component="li" variant="body2" data-not-clocked={row.entity_number}>
                {entityLabel('machine', row.entity_number)}, {row.words}
            </Typography>)}
        </Box>}
        {onFilterEdit && filter_rows.map(({ entity, row, items }) => <Box key={entity} role="group" aria-label={circuitFilterLabel(row)}>
            <Typography variant="subtitle2">{circuitFilterLabel(row)}</Typography>
            <Typography variant="body2">
                {circuitFilterCheck(row)} <Chip size="small" label={PLEASE_CHECK} color="warning" variant="outlined" />
            </Typography>
            <FilterSlotSelector filters={items} item_names={filter_items}
                onFilterChange={(slot, item) => onFilterEdit(entity, setFilterSlot(items, [], slot, item).filters ?? [])}
                onRemoveFilter={slot => onFilterEdit(entity, removeFilterSlot(items, [], slot).filters ?? [])} />
        </Box>)}
        {children}
    </Box>;
}
