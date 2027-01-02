import { Typography } from '@mui/material';
import { ChestType } from 'clock-generator/light';
import { formatNumberText } from '@/utils/numberText';
import { isRocketSilo, type ContainerChestFormData } from '@/utils/configForm/formData';
import { containerSlotCount, slotCounts, slotCountsText } from '@/utils/containerSlotFilters';
import { qualityLabel } from '@/utils/machinePrototype';

/** The settings worth keeping visible while the editor is closed. */
export function ContainerChestSummary({ chest }: { chest: ContainerChestFormData }) {
    const contents = (chest.contents ?? []).filter(row => row.item !== null);
    const items = contents.reduce((total, row) => total + row.count, 0);
    const stock = items === 0 ? 'Starts empty' : `Starts with ${items} ${items === 1 ? 'item' : 'items'}`;
    const details = isRocketSilo(chest)
        ? [`Speed ${formatNumberText(chest.crafting_speed ?? 1, { max_decimals: 3 })}×`, `Productivity ${formatNumberText(chest.productivity ?? 0)}%`, `Recipe quality: ${qualityLabel(chest.recipe_quality ?? 'normal')}`, chest.remove_cargo ? 'Cargo is taken out continuously' : stock]
        : [
            ...(chest.type === ChestType.CARGO_WAGON ? [`${qualityLabel(chest.quality ?? 'normal')} quality`] : []),
            // the same count as the grid's
            slotCountsText(slotCounts(chest.slot_filters ?? [], containerSlotCount(chest))),
            stock,
        ];
    return <Typography variant="caption">{details.join(' · ')}</Typography>;
}
