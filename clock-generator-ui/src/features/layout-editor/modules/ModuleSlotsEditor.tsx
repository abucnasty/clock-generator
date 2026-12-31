import { useMemo, useState } from 'react';
import { Box, Button, Typography } from '@mui/material';
import type { ItemRef } from 'clock-generator/light';
import { ItemIcon } from '@/controls/FactorioIcon';
import { FilterItemPicker } from '@/controls/FilterItemPicker';
import { GameName } from '@/controls/GameName';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { useGameNames } from '@/hooks/useGameNames';
import { qualityLabel } from '@/utils/machinePrototype';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { useBuildEditor } from '../editorPart';
import { touchHeight } from '../narrow';
import type { EditorEntity } from '../model/entities';
import {
    editModuleSlot,
    entityModulesOf,
    fillModuleSlots,
    knownModulesOf,
    removeEntityItemRequest,
    type EntityModuleSlot,
    type UnusualModuleRequest,
    type UnusualRequestReason,
} from '../model/modules';

const CARD_SX = { p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1, bgcolor: 'var(--studio-inset)' } as const;

const REASON_TEXT: Readonly<Record<UnusualRequestReason, string>> = {
    'wrong-inventory': 'Wrong inventory for modules.',
    'duplicate-slot': 'More than one module targets this slot.',
    'count-above-one': 'Count is above 1 for a single slot.',
    'count-invalid': 'Invalid request count.',
    'slot-beyond-limit': 'Slot is past this entity\'s module slots.',
    'no-slot': 'Request names no slot.',
    'not-a-module': 'Item is not a module.',
    'extra-keys': 'Contains extra blueprint keys.',
};

function describeRequest(req: UnusualModuleRequest): string {
    const parts: string[] = [];
    if (req.slot !== undefined) parts.push(`slot ${req.slot + 1}`);
    if (req.inventory !== undefined) parts.push(`inventory ${req.inventory}`);
    parts.push(`×${req.count}`);
    return parts.join(', ');
}

function unknownLabel(raw: { name: string; quality: string }, itemLabel: (id: string) => string): string {
    const base = itemLabel(raw.name);
    return raw.quality === 'normal' ? base : `${base} (${raw.quality})`;
}

/** One editable module slot row with slot number, picker, quality, Clear button, and status notes. */
function ModuleSlotRow({
    entity_number,
    slot,
    allowed_modules,
    show_requested,
    disabled,
    onEdit,
}: {
    entity_number: number;
    slot: EntityModuleSlot;
    allowed_modules: readonly string[];
    show_requested: boolean;
    disabled: boolean;
    onEdit: (next: ItemRef | null) => void;
}) {
    const { itemLabel } = useGameNames();
    const label = `Module slot ${slot.slot + 1}`;
    const has_unknown = slot.unknown_module || slot.unknown_quality;
    const raw_text = slot.raw === null ? '' : unknownLabel(slot.raw, itemLabel);
    const is_requested = show_requested && slot.explicit_count;
    const multiple_names = slot.has_multiple
        ? slot.entries.map(entry => {
            const label_name = unknownLabel(entry, itemLabel);
            return entry.count > 1 ? `${entry.count} × ${label_name}` : label_name;
        }).join(', ')
        : '';
    const status_id = `module-slot-${entity_number}-${slot.slot}-status`;
    const extra_slot_reasons = slot.slot_reasons.filter(reason => reason !== 'duplicate-slot' && reason !== 'count-above-one');
    const described_parts: string[] = [];
    if (has_unknown && raw_text !== '') described_parts.push(raw_text);
    if (slot.has_multiple) described_parts.push(`holds more than one module: ${multiple_names}`);
    for (const reason of extra_slot_reasons) described_parts.push(REASON_TEXT[reason]);
    if (slot.unknown_module) described_parts.push('not allowed or unknown module');
    if (slot.unknown_quality) described_parts.push('unknown quality');
    if (is_requested) described_parts.push('requested');
    const can_clear = slot.raw !== null || slot.entries.length > 0;

    return <Box data-module-slot={slot.slot} sx={{ display: 'grid', gap: 0.25 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
            <ItemPickerField
                label={`Slot ${slot.slot + 1}`}
                input_aria_label={label}
                input_describedby={described_parts.length > 0 ? status_id : undefined}
                picker_title="Choose a module"
                clear_label="Clear module"
                hide_clear_when_empty
                options={allowed_modules}
                value={slot.item}
                read_only={disabled}
                placeholder={slot.raw !== null ? raw_text : slot.has_multiple ? 'More than one module' : 'Empty'}
                clearable={!disabled}
                onChange={onEdit}
                sx={{ flex: 1, minWidth: 0 }}
            />
            {can_clear && (
                <Button
                    size="small"
                    color="inherit"
                    variant="outlined"
                    disabled={disabled}
                    aria-label={`Clear ${label}`}
                    onClick={() => onEdit(null)}
                    sx={{ textTransform: 'none', flexShrink: 0, minWidth: 0, minHeight: touchHeight() }}
                >
                    Clear
                </Button>
            )}
        </Box>
        {described_parts.length > 0 && (
            <Box id={status_id} sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, pl: 0.5 }}>
                {slot.has_multiple && (
                    <Typography data-slot-multiple="" variant="caption" sx={{ color: 'warning.main' }}>
                        Holds more than one module: {multiple_names}. Clear or choose a module to replace them.
                    </Typography>
                )}
                {extra_slot_reasons.length > 0 && (
                    <Typography data-slot-unusual-reason="" variant="caption" sx={{ color: 'warning.main' }}>
                        {extra_slot_reasons.map(reason => REASON_TEXT[reason]).join(' ')}
                    </Typography>
                )}
                {slot.unknown_module && slot.raw !== null && (
                    <Typography data-unknown-module="" variant="caption" sx={{ color: 'warning.main' }}>
                        Unknown or disallowed module: {slot.raw.name}
                    </Typography>
                )}
                {slot.unknown_quality && slot.raw !== null && (
                    <Typography data-unknown-module-quality="" variant="caption" sx={{ color: 'warning.main' }}>
                        Unknown quality ({slot.raw.quality}); calculated as normal.
                    </Typography>
                )}
                {is_requested && (
                    <Typography data-module-requested="" variant="caption" color="textSecondary">
                        Requested
                    </Typography>
                )}
            </Box>
        )}
    </Box>;
}

