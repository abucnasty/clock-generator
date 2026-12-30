import { Alert, Box, Button, LinearProgress, Tooltip, Typography } from '@mui/material';
import { useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react';
import type { Config } from 'clock-generator/browser';
import { DataTable } from '@/components/DataTable';
import { Panel } from '@/components/Panel';
import { CheckErrorAlert } from '@/features/generation';
import { ClockStatusMark } from '@/features/results';
import { useAnnounce } from '@/hooks/useMessages';
import { SUMMARY_COPY } from '@/utils/clockSummary';
import { secondsText } from '@/utils/nerdStats';
import { COMPARISON_TEXT as TEXT } from './comparisonText';
import { useComparison, type ComparedRun, type Comparison } from './useComparison';

const GENERATOR = 'Generator';
const BACKWARD_SCHEDULING = 'Backward Scheduling';
const NOTHING = '—';
const NOT_KNOWN_YET = '…';

/** The seconds since a moment on the clock of `performance.now()`, as they go on */
function TimeSoFar({ since }: { since: number }) {
    const [now, setNow] = useState(() => performance.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(performance.now()), 100);
        return () => clearInterval(timer);
    }, []);
    return <>{secondsText(Math.max(0, now - since))} so far</>;
}

/** What a run without its best clock shows for it: more can come only while the comparison goes on */
const unknownOf = (is_running: boolean) => is_running ? NOT_KNOWN_YET : NOTHING;

function firstStableOf(run: ComparedRun, is_running: boolean): ReactNode {
    if (run.state === 'failed') return NOTHING; // a clock it showed before the error is not final
    if (run.first_stable_ms !== null) return `after ${secondsText(run.first_stable_ms)}`;
    if (run.state === 'running') return TEXT.noneYet;
    return run.state === 'done' ? 'None' : unknownOf(is_running);
}

function totalOf(run: ComparedRun, is_running: boolean): ReactNode {
    if (run.state === 'running' && run.started_at !== null) return <TimeSoFar since={run.started_at} />;
    if (run.state === 'done' && run.total_ms !== null) return secondsText(run.total_ms);
    if (run.state === 'cancelled' && run.total_ms !== null) return `${TEXT.cancelledAfter}${secondsText(run.total_ms)}`;
    return unknownOf(is_running);
}

/** A figure of the best clock of a run; `none` where the run made no clock */
const ofBest = (figure: (best: NonNullable<ComparedRun['best']>) => ReactNode, none = NOTHING) => (run: ComparedRun, is_running: boolean): ReactNode =>
    run.state !== 'done' ? unknownOf(is_running) : run.best === null ? none : figure(run.best);

const countText = (per_minute: number | null) => per_minute === null ? SUMMARY_COPY.wakeUpsNotCounted : SUMMARY_COPY.wakeUps(Math.round(per_minute));

// a function: a list made as the file loads would keep its words in the bundle of production
const rows = (): { name: string; value: (run: ComparedRun, is_running: boolean) => ReactNode }[] => [
    { name: TEXT.firstStable, value: firstStableOf },
    { name: 'Total time', value: totalOf },
    { name: TEXT.bestStatus, value: ofBest(({ status }) => <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
        <ClockStatusMark kind={status.kind} />{status.text}
    </Box>, 'No clock') },
    { name: 'Wakeups, one copy', value: ofBest(best => countText(best.wake_ups_per_minute)) },
    { name: 'Signals, one copy', value: ofBest(best => countText(best.signals_per_minute)) },
    { name: 'Recovery', value: ofBest(best => best.recovery.value) },
];

function betterText({ better, generator, backward_scheduling }: Comparison): string {
    if (better === 'none' || better === null) return TEXT.neither;
    if (better === 'tie') return TEXT.tie;
    const [own, other] = better === 'generator' ? [generator, backward_scheduling] : [backward_scheduling, generator];
    const name = `${TEXT.better}${better === 'generator' ? GENERATOR : BACKWARD_SCHEDULING}.`;
    if (other.first_stable_ms === null) return `${name} ${TEXT.otherUnstable}`;
    const longer_by = (own.total_ms ?? 0) - (other.total_ms ?? 0);
    return `${name} ${TEXT.itsRunWas}${secondsText(Math.abs(longer_by))} ${longer_by < 0 ? 'shorter' : 'longer'}.`;
}

