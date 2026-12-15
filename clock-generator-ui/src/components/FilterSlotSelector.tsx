import { Box, Typography } from '@mui/material';
import type { ItemRef } from 'clock-generator/light';
import { useGameNames } from '../hooks/useGameNames';
import { usesAutomaticFilters } from '../utils/inserterFilters';
import { FilterItemPicker } from './FilterItemPicker';
import { FilterSlotTrigger } from './FilterSlotTrigger';
import { useFilterSlotPicker } from '../hooks/useFilterSlotPicker';
import { ItemIcon } from './ItemIcon';
import { AUTO_BADGE_SX } from './insetSlot';

interface FilterSlotSelectorProps {
    label?: string;
    /** Use smaller slots in compact rows. */
    compact?: boolean;
    priority?: { label: string; ids: ItemRef[] };
    /** Explicit filters set by the user */
    filters?: ItemRef[];
    /** Inferred/auto-populated filters from source/sink analysis */
    inferredFilters?: ItemRef[];
    /** Available item names for selection */
    itemNames: string[];
    /** Callback when a filter is updated */
    onFilterChange: (slotIndex: number, item: ItemRef) => void;
    /** Callback when a filter is removed */
    onRemoveFilter: (slotIndex: number) => void;
    /** The most filters an inserter takes */
    maxSlots?: number;
}


export function FilterSlotSelector({ priority, filters, compact,
    inferredFilters = [], itemNames, onFilterChange, onRemoveFilter, maxSlots = 5,
}: FilterSlotSelectorProps) {
    const { itemLabel, plainItemLabel } = useGameNames();
    const automatic = usesAutomaticFilters(filters);
    const displayed = automatic ? inferredFilters.slice(0, maxSlots) : filters!;
    // Older imported configurations remain editable, without offering additional slots beyond the new limit.
    const slotCount = Math.max(maxSlots, displayed.length);
    const { picker, buttons, open, close, clear } = useFilterSlotPicker();
    const remove = (index: number) => clear(() => onRemoveFilter(index), Math.min(index, Math.max(0, displayed.length - 1)));
    return <Box>
        <Box role="group" aria-label="Inserter filter slots" sx={{ display: 'flex', flexWrap: 'wrap', maxWidth: '100%', gap: 0.5, p: 0.5, pb: automatic && displayed.length ? 1.5 : 0.5, width: 'fit-content', bgcolor: 'action.hover', border: 1, borderColor: 'divider', borderRadius: 0.5, boxShadow: 'inset 0 1px 4px rgba(0,0,0,0.25)' }}>
            {Array.from({ length: slotCount }, (_, index) => {
                const item = displayed[index];
                const auto = automatic && Boolean(item);
                return <FilterSlotTrigger key={index} ref={element => { buttons.current[index] = element; }} auto={auto} open={picker?.slot === index}
                    tooltip={item ? `${itemLabel(item)}${auto ? ' (automatic)' : ''}. Right-click to clear.${displayed.length === 1 ? ' Clearing the last filter returns to Automatic.' : ''}` : 'Choose an item'}
                    aria-label={item ? `Filter ${index + 1}: ${itemLabel(item)}${auto ? ' (auto)' : ''}` : `Add filter ${index + 1}`}
                    onOpen={anchor => open(index, anchor)} onClear={item ? () => remove(index) : undefined}
                    sx={{ width: compact ? 32 : 36, height: compact ? 32 : 36 }}>
                    {item && <ItemIcon item={item} size={26} alt="" fallback={<Typography variant="caption">{plainItemLabel(item).slice(0, 2)}</Typography>} />}
                    {auto && <Box aria-hidden sx={AUTO_BADGE_SX}>AUTO</Box>}
                </FilterSlotTrigger>;
            })}
        </Box>
        {automatic && inferredFilters.length === 0 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            No items inferred. Choose an item to set an explicit filter.
        </Typography>}
        {automatic && inferredFilters.length > maxSlots && <Typography variant="caption" color="text.secondary">+{inferredFilters.length - maxSlots} inferred items</Typography>}
        {picker && <FilterItemPicker anchor={picker.anchor} label="Choose an inserter filter" initialItem={displayed[picker.slot] ?? null}
            itemNames={itemNames} priority={priority && { label: priority.label, items: priority.ids.filter(item => item !== null) }} onClose={close}
            onClear={displayed[picker.slot] ? () => remove(picker.slot) : undefined}
            onApply={item => { onFilterChange(picker.slot, item); close(); }} />}
    </Box>;
}
