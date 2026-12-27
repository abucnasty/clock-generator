import { useState } from 'react';
import { Alert, AlertTitle, Box, Button, Chip, Typography } from '@mui/material';
import type { SwingAttemptResult, SwingBackoffReport } from 'clock-generator/browser';
import { attemptResultOf } from '@/utils/clockSummary';
import { FORCE_TEXT, type TargetCounts } from '@/utils/targetCounts';
import { AppDialog } from '@/controls/AppDialog';
import { DataTable } from '@/components/DataTable';

interface SwingBackoffReportDisplayProps {
    report: SwingBackoffReport | null;
    /**
     * Which report this place shows: "succeeded", the swing count that holds, in plain text inside Model and tested starts;
     * "failed", none found, as the alert on Overview
     */
    shows: 'succeeded' | 'failed';
    /** What the rate of the build counts, which names the forced count in Advanced */
    counts?: TargetCounts;
}

export function SwingBackoffReportDisplay({ report, shows, counts = 'made' }: SwingBackoffReportDisplayProps) {
    const [open, setOpen] = useState(false);

    if (!report || !report.triggered) {
        return null;
    }

    const stable_count = report.stable_terminal_swing_count;
    const is_success = stable_count !== null;
    if (is_success !== (shows === 'succeeded')) {
        return null;
    }
    const all_attempts: SwingAttemptResult[] = [report.initial_attempt, ...report.attempts];

    const summary_text = is_success
        ? `The rate holds at swing count ${stable_count}, down from ${report.initial_terminal_swing_count}.`
        : `No swing count held the rate. The clock uses its initial swing count of ${report.initial_terminal_swing_count}.`;

    const details = (
        <Button color="inherit" size="small" onClick={() => setOpen(true)}>
            View Details
        </Button>
    );

    return (
        <>
            {is_success ? (
                <Box sx={{ mt: 1 }} data-swing-backoff="">
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>Output Swing Backoff Triggered</Typography>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
                        <Typography variant="body2">{summary_text}</Typography>
                        {details}
                    </Box>
                </Box>
            ) : (
                <Alert severity="error" sx={{ mt: 2 }} action={details}>
                    <AlertTitle>Output Swing Backoff Failed</AlertTitle>
                    <Typography variant="body2">{summary_text}</Typography>
                </Alert>
            )}

            <AppDialog open={open} onClose={() => setOpen(false)} close_button dividers
                title={is_success ? 'Output Swing Backoff Report' : 'Output Swing Backoff Failed'}>
                <Typography variant="body2" sx={{ mb: 2 }}>
                    {is_success ? (
                        <>
                            The clock started with swing count <strong>{report.initial_terminal_swing_count}</strong>.
                            {' '}It holds the rate at swing count <strong>{stable_count}</strong>.
                        </>
                    ) : (
                        <>
                            The clock still uses the initial swing count <strong>{report.initial_terminal_swing_count}</strong>.
                            {' '}None of the counts tried held the rate.
                            Lower the setpoint, adjust your build, or set {FORCE_TEXT[counts].label} in Advanced.
                        </>
                    )}
                    {' '}{FORCE_TEXT[counts].swing_count}
                </Typography>
                <DataTable label="Swing counts tried" rows={all_attempts} rowKey={attempt => attempt.terminal_swing_count}
                    rowSx={attempt => attempt.holds ? { backgroundColor: 'action.selected' } : undefined} columns={[
                        { header: 'Swing count', cell: (attempt, index) => <>
                            {attempt.terminal_swing_count}
                            {index === 0 && <Typography component="span" variant="caption" color="textSecondary" sx={{ ml: 0.5 }}>(initial)</Typography>}
                        </> },
                        { header: 'Actual Items', align: 'right', cell: attempt => attempt.actual_output_items },
                        { header: 'Expected Items', align: 'right', cell: attempt => attempt.expected_output_items },
                        { header: 'Result', align: 'center', cell: attempt => <Chip label={attemptResultOf(attempt)}
                            color={attempt.holds ? 'success' : 'error'} size="small" variant="outlined" /> },
                    ]} />
            </AppDialog>
        </>
    );
}