/** The line above the figures; null where there is none, or the error stands in its place */
function headlineOf(comparison: Comparison): string | null {
    switch (comparison.state) {
        case 'checking':
        case 'running':
            return comparison.generator.state === 'done' ? TEXT.secondRun : TEXT.firstRun;
        case 'cancelled':
            return 'Comparison cancelled.';
        case 'done':
            return betterText(comparison);
        default:
            return null;
    }
}

interface BackwardSchedulingComparisonProps {
    config: Config;
    /** Another key is another build: it ends the comparison and takes its result away */
    build_key: string;
    /** The page checks the build or makes clocks */
    page_is_busy: boolean;
    /** The problem Generate would lead to */
    blocked_by: string | null;
    onRunningChange: (is_running: boolean) => void;
}

/** The card that compares the generator with Backward Scheduling alone. The comparison ends when the card goes. */
export function BackwardSchedulingComparison({ config, build_key, page_is_busy, blocked_by, onRunningChange }: BackwardSchedulingComparisonProps) {
    const { comparison, compare, cancel, clear, runner } = useComparison();
    const { state, generator, backward_scheduling, error } = comparison;
    const is_running = state === 'checking' || state === 'running';
    const headline = headlineOf(comparison);
    const announce = useAnnounce();
    const reason_id = useId();

    useLayoutEffect(() => clear, [build_key, clear]);
    useLayoutEffect(() => {
        if (!is_running) return;
        onRunningChange(true);
        return () => onRunningChange(false);
    }, [is_running, onRunningChange]);
    useEffect(() => { if (headline !== null) announce(headline); }, [headline, announce]);

    const no_run_yet = state === 'ready' || state === 'refused';
    const is_blocked = !is_running && !page_is_busy && blocked_by !== null;
    return <>
        <Panel title={TEXT.title} data-comparison="" sx={{ maxWidth: 760 }} help={{ label: TEXT.about, content: TEXT.help }}
            // one button whatever it does, so that it keeps the keyboard focus
            actions={<Tooltip title={is_blocked ? blocked_by : ''} arrow describeChild>
                {/* a disabled button fires no events, so the tooltip listens on the wrapper */}
                <span>
                    <Button size="small" variant={no_run_yet ? 'contained' : 'outlined'} color={is_running ? 'inherit' : 'primary'}
                        disabled={!is_running && (page_is_busy || is_blocked)} aria-describedby={is_blocked ? reason_id : undefined}
                        onClick={() => { if (is_running) cancel(); else void compare(config); }}>
                        {is_running ? 'Cancel' : no_run_yet ? 'Compare' : TEXT.compareAgain}
                    </Button>
                    {/* the tooltip's words for a screen reader, which does not reach the tooltip of a disabled button */}
                    {is_blocked && <span id={reason_id} hidden>{blocked_by}</span>}
                </span>
            </Tooltip>}>
            {state === 'ready' && <Typography variant="body2">{TEXT.intro}</Typography>}
            {state === 'refused' && <Alert severity="error"><CheckErrorAlert embedded message={error} counts={config.setpoint.counts} /></Alert>}
            {state === 'failed' && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
            {!no_run_yet && <>
                {headline !== null && <Typography variant="subtitle1" component="p" sx={{ fontWeight: 700, mb: 0.5 }}>{headline}</Typography>}
                {is_running && <LinearProgress aria-label={TEXT.progress} sx={{ mb: 1 }} />}
                <DataTable label={TEXT.table} min_width={460} rows={rows()} rowKey={row => row.name} columns={[
                    { header: '', cell: row => row.name, row_header: true },
                    { header: GENERATOR, cell: row => row.value(generator, is_running), align: 'right' },
                    { header: BACKWARD_SCHEDULING, cell: row => row.value(backward_scheduling, is_running), align: 'right' },
                ]} />
                {state === 'done' && backward_scheduling.reason !== null
                    && <Typography variant="body2" color="textSecondary" sx={{ mt: 1 }}>{backward_scheduling.reason}</Typography>}
            </>}
        </Panel>
        {runner}
    </>;
}
