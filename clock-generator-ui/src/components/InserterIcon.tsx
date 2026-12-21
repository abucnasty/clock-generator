import { Box, Tooltip } from '@mui/material';
import { useGameNames } from '../hooks/useGameNames';
import { factorioIconPath } from '../utils/factorioIcon';
import { inserterTimingLabels } from '../utils/inserterMetadata';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { WithQuality } from '@/controls/QualityBadge';

export function InserterIcon({ value = {}, size = 24, chip = false, named = false, svg_position }: {
    value?: { prototype?: string; quality?: string }; size?: number; chip?: boolean; named?: boolean; svg_position?: { x: number; y: number };
}) {
    const { prototype = 'stack-inserter', quality = 'legendary' } = value;
    const { itemLabel } = useGameNames();
    if (svg_position) {
        const href = factorioIconPath(prototype);
        return <WithQuality quality={quality} size={size} svg_position={svg_position}>
            {href && <image href={href} width={size} height={size} />}
        </WithQuality>;
    }
    const icon = <WithQuality quality={quality} size={size} width={chip ? size : size + 2}>
        <FactorioIcon name={prototype} size={size} alt={chip && named ? undefined : ''} />
    </WithQuality>;
    if (chip) return icon;
    const labels = inserterTimingLabels(value, itemLabel);
    return <Tooltip title={`${labels.type} · ${labels.quality}`}>
        <Box component="span" role="img" aria-label={`${labels.type}, ${labels.quality}`}
            sx={{ display: 'inline-flex' }}>
            {icon}
        </Box>
    </Tooltip>;
}
