import { Box, ToggleButton, ToggleButtonGroup } from '@mui/material';
import { useBuildEditor, type RateView } from '../editorPart';
import { touchHeight } from '../narrow';

/** Whether the picture and the register print what the machines can make, or what they have to make at the setpoint */
export function RateSwitch() {
    const { rate_view, setRateView } = useBuildEditor();
    return <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 13.5, color: 'text.secondary' }}>
        <span>Rates</span>
        <ToggleButtonGroup exclusive size="small" value={rate_view} aria-label="Rates" onChange={(_, view: RateView | null) => { if (view !== null) setRateView(view); }}
            sx={{ '& button': { py: 0.5, px: 1.25, fontSize: 13.5, minHeight: touchHeight(32), whiteSpace: 'nowrap', textTransform: 'none' } }}>
            <ToggleButton value="max" title="The most each machine can make">Max</ToggleButton>
            <ToggleButton value="target" title="What each machine has to make at the setpoint, also above what it can">At target</ToggleButton>
        </ToggleButtonGroup>
    </Box>;
}
