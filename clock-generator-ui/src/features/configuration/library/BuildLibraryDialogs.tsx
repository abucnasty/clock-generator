import { Button, TextField } from '@mui/material';
import { useState } from 'react';
import { AppDialog } from '@/controls/AppDialog';
import { HOLDS_DRAFT, NOT_OF_BUILD } from '@/utils/unfinishedText';
import { RefusedConfigDialog, type RefusedConfig } from '@/components/RefusedConfigDialog';

interface RenameBuildDialogProps {
    /** A new value for each opening: the dialog is mounted again, so its field starts from the name */
    key_value: number;
    open: boolean;
    /** The name the build shows: its own, or its recipe's when it is named after its target recipe */
    initial_name: string;
    /** The text as typed; the caller cleans it */
    onSave: (name: string) => void;
    onClose: () => void;
}

interface BuildLibraryDialogsProps {
    rename: RenameBuildDialogProps;
    /** What a share link gets in place of its build; null when there is none */
    refused: RefusedConfig | null;
    onCloseRefused: () => void;
    /** Paste from Factorio, offered in place of the link's build */
    onPasteRefused: () => void;
    /** After Rename has closed: focus goes to the build switcher, as it had no opener */
    onExited: () => void;
}

/** The dialogs of Your builds: the open build's name, and why a share link opens nothing */
export function BuildLibraryDialogs({ rename: { key_value, ...rename }, refused, onCloseRefused, onPasteRefused, onExited }: BuildLibraryDialogsProps) {
    return <>
        <RenameBuildDialog key={key_value} {...rename} onExited={onExited} />
        <RefusedConfigDialog refused={refused} onPaste={onPasteRefused} onClose={onCloseRefused} />
    </>;
}

/** Names the open build; an empty name goes back to naming it after its target recipe */
function RenameBuildDialog({ open, initial_name, onSave, onClose, onExited }: Omit<RenameBuildDialogProps, 'key_value'> & { onExited: () => void }) {
    // a new dialog per opening (the caller mounts it while open), so the field starts from the name each time
    const [name, setName] = useState(initial_name);
    return (
        <AppDialog open={open} onClose={onClose} max_width="xs" title="Rename build" disable_restore_focus onExited={onExited} onSubmit={() => onSave(name)}
            cancel="Cancel" actions={<Button type="submit" variant="contained" color="secondary">Save</Button>}>
            <TextField
                label="Name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoFocus
                onFocus={(event) => event.target.select()}
                fullWidth
                margin="dense"
                helperText="Leave it empty to name the build after its target recipe."
                slotProps={{ htmlInput: { maxLength: 200, ...(open ? HOLDS_DRAFT : NOT_OF_BUILD) } }}
            />
        </AppDialog>
    );
}
