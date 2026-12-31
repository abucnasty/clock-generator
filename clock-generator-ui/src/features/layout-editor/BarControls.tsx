import { useState } from 'react';
import { Box, Button, ButtonBase, Popover, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import type { BuildView } from '@/components/BuildPanel';
import { useConfigurationActions, useConfigurationState } from '@/features/configuration';
import { POPOVER_MS } from '@/theme/tokens';
import { ELEMENT_IDS, focusIdOf } from '@/utils/firstProblem';
import { buildStateOf, buildStateText } from './model/buildState';
import { touchHeight } from './narrow';

const VIEWS: readonly { value: BuildView; label: string }[] = [{ value: 'list', label: 'List' }, { value: 'diagram', label: 'Diagram' }, { value: 'layout', label: 'Layout' }];

/** In the app bar, for a build in the Layout view: how the build is shown */
export function LayoutViewSwitch() {
    const { config_view } = useConfigurationState();
    const { setConfigView } = useConfigurationActions();
    return <ToggleButtonGroup size="small" exclusive value={config_view} onChange={(_, value: BuildView | null) => { if (value) setConfigView(value); }} aria-label="How the build is shown"
        sx={{ '& .MuiToggleButton-root': { py: 0.35, px: { xs: 1, md: 1.25 }, fontSize: 12.5, minHeight: touchHeight() } }}>
        {VIEWS.map(({ value, label }) => <ToggleButton key={value} value={value}>{label}</ToggleButton>)}
    </ToggleButtonGroup>;
}

/** In the app bar: whether the build can be clocked, and else what it lacks, each with the way to where it is changed */
export function BuildStateButton() {
    const { layout, config, validation_issues } = useConfigurationState();
    const { goToTarget } = useConfigurationActions();
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const [to_target, setToTarget] = useState(false);
    if (layout === null) return null;
    const state = buildStateOf(layout, config.setpoint, validation_issues.filter(issue => issue.blocks_generation));
    const text = buildStateText(state);
    if (text === null) return null;
    const problems = state.kind === 'problems' ? state.problems : [];
    const notes = state.kind === 'ready' ? validation_issues.filter(issue => !issue.blocks_generation) : [];
    const colour = state.kind === 'ready' ? 'var(--studio-holds)' : 'var(--studio-warning)';
    return <>
        <Button id={focusIdOf({ kind: 'validation-panel' })} size="small" color="inherit" aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={event => { setToTarget(false); setAnchor(event.currentTarget); }}
            disabled={problems.length + notes.length === 0} sx={{ textTransform: 'none', fontWeight: 700, minWidth: 0, minHeight: touchHeight(), '&, &.Mui-disabled': { color: state.kind === 'ready' ? 'text.primary' : colour } }}>
            <Box component="span" aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: colour, mr: 0.75 }} />
            <span id={ELEMENT_IDS.blockReason}>{text}</span>
        </Button>
        <Popover open={anchor !== null} anchorEl={anchor} onClose={() => setAnchor(null)} disableRestoreFocus={to_target} transitionDuration={POPOVER_MS} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
            slotProps={{ paper: { role: 'dialog', 'aria-label': text, sx: { width: 380, maxWidth: '95vw', py: 0.5 } } }}>
            {[...problems, ...notes].map(({ text, target }, at) => target === null
                ? <Typography key={at} variant="body2" sx={{ px: 1.5, py: 1 }}>{text}</Typography>
                : <ButtonBase key={at} onClick={() => { setToTarget(true); setAnchor(null); goToTarget(target); }}
                    sx={{ display: 'block', width: '100%', textAlign: 'left', px: 1.5, py: 1, typography: 'body2', '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }}>{text}</ButtonBase>)}
        </Popover>
    </>;
}
