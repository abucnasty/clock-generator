import { Alert, Box, Checkbox, Chip, FormControlLabel, Typography } from '@mui/material';
import { rateText, sameItem, type ItemRef, type SetpointRate, entityLabel } from 'clock-generator/light';
import type { ImportSpeed } from 'clock-generator/browser';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ALL_DECIMALS, copiesText, formatRateText } from '@/utils/numberText';
import type { GameNames } from '@/utils/gameNames';
import { setpointRefusalWords } from '@/utils/setpointRefusalText';
import { FLUID_SETPOINT_CAPTION, MODELED_FLUID_SETPOINT_CAPTION, maximumTargetNote, NO_TARGET_NOTE, replacesTargetNote, targetRowCaption, targetRowLabel, type TargetValues } from '@/utils/pasteTarget';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { InserterDetails } from '@/components/InserterDetails';
import { Disclosure } from '@/controls/Disclosure';
import { chestTypesText } from '@/utils/pasteText';
import { GameName } from '@/controls/GameName';
import { PickupGeometrySummary } from '@/components/PickupGeometrySummary';
import { CraftingSpeedField, ProductivityField } from '@/controls/CraftingNumberFields';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { MachineIcon } from '@/components/MachineIcon';
import { SetpointRateField } from '@/controls/SetpointRateField';
import { CopiesField } from '@/controls/CopiesField';
import { copiesProblem } from '@/utils/copiesProblem';
import { toWholeRow } from '@/utils/selectionIds';
import { PLEASE_CHECK, productivityText, speedText } from '@/utils/blueprintPaste';
import type { PastedBlueprint } from '@/worker/types';
import { TARGET_CAPTION_ID, TARGET_MAXIMUM_ID, TARGET_REPLACES_ID, crossingText, machineNumbersOf, type BlueprintChange } from './pendingImport';
import { LinkedText, PictureLink } from '../questions/PictureLink';
import type { ImportPreviewState } from './useImportPreviewState';

interface ImportChoicesProps {
    state: ImportPreviewState;
    current_form: ConfigFormData;
    current_target: ConfigFormData['setpoint'];
    names: GameNames;
    itemLabel: (item: string | ItemRef) => string;
    changeBlueprint: (change: BlueprintChange) => void;
    toggleBlueprintTarget: () => void;
}

/**
 * What Import writes, for every paste: the pickup geometry, the setpoint row, each list with its counts and Keep, the
 * machine values of a blueprint, the crossings to acknowledge and the import details
 */