/** Shared slot-by-slot module editor for machines, drills, rocket silos, and beacons. */
export function ModuleSlotsEditor({ entity, heading = 'Module slots' }: { entity: EditorEntity; heading?: string }) {
    const { build, edit, edit_data, facts, view } = useBuildEditor();
    const { itemLabel } = useGameNames();
    const [fill_anchor, setFillAnchor] = useState<HTMLElement | null>(null);
    const known_modules = useMemo(() => knownModulesOf(edit_data), [edit_data]);
    const info = useMemo(
        () => entityModulesOf(build, entity.entity_number, edit_data, known_modules),
        [build, entity.entity_number, edit_data, known_modules],
    );
    if (info === null) return null;
    const { slot_count, allowed_modules, has_raw_blueprint_items, has_unusual, slots, extra_slots, unusual_requests } = info;
    if (slot_count === 0 && extra_slots.length === 0 && unusual_requests.length === 0 && !has_raw_blueprint_items) return null;

    const disabled = view === 'diagram' || edit_data === null || has_raw_blueprint_items;
    const has_picker = slot_count > 1 && allowed_modules.length > 0;
    const speed_parts = has_unusual ? facts.speedPartsOf(entity) : null;
    const own_modules = speed_parts?.own_modules;
    const clock_counts_known = facts.read_state === 'current' && speed_parts !== null && own_modules !== undefined;

    return <Box component="section" aria-label={heading} data-module-slots="" sx={{ display: 'grid', gap: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>
                {heading}
            </Typography>
            {has_picker && (
                <Button
                    size="small"
                    color="inherit"
                    variant="outlined"
                    disabled={disabled}
                    aria-haspopup="dialog"
                    aria-expanded={fill_anchor !== null}
                    onClick={event => setFillAnchor(event.currentTarget)}
                    sx={{ textTransform: 'none', flexShrink: 0, minHeight: touchHeight() }}
                >
                    Fill all slots
                </Button>
            )}
        </Box>

        {has_raw_blueprint_items && (
            <Typography data-raw-blueprint-items="" variant="caption" sx={{ color: 'warning.main' }}>
                This entity has unread item requests in the blueprint. Edit its modules in Factorio so those requests are not lost.
            </Typography>
        )}

        {has_unusual && (
            <Box data-unusual-module-notice="" sx={{ ...CARD_SX, borderColor: 'warning.main', display: 'grid', gap: 0.5 }}>
                <Typography variant="caption" sx={{ color: 'warning.main', fontWeight: 600 }}>
                    This entity has unusual module requests.
                </Typography>
                <Typography data-clock-counts-modules="" variant="caption" color="textSecondary">
                    {entity.kind === 'beacon'
                        ? 'The modules that count show under Effects of the machines it reaches.'
                        : <>
                            The clock counts:{' '}
                            {!clock_counts_known
                                ? 'not known.'
                                : own_modules.length === 0
                                    ? 'none.'
                                    : own_modules.map((group, index) => (
                                        <Box component="span" key={`${group.item.name}:${group.item.quality}`}>
                                            {index > 0 ? ', ' : ''}
                                            {group.count} × <GameName id={group.item} with_quality_pip />
                                            {group.item.quality !== 'normal' ? ` (${qualityLabel(group.item.quality)})` : ''}
                                        </Box>
                                    ))}
                        </>}
                </Typography>
            </Box>
        )}

        {slots.length > 0 && (
            <Box sx={{ display: 'grid', gap: 0.75 }}>
                {slots.map(slot => (
                    <ModuleSlotRow
                        key={slot.slot}
                        entity_number={entity.entity_number}
                        slot={slot}
                        allowed_modules={allowed_modules}
                        show_requested={!has_unusual}
                        disabled={disabled}
                        onEdit={next => edit(editModuleSlot(entity.entity_number, slot.slot, next))}
                    />
                ))}
            </Box>
        )}

        {extra_slots.length > 0 && (
            <Box data-extra-module-slots="" sx={{ ...CARD_SX, borderColor: 'warning.main', display: 'grid', gap: 0.75 }}>
                <Typography variant="caption" sx={{ color: 'warning.main', fontWeight: 600 }}>
                    Modules beyond this entity&apos;s {slot_count} {slot_count === 1 ? 'slot' : 'slots'}:
                </Typography>
                {extra_slots.map(slot => (
                    <Box key={slot.slot} data-extra-module-slot={slot.slot} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                        <Typography variant="body2" sx={{ minWidth: 0 }}>
                            Slot {slot.slot + 1}: {slot.raw !== null ? unknownLabel(slot.raw, itemLabel) : 'Empty'}
                        </Typography>
                        <Button
                            size="small"
                            color="inherit"
                            variant="outlined"
                            disabled={disabled}
                            aria-label={`Remove module slot ${slot.slot + 1}`}
                            onClick={() => edit(editModuleSlot(entity.entity_number, slot.slot, null))}
                            sx={{ textTransform: 'none', flexShrink: 0, minHeight: touchHeight() }}
                        >
                            Remove
                            <Box component="span" sx={VISUALLY_HIDDEN}> module slot {slot.slot + 1}</Box>
                        </Button>
                    </Box>
                ))}
            </Box>
        )}

        {unusual_requests.length > 0 && (
            <Box data-unusual-module-requests="" sx={{ ...CARD_SX, borderColor: 'warning.main', display: 'grid', gap: 0.75 }}>
                <Typography variant="caption" sx={{ color: 'warning.main', fontWeight: 600 }}>
                    Unusual module requests
                </Typography>
                {unusual_requests.map(req => {
                    const req_label = req.item !== null ? itemLabel(req.item.name) : req.name;
                    const summary = describeRequest(req);
                    return (
                        <Box key={req.index} data-unusual-request={req.index} sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1 }}>
                            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, minWidth: 0 }}>
                                {req.item !== null && <ItemIcon item={req.item} size={18} alt="" />}
                                <Box sx={{ minWidth: 0 }}>
                                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                        {req.item !== null ? <GameName id={req.item} with_quality_pip /> : `${req.name} (${req.quality})`}
                                        {' '}({summary})
                                    </Typography>
                                    <Typography variant="caption" color="textSecondary" component="div">
                                        {req.reasons.map(reason => REASON_TEXT[reason]).join(' ')}
                                    </Typography>
                                </Box>
                            </Box>
                            <Button
                                size="small"
                                color="inherit"
                                variant="outlined"
                                disabled={disabled}
                                aria-label={`Remove request ${req_label} (${summary})`}
                                onClick={() => edit(removeEntityItemRequest(entity.entity_number, req.index))}
                                sx={{ textTransform: 'none', flexShrink: 0 }}
                            >
                                Remove
                                <Box component="span" sx={VISUALLY_HIDDEN}> {req_label} ({summary})</Box>
                            </Button>
                        </Box>
                    );
                })}
            </Box>
        )}

        {fill_anchor !== null && (
            <FilterItemPicker
                anchor={fill_anchor}
                label={`Fill all ${slot_count} module slots`}
                title={`Fill all ${slot_count} module slots`}
                hide_clear
                item_names={allowed_modules}
                onClose={() => setFillAnchor(null)}
                onApply={item => {
                    edit(fillModuleSlots(entity.entity_number, slot_count, item));
                    setFillAnchor(null);
                }}
            />
        )}
    </Box>;
}
