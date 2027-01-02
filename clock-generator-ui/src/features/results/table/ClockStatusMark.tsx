import Cancel from '@mui/icons-material/Cancel';
import CheckCircle from '@mui/icons-material/CheckCircle';
import RemoveCircleOutline from '@mui/icons-material/RemoveCircleOutlineOutlined';
import Warning from '@mui/icons-material/Warning';
import { createSvgIcon } from '@mui/material/utils';
import type { ClockStatus } from '@/utils/clockSummary';

// An outlined circle around a check. The check of the package's own CheckCircleOutlined is smaller
const CheckCircleOutline = createSvgIcon(<path d="M16.59 7.58 10 14.17l-3.59-3.58L5 12l5 5 8-8zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2m0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8" />, 'CheckCircleOutline');

/**
 * The mark beside the words of a clock's status, or in their place where the words are read out: never the colour
 * alone. Error has the red of a failed check; a check that did not run has the grey minus of the Not run box, for it
 * did not fail.
 */
export function ClockStatusMark({ kind, sampled = false }: { kind: ClockStatus['kind']; sampled?: boolean }) {
    switch (kind) {
        case 'stable': {
            const Mark = sampled ? CheckCircleOutline : CheckCircle;
            return <Mark fontSize="small" aria-hidden sx={{ color: 'var(--studio-secondary)' }} data-status-mark={kind} />;
        }
        case 'start-dependent':
        case 'no-recovery':
        case 'deadlock-risk':
            return <Warning fontSize="small" aria-hidden sx={{ color: 'warning.main' }} data-status-mark={kind} />;
        case 'no-lane-check':
            return <RemoveCircleOutline fontSize="small" aria-hidden sx={{ color: 'text.secondary' }} data-status-mark={kind} />;
        default:
            return <Cancel fontSize="small" aria-hidden sx={{ color: 'error.light' }} data-status-mark={kind} />;
    }
}
