import { Box, Typography } from '@mui/material';
import { isPositiveRate } from 'clock-generator/light';
import { useConfigurationState } from '@/features/configuration';
import { useEditor } from '../editorPart';

/**
 * Quiet badge over the picture while "Lane rates at target" is on: names units, copy scope, and the meaning of "—"
 * when rates are settled, or says briefly why no numbers are shown (reading, open question, missing target, or error).
 */
export function BeltRatesScopeNotice() {
    const { look, scene, narrow, facts, open_questions, belt_rates_settled, belt_rates_error } = useEditor();
    const { setpoint } = useConfigurationState().config;
    if (!look.belts.rates) return null;

    const copies = setpoint.copies ?? 1;
    let text: string;
    let settled = false;
    let unavailable = false;

    if (facts.read_state === 'reading') {
        text = 'Lane rates at target · reading build…';
    } else if (facts.read_error !== null) {
        text = `Lane rates at target unavailable · ${facts.read_error}`;
        unavailable = true;
    } else if (open_questions.length > 0) {
        text = 'Lane rates at target unavailable · answer open questions first';
        unavailable = true;
    } else if (setpoint.item === null || !isPositiveRate(setpoint.items_per_second)) {
        text = 'Lane rates at target unavailable · set a target item and rate';
        unavailable = true;
    } else if (belt_rates_error !== null) {
        text = `Lane rates at target unavailable · ${belt_rates_error}`;
        unavailable = true;
    } else if (!belt_rates_settled) {
        text = 'Lane rates at target · calculating…';
    } else {
        settled = true;
        text = scene.lines.size === 0
            ? 'Lane rates at target · no belts in build'
            : copies > 1
                ? `Lane rates at target, items/s · whole belt (${copies} copies; per-copy lanes show 1 copy) · — not known`
                : 'Lane rates at target, items/s · whole belt · — not known';
    }

    return (
        <Box
            data-belt-rates-notice=""
            {...(settled ? { 'data-belt-rates-scope': '' } : {})}
            {...(unavailable ? { 'data-belt-rates-error': '' } : {})}
            sx={{
                position: 'absolute',
                top: 8,
                left: 8,
                maxWidth: 'calc(100% - 16px)',
                pointerEvents: 'none',
                px: narrow ? 0.75 : 1,
                py: 0.25,
                borderRadius: 1,
                bgcolor: 'rgba(17, 24, 32, 0.86)',
                border: `1px solid ${unavailable ? 'rgba(245, 158, 11, 0.55)' : 'rgba(147, 162, 181, 0.4)'}`,
            }}
        >
            <Typography variant="caption" sx={{ color: unavailable ? '#fde68a' : '#e2e8f0', fontSize: narrow ? 11 : 12, lineHeight: 1.3, display: 'block' }}>
                {text}
            </Typography>
        </Box>
    );
}
