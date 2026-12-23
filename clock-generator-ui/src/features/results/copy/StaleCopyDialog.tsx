import Warning from '@mui/icons-material/Warning';
import { Button } from '@mui/material';
import { AppDialog } from '@/controls/AppDialog';
import { useGameNames } from '@/hooks/useGameNames';
import { staleCopyMessage } from '@/utils/resultsStaleness';
import type { useClockCopy } from './useClockCopy';

interface StaleCopyDialogProps {
    /** Which copy asks, and what its clocks were made for while the build has changed since */
    clock_copy: Pick<ReturnType<typeof useClockCopy>, 'stale_for' | 'stale_copy'>;
    /** What changed since, as the stale banner lists it */
    changes: string[];
}

/**
 * Asked before the blueprint of clocks made for an earlier build is copied, from every place it can be copied.
 * Cancel is focused, so Enter copies nothing. Nothing is mounted while the clocks are for the current build.
 */
export function StaleCopyDialog({ clock_copy: { stale_for, stale_copy }, changes }: StaleCopyDialogProps) {
    const { itemLabel } = useGameNames();
    if (stale_for === null) return null;
    return <AppDialog open={stale_copy.confirming_stale} onClose={stale_copy.cancel} max_width="xs" title="Copy the old clock?" description={staleCopyMessage(stale_for, changes, { itemLabel })}
        cancel="Cancel" focus_cancel actions={<Button onClick={stale_copy.confirm} variant="outlined" color="warning" startIcon={<Warning />}>Copy old clock</Button>} />;
}
