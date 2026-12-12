import { Box, type SxProps, type Theme } from '@mui/material';
import { patternBackground, type ChartPattern } from '../theme/beltCharts';
export function ChartSwatch({ color, pattern = 'solid', sx }: { color: string; pattern?: ChartPattern; sx?: SxProps<Theme> }) {
    return <Box component="span" aria-hidden sx={[{ display: 'inline-block', width: 22, height: 12, flexShrink: 0, background: patternBackground({ color, pattern }), border: '1px solid', borderColor: 'text.secondary', borderRadius: 0 }, ...(Array.isArray(sx) ? sx : [sx])]} />;
}
