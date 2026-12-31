import { Box, Typography } from '@mui/material';
import { ANNOUNCEMENTS } from '@/utils/workflowAnnouncement';

const STOPPED_NOTE = 'You stopped this run early, so not every clock was tried. Generate again to try them all.';

/**
 * What to know about the clocks that are shown: that the player stopped their run, and that the clock they had picked is
 * no longer in the list. Not a live region: the same is announced when the run ends or the clocks come back.
 */
export function RunNotes({ stopped_early, pick_gone, clock_selected, selected_recommended = true }: { stopped_early: boolean; pick_gone: { label: string } | null; clock_selected: boolean; selected_recommended?: boolean }) {
    if (!stopped_early && pick_gone === null) {
        return null;
    }
    return (
        <Box sx={{ mb: 2 }} data-run-notes="">
            {stopped_early && <Typography variant="body2" color="textSecondary">{STOPPED_NOTE}</Typography>}
            {pick_gone && <Typography variant="body2" color="textSecondary">{ANNOUNCEMENTS.pickGone(pick_gone.label, clock_selected, selected_recommended)}</Typography>}
        </Box>
    );
}
