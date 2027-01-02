import { OVERLAY } from '@/theme/tokens';
import type { RefObject } from 'react';
import { Box, Typography } from '@mui/material';
import type { ItemRef } from 'clock-generator/light';
import { useGameNames } from '../hooks/useGameNames';
import { usesAutomaticFilters } from '../utils/inserterFilters';
import { FilterItemPicker } from '@/controls/FilterItemPicker';
import { FilterSlotTrigger } from '@/controls/FilterSlotTrigger';
import { useFilterSlotPicker } from '../hooks/useFilterSlotPicker';
import { ItemIcon } from '@/controls/FactorioIcon';
import { AUTO_BADGE_SX } from '@/controls/insetSlot';

interface FilterSlotSelectorProps {
    first_ref?: RefObject<HTMLButtonElement | null>;
    label?: string;
    /** Use smaller slots in compact rows. */
    compact?: boolean;
    priority?: { label: string; ids: ItemRef[] };
    /** Explicit filters set by the user */
    filters?: ItemRef[];
    /** Inferred/auto-populated filters from source/sink analysis */
    inferred_filters?: ItemRef[];
    /** Available item names for selection */
    item_names: string[];
    /** Callback when a filter is updated */
    onFilterChange: (slotIndex: number, item: ItemRef) => void;
    /** Callback when a filter is removed */
    onRemoveFilter: (slotIndex: number) => void;
    /** The most filters an inserter takes */
    max_slots?: number;
    /** Accessible name for the filter slot group */
    group_aria_label?: string;
    /** Hide the built-in empty automatic hint when the caller renders its own caption */
    hide_empty_hint?: boolean;
}


export function FilterSlotSelector({ first_ref, priority, filters, compact,
    inferred_filters = [], item_names, onFilterChange, onRemoveFilter, max_slots = 5, group_aria_label = 'Inserter filter slots', hide_empty_hint = false,
}: FilterSlotSelectorProps) {
    const { itemLabel, plainItemLabel } = useGameNames();
    const automatic = usesAutomaticFilters(filters);
    const displayed = automatic ? inferred_filters.slice(0, max_slots) : filters!;
    // Older imported configurations remain editable, without offering additional slots beyond the new limit.
    const slot_count = Math.max(max_slots, displayed.length);
    const { picker, buttons, open, close, clear } = useFilterSlotPicker();
    const remove = (index: number) => clear(() => onRemoveFilter(index), Math.min(index, Math.max(0, displayed.length - 1)));
    return <Box>
        <Box role="group" aria-label={group_aria_label} sx={{ display: 'flex', flexWrap: 'wrap', maxWidth: '100%', gap: 0.5, p: 0.5, pb: automatic && displayed.length ? 1.5 : 0.5, width: 'fit-content', bgcolor: 'action.hover', border: 1, borderColor: 'divider', borderRadius: 0.5, boxShadow: OVERLAY.slotShadow }}>
            {Array.from({ length: slot_count }, (_, index) => {
                const item = displayed[index];
                const auto = automatic && Boolean(item);
                return <FilterSlotTrigger key={index} ref={element => {
                    buttons.current[index] = element;
                    if (index === 0 && first_ref) first_ref.current = element;
                }} auto={auto} open={picker?.slot === index}
                    tooltip={item ? `${itemLabel(item)}${auto ? ' (automatic)' : ''}. Right-click to clear.${displayed.length === 1 ? ' Clearing the last filter returns to Automatic.' : ''}` : 'Choose an item'}
                    aria-label={item ? `Filter ${index + 1}: ${itemLabel(item)}${auto ? ' (auto)' : ''}` : `Add filter ${index + 1}`}
                    onOpen={anchor => open(index, anchor)} onClear={item ? () => remove(index) : undefined}
                    sx={{ width: compact ? 32 : 36, height: compact ? 32 : 36 }}>
                    {item && <ItemIcon item={item} size={26} alt="" fallback={<Typography variant="caption">{plainItemLabel(item).slice(0, 2)}</Typography>} />}
                    {auto && <Box aria-hidden sx={AUTO_BADGE_SX}>AUTO</Box>}
                </FilterSlotTrigger>;
            })}
        </Box>
        {!hide_empty_hint && automatic && inferred_filters.length === 0 && <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.5 }}>
            No items inferred. Choose an item to set a filter.
        </Typography>}
        {automatic && inferred_filters.length > max_slots && <Typography variant="caption" color="textSecondary">+{inferred_filters.length - max_slots} inferred items</Typography>}
        {picker && <FilterItemPicker anchor={picker.anchor} label="Choose an inserter filter" initial_item={displayed[picker.slot] ?? null}
            item_names={item_names} priority={priority && { label: priority.label, items: priority.ids.filter(item => item !== null) }} onClose={close}
            onClear={displayed[picker.slot] ? () => remove(picker.slot) : undefined}
            onApply={item => { onFilterChange(picker.slot, item); close(); }} />}
    </Box>;
}
