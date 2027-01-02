import { Alert, AlertTitle, Box, Button, Typography } from '@mui/material';
import { useId, useState } from 'react';
import { Disclosure } from '@/controls/Disclosure';
import { bugReportText, type InternalError } from '@/utils/internalError';
import { checkErrorText } from '@/utils/checkErrorText';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { ELEMENT_IDS } from '@/utils/firstProblem';

function InternalDetails({ error, copied, onCopied }: { error: InternalError; copied: boolean; onCopied: () => void }) {
    const text = bugReportText(error, APP_VERSION);
    return <Disclosure summary={CHECK_TEXT.internalDetails} sx={{ mt: 1 }}>
        <Box component="pre" data-testid="internal-error-details" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, my: 1 }}>{text}</Box>
        <Button size="small" variant="outlined" color="inherit"
            onClick={() => { void navigator.clipboard?.writeText(text).then(onCopied, () => undefined); }}>
            {copied ? CHECK_TEXT.internalCopied : CHECK_TEXT.internalCopy}
        </Button>
    </Disclosure>;
}

/**
 * Standalone operational failure alert when the check worker crashed or raised an unexpected internal error.
 * Not a live region: focusing it reads the message once.
 */
export function CheckErrorAlert({ message, crashed = false, internal }: {
    message: string | null; crashed?: boolean;
    /** An unexpected error rather than a refusal: shown as an internal error with details for a bug report */
    internal?: InternalError;
}) {
    const title_id = useId();
    const message_id = useId();
    const [copied, setCopied] = useState(false);
    if (message === null) {
        return null;
    }
    return <Alert severity="error" role="note" id={ELEMENT_IDS.validationError}
        aria-labelledby={title_id} aria-describedby={message_id} tabIndex={-1}
        sx={{ mb: 2, '&:focus': { outline: '2px solid', outlineColor: 'error.main', outlineOffset: 2 } }}>
        {/* a check whose worker stopped says it was not the build; the browser's words are in the Log */}
        <AlertTitle id={title_id}>{internal ? CHECK_TEXT.internalTitle : crashed ? CHECK_TEXT.crashTitle : CHECK_TEXT.errorTitle}</AlertTitle>
        <Box id={message_id}>
            {internal ? <>
                <Typography variant="body2">{internal.dataMismatch ? CHECK_TEXT.internalDataText : CHECK_TEXT.internalText}</Typography>
                <InternalDetails error={internal} copied={copied} onCopied={() => setCopied(true)} />
            </> : crashed ? CHECK_TEXT.crashText : checkErrorText(message)}
        </Box>
    </Alert>;
}
