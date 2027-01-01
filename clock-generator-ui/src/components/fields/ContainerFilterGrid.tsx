import { itemRef, type ItemRef, BLOCKED_SLOT_MARKERS } from "clock-generator/light";
import Block from '@mui/icons-material/Block';
import ContentCopy from '@mui/icons-material/ContentCopy';
import DeleteOutline from '@mui/icons-material/DeleteOutlineOutlined';
import { Box, Button, Typography, alpha } from '@mui/material';
import { useEffect, useId, useRef, useState } from 'react';
import { useGameNames } from '@/hooks/useGameNames';
import { useAnnounce } from '@/hooks/useMessages';
import { containerSlotCount, isBlockMarker, paintSlotFilters, shownSlotFilter, slotCounts, slotCountsText, slotRange } from '@/utils/containerSlotFilters';
import type { SlotContainerFormData, SlotFilterFormData } from '@/utils/configForm/formData';
import { chestLabel, nameInSentence } from '@/utils/entityLabel';
import { FilterItemPicker } from '@/controls/FilterItemPicker';
import { FilterSlotTrigger } from '@/controls/FilterSlotTrigger';
import { useFilterSlotPicker } from '@/hooks/useFilterSlotPicker';
import { GameName } from '@/controls/GameName';
import { ItemIcon } from '@/controls/FactorioIcon';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { themeTokens } from '@/theme/runtimeTokens';

interface Props {
    chest: SlotContainerFormData;
    item_names: string[];
    onChange: (filters: SlotFilterFormData[]) => void;
    /** Exact slot count from game data; falls back to `containerSlotCount(chest)` when omitted. */
    slot_count?: number;
    /** Red-bar open slot count on a cargo wagon: slots past this limit are visually tinted as blocked by the limit. */
    slot_limit?: number;
}

interface Stroke { from: number; to: number; item: ItemRef }
const NO_FILTERS: SlotFilterFormData[] = [];

