import { Box, Typography } from '@mui/material';
import { pickGoneNote, STOPPED_NOTE } from '../utils/resultsCache';

/**
 * What to know about the run whose clocks are shown: that the player stopped it, and that it did not make the clock
 * they had picked. Not a live region: the same is announced when it happens.
 */
export function RunNotes({ stopped_early, pick_gone }: { stopped_early: boolean; pick_gone: { label: string } | null }) {
    if (!stopped_early && pick_gone === null) {
        return null;
    }
    return (
        <Box sx={{ mb: 2 }} data-run-notes="">
            {stopped_early && <Typography variant="body2" color="text.secondary">{STOPPED_NOTE}</Typography>}
            {pick_gone && <Typography variant="body2" color="text.secondary">{pickGoneNote(pick_gone.label)}</Typography>}
        </Box>
    );
}
