import { OVERLAY } from '@/theme/tokens';
import { Box, type SxProps, type Theme } from '@mui/material';
import { MACHINE_QUALITIES, qualityLabel } from '@/utils/machinePrototype';
import { SelectField } from './SelectField';

type Quality = typeof MACHINE_QUALITIES[number];
const QUALITIES = new Set<string>(MACHINE_QUALITIES);
const AUTOMATIC = 'automatic';
const AUTOMATIC_QUALITIES = [AUTOMATIC, ...MACHINE_QUALITIES] as const;

const pipSrc = (quality: string) => `/images/inserter-preview/badge-${quality}.png`;

/** The game's quality icon alone, `size` wide, for a quality's name beside it; nothing for an unknown quality */
export function QualityPip({ quality, size }: { quality: string; size: number }) {
    if (!QUALITIES.has(quality)) return null;
    return <Box component="img" src={pipSrc(quality)} alt="" sx={{ width: size, height: size, imageRendering: 'pixelated', flexShrink: 0 }} />;
}

/**
 * The game's quality pip at the bottom-left of an icon of `size`, as the game draws an entity's quality; nothing for an
 * unknown quality. Its parent must be positioned (relative).
 */
function QualityBadge({ quality, size, svg }: { quality: string | undefined; size: number; svg?: boolean }) {
    if (quality === undefined || !QUALITIES.has(quality)) return null;
    const pip_size = Math.round(size * 0.42);
    if (svg) return <image href={pipSrc(quality)} x={-1} y={size - pip_size + 1} width={pip_size} height={pip_size}
        style={{ imageRendering: 'pixelated', filter: OVERLAY.iconShadow }} />;
    return <Box component="img" src={pipSrc(quality)} alt=""
        sx={{ position: 'absolute', bottom: -1, left: -1, width: pip_size, height: pip_size, imageRendering: 'pixelated', filter: OVERLAY.iconShadow }} />;
}

/** A quality dropdown, each quality with the game's pip before its name */
export function QualityField(props: {
    label?: string; value: Quality | undefined; input_aria_label: string; placeholder?: string; sx?: SxProps<Theme>;
} & ({ automatic: true; onChange: (quality: Quality | undefined) => void } | { automatic?: false; onChange: (quality: Quality) => void })) {
    const { label = 'Quality', value, input_aria_label, placeholder, sx } = props;
    const shown = value ?? (props.automatic ? AUTOMATIC : placeholder !== undefined ? undefined : 'normal');
    return <SelectField label={label} shrink value={shown} placeholder={placeholder}
        options={props.automatic ? AUTOMATIC_QUALITIES : MACHINE_QUALITIES} input_aria_label={input_aria_label} sx={sx}
        onChange={quality => {
            if (props.automatic) props.onChange(quality === AUTOMATIC ? undefined : quality);
            else if (quality !== AUTOMATIC) props.onChange(quality);
        }}
        render={quality => quality === AUTOMATIC ? 'Automatic' : <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <QualityPip quality={quality} size={16} />{qualityLabel(quality)}
        </Box>} />;
}

/** An icon with its quality pip, the size of the icon */
export function WithQuality({ quality, size, children, svg_position, width = size }: {
    quality: string | undefined; size: number; children: React.ReactNode; svg_position?: { x: number; y: number }; width?: number;
}) {
    if (svg_position) return <g transform={`translate(${svg_position.x}, ${svg_position.y})`}>
        {children}
        <QualityBadge quality={quality} size={size} svg />
    </g>;
    return <Box component="span" sx={{ position: 'relative', display: 'inline-flex', width, height: size, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}>
        {children}
        <QualityBadge quality={quality} size={size} />
    </Box>;
}
