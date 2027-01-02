import { Box, Typography } from '@mui/material';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { outputTermOf, SUMMARY_COPY } from '@/utils/clockSummary';
import { diagnosticsNoteOf, notesOf } from '@/utils/diagnostics';
import { LaneDiagnostics } from '@/components/CheckedLanesView';
import { InsightCard } from './InsightsPanel';
import { OutputChart } from './OutputChart';
import { TestPipeline } from '@/components/TestPipeline';

/**
 * The Diagnostics tab of the selected clock: the tests it went through, first; for a clock whose status is Oscillates, the
 * output of each window cycle of its run; then why it is not stable (diagnosticsNoteOf); then what was checked on the
 * lanes its copies share
 */
export function ClockDiagnostics({ clock, onSelectClock }: { clock: ClockAlternativeView; onSelectClock?: (id: string) => void }) {
    const { unstable, swings } = notesOf(clock);
    // the numbers of the status Oscillates, as the status reads them (outputTermOf)
    const reason = outputTermOf(clock).term === SUMMARY_COPY.oscillates ? clock.asBuilt?.output_reason : undefined;
    const oscillates = reason?.code === 'oscillation';
    return <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 2, minWidth: 0 }} data-diagnostics="">
        <TestPipeline clock={clock} />
        {oscillates && <OutputChart facts={reason.data} copies={clock.copies} />}
        {unstable && <InsightCard insight={diagnosticsNoteOf(unstable, oscillates)} level={3} />}
        <LaneDiagnostics clock={clock} onSelectClock={onSelectClock} />
        {swings && <Typography variant="body2" color="textSecondary" data-insight={swings.id}>
            Some inserters drop items at different ticks than planned. See the report for details.
        </Typography>}
    </Box>;
}
