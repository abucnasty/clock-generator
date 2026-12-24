import Cancel from '@mui/icons-material/Cancel';
import CheckCircle from '@mui/icons-material/CheckCircle';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutline';
import RemoveCircleOutline from '@mui/icons-material/RemoveCircleOutline';
import Warning from '@mui/icons-material/Warning';
import type { ClockStatus } from '@/utils/clockSummary';

/**
 * The mark beside the words of a clock's status, or in their place where the words are read out: never the colour
 * alone. Error has the red of a failed check; a check that did not run has the grey minus of the Not run box, for it
 * did not fail.
 */
export function ClockStatusMark({ kind, sampled = false }: { kind: ClockStatus['kind']; sampled?: boolean }) {
    switch (kind) {
        case 'stable': {
            const Mark = sampled ? CheckCircleOutline : CheckCircle;
            return <Mark fontSize="small" aria-hidden sx={{ color: 'secondary.light' }} data-status-mark={kind} />;
        }
        case 'start-dependent':
        case 'no-recovery':
            return <Warning fontSize="small" aria-hidden sx={{ color: 'warning.main' }} data-status-mark={kind} />;
        case 'no-lane-check':
            return <RemoveCircleOutline fontSize="small" aria-hidden sx={{ color: 'text.secondary' }} data-status-mark={kind} />;
        default:
            return <Cancel fontSize="small" aria-hidden sx={{ color: 'error.light' }} data-status-mark={kind} />;
    }
}
