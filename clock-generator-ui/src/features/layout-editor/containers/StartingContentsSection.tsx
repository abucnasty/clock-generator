import { useMemo, useRef, useState } from 'react';
import Add from '@mui/icons-material/Add';
import Delete from '@mui/icons-material/Delete';
import { Box, Button, IconButton, Typography } from '@mui/material';
import type { EditOutcome, ItemRef } from 'clock-generator/light';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { NumberField } from '@/controls/NumberField';
import { useConfigurationState } from '@/features/configuration';
import { useGameNames, useItemStackSizes } from '@/hooks/useGameNames';
import { useBuildEditor } from '../editorPart';
import { NARROW_BELOW, touchHeight } from '../narrow';
import { useFieldDraft } from '../inserters/inserterDrafts';
import { rawRecordDisplayOf } from '../model/chestFilters';
import type { EditorEntity } from '../model/entities';
import { stateEdit } from '../model/statements';
import {
    nextAvailableVehicleSlot,
    parseWholeNumber,
    siloContentsOf,
    vehicleContentProblem,
    vehicleContentsOf,
    type ChestEntity,
    type SiloContentRow,
    type VehicleContentContext,
    type VehicleContentRow,
} from './containerState';

const CONTENTS_RULE_NOTE =
    'Everything it holds when the clock starts. It is not refilled. Leave it unset if you do not know.';

interface VehicleRowProps {
    entity_number: number;
    entity_key: string;
    row: VehicleContentRow;
    index: number;
    all_rows: readonly VehicleContentRow[];
    ctx: VehicleContentContext;
    item_names: string[];
    disabled: boolean;
    onUpdate: (next: VehicleContentRow) => EditOutcome | null | undefined;
    onRemove: () => void;
}