/** Inventory-shaped filters, with Factorio copy/paste gestures and a reusable item brush. */
export function ContainerFilterGrid({ chest, item_names, onChange, slot_count, slot_limit }: Props) {
    const filters = chest.slot_filters ?? NO_FILTERS;
    const count = slot_count ?? containerSlotCount(chest);
    const filter_options = [...new Set([...BLOCKED_SLOT_MARKERS, ...item_names])];
    const block_priority = { label: 'Block slots', items: BLOCKED_SLOT_MARKERS.map(marker => ({ name: marker, quality: 'normal' as const })) };
    const name = chestLabel(chest);
    const { itemLabel } = useGameNames();
    const announce = useAnnounce();
    const help_id = useId();
    const [brush, setBrush] = useState<ItemRef | null>(null);
    const [focus_slot, setFocusSlot] = useState(1);
    const [columns, setColumns] = useState(10);
    const { picker, buttons, open, close, clear } = useFilterSlotPicker();
    const [stroke, setStroke] = useState<Stroke | null>(null);
    const grid = useRef<HTMLDivElement>(null);
    const pointer_type = useRef('');
    const visible_filters = stroke ? paintSlotFilters(filters, slotRange(stroke.from, stroke.to), stroke.item) : filters;
    const by_slot = new Map(visible_filters.map(filter => [filter.slot, shownSlotFilter(filter)]));
    // a slot is blocked where its filter says so, not where its item is a marker: as its counts and the generator read it
    const blocked_slots = new Set(visible_filters.filter(filter => filter.blocked).map(filter => filter.slot));
    const outside = filters.filter(filter => filter.slot < 1 || filter.slot > count || !Number.isInteger(filter.slot));
    const filled = Array.from({ length: count }, (_, i) => i + 1).filter(slot => by_slot.get(slot));
    const effective_count = slot_limit !== undefined ? Math.min(count, slot_limit) : count;
    const behind_limit_count = Math.max(0, count - effective_count);
    const counted_filters = slot_limit !== undefined
        ? visible_filters.filter(filter => filter.slot >= 1 && filter.slot <= effective_count)
        : visible_filters;
    const counts = slotCounts(counted_filters, effective_count);
    const current_slot = Math.min(focus_slot, count);
    const row_start = Math.floor((current_slot - 1) / columns) * columns + 1;

    useEffect(() => {
        const element = grid.current;
        if (!element) return;
        const observer = new ResizeObserver(() => setColumns(getComputedStyle(element).gridTemplateColumns.split(' ').length));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (!stroke) return;
        const finish = () => {
            onChange(paintSlotFilters(filters, slotRange(stroke.from, stroke.to), stroke.item));
            announce(`Filtered slots ${Math.min(stroke.from, stroke.to)} to ${Math.max(stroke.from, stroke.to)} to ${nameInSentence(itemLabel(stroke.item))}, ${name}.`);
            setStroke(null);
        };
        const cancel = () => setStroke(null);
        const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel(); };
        window.addEventListener('pointerup', finish);
        window.addEventListener('pointercancel', cancel);
        window.addEventListener('keydown', escape);
        window.addEventListener('blur', cancel);
        return () => {
            window.removeEventListener('pointerup', finish);
            window.removeEventListener('pointercancel', cancel);
            window.removeEventListener('keydown', escape);
            window.removeEventListener('blur', cancel);
        };
    }, [stroke, filters, onChange, announce, itemLabel, name]);

    const paint = (slots: number[], item: ItemRef | null = brush) => {
        onChange(paintSlotFilters(filters, slots, item));
        announce(`${item ? `Set ${nameInSentence(itemLabel(item))} on` : 'Cleared'} ${slots.length} ${slots.length === 1 ? 'slot' : 'slots'}, ${name}.`);
    };
    const copy = (slot: number) => {
        const item = by_slot.get(slot) || null;
        setBrush(item);
        announce(item ? `Copied ${nameInSentence(itemLabel(item))}. Click or drag to apply it to other slots.` : 'This slot has no filter. Choose an item first.');
    };
    const paste = (slot: number) => {
        if (brush) paint([slot]);
        else announce('Choose a filter item, or Shift + right-click a filtered slot to copy it first.');
    };

    return <Box role="group" aria-label={`Filtered slots, ${name}`} sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1,
        containerType: 'inline-size', containerName: 'inventory-filters' }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 1 }}>
            <Typography variant="subtitle2">Filtered slots</Typography>
            <Typography variant="caption" color="textSecondary">
                {slotCountsText(counts)}{behind_limit_count > 0 ? ` · ${behind_limit_count} behind limit` : ''}{counts.free > 0 ? ' · Unfiltered slots accept any item' : ''}
            </Typography>
        </Box>
        <Typography id={help_id} variant="caption" color="textSecondary">
            Choose an item, then click or drag across slots. Middle-click a slot to set its filter, as in the game. Shift + right-click copies;
            Shift + click pastes. Right-click or Delete clears.
        </Typography>
        <Typography variant="caption" color="textSecondary">
            No item and Deconstruction planner block a slot so inserters cannot fill it.
        </Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
            <ItemPickerField value={brush ?? null} options={filter_options} priority={block_priority} locked_names={BLOCKED_SLOT_MARKERS} label="Filter item"
                input_aria_label={`Filter item, ${name}`} onChange={value => setBrush(value === null ? null : value)}
                sx={{ flex: '1 1 180px', maxWidth: 300, minWidth: 0 }} />
            <Button size="small" color="inherit" disabled={!brush} onClick={() => paint(slotRange(row_start, Math.min(row_start + columns - 1, count)))}>
                Fill row {Math.floor((current_slot - 1) / columns) + 1}
            </Button>
            <Button size="small" color="inherit" disabled={!brush || filled.length === count}
                onClick={() => paint(slotRange(1, count).filter(slot => !by_slot.get(slot)))}>Fill unfiltered slots</Button>
            <Button size="small" color="inherit" startIcon={<Block />} disabled={filled.length === count}
                onClick={() => paint(slotRange(1, count).filter(slot => !by_slot.get(slot)), isBlockMarker(brush?.name) ? brush : itemRef(BLOCKED_SLOT_MARKERS[0]))}>
                Block unfiltered slots
            </Button>
            <Button size="small" color="inherit" startIcon={<DeleteOutline />} disabled={filters.length === 0}
                onClick={() => { onChange([]); announce(`Cleared all slot filters, ${name}.`); }}>Clear filters</Button>
        </Box>
        <Box ref={grid} role="group" aria-label={`${name} inventory filters`} aria-describedby={help_id}
            sx={{ display: 'grid', gridTemplateColumns: 'repeat(10, minmax(0, 1fr))', gap: 0.5,
                '@container inventory-filters (max-width: 360px)': { gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', maxWidth: 200 },
                width: '100%', maxWidth: 396, p: 0.5, boxSizing: 'border-box', bgcolor: 'action.hover',
                border: 1, borderColor: 'divider', borderRadius: 0.5 }}>
            {Array.from({ length: count }, (_, index) => {
                const slot = index + 1;
                const item = by_slot.get(slot);
                const is_blocked = blocked_slots.has(slot);
                const behind_limit = slot_limit !== undefined && slot > slot_limit;
                const description = behind_limit
                    ? (is_blocked ? 'Behind slot limit (blocked)' : item ? `Behind slot limit (${itemLabel(item)} filter not counted)` : 'Behind slot limit')
                    : is_blocked ? 'Blocked' : item ? `${itemLabel(item)} filter` : 'Unfiltered';
                const painted = Boolean(stroke && slot >= Math.min(stroke.from, stroke.to) && slot <= Math.max(stroke.from, stroke.to));
                return <FilterSlotTrigger key={slot} ref={element => { buttons.current[index] = element; }} open={picker?.slot === slot || painted}
                    tooltip_options={{ disableInteractive: true, enterDelay: 600, disableHoverListener: Boolean(stroke) }}
                    tooltip={`Slot ${slot}: ${behind_limit ? 'Behind slot limit; inserters cannot fill it' : is_blocked ? 'Blocked; inserters cannot fill it' : item ? `${itemLabel(item)} only` : 'Any item'}. Shift + right-click to copy; right-click to clear.`}
                    aria-label={`Slot ${slot}: ${description}`}
                    aria-keyshortcuts="Control+c Meta+c Control+v Meta+v Delete"
                    tabIndex={slot === current_slot ? 0 : -1} onFocus={() => setFocusSlot(slot)}
                    onPointerDown={event => {
                        pointer_type.current = event.pointerType;
                        if (event.button === 1) event.preventDefault();
                        if (event.button === 0 && brush && event.pointerType === 'mouse') {
                            event.preventDefault();
                            event.currentTarget.focus();
                            setStroke({ from: slot, to: slot, item: brush });
                        }
                    }}
                    onPointerEnter={event => { if (stroke && event.buttons === 1) setStroke({ ...stroke, to: slot }); }}
                    onOpen={anchor => open(slot, anchor)} open_on_middle_click
                    onActivate={brush ? event => { if (event.detail === 0 || pointer_type.current !== 'mouse') paste(slot); } : undefined}
                    onShiftActivate={() => paste(slot)} onCopy={() => copy(slot)} onClear={() => paint([slot], null)}
                    onKeyDown={event => {
                        if ((event.ctrlKey || event.metaKey) && ['c', 'v'].includes(event.key.toLowerCase())) {
                            event.preventDefault();
                            if (event.key.toLowerCase() === 'c') copy(slot); else paste(slot);
                        } else {
                            const next = { ArrowLeft: slot - 1, ArrowRight: slot + 1, ArrowUp: slot - columns, ArrowDown: slot + columns,
                                Home: Math.floor(index / columns) * columns + 1, End: Math.min(Math.floor(index / columns) * columns + columns, count) }[event.key];
                            if (next !== undefined) { event.preventDefault(); buttons.current[Math.max(1, Math.min(count, next)) - 1]?.focus(); }
                        }
                    }}
                    // drawn as the game draws an empty inventory: a filter as its item faded, a blocked slot tinted red as past the
                    // inventory limit, and no number in the corner, where the game shows a count
                    sx={{ width: '100%', height: 'auto', aspectRatio: '1', touchAction: 'pan-y',
                        userSelect: 'none', bgcolor: is_blocked || behind_limit ? (theme) => alpha(themeTokens(theme).role.red.main, behind_limit ? 0.25 : 0.35) : undefined,
                        '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: 1, zIndex: 1 } }}>
                    {item && !is_blocked && <Box component="span" aria-hidden sx={{ display: 'flex', opacity: 0.45, filter: 'grayscale(0.4)' }}>
                        <ItemIcon item={item} size={24} alt="" />
                    </Box>}
                </FilterSlotTrigger>;
            })}
        </Box>
        <Typography variant="caption" color="textSecondary" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <ContentCopy sx={{ fontSize: 14 }} /> Arrow keys move between slots. Ctrl/Cmd + C copies; Ctrl/Cmd + V pastes.
        </Typography>
        {outside.length > 0 && <Box>
            <Typography variant="body2">Some filters are outside this inventory. Change the quality or remove them.</Typography>
            {outside.map((filter, index) => <Box key={index} sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                <Typography variant="caption">Slot {filter.slot}: <GameName id={shownSlotFilter(filter)} icon_size={16} /></Typography>
                <Button size="small" color="inherit" onClick={() => onChange(filters.filter(row => row !== filter))}>Remove filter for slot {filter.slot}</Button>
            </Box>)}
        </Box>}
        {picker && <FilterItemPicker anchor={picker.anchor} label={`Choose a slot filter, ${name}`} initial_item={by_slot.get(picker.slot) ?? null}
            item_names={filter_options} priority={block_priority} locked_names={BLOCKED_SLOT_MARKERS} onClose={close}
            onClear={by_slot.get(picker.slot) ? () => clear(() => paint([picker.slot], null)) : undefined}
            onApply={item => { setBrush(item); paint([picker.slot], item); close(); }} />}
    </Box>;
}
