import { Warning } from '@mui/icons-material';
import { Button } from '@mui/material';
import { AppDialog } from '@/controls/AppDialog';
import { useGameNames } from '../hooks/useGameNames';
import { staleCopyMessage, type GeneratedFor } from '../utils/resultsStaleness';

interface StaleCopyDialogProps {
    open: boolean;
    /** What the clocks were made for */
    generated_for: GeneratedFor;
    /** What changed since, as the stale banner lists it */
    changes: string[];
    onCancel: () => void;
    onConfirm: () => void;
}

/**
 * Asked before the blueprint of clocks made for an earlier build is copied, from every place it can be copied.
 * Cancel is focused, so Enter copies nothing.
 */
export function StaleCopyDialog({ open, generated_for, changes, onCancel, onConfirm }: StaleCopyDialogProps) {
    const { itemLabel } = useGameNames();
    return <AppDialog open={open} onClose={onCancel} max_width="xs" title="Copy the old clock?" description={staleCopyMessage(generated_for, changes, { itemLabel })}
        cancel="Cancel" focus_cancel actions={<Button onClick={onConfirm} variant="outlined" color="warning" startIcon={<Warning />}>Copy old clock</Button>} />;
}