function VehicleContentRowEditor({ entity_number, entity_key, row, index, all_rows, ctx, item_names, disabled, onUpdate, onRemove }: VehicleRowProps) {
    const slot_base = String(row.slot);
    const count_base = String(row.count);
    const slotStillValid = useMemo(() => (by_number: ReadonlyMap<number, EditorEntity>) => {
        const current = by_number.get(entity_number);
        const rows = current?.kind === 'chest' ? vehicleContentsOf(current) : undefined;
        return rows !== undefined && String(rows[index]?.slot ?? '') === slot_base;
    }, [entity_number, index, slot_base]);
    const countStillValid = useMemo(() => (by_number: ReadonlyMap<number, EditorEntity>) => {
        const current = by_number.get(entity_number);
        const rows = current?.kind === 'chest' ? vehicleContentsOf(current) : undefined;
        return rows !== undefined && String(rows[index]?.count ?? '') === count_base;
    }, [entity_number, index, count_base]);

    const [slot_draft, setSlotDraft] = useFieldDraft(`contents-slot:${entity_key}:${index}`, slot_base, slotStillValid);
    const [count_draft, setCountDraft] = useFieldDraft(`contents-count:${entity_key}:${index}`, count_base, countStillValid);
    const slot_committed_ref = useRef(false);
    const count_committed_ref = useRef(false);
    const [rejected_problem, setRejectedProblem] = useState<string | null>(null);

    const other_rows = all_rows.filter((_, at) => at !== index);
    const validateSlotText = (text: string): { value: number } | { error: string } => {
        const parsed = parseWholeNumber(text, 1, ctx.max_slots, 'a slot');
        if (parsed.kind === 'empty') return { error: 'Enter a slot number.' };
        if (parsed.kind === 'invalid') return { error: parsed.message };
        const problem = vehicleContentProblem({ slot: parsed.value, item: row.item, count: row.count }, other_rows, ctx);
        return problem !== null ? { error: problem } : { value: parsed.value };
    };
    const validateCountText = (text: string): { value: number } | { error: string } => {
        const stack = ctx.stack_sizes[row.item.name] ?? null;
        const parsed = parseWholeNumber(text, 1, stack, 'a count');
        if (parsed.kind === 'empty') return { error: 'Enter a count of 1 or more.' };
        if (parsed.kind === 'invalid') {
            return { error: stack !== null && Number(text) > stack ? `At most ${stack} fit in one slot (1 stack).` : parsed.message };
        }
        const problem = vehicleContentProblem({ slot: row.slot, item: row.item, count: parsed.value }, other_rows, ctx);
        return problem !== null ? { error: problem } : { value: parsed.value };
    };

    const slot_error = slot_draft === undefined ? null : (() => {
        const check = validateSlotText(slot_draft);
        return 'error' in check ? check.error : null;
    })();
    const count_error = count_draft === undefined ? null : (() => {
        const check = validateCountText(count_draft);
        return 'error' in check ? check.error : null;
    })();
    const saved_problem = vehicleContentProblem(row, other_rows, ctx);
    const shown_problem = slot_error ?? count_error ?? rejected_problem ?? saved_problem;

    const commitSlot = () => {
        if (slot_draft === undefined || slot_committed_ref.current) return;
        slot_committed_ref.current = true;
        setSlotDraft(undefined);
        const check = validateSlotText(slot_draft);
        if ('error' in check) {
            setRejectedProblem(check.error);
            return;
        }
        if (check.value === row.slot) {
            setRejectedProblem(null);
            return;
        }
        const outcome = onUpdate({ slot: check.value, item: row.item, count: row.count });
        setRejectedProblem(outcome?.kind === 'refused' ? outcome.reason : null);
    };

    const commitCount = () => {
        if (count_draft === undefined || count_committed_ref.current) return;
        count_committed_ref.current = true;
        setCountDraft(undefined);
        const check = validateCountText(count_draft);
        if ('error' in check) {
            setRejectedProblem(check.error);
            return;
        }
        if (check.value === row.count) {
            setRejectedProblem(null);
            return;
        }
        const outcome = onUpdate({ slot: row.slot, item: row.item, count: check.value });
        setRejectedProblem(outcome?.kind === 'refused' ? outcome.reason : null);
    };

    const commitItem = (next: ItemRef) => {
        const problem = vehicleContentProblem({ slot: row.slot, item: next, count: row.count }, other_rows, ctx);
        if (problem !== null) {
            setRejectedProblem(problem);
            return;
        }
        const outcome = onUpdate({ slot: row.slot, item: next, count: row.count });
        setRejectedProblem(outcome?.kind === 'refused' ? outcome.reason : null);
    };

    return <Box data-contents-row={index} sx={{ display: 'grid', gap: 0.5, p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1 }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr) minmax(0, 1fr) auto', [NARROW_BELOW]: '64px minmax(0, 1fr) 74px auto' }, gap: 0.75, alignItems: 'center', minWidth: 0 }}>
            <NumberField
                label="Slot"
                input_aria_label={`Contents slot ${index + 1}`}
                value={row.slot}
                min={1}
                step={1}
                whole
                size="small"
                disabled={disabled}
                sx={{ width: '100%', order: { xs: 2, [NARROW_BELOW]: 0 } }}
                onEnter={commitSlot}
                draft={{
                    text: slot_draft ?? String(row.slot),
                    value: slot_draft === undefined ? row.slot : null,
                    onChange: text => {
                        slot_committed_ref.current = false;
                        setSlotDraft(text);
                        setRejectedProblem(null);
                    },
                    onBlur: commitSlot,
                }}
            />
            <ItemPickerField
                label="Item"
                input_aria_label={`Contents item ${index + 1}`}
                value={row.item}
                options={item_names}
                clearable={false}
                onChange={next => { if (next !== null) commitItem(next); }}
                sx={{ minWidth: 0, gridColumn: { xs: '1 / span 2', [NARROW_BELOW]: 'auto' }, order: { xs: 0, [NARROW_BELOW]: 0 } }}
            />
            <NumberField
                label="Count"
                input_aria_label={`Contents count ${index + 1}`}
                value={row.count}
                min={1}
                step={1}
                whole
                size="small"
                disabled={disabled}
                sx={{ width: '100%', order: { xs: 3, [NARROW_BELOW]: 0 } }}
                onEnter={commitCount}
                draft={{
                    text: count_draft ?? String(row.count),
                    value: count_draft === undefined ? row.count : null,
                    onChange: text => {
                        count_committed_ref.current = false;
                        setCountDraft(text);
                        setRejectedProblem(null);
                    },
                    onBlur: commitCount,
                }}
            />
            <IconButton size="small" color="error" disabled={disabled} aria-label={`Remove contents ${index + 1}`} onClick={onRemove} sx={{ order: { xs: 1, [NARROW_BELOW]: 0 }, minWidth: touchHeight(), minHeight: touchHeight() }}>
                <Delete fontSize="small" />
            </IconButton>
        </Box>
        {shown_problem !== null && <Typography data-contents-problem="" variant="caption" sx={{ color: 'error.light' }}>
            {shown_problem}
        </Typography>}
    </Box>;
}

