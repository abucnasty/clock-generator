import { isItemRef } from 'clock-generator/light';
import { ItemIcon } from './ItemIcon';
import { Box, Typography } from '@mui/material';
import type { EntitySelectorOption } from '../utils/entitySelector';
import { EntityBadge } from './EntityBadge';
import { FactorioIcon } from './FactorioIcon';
import { WithQuality } from './QualityBadge';
import { BeltLanePreview } from './BeltLanePreview';

/** Shared visual identity for route fields and suggested connections. */
export function RouteBadge({ option }: { option: EntitySelectorOption }) {
    return <Box component="span" aria-hidden sx={{ display: 'inline-flex', flexShrink: 0 }}>
        <EntityBadge id={option.id} size="small">
            {option.belt
                ? <Box component="span" sx={{ width: 31, height: 28, position: 'relative', '& > span': { position: 'absolute', left: 0, top: 0, transform: 'scale(0.7)', transformOrigin: 'top left' } }}><BeltLanePreview belt={option.belt} /></Box>
                : <WithQuality quality={option.quality} size={22}><FactorioIcon name={option.icon} size={22} alt="" /></WithQuality>}
        </EntityBadge>
    </Box>;
}

export function ContentIcons({ option, size = 18, max_icons = 2 }: { option: EntitySelectorOption; size?: number; max_icons?: number }) {
    // a machine's is its recipe, any other entity's are items
    const icons = option.ingredient_icons ?? [];
    if (!icons.length) return null;
    return <Box component="span" aria-hidden sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25, flexShrink: 0 }}>
        {icons.slice(0, max_icons).map((item, i) => isItemRef(item) && option.type !== 'machine'
            ? <ItemIcon key={i} item={item} size={size} alt="" />
            : <FactorioIcon key={i} name={item} recipe={option.type === 'machine'} size={size} alt="" />)}
        {icons.length > max_icons && <Typography component="span" variant="caption">+{icons.length - max_icons}</Typography>}
    </Box>;
}

