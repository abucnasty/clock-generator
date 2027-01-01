import { Box, Typography } from '@mui/material';
import { useConfigurationState } from '@/features/configuration';
import { useEditor } from '../editorPart';

/** Quiet scope note over the picture while "Lane rates at target" is on and settled, saying whether numbers are whole-belt or per-copy. */
export function BeltRatesScopeNotice() {
    const { look, scene, narrow } = useEditor();
    const copies = useConfigurationState().config.setpoint.copies ?? 1;
    if (!look.belts.rates) return null;
    const has_settled_rates = [...scene.lines.values()].some(line => line.rates !== undefined);
    if (!has_settled_rates) return null;

    const text = copies > 1
        ? `Lane rates: whole belt (${copies} copies; per-copy lanes show 1 copy)`
        : 'Lane rates: whole belt';
    return (
        <Box data-belt-rates-scope="" sx={{ position: 'absolute', top: 8, left: 8, pointerEvents: 'none', px: narrow ? 0.75 : 1, py: 0.25, borderRadius: 1, bgcolor: 'rgba(17, 24, 32, 0.86)', border: '1px solid rgba(147, 162, 181, 0.4)' }}>
            <Typography variant="caption" sx={{ color: '#e2e8f0', fontSize: narrow ? 11 : 12, lineHeight: 1.3, display: 'block' }}>
                {text}
            </Typography>
        </Box>
    );
}