interface SiloRowProps {
    entity_number: number;
    entity_key: string;
    row: SiloContentRow;
    index: number;
    item_names: string[];
    disabled: boolean;
    onUpdate: (next: SiloContentRow) => EditOutcome | null | undefined;
    onRemove: () => void;
}

function SiloContentRowEditor({ entity_number, entity_key, row, index, item_names, disabled, onUpdate, onRemove }: SiloRowProps) {
    const count_base = String(row.count);
    const countStillValid = useMemo(() => (by_number: ReadonlyMap<number, EditorEntity>) => {
        const current = by_number.get(entity_number);
        const rows = current?.kind === 'chest' ? siloContentsOf(current) : undefined;
        return rows !== undefined && String(rows[index]?.count ?? '') === count_base;
    }, [entity_number, index, count_base]);

    const [count_draft, setCountDraft] = useFieldDraft(`silo-contents-count:${entity_key}:${index}`, count_base, countStillValid);
    const count_committed_ref = useRef(false);
    const [rejected_problem, setRejectedProblem] = useState<string | null>(null);

    const validateCountText = (text: string): { value: number } | { error: string } => {
        const parsed = parseWholeNumber(text, 1, null, 'a count');
        if (parsed.kind === 'empty') return { error: 'Enter a count of 1 or more.' };
        return parsed.kind === 'invalid' ? { error: parsed.message } : { value: parsed.value };
    };
    const count_error = count_draft === undefined ? null : (() => {
        const check = validateCountText(count_draft);
        return 'error' in check ? check.error : null;
    })();
    const shown_problem = count_error ?? rejected_problem;

    const commitCount = () => {
        if (count_draft === undefined || count_committed_ref.current) return;
        count_committed_ref.current = true;
        setCountDraft(undefined);
        const check = validateCountText(count_draft);
        if ('error' in check) {
            setRejectedProblem(check.error);
            return;
        }
        if (check.value === row.count) {
            setRejectedProblem(null);
            return;
        }
        const outcome = onUpdate({ item: row.item, count: check.value });
        setRejectedProblem(outcome?.kind === 'refused' ? outcome.reason : null);
    };

    return <Box data-contents-row={index} sx={{ display: 'grid', gap: 0.5, p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1 }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 76px auto', gap: 0.75, alignItems: 'center', minWidth: 0 }}>
            <ItemPickerField
                label="Item"
                input_aria_label={`Contents item ${index + 1}`}
                value={row.item}
                options={item_names}
                clearable={false}
                onChange={next => { if (next !== null) onUpdate({ item: next, count: row.count }); }}
                sx={{ minWidth: 0 }}
            />
            <NumberField
                label="Count"
                input_aria_label={`Contents count ${index + 1}`}
                value={row.count}
                min={1}
                step={1}
                whole
                size="small"
                disabled={disabled}
                sx={{ width: '100%' }}
                onEnter={commitCount}
                draft={{
                    text: count_draft ?? String(row.count),
                    value: count_draft === undefined ? row.count : null,
                    onChange: text => {
                        count_committed_ref.current = false;
                        setCountDraft(text);
                        setRejectedProblem(null);
                    },
                    onBlur: commitCount,
                }}
            />
            <IconButton size="small" color="error" disabled={disabled} aria-label={`Remove contents ${index + 1}`} onClick={onRemove}>
                <Delete fontSize="small" />
            </IconButton>
        </Box>
        {shown_problem !== null && <Typography data-contents-problem="" variant="caption" sx={{ color: 'error.light' }}>{shown_problem}</Typography>}
    </Box>;
}

/**
 * Three-state starting contents editor for vehicles (by slot) and rocket silos (without slots):
 * - Not stated (`undefined`)
 * - Stated as empty (`[]`)
 * - Stated with items (`[...]`)
 */
export function StartingContentsSection({
    entity,
    by_slot,
    max_slots,
    unused,
}: {
    entity: ChestEntity;
    by_slot: boolean;
    max_slots: number | null;
    unused: boolean;
}) {
    const { build, edit, view } = useBuildEditor();
    const { item_names_composite } = useConfigurationState();
    const { itemLabel } = useGameNames();
    const stack_sizes = useItemStackSizes();
    const disabled = view === 'diagram';
    const unknown_contents = useMemo(() => rawRecordDisplayOf(build, entity.entity_number).unknown_contents, [build, entity.entity_number]);

    const vehicle_rows = by_slot ? vehicleContentsOf(entity) : undefined;
    const silo_rows = by_slot ? undefined : siloContentsOf(entity);
    const is_stated = entity.stated.contents !== undefined;
    const rows_count = by_slot ? (vehicle_rows?.length ?? 0) : (silo_rows?.length ?? 0);

    const ctx: VehicleContentContext = {
        max_slots,
        red_bar: entity.prototype === 'cargo-wagon' ? entity.stated.slot_limit : undefined,
        slot_filters: entity.stated.slot_filters ?? [],
        stack_sizes,
        itemLabel,
    };

    const [adding, setAdding] = useState(false);
    const [new_slot_text, setNewSlotText] = useState('1');
    const [new_item, setNewItem] = useState<ItemRef | null>(null);
    const [new_count_text, setNewCountText] = useState('1');
    const [add_error, setAddError] = useState<string | null>(null);

    const startAdd = () => {
        if (by_slot) setNewSlotText(String(nextAvailableVehicleSlot(vehicle_rows ?? [], ctx)));
        setNewItem(null);
        setNewCountText('1');
        setAddError(null);
        setAdding(true);
    };

    const saveNewRow = () => {
        if (by_slot) {
            const parsed_slot = parseWholeNumber(new_slot_text, 1, max_slots, 'a slot');
            if (parsed_slot.kind !== 'valid') {
                setAddError(parsed_slot.kind === 'empty' ? 'Enter a slot number.' : parsed_slot.message);
                return;
            }
            const parsed_count = parseWholeNumber(new_count_text, 1, null, 'a count');
            if (parsed_count.kind !== 'valid') {
                setAddError(parsed_count.kind === 'empty' ? 'Enter a count of 1 or more.' : parsed_count.message);
                return;
            }
            const candidate = { slot: parsed_slot.value, item: new_item, count: parsed_count.value };
            const problem = vehicleContentProblem(candidate, vehicle_rows ?? [], ctx);
            if (problem !== null || candidate.item === null) {
                setAddError(problem);
                return;
            }
            const next = [...(vehicle_rows ?? []), { slot: candidate.slot, item: candidate.item, count: candidate.count }];
            const outcome = edit(stateEdit([entity.entity_number], { contents: next }));
            if (outcome?.kind === 'refused') {
                setAddError(outcome.reason);
                return;
            }
            setAdding(false);
            setAddError(null);
            return;
        }
        if (new_item === null) { setAddError('Choose an item.'); return; }
        const parsed_count = parseWholeNumber(new_count_text, 1, null, 'a count');
        if (parsed_count.kind !== 'valid') {
            setAddError(parsed_count.kind === 'empty' ? 'Enter a count of 1 or more.' : parsed_count.message);
            return;
        }
        const next = [...(silo_rows ?? []), { item: new_item, count: parsed_count.value }];
        const outcome = edit(stateEdit([entity.entity_number], { contents: next }));
        if (outcome?.kind === 'refused') {
            setAddError(outcome.reason);
            return;
        }
        setAdding(false);
        setAddError(null);
    };

    const total_count = rows_count + unknown_contents.length;
    const state_kind = !is_stated ? 'not-stated' : total_count === 0 ? 'empty' : 'items';

    return <Box component="section" aria-label="Starting contents" data-contents-state={state_kind} sx={{ display: 'grid', gap: 1, pt: 1.5, borderTop: '1px solid var(--studio-frame)' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>Starting contents</Typography>
            <Typography variant="caption" color="textSecondary" data-contents-status="">
                {state_kind === 'not-stated' ? 'Not stated' : state_kind === 'empty' ? 'Starts empty (stated)' : `${total_count} ${total_count === 1 ? 'entry' : 'entries'} stated`}
            </Typography>
        </Box>
        <Typography variant="caption" color="textSecondary">{CONTENTS_RULE_NOTE}</Typography>

        {unused && <Box data-unused-field="contents" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1 }}>
            <Typography variant="caption" color="textSecondary">Starting contents: Not used by this build.</Typography>
            <Button size="small" color="inherit" variant="outlined" disabled={disabled} sx={{ textTransform: 'none', flexShrink: 0 }}
                onClick={() => edit(stateEdit([entity.entity_number], { contents: undefined }))}>
                Remove
            </Button>
        </Box>}

        {!by_slot && state_kind === 'items' && <Box data-silo-contents-blocker="" sx={{ p: 1, border: '1px solid', borderColor: 'error.main', borderRadius: 1 }}>
            <Typography variant="caption" sx={{ color: 'error.light', fontWeight: 600 }}>
                No clock can be made from a rocket silo with starting contents. Mark it as empty or clear the statement to generate a clock.
            </Typography>
        </Box>}

        {by_slot && vehicle_rows !== undefined && vehicle_rows.map((row, index) => (
            <VehicleContentRowEditor
                key={index}
                entity_number={entity.entity_number}
                entity_key={entity.key}
                row={row}
                index={index}
                all_rows={vehicle_rows}
                ctx={ctx}
                item_names={item_names_composite}
                disabled={disabled}
                onUpdate={next => edit(stateEdit([entity.entity_number], {
                    contents: vehicle_rows.map((entry, at) => at === index ? next : entry),
                }))}
                onRemove={() => edit(stateEdit([entity.entity_number], {
                    contents: vehicle_rows.filter((_, at) => at !== index),
                }))}
            />
        ))}

        {!by_slot && silo_rows !== undefined && silo_rows.map((row, index) => (
            <SiloContentRowEditor
                key={index}
                entity_number={entity.entity_number}
                entity_key={entity.key}
                row={row}
                index={index}
                item_names={item_names_composite}
                disabled={disabled}
                onUpdate={next => edit(stateEdit([entity.entity_number], {
                    contents: silo_rows.map((entry, at) => at === index ? next : entry),
                }))}
                onRemove={() => edit(stateEdit([entity.entity_number], {
                    contents: silo_rows.filter((_, at) => at !== index),
                }))}
            />
        ))}

        {unknown_contents.length > 0 && <Typography data-unknown-contents="" variant="caption" color="textSecondary">
            Unrecognized contents (not counted):{' '}
            {unknown_contents.map(entry => `${entry.slot !== undefined ? `slot ${entry.slot}: ` : ''}${entry.name || 'Empty'} (${entry.quality}, ×${entry.count})`).join('; ')}.
        </Typography>}

        {adding && <Box data-contents-add-form="" sx={{ display: 'grid', gap: 1, p: 1, border: '1px solid var(--studio-control)', borderRadius: 1, bgcolor: 'var(--studio-inset)' }}>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
                {by_slot && <NumberField
                    label="Slot"
                    input_aria_label="New contents slot"
                    value={Number(new_slot_text) || null}
                    min={1}
                    step={1}
                    whole
                    size="small"
                    sx={{ width: 84, flexShrink: 0 }}
                    draft={{ text: new_slot_text, value: null, onChange: text => { setNewSlotText(text); setAddError(null); } }}
                />}
                <ItemPickerField
                    label="Item"
                    input_aria_label="New contents item"
                    value={new_item}
                    options={item_names_composite}
                    onChange={next => { setNewItem(next); setAddError(null); }}
                    sx={{ flex: '1 1 150px', minWidth: 0 }}
                />
                <NumberField
                    label="Count"
                    input_aria_label="New contents count"
                    value={Number(new_count_text) || null}
                    min={1}
                    step={1}
                    whole
                    size="small"
                    sx={{ width: 96, flexShrink: 0 }}
                    draft={{ text: new_count_text, value: null, onChange: text => { setNewCountText(text); setAddError(null); } }}
                />
            </Box>
            {add_error !== null && <Typography data-contents-add-error="" variant="caption" sx={{ color: 'error.light' }}>{add_error}</Typography>}
            <Box sx={{ display: 'flex', gap: 1 }}>
                <Button size="small" variant="contained" disabled={disabled} sx={{ textTransform: 'none' }} onClick={saveNewRow}>Save item</Button>
                <Button size="small" color="inherit" disabled={disabled} sx={{ textTransform: 'none' }} onClick={() => { setAdding(false); setAddError(null); }}>Cancel</Button>
            </Box>
        </Box>}

        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {!adding && <Button size="small" color="inherit" variant="outlined" startIcon={<Add />} disabled={disabled} sx={{ textTransform: 'none' }} onClick={startAdd}>
                Add item
            </Button>}
            {state_kind !== 'empty' && <Button size="small" color="inherit" variant="outlined" disabled={disabled} sx={{ textTransform: 'none' }}
                onClick={() => { setAdding(false); setAddError(null); edit(stateEdit([entity.entity_number], { contents: [] })); }}>
                Mark as empty
            </Button>}
            {is_stated && <Button size="small" color="inherit" disabled={disabled} sx={{ textTransform: 'none' }}
                onClick={() => { setAdding(false); setAddError(null); edit(stateEdit([entity.entity_number], { contents: undefined })); }}>
                Clear statement
            </Button>}
        </Box>
    </Box>;
}
