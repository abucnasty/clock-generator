import { OVERLAY } from '@/theme/tokens';
import { Box, Typography } from '@mui/material';
import type { ItemRef } from 'clock-generator/light';
import { useGameNames } from '@/hooks/useGameNames';
import { FilterItemPicker } from '@/controls/FilterItemPicker';
import { FilterSlotTrigger } from '@/controls/FilterSlotTrigger';
import { useFilterSlotPicker } from '@/hooks/useFilterSlotPicker';
import { ItemIcon } from '@/controls/FactorioIcon';

interface ChestFilterSlot {
    item_name: ItemRef | null;
    quantity: number;
}

interface ChestFilterSlotSelectorProps {
    filters: ChestFilterSlot[];
    item_names: string[];
    /** Replaces a slot, or appends when slotIndex is filters.length. */
    onFilterChange: (slotIndex: number, filter: ChestFilterSlot) => void;
    onRemoveFilter: (slotIndex: number) => void;
    max_slots?: number;
    quantity_label?: string;
    can_add_more?: boolean;
    show_quantity?: boolean;
    group_aria_label?: string;
    /** When set, restricts the item picker to normal quality and displays this explanation. */
    no_quality?: string;
}

export function ChestFilterSlotSelector({ filters, item_names, onFilterChange, onRemoveFilter,
    max_slots = 10, quantity_label = 'Count', can_add_more = true, show_quantity = true, group_aria_label = 'Chest filters', no_quality,
}: ChestFilterSlotSelectorProps) {
    const { itemLabel } = useGameNames();
    const { picker, buttons, open, close, clear } = useFilterSlotPicker();
    // An existing empty filter already offers the next choice; otherwise reveal one new slot.
    const has_empty_slot = filters.some(filter => !filter.item_name);
    const slots = Math.min(max_slots, filters.length + (can_add_more && !has_empty_slot ? 1 : 0));
    const remove = (index: number) => clear(() => onRemoveFilter(index), Math.min(index, Math.max(0, filters.length - 2)));
    return <>
        <Box role="group" aria-label={group_aria_label} sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, minWidth: 0 }}>
            {Array.from({ length: slots }, (_, index) => {
                const filter = filters[index];
                const label = filter?.item_name ? `Filter ${index + 1}: ${itemLabel(filter.item_name)}${show_quantity ? ` (${filter.quantity})` : ''}` : `Configure filter ${index + 1}`;
                return <FilterSlotTrigger key={index} ref={element => { buttons.current[index] = element; }} aria-label={label} open={picker?.slot === index}
                    tooltip={filter?.item_name ? `${itemLabel(filter.item_name)}${show_quantity ? ` × ${filter.quantity}` : ''}. Right-click to clear.` : 'Choose an item'}
                    onOpen={anchor => open(index, anchor)} onClear={filter?.item_name ? () => remove(index) : undefined}
                    sx={{ width: 36, height: 36 }}>
                    {filter?.item_name && <>
                        <ItemIcon item={filter.item_name} size={26} alt="" />
                        {show_quantity && <Box component="span" aria-hidden sx={{ position: 'absolute', bottom: 0, right: 2, fontSize: 11, fontWeight: 700, lineHeight: 1.1, color: OVERLAY.label, bgcolor: OVERLAY.backing, px: '2px', borderRadius: '3px' }}>{filter.quantity}</Box>}
                    </>}
                </FilterSlotTrigger>;
            })}
        </Box>
        {filters.length > max_slots && <Typography variant="caption" color="textSecondary">+{filters.length - max_slots} more</Typography>}
        {picker && <FilterItemPicker anchor={picker.anchor} label="Choose a chest filter"
            initial_item={filters[picker.slot]?.item_name ?? null} initial_quantity={filters[picker.slot]?.quantity ?? 1}
            quantity_label={show_quantity ? quantity_label : undefined} min_quantity={0} item_names={item_names} no_quality={no_quality} onClose={close}
            onClear={filters[picker.slot]?.item_name ? () => remove(picker.slot) : undefined}
            onApply={(item, quantity) => { onFilterChange(picker.slot, { item_name: item, quantity }); close(); }} />}

    </>;
}
