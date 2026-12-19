import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Paper, Typography } from '@mui/material';
import type { KeplerCard } from '../hooks/useKepler';

const messages = {
    ready: '', pending: 'Checking a Kepler proposal…', cancelled: 'Comparison cancelled.',
    disabled: 'Kepler verification is unavailable in this build.',
    unsupported: 'Kepler does not support this build.', ambiguous: 'The inserter roles are ambiguous.',
    rate: 'The rate is unsupported.', service: 'Service requirements were not met.',
    arithmetic: 'The timing could not be calculated.', period: 'The period did not match.',
    routing: 'The proposed clock could not be routed.', budget: 'The verification limit was reached.',
    incomplete: 'Verification did not finish.', rejected: 'The proposed clock failed verification.',
    timeout: 'Comparison timed out.',
    stale: 'The comparison no longer matches this result.', engine: 'The comparison could not run.',
};

const decimal = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 5 });
function display(value?: number | null) {
    return value == null ? '—' : decimal.format(value);
}

function metrics(clock: KeplerCard['ordinary']) {
    return `${display(clock.rate)} items/s · ${clock.periodTicks ?? '—'} ticks · ${display(clock.wakesPerMinute)} wakes/min · ${display(clock.signalsPerMinute)} signals/min · ${clock.recoveryTicks ?? '—'} recovery ticks`;
}

export function KeplerComparison({ card }: { card: KeplerCard }) {
    const pending = card.status === 'pending';
    const compare = useRef<HTMLButtonElement>(null);
    const cancel = useRef<HTMLButtonElement>(null);
    const [download, setDownload] = useState('');
    const was_pending = useRef(false);
    useLayoutEffect(() => {
        if (pending) cancel.current?.focus();
        // Removing a focused Cancel returns focus to the body. Leave other controls alone.
        else if (was_pending.current && document.activeElement === document.body) compare.current?.focus();
        was_pending.current = pending;
    }, [pending]);
    return <Paper component="section" aria-label="Kepler comparison" sx={{ p: 2, mb: 2 }}>
        <Button ref={compare} disabled={pending} onClick={card.compare}>Compare Kepler</Button>
        {pending && <Button ref={cancel} onClick={card.cancel}>Cancel comparison</Button>}
        <div role="status" aria-atomic="true">
            {card.status === 'verified' ? <>
                <Typography>Kepler verified · {card.result.comparison === 'tie' ? 'Tied' : card.result.comparison === 'better' ? 'Kepler preferred' : 'Ordinary clock preferred'}</Typography>
                <Typography>Ordinary · {metrics(card.ordinary)}</Typography>
                <Typography>Kepler · {metrics({ ...card.result, rate: 60 * card.result.delivered / card.result.periodTicks })}</Typography>
                <Typography>Recovery can permit short bins.</Typography>
                {download === card.result.ref.requestId && 'Download requested for kepler-clock.txt.'}
            </> : messages[card.status]}
        </div>
        {card.status === 'verified' && card.exportClock &&
            <Button onClick={() => { if (card.exportClock?.()) setDownload(card.result.ref.requestId); }}>Export Kepler clock</Button>}
    </Paper>;
}