export function ImportChoices({ state, current_form, current_target, names, itemLabel, changeBlueprint, toggleBlueprintTarget }: ImportChoicesProps) {
    const {
        pending_import, import_selections, setSetpointDraft, setPlanned, plan_overrides, offered_split, setAcknowledged, toggleSelection, acknowledged_current, product_mode, current_product,
        blueprint_ask_out, section_copies, selected_plan, kept_of, candidate, selected_incoming, selected_selections, selected_preview,
        requester_notes, crossingNames, left_out, displayed_setpoint, paste_setpoint_refusal, show_paste_setpoint_refusal, paste_setpoint_items, fluid_selected,
        modeled_fluid, selected_inserters, selected_machines,
    } = state;
    if (!pending_import || pending_import.reduction) return null;
    const replaces = selected_selections.target && current_target.item !== null
        ? replacesTargetNote({ ...current_target, item: current_target.item }, pending_import.fill !== null, itemLabel) : null;
    const described_by = [...(pending_import.fill ? [TARGET_CAPTION_ID] : []), ...(replaces !== null ? [TARGET_REPLACES_ID] : []),
        ...(pending_import.fill && !candidate && maximumTargetNote(pending_import.fill.source) ? [TARGET_MAXIMUM_ID] : [])].join(' ') || undefined;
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
                            checked={selected_selections.target} locked={candidate !== undefined || product_mode} clears={current_target.item !== null}
                            copies_locked={section_copies !== undefined && candidate !== undefined} fixed_item={product_mode} onToggle={toggleBlueprintTarget}
                            onDraftProblem={setSetpointDraft}
                            described_by={described_by} />
                        : pending_import.fill && <FormControlLabel
                            control={
                                <Checkbox
                                    checked={import_selections.target}
                                    onChange={() => toggleSelection('target')}
                                    slotProps={{ input: { 'aria-describedby': described_by } }}
                                />
                            }
                            label={targetRowLabel(pending_import.fill.values, itemLabel)}
                        />}
                    {pending_import.fill && <>
                        <Typography id={TARGET_CAPTION_ID} variant="body2" color="textSecondary" sx={{ ml: 4 }}>
                            {fluid_selected ? (modeled_fluid ? MODELED_FLUID_SETPOINT_CAPTION : FLUID_SETPOINT_CAPTION) : candidate
                                ? `Imports ${copiesText(candidate.setpoint.copies)} at ${formatRateText(candidate.setpoint.items_per_second, { max_decimals: ALL_DECIMALS })} total.`
                                : targetRowCaption(pending_import.fill.source, pending_import.fill.belt_limit, pending_import.fill.build_limit)}
                        </Typography>
                        {!candidate && maximumTargetNote(pending_import.fill.source) && <Typography id={TARGET_MAXIMUM_ID} variant="body2" color="textSecondary" sx={{ ml: 4 }}>
                            {maximumTargetNote(pending_import.fill.source)}
                        </Typography>}
                    </>}
                    {replaces !== null && <Typography id={TARGET_REPLACES_ID} variant="body2" color="textSecondary" sx={{ ml: 4 }}>{replaces}</Typography>}
                    {!blueprint_ask_out && (show_paste_setpoint_refusal || (!pending_import.fill && current_target.item === null)) && <Typography variant="body2" color="textSecondary" sx={{ ml: 4 }}>
                        {show_paste_setpoint_refusal && paste_setpoint_refusal ? setpointRefusalWords(paste_setpoint_refusal, names) : NO_TARGET_NOTE}
                    </Typography>}
                </Box>
            ) : (
                !product_mode && current_target.item === null && (
                    <Typography variant="body2" color="textSecondary">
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
                                onChange={() => toggleSelection(row.category)} disabled={row.incoming === 0 && row.current === 0}
                                slotProps={{ input: { 'aria-describedby': `paste-${row.category}-counts` } }} />}
                            label={`${title} (${row.incoming})`}
                        />
                        <Typography id={`paste-${row.category}-counts`} variant="body2" color="textSecondary" sx={{ ml: 4 }}>
                            {consequence}
                        </Typography>
                        {left_out[row.category] && <Typography variant="body2" color="textSecondary" sx={{ ml: 4 }}>{left_out[row.category]}</Typography>}
                        {row.category === 'machines' && row.replacing && pending_import.blueprint
                            && <>{candidate && <Typography variant="body2" color="textSecondary">Machine values after import. A change applies to that machine in every copy.</Typography>}
                                {candidate && selected_plan && kept_of
                                    // a unit plan's value is the unit's: it stays with the plan and imports on that machine, which every copy repeats
                                    ? <BlueprintMachineValues pasted={pending_import.blueprint.pasted} machines={candidate.machines} kept={kept_of}
                                        onOverride={(number, field, value) => setPlanned(current => {
                                            const overrides = current?.source === pending_import && current.plan === selected_plan ? current.overrides : plan_overrides;
                                            return { source: pending_import, plan: selected_plan, overrides: { ...overrides, [number]: { ...overrides[number], [field]: value } },
                                                ...(selected_plan.split === section_copies && { offered: offered_split }) };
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
                                    <LinkedText text={crossingText(warning)} names={crossingNames(warning)} />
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
                    {selected_machines.flatMap(machine => machine.fuel === undefined ? [] : [<Typography key={`fuel-${machine.id}`} variant="body2">{entityLabel('machine', machine.id)}: imported fuel <GameName id={machine.fuel} icon_size={16} in_sentence />.</Typography>])}
                    {current_form.overrides && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>Retained run overrides: {JSON.stringify(current_form.overrides)}.</Typography>}
                </Box>
            </Disclosure>
            {requester_notes.map(note => <Typography key={note.entity_number} variant="body2">
                <PictureLink name={`Requester chest ${note.entity_number}`} entity={{ entity_number: note.entity_number }} /> is treated as having its requested items available.
            </Typography>)}
        </Box>
    );
}

interface BlueprintSetpointRowProps {
    setpoint: TargetValues;
    onSetpointChange: (setpoint: TargetValues) => void;
    item_names: readonly string[];
    checked: boolean;
    fluid?: boolean;
    /** A selected complete split always imports its setpoint. Editing a value first restores Whole build. */
    locked?: boolean;
    /** The open build has a setpoint, which a ticked row with no item clears */
    clears: boolean;
    copies_locked?: boolean;
    fixed_item?: boolean;
    onToggle: () => void;
    /** The ids of the lines under the row that say where the setpoint comes from */
    described_by?: string;
    /** Which field holds an entry it does not pass on (a bad rate or count), so that Import says so; null when none */
    onDraftProblem?: (field: 'rate' | 'copies' | null) => void;
}

/**
 * The setpoint's rate in the paste dialog: the Setpoint panel's field (2, 2.5 or 16/7, the fraction kept exactly). What is
 * typed stays here until it is committed, so the paste is read again once per rate, not for each key. The field reads
 * the rate only: whether it is exact at the Copies of the build Import makes is the dialog's to say, of that build.
 */
function PasteRateField({ setpoint, fluid, onSetpointChange, onBad }: { setpoint: TargetValues; fluid: boolean; onSetpointChange: (setpoint: TargetValues) => void; onBad: (bad: boolean) => void }) {
    const id = useId();
    const held = rateText(setpoint.items_per_second);
    // the rate typed over the held one; it lapses when the held rate changes
    const [typed, setTyped] = useState<{ over: string; rate: SetpointRate } | null>(null);
    const shown = typed?.over === held ? typed.rate : setpoint.items_per_second;
    // a rate the field cannot read is 0: it stays in sight, is not passed on, and keeps Import off
    const bad = shown === 0;
    useEffect(() => onBad(bad), [bad, onBad]);
    return <Box sx={{ width: 150 }}>
        <SetpointRateField id={`paste-rate-${id}`} value={shown} capacity_problem={null} fluid={fluid}
            onChange={rate => setTyped({ over: held, rate })}
            onCommit={rate => { if (rate !== 0 && rateText(rate) !== held) onSetpointChange({ ...setpoint, items_per_second: rate }); }} />
    </Box>;
}

/** The setpoint's copies in the paste dialog: the Setpoint panel's field. A count is held here until it is committed, and only a valid one is passed on */
function PasteCopiesField({ setpoint, disabled = false, onSetpointChange, onBad }: { setpoint: TargetValues; disabled?: boolean; onSetpointChange: (setpoint: TargetValues) => void; onBad: (bad: boolean) => void }) {
    const id = useId();
    // the count typed over the held one; it lapses when the held count changes
    const [typed, setTyped] = useState<{ over: number; copies: number } | null>(null);
    const shown = typed?.over === setpoint.copies ? typed.copies : setpoint.copies;
    const bad = copiesProblem(shown) !== null;
    useEffect(() => onBad(bad), [bad, onBad]);
    return <CopiesField id={`paste-copies-${id}`} value={shown} sx={{ width: 110 }} disabled={disabled}
        onChange={copies => setTyped({ over: setpoint.copies, copies })}
        onCommit={copies => { if (copiesProblem(copies) === null && copies !== setpoint.copies) onSetpointChange({ ...setpoint, copies }); }} />;
}

/** The one setpoint row of the confirm dialog of a pasted blueprint: its checkbox and the item, rate and copies it would write, which can be typed over */
function BlueprintSetpointRow({ setpoint, onSetpointChange, item_names, checked, fluid = false, locked = false, clears, copies_locked = false, fixed_item = false, onToggle, described_by, onDraftProblem }: BlueprintSetpointRowProps) {
    const [bad, setBad] = useState({ rate: false, copies: false });
    const badRate = useCallback((rate: boolean) => setBad(current => current.rate === rate ? current : { ...current, rate }), []);
    const badCopies = useCallback((copies: boolean) => setBad(current => current.copies === copies ? current : { ...current, copies }), []);
    const draft = bad.rate ? 'rate' : bad.copies ? 'copies' : null;
    useEffect(() => { onDraftProblem?.(draft); }, [draft, onDraftProblem]);
    // the row gone (another paste, the dialog closed), nothing it held stops an import
    useEffect(() => () => onDraftProblem?.(null), [onDraftProblem]);
    return <Box role="group" aria-label="Setpoint" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        <FormControlLabel control={<Checkbox checked={checked && (setpoint.item !== null || clears)} onChange={onToggle} disabled={(setpoint.item === null && !clears) || locked}
            slotProps={{ input: { 'aria-describedby': described_by } }} />} label="Setpoint" sx={{ mr: 0 }} />
        {!fixed_item && <ItemPickerField label="Setpoint item" input_aria_label="Setpoint item" value={setpoint.item} options={item_names} allow_fluids
            onChange={item => onSetpointChange({ ...setpoint, item })}
            sx={{ flex: '1 1 300px', width: 'auto', minWidth: 200, maxWidth: 320 }} />}
        <PasteRateField setpoint={setpoint} fluid={fluid} onSetpointChange={onSetpointChange} onBad={badRate} />
        <PasteCopiesField setpoint={setpoint} disabled={copies_locked} onSetpointChange={onSetpointChange} onBad={badCopies} />
    </Box>;
}

interface BlueprintMachineValuesProps {
    pasted: PastedBlueprint;
    /** The machines as they will be imported, with the values typed over */
    machines: PastedBlueprint['machines'];
    /** A unit plan's machines: the pasted machine each listed one keeps, by the listed machine's id after import. The rows are then numbered as imported */
    kept?: ReadonlyMap<number, number>;
    onOverride: (entity_number: number, field: 'crafting_speed' | 'productivity', value: number) => void;
}

/** Under the Machines row: each machine's speed and productivity with what they are made of, and the fields to type over them */
export function BlueprintMachineValues({ pasted, machines, kept, onOverride }: BlueprintMachineValuesProps) {
    // what each row reads of the paste, worked out once per paste
    const number_of = useMemo(() => machineNumbersOf(pasted), [pasted]);
    const speed_of = useMemo(() => new Map(pasted.speeds.map(row => [`${row.list}:${row.id}`, row])), [pasted]);
    // a machine is labelled by its whole paste's id, the number the picture and the unit boxes use; a selection renumbers the cut's rows
    const whole_id_of = useMemo(() => new Map(pasted.entities.flatMap(entity => entity.row?.list === 'machines' ? [[entity.row.id, toWholeRow(pasted, entity.row)?.id ?? entity.row.id] as const] : [])), [pasted]);
    const checked = useMemo(() => new Set(pasted.notes.flatMap(note => note.please_check && note.code.startsWith('speeds') ? [note.entity_number] : [])), [pasted]);
    // the rows get one function for the dialog's life, which calls the latest one the dialog gave: a row draws again only when its own values change
    const latest_override = useRef(onOverride);
    useLayoutEffect(() => { latest_override.current = onOverride; }, [onOverride]);
    const override = useCallback<MachineValuesRowProps['onOverride']>((number, field, value) => latest_override.current(number, field, value), []);
    if (machines.length === 0) return null;
    return <Box role="group" aria-label="Machine values" sx={{ display: 'flex', flexDirection: 'column', gap: 1, ml: 4, mt: 1 }}>
        {machines.map(machine => {
            // the row of the paste the machine comes from: its own, or the one the unit plan keeps
            const source = kept ? kept.get(machine.id) : machine.id;
            const number = source === undefined ? undefined : number_of.get(source);
            return <MachineValuesRow key={machine.id} id={machine.id} prototype={machine.prototype} quality={machine.quality}
                speed={machine.crafting_speed} productivity={machine.productivity}
                row={source === undefined ? undefined : speed_of.get(`machines:${source}`)} check={number !== undefined && checked.has(number)}
                label={entityLabel('machine', kept ? machine.id : whole_id_of.get(machine.id) ?? machine.id)} number={number} onOverride={override} />;
        })}
    </Box>;
}

interface MachineValuesRowProps {
    id: number;
    prototype: string | undefined;
    quality: PastedBlueprint['machines'][number]['quality'];
    speed: number;
    productivity: number;
    /** What the speed and productivity are made of, from the paste */
    row: ImportSpeed | undefined;
    label: string;
    /** A note asks the user to check the machine's values */
    check: boolean;
    /** The machine's entity number in the blueprint; without one its values cannot be typed over */
    number: number | undefined;
    onOverride: BlueprintMachineValuesProps['onOverride'];
}

/** One machine's values and its fields; it gets only its own values, so that a change in another row or elsewhere in the dialog does not draw it */
const MachineValuesRow = memo(function MachineValuesRow({ id, prototype, quality, speed, productivity, row, label, check, number, onOverride }: MachineValuesRowProps) {
    return <Box data-machine-values={id} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        {prototype && <MachineIcon machine={{ prototype, quality }} size={20} />}
        <Typography variant="body2" sx={{ minWidth: 90 }}>{label}</Typography>
        <Typography variant="body2" color="textSecondary" sx={{ flex: '1 1 320px' }}>
            {speedText(speed, row)}; {productivityText(productivity, row)}
            {check && <Chip component="span" size="small" label={PLEASE_CHECK} color="warning" variant="outlined" sx={{ ml: 1 }} />}
        </Typography>
        {number !== undefined && <>
            <CraftingSpeedField label="Speed" imported sx={{ width: 120 }} value={speed} input_aria_label={`Speed, ${label}`}
                onValueCommitted={(value: number | null) => { if (value !== null && value > 0) onOverride(number, 'crafting_speed', value); }} />
            <ProductivityField label="Productivity %" sx={{ width: 140 }} value={productivity} input_aria_label={`Productivity, ${label}`}
                onValueCommitted={(value: number | null) => { if (value !== null && value >= 0) onOverride(number, 'productivity', value); }} />
        </>}
    </Box>;
});
