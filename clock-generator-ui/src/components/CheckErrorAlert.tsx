import { Alert, AlertTitle, Box, Button, Typography } from '@mui/material';
import { useId, useState } from 'react';
import { bugReportText, type InternalError } from '../utils/internalError';
import { checkErrorText } from '../utils/checkErrorText';
import { CHECK_TEXT } from '../utils/checkThenGenerate';
import { ELEMENT_IDS } from '../utils/firstProblem';
import type { TargetCounts } from '../utils/targetCounts';
import type { RepeatedUnitsRecovery } from '../worker/types';

function recoveryText(recovery: RepeatedUnitsRecovery): string {
    const conversion = recovery.conversion;
    if (conversion.kind === 'unavailable') {
        return conversion.stage === 'check'
            ? `One complete copy was identified, but its check failed: ${conversion.message} Your build has not changed. Keep Items per Second as the total rate.`
            : `${conversion.message} Select one complete copy in Factorio and paste it again. Keep Items per Second as the total rate. Your build has not changed.`;
    }
    const grouping = conversion.multiplicity === recovery.detectedCopies
        ? `${conversion.multiplicity} identical copies found.`
        : `A complete modeled grouping repeats ${conversion.multiplicity} times.`;
    return `${grouping} Use one complete modeled copy with ${conversion.copies} copies. `
        + (recovery.configuredCopies !== 1 ? `Copies will change from ${recovery.configuredCopies} to ${conversion.copies}. ` : '')
        + 'Items per Second stays the total for all copies. Your build has not changed.';
}

function InternalDetails({ error, copied, onCopied }: { error: InternalError; copied: boolean; onCopied: () => void }) {
    const text = bugReportText(error, APP_VERSION);
    return <Box component="details" sx={{ mt: 1 }}>
        <Box component="summary" sx={{ cursor: 'pointer' }}>{CHECK_TEXT.internalDetails}</Box>
        <Box component="pre" data-testid="internal-error-details" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, my: 1 }}>{text}</Box>
        <Button size="small" variant="outlined" color="inherit"
            onClick={() => { void navigator.clipboard?.writeText(text).then(onCopied, () => undefined); }}>
            {copied ? CHECK_TEXT.internalCopied : CHECK_TEXT.internalCopy}
        </Button>
    </Box>;
}

/**
 * Engine refusal details inside Build check, or a standalone operational failure when its worker crashed.
 * Not a live region: focusing the validation panel or the standalone failure reads the message once.
 */
export function CheckErrorAlert({ message, crashed = false, internal, recovery, machine_count, counts, conversion_pending = false, onConvert, embedded = false }: {
    message: string | null; crashed?: boolean;
    /** An unexpected error rather than a refusal: shown as an internal error with details for a bug report */
    internal?: InternalError; recovery?: RepeatedUnitsRecovery; machine_count?: number;
    /** What the target counts, which the words about the machines' capacity follow */
    counts?: TargetCounts;
    conversion_pending?: boolean; onConvert?: () => void;
    embedded?: boolean;
}) {
    const title_id = useId();
    const message_id = useId();
    const [copied, setCopied] = useState(false);
    if (message === null) {
        return null;
    }
    const conversion = !crashed && recovery?.conversion.kind === 'available' ? recovery.conversion : null;
    const reduced_machines = conversion && machine_count !== undefined && Number.isInteger(machine_count / conversion.multiplicity)
        ? machine_count / conversion.multiplicity : null;
    const content = <>
            {/* a check whose worker stopped says it was not the build; the browser's words are in the Log */}
            <AlertTitle id={title_id}>{internal ? CHECK_TEXT.internalTitle : crashed ? CHECK_TEXT.crashTitle : conversion ? 'Hold up, fellow engineer—trying to melt your CPU?' : CHECK_TEXT.errorTitle}</AlertTitle>
            <Box id={message_id}>
                {conversion && recovery ? <>
                    <Typography variant="body2">Your build contains {conversion.multiplicity} identical groups of connected machines. Configure one group and use Copies for the rest.</Typography>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, my: 1, fontWeight: 600 }}>
                        {reduced_machines !== null && <span>Machines shown: {machine_count} → {reduced_machines}</span>}
                        <span>Copies: {recovery.configuredCopies} → {conversion.copies}</span>
                    </Box>
                    <Typography variant="body2">The total setpoint stays the same. This changes the configuration here; your machines in Factorio are untouched. You can undo it.</Typography>
                </> : internal ? <>
                    <Typography variant="body2">{internal.data_mismatch ? CHECK_TEXT.internalDataText : CHECK_TEXT.internalText}</Typography>
                    <InternalDetails error={internal} copied={copied} onCopied={() => setCopied(true)} />
                </> : crashed ? CHECK_TEXT.crashText : recovery ? recoveryText(recovery) : checkErrorText(message, counts)}
            </Box>
            {!crashed && recovery?.conversion.kind === 'available' && onConvert && (
                <Box sx={{ mt: 1, p: '6px' }}>
                    {/* MUI's message scroll container clips outside focus rings; reserve paint space on every side. */}
                    <Button variant="contained" color="success" onClick={onConvert} disabled={conversion_pending}>
                        {conversion_pending ? 'Checking one copy…' : reduced_machines !== null ? `Use ${reduced_machines} ${reduced_machines === 1 ? 'machine' : 'machines'} × ${recovery.conversion.copies} copies` : `Use 1 group × ${recovery.conversion.copies} copies`}
                    </Button>
                </Box>
            )}
    </>;
    return embedded ? <Box>{content}</Box> : <Alert severity="error" role="note" id={ELEMENT_IDS.validationError}
        aria-labelledby={title_id} aria-describedby={message_id} tabIndex={-1}
        sx={{ mb: 2, '&:focus': { outline: '2px solid', outlineColor: 'error.main', outlineOffset: 2 } }}>{content}</Alert>;
}
