import { useResultsActions, useResultsState } from './useResults';
import { Alert, Box, Button, Tooltip } from '@mui/material';
import { useId } from 'react';
import { useGameNames } from '@/hooks/useGameNames';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { STALE_GENERATE_AGAIN, staleResultsMessage } from '@/utils/resultsStaleness';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';

/**
 * Over Results while the clocks on screen were made for an earlier build than the one in the form: when they were
 * made, what changed since, and Generate again. It follows the user's own edit, so it is not announced (no alert role).
 */
export function StaleResultsBanner() {
    const { stale_for, changes, can_generate, incoming_loading } = useResultsState();
    const { onGenerate } = useResultsActions();
    const { itemLabel } = useGameNames();
    const loading_reason_id = useId();
    if (!stale_for) return null;
    return (
        <Alert
            severity="warning"
            role="none"
            sx={{ mb: 2 }}
            data-stale-banner=""
            action={(
                // outlined: Generate in the bar is the one filled next step while the clocks are old
                <Tooltip title={incoming_loading ? CHECK_TEXT.loadingBuildTooltip : ''} arrow describeChild>
                    {/* a disabled button fires no events, so the tooltip listens on the wrapper */}
                    <span>
                        <Button
                            variant="outlined"
                            color="inherit"
                            size="small"
                            onClick={onGenerate}
                            disabled={!can_generate || incoming_loading}
                            aria-describedby={incoming_loading ? loading_reason_id : undefined}
                        >
                            {STALE_GENERATE_AGAIN}
                        </Button>
                    </span>
                </Tooltip>
            )}
        >
            {staleResultsMessage(stale_for, changes, { itemLabel })}
            {incoming_loading && <Box component="span" id={loading_reason_id} sx={VISUALLY_HIDDEN}>{CHECK_TEXT.loadingBuildTooltip}</Box>}
        </Alert>
    );
}
