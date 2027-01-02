import { Alert, Button, TextField, Typography } from '@mui/material';
import { useEffect, useRef } from 'react';
import { AppDialog } from '@/controls/AppDialog';
import type { BlueprintCopyFailure } from '../hooks/useCopyBlueprint';
import { useGameNames } from '../hooks/useGameNames';
import { ELEMENT_IDS } from '../utils/firstProblem';
import { EMPTY_START_ATTRIBUTE, SETPOINT_HEADING_ID } from '../utils/introCard';
import { generatedForText, madeAtText } from '../utils/resultsStaleness';
import { sentenceStart } from '../utils/entityLabel';

/** A failed attempt's exact snapshot; selecting text never writes to the clipboard or pins a clock. */
export function ManualBlueprintDialog({ failure, onClose }: { failure: BlueprintCopyFailure; onClose: () => void }) {
    const { itemLabel } = useGameNames();
    const field = useRef<HTMLTextAreaElement>(null);
    useEffect(() => () => {
        // MUI restores first; the recovery action itself may already have left the message slot.
        queueMicrotask(() => {
            const usable = (element: Element | null): element is HTMLElement => element instanceof HTMLElement
                && element !== document.body && element !== document.documentElement && element.isConnected
                && !element.closest('[hidden], [inert], [aria-hidden="true"]') && element.getClientRects().length > 0
                && getComputedStyle(element).visibility === 'visible';
            // A new dialog may not have moved focus yet: its own autofocus owns that next step.
            if ([...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(usable)
                || usable(document.activeElement)) return;
            const selected = document.querySelector('[data-focus-fallback] [aria-pressed="true"]');
            if (usable(selected) && !selected.matches(':disabled, [aria-disabled="true"]')) selected.focus();
            else {
                const fallback = [
                    document.getElementById(ELEMENT_IDS.targetItem),
                    document.querySelector(`[${EMPTY_START_ATTRIBUTE}]`),
                    document.getElementById(SETPOINT_HEADING_ID),
                ].find(usable);
                if (fallback) fallback.focus();
            }
        });
    }, []);
    const selectString = () => {
        field.current?.focus();
        field.current?.select();
    };
    return (
        <AppDialog onClose={onClose} title="Blueprint string to copy" onEntered={selectString} cancel="Close"
            actions={<Button onClick={selectString} variant="outlined" color="inherit">Select string</Button>}>
            <Typography variant="body2" sx={{ mb: 2 }}>
                This is the blueprint from the failed copy attempt. Select the string, then copy it using your device's copy command.
            </Typography>
            {failure.stale_for && <Alert severity="warning" sx={{ mb: 2 }}>This is an old clock. {sentenceStart(generatedForText(failure.stale_for, itemLabel))}, {madeAtText(failure.stale_for.generatedAt)}.</Alert>}
            {failure.rate_warning && <Alert severity="warning" sx={{ mb: 2 }}>{failure.rate_warning}</Alert>}
            <TextField
                inputRef={field}
                label="Blueprint string"
                value={failure.blueprint_string}
                multiline
                minRows={4}
                maxRows={10}
                fullWidth
                autoFocus
                slotProps={{ input: { readOnly: true }, htmlInput: { spellCheck: false } }}
                sx={{ '& textarea': { fontFamily: 'monospace', overflowWrap: 'anywhere' } }}
            />
        </AppDialog>
    );
}
