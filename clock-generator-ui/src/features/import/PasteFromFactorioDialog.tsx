import { Alert, Box, Button, TextField, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { useAnnounce } from '@/hooks/useMessages';
import { NOT_OF_BUILD } from '@/utils/unfinishedText';
import { PASTE_DIALOG, type PastePrompt } from '@/utils/wayIn';
import { AppDialog } from '@/controls/AppDialog';
import { BLUEPRINT_COPY_STEPS, BLUEPRINT_WAY_IN } from '@/utils/blueprintPaste';

const PROMPT_ID = 'paste-from-factorio-prompt';

/** How to copy a blueprint in the game, as a numbered list */
function BlueprintCopySteps() {
    return (
        <Box component="ol" sx={{ my: 0.5, pl: 3 }}>
            {BLUEPRINT_COPY_STEPS.map((step) => (
                <li key={step}>{step}</li>
            ))}
        </Box>
    );
}

interface PasteFromFactorioDialogProps {
    /** Why the clipboard could not be used; null when there is nothing to say */
    prompt: PastePrompt | null;
    /** A new number for each prompt, so the same failure twice is read out twice */
    prompt_id: number;
    onSubmit: (text: string) => void;
    onClose: () => void;
}

/**
 * Opens when Paste from Factorio cannot use the clipboard: why, how to copy a blueprint of the build, and a box to paste
 * it into. A paste into the box carries on at once; Continue sends what was typed or changed. Open while mounted.
 */
export function PasteFromFactorioDialog({ prompt, prompt_id, onSubmit, onClose }: PasteFromFactorioDialogProps) {
    const [text, setText] = useState('');
    const announce = useAnnounce();
    // the dialog's description reads the prompt it opens with; each later one (after a paste in the box or Continue, the
    // same failure again too) is read out through the page's live region
    const prompt_text = prompt?.text ?? null;
    const opened_with_ref = useRef(prompt_id);
    useEffect(() => {
        if (prompt_text && prompt_id !== opened_with_ref.current) {
            announce(prompt_text);
        }
    }, [prompt_id, prompt_text, announce]);

    return (
        <AppDialog onClose={onClose} title={PASTE_DIALOG.title} described_by={prompt ? PROMPT_ID : undefined} cancel={PASTE_DIALOG.cancel}
            actions={/* stays focusable while a paste is read: the parent takes one at a time */
                <Button variant="contained" color="secondary" disabled={text.trim() === ''} onClick={() => onSubmit(text)}>{PASTE_DIALOG.continue}</Button>}>
            {prompt && (
                // not an alert of its own: it is read out once, through the page's live region
                <Alert id={PROMPT_ID} role="none" severity={prompt.severity} sx={{ mb: 2 }}>
                    {prompt.text}
                </Alert>
            )}
            <Typography variant="body2" component="div">
                {BLUEPRINT_WAY_IN.lead}
                <BlueprintCopySteps />
                {PASTE_DIALOG.boxStep}
            </Typography>
            <TextField
                label={PASTE_DIALOG.boxLabel}
                value={text}
                onChange={(event) => setText(event.target.value)}
                // the text lands in the box too, so a paste that fails shows what it was
                onPaste={(event) => onSubmit(event.clipboardData.getData('text'))}
                multiline
                minRows={3}
                maxRows={8}
                fullWidth
                autoFocus
                sx={{ mt: 2 }}
                slotProps={{ htmlInput: { spellCheck: false, ...NOT_OF_BUILD } }}
            />
        </AppDialog>
    );
}
