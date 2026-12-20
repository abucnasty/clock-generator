import { Button, TextField } from '@mui/material';
import { AppDialog } from '@/controls/AppDialog';
import { useState } from 'react';

interface RenameBuildDialogProps {
    open: boolean;
    /** The name the build shows: its own, or its recipe's when it is named after its target recipe */
    initial_name: string;
    /** The text as typed; the caller cleans it */
    onSave: (name: string) => void;
    onClose: () => void;
    /** After it has closed: focus goes back to the build switcher */
    onExited?: () => void;
}

/** Names the open build; an empty name goes back to naming it after its target recipe */
export function RenameBuildDialog({ open, initial_name, onSave, onClose, onExited }: RenameBuildDialogProps) {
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
                slotProps={{ htmlInput: { maxLength: 200 } }}
            />
        </AppDialog>
    );
}
