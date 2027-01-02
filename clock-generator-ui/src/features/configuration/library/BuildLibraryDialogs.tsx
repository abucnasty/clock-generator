import { Button, TextField, Typography } from '@mui/material';
import { useState } from 'react';
import { AppDialog } from '@/controls/AppDialog';
import { HOLDS_DRAFT, NOT_OF_BUILD } from '@/utils/unfinishedText';
import { RefusedConfigDialog, type RefusedConfig } from '@/components/RefusedConfigDialog';

const SUMMARY_ID = 'shared-build-summary';
const PLACE_ID = 'shared-build-place';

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

interface OpenSharedBuildDialogProps {
    open: boolean;
    /** The shared build's name, or its recipe's */
    title: string;
    /** "Logistic science pack at 240/s · 11 copies · 1 machine, 3 inserters" */
    summary: string;
    /** Where it goes: a new build, or the place of the empty one */
    place_note: string;
    onOpen: () => void;
    onCancel: () => void;
}

interface BuildLibraryDialogsProps {
    rename: RenameBuildDialogProps;
    shared: OpenSharedBuildDialogProps;
    /** A share link whose build is of another format; null when there is none */
    refused: RefusedConfig | null;
    onCloseRefused: () => void;
    /** Paste from Factorio, offered in place of a refused shared build */
    onPasteRefused: () => void;
    /** After Rename or the shared build's question has closed: focus goes to the build switcher, as they had no opener */
    onExited: () => void;
}

/** The questions Your builds asks: the open build's name, and whether to open a share link's build */
export function BuildLibraryDialogs({ rename: { key_value, ...rename }, shared, refused, onCloseRefused, onPasteRefused, onExited }: BuildLibraryDialogsProps) {
    return <>
        <RenameBuildDialog key={key_value} {...rename} onExited={onExited} />
        <OpenSharedBuildDialog {...shared} onExited={onExited} />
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

/** Asks before a share link adds its build to Your builds */
function OpenSharedBuildDialog({ open, title, summary, place_note, onOpen, onCancel, onExited }: OpenSharedBuildDialogProps & { onExited: () => void }) {
    return (
        <AppDialog open={open} onClose={onCancel} title="Open a shared build?" described_by={`${SUMMARY_ID} ${PLACE_ID}`} disable_restore_focus onExited={onExited}
            cancel="Cancel" actions={<Button onClick={onOpen} variant="contained" color="secondary" autoFocus>Open build</Button>}>
            <Typography variant="subtitle1" component="p" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                {title}
            </Typography>
            <Typography id={SUMMARY_ID} variant="body2" sx={{ mb: 2 }}>
                {summary}
            </Typography>
            <Typography id={PLACE_ID} variant="body2">
                {place_note}
            </Typography>
        </AppDialog>
    );
}
