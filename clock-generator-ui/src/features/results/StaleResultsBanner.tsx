import { useResultsActions, useResultsState } from './useResults';
import { Alert, Button } from '@mui/material';
import { useGameNames } from '@/hooks/useGameNames';
import { STALE_GENERATE_AGAIN, staleResultsMessage } from '@/utils/resultsStaleness';

/**
 * Over Results while the clocks on screen were made for an earlier build than the one in the form: when they were
 * made, what changed since, and Generate again. It follows the player's own edit, so it is not announced (no alert role).
 */
export function StaleResultsBanner() {
    const { stale_for, changes, can_generate } = useResultsState();
    const { onGenerate } = useResultsActions();
    const { itemLabel } = useGameNames();
    if (!stale_for) return null;
    return (
        <Alert
            severity="warning"
            role="none"
            sx={{ mb: 2 }}
            data-stale-banner=""
            action={(
                // outlined: Generate in the bar is the one filled next step while the clocks are old
                <Button variant="outlined" color="inherit" size="small" onClick={onGenerate} disabled={!can_generate}>
                    {STALE_GENERATE_AGAIN}
                </Button>
            )}
        >
            {staleResultsMessage(stale_for, changes, { itemLabel })}
        </Alert>
    );
}
