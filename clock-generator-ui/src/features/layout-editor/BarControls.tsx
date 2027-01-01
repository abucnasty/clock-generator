import { useState } from 'react';
import { Box, Button, ButtonBase, Popover, ToggleButton, ToggleButtonGroup, Typography, useMediaQuery, useTheme } from '@mui/material';
import type { BuildView } from '@/components/BuildPanel';
import { useConfigurationActions, useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import { POPOVER_MS } from '@/theme/tokens';
import { ELEMENT_IDS, focusIdOf } from '@/utils/firstProblem';
import { setpointRefusalWords } from '@/utils/setpointRefusalText';
import { buildStateOf, buildStateText, SETTLED_LAYOUT_WAIT } from './model/buildState';
import { usePublishedBuildState } from './model/buildStateStore';
import { revealQuestion } from './questions/revealBus';

const VIEWS: readonly { value: BuildView; label: string }[] = [{ value: 'list', label: 'List' }, { value: 'diagram', label: 'Diagram' }, { value: 'layout', label: 'Layout' }];

/** In the app bar, for a build in the Layout view: how the build is shown */
export function LayoutViewSwitch() {
    const { config_view } = useConfigurationState();
    const { setConfigView } = useConfigurationActions();
    return <ToggleButtonGroup size="small" exclusive value={config_view} onChange={(_, value: BuildView | null) => { if (value) setConfigView(value); }} aria-label="How the build is shown"
        sx={{ '& .MuiToggleButton-root': { py: 0.35, px: { xs: 1, md: 1.25 }, fontSize: 12.5 } }}>
        {VIEWS.map(({ value, label }) => <ToggleButton key={value} value={value}>{label}</ToggleButton>)}
    </ToggleButtonGroup>;
}

/** In the app bar: whether the build can be clocked, and else what it lacks, each with the way to where it is changed */
export function BuildStateButton() {
    const { layout, config, validation_issues, layout_wait = SETTLED_LAYOUT_WAIT, checked_coverage, setpoint_reason } = useConfigurationState();
    const { goToTarget } = useConfigurationActions();
    const { itemLabel, names } = useGameNames();
    const theme = useTheme();
    const compact = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const [to_target, setToTarget] = useState(false);
    const published_state = usePublishedBuildState(layout?.build, config.setpoint, validation_issues);
    if (layout === null) return null;
    const state = published_state ?? buildStateOf(layout, config.setpoint, validation_issues, {
        itemLabel,
        reading: layout.read === null || layout_wait.pending,
        query_failures: layout_wait.failures,
        setpoint_problem: setpoint_reason ? setpointRefusalWords(setpoint_reason, names) : null,
        missing_target: checked_coverage?.missingTarget,
    });
    const full_text = buildStateText(state);
    if (full_text === null) return null;
    const text = compact ? buildStateText(state, { compact: true })! : full_text;
    const problems = state.kind === 'problems' ? state.problems : [];
    const notes = state.kind === 'ready' ? validation_issues.filter(issue => !issue.blocks_generation) : [];
    const colour = state.kind === 'ready' ? 'var(--studio-holds)' : state.kind === 'reading' ? 'text.secondary' : 'var(--studio-warning)';
    const text_colour = state.kind === 'ready' ? 'text.primary' : state.kind === 'reading' ? 'text.secondary' : colour;
    const items: readonly { text: string; target: typeof problems[number]['target']; question_key?: string }[] = [...problems, ...notes];
    return <>
        <Button id={focusIdOf({ kind: 'validation-panel' })} size="small" color="inherit" aria-label={text !== full_text ? full_text : undefined} aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={event => { setToTarget(false); setAnchor(event.currentTarget); }}
            disabled={items.length === 0} sx={{ textTransform: 'none', fontWeight: 700, minWidth: 0, '&, &.Mui-disabled': { color: text_colour } }}>
            <Box component="span" aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: colour, mr: 0.75 }} />
            <span id={ELEMENT_IDS.blockReason}>{text}</span>
        </Button>
        <Popover open={anchor !== null} anchorEl={anchor} onClose={() => setAnchor(null)} disableRestoreFocus={to_target} transitionDuration={POPOVER_MS} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
            slotProps={{ paper: { role: 'dialog', 'aria-label': full_text, sx: { width: 380, maxWidth: '95vw', py: 0.5 } } }}>
            {items.map(({ text, target, question_key }, at) => target === null
                ? <Typography key={at} variant="body2" sx={{ px: 1.5, py: 1 }}>{text}</Typography>
                : <ButtonBase key={at} onClick={() => { setToTarget(true); setAnchor(null); goToTarget(target); if (question_key !== undefined) revealQuestion(question_key); }}
                    sx={{ display: 'block', width: '100%', textAlign: 'left', minHeight: { xs: 40, md: 0 }, px: 1.5, py: 1, typography: 'body2', '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }}>{text}</ButtonBase>)}
        </Popover>
    </>;
}
