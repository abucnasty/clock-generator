import { Box, Typography } from '@mui/material';
import { useGameNames } from '../hooks/useGameNames';
import { keyOfRef, refOfKey } from '../utils/itemBridge';
import { FilterItemPicker } from './FilterItemPicker';
import { FilterSlotTrigger } from './FilterSlotTrigger';
import { useFilterSlotPicker } from '../hooks/useFilterSlotPicker';
import { ItemIcon } from './ItemIcon';

interface ChestFilterSlot {
    item_name: string;
    quantity: number;
}

interface ChestFilterSlotSelectorProps {
    filters: ChestFilterSlot[];
    itemNames: string[];
    /** Replaces a slot, or appends when slotIndex is filters.length. */
    onFilterChange: (slotIndex: number, filter: ChestFilterSlot) => void;
    onRemoveFilter: (slotIndex: number) => void;
    maxSlots?: number;
    quantityLabel?: string;
    canAddMore?: boolean;
    showQuantity?: boolean;
}

export function ChestFilterSlotSelector({ filters, itemNames, onFilterChange, onRemoveFilter,
    maxSlots = 10, quantityLabel = 'Count', canAddMore = true, showQuantity = true,
}: ChestFilterSlotSelectorProps) {
    const { itemLabel } = useGameNames();
    const { picker, buttons, open, close, clear } = useFilterSlotPicker();
    // An existing empty filter already offers the next choice; otherwise reveal one new slot.
    const hasEmptySlot = filters.some(filter => !filter.item_name);
    const slots = Math.min(maxSlots, filters.length + (canAddMore && !hasEmptySlot ? 1 : 0));
    const remove = (index: number) => clear(() => onRemoveFilter(index), Math.min(index, Math.max(0, filters.length - 2)));
    return <>
        <Box role="group" aria-label="Chest filters" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, minWidth: 0 }}>
            {Array.from({ length: slots }, (_, index) => {
                const filter = filters[index];
                const label = filter?.item_name ? `Filter ${index + 1}: ${itemLabel(filter.item_name)}${showQuantity ? ` (${filter.quantity})` : ''}` : `Configure filter ${index + 1}`;
                return <FilterSlotTrigger key={index} ref={element => { buttons.current[index] = element; }} aria-label={label} open={picker?.slot === index}
                    tooltip={filter?.item_name ? `${itemLabel(filter.item_name)}${showQuantity ? ` × ${filter.quantity}` : ''}. Right-click to clear.` : 'Choose an item'}
                    onOpen={anchor => open(index, anchor)} onClear={filter?.item_name ? () => remove(index) : undefined}
                    sx={{ width: 36, height: 36 }}>
                    {filter?.item_name && <>
                        <ItemIcon item={refOfKey(filter.item_name)!} size={26} alt="" />
                        {showQuantity && <Box component="span" aria-hidden sx={{ position: 'absolute', bottom: 0, right: 2, fontSize: 11, fontWeight: 700, lineHeight: 1.1, color: '#fff', bgcolor: '#1a1a1a', px: '2px', borderRadius: '3px' }}>{filter.quantity}</Box>}
                    </>}
                </FilterSlotTrigger>;
            })}
        </Box>
        {filters.length > maxSlots && <Typography variant="caption" color="text.secondary">+{filters.length - maxSlots} more</Typography>}
        {picker && <FilterItemPicker anchor={picker.anchor} label="Choose a chest filter"
            initialItem={refOfKey(filters[picker.slot]?.item_name ?? '')} initialQuantity={filters[picker.slot]?.quantity ?? 1}
            quantityLabel={showQuantity ? quantityLabel : undefined} minQuantity={0} itemNames={itemNames} onClose={close}
            onClear={filters[picker.slot]?.item_name ? () => remove(picker.slot) : undefined}
            onApply={(item, quantity) => { onFilterChange(picker.slot, { item_name: keyOfRef(item), quantity }); close(); }} />}

    </>;
}
