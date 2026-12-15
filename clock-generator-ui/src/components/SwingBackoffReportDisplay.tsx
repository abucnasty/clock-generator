import { useState } from 'react';
import { Alert, AlertTitle, Box, Button, Chip, Typography } from '@mui/material';
import type { SwingAttemptResult, SwingBackoffReport } from 'clock-generator/browser';
import { attemptResultOf } from '../utils/clockSummary';
import { swingCountText } from '../utils/swingCounts';
import { AppDialog } from './AppDialog';
import { DataTable } from './DataTable';

interface SwingBackoffReportDisplayProps {
    report: SwingBackoffReport | null;
    /**
     * Which report this place shows: "succeeded", the swing count that holds, in plain text inside Model and tested starts;
     * "failed", none found, as the alert on Overview
     */
    shows: 'succeeded' | 'failed';
}

export function SwingBackoffReportDisplay({ report, shows }: SwingBackoffReportDisplayProps) {
    const [open, setOpen] = useState(false);

    if (!report || !report.triggered) {
        return null;
    }

    const stableCount = report.stable_terminal_swing_count;
    const isSuccess = stableCount !== null;
    if (isSuccess !== (shows === 'succeeded')) {
        return null;
    }
    const allAttempts: SwingAttemptResult[] = [report.initial_attempt, ...report.attempts];

    const outputCycle = { kind: 'output cycle' } as const;
    const initial = swingCountText(report.initial_terminal_swing_count, outputCycle, 'output swing');
    const stable = stableCount === null ? null : swingCountText(stableCount, outputCycle, 'output swing');
    const summaryText = stable
        ? `The clock holds the rate at ${stable} per output machine, down from ${report.initial_terminal_swing_count}.`
        : `No swing count held the rate. The clock uses the initial ${initial} per output machine.`;

    const details = (
        <Button color="inherit" size="small" onClick={() => setOpen(true)}>
            View Details
        </Button>
    );

    return (
        <>
            {isSuccess ? (
                <Box sx={{ mt: 1 }} data-swing-backoff="">
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>Output Swing Backoff Triggered</Typography>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
                        <Typography variant="body2">{summaryText}</Typography>
                        {details}
                    </Box>
                </Box>
            ) : (
                <Alert severity="error" sx={{ mt: 2 }} action={details}>
                    <AlertTitle>Output Swing Backoff Failed</AlertTitle>
                    <Typography variant="body2">{summaryText}</Typography>
                </Alert>
            )}

            <AppDialog open={open} onClose={() => setOpen(false)} closeButton dividers
                title={isSuccess ? 'Output Swing Backoff Report' : 'Output Swing Backoff Failed'}>
                <Typography variant="body2" sx={{ mb: 2 }}>
                    {isSuccess ? (
                        <>
                            The clock started with <strong>{initial}</strong>.
                            {' '}It holds the rate at <strong>{stable}</strong>.
                        </>
                    ) : (
                        <>
                            The clock still uses the initial <strong>{initial}</strong>.
                            {' '}None of the counts tried held the rate.
                            Consider adjusting your build or disabling swing backoff in
                            Advanced.
                        </>
                    )}
                </Typography>
                <DataTable label="Swing counts tried" rows={allAttempts} rowKey={attempt => attempt.terminal_swing_count}
                    rowSx={attempt => attempt.holds ? { backgroundColor: 'action.selected' } : undefined} columns={[
                        { header: 'Swings per output cycle', cell: (attempt, index) => <>
                            {attempt.terminal_swing_count}
                            {index === 0 && <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>(initial)</Typography>}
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
