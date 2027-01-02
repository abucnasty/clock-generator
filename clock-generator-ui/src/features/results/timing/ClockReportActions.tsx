import { Box, Button, Typography } from '@mui/material';
import { useState } from 'react';
import type { Config } from 'clock-generator/browser';
import { useGameNames } from '@/hooks/useGameNames';
import { makesText, statusOf } from '@/utils/clockSummary';
import { diagnosticsNoteOf } from '@/utils/diagnostics';
import { downloadText } from '@/utils/downloadText';
import { textPartsOf } from '@/utils/missedSwings';
import { copiesText, formatNumberText, secondsText } from '@/utils/numberText';
import { UNCLOCKED_RECOVERY_UNAVAILABLE } from '@/utils/rateWarning';
import { sharedBuildSummary } from '@/utils/shareLink';
import { strategyNameOf } from '@/utils/strategyNames';
import { windowCycleTicksOf } from '@/utils/swingCounts';
import { rateVerbs } from '@/utils/targetCounts';
import type { TestBox } from '@/utils/testPipeline';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { longerCheckDisplayOf } from '../rankingModelDisplay';

interface ReportProps {
    clock: ClockAlternativeView;
    config: Config | null;
    tests: readonly TestBox[];
    recovery_detail: string;
}

/** Only the selected clock and the build it was generated for, even when comparing clocks. */
function reportText({ clock, config, tests, recovery_detail }: ReportProps, { nameIdsIn, itemLabel, recipeLabel }: ReturnType<typeof useGameNames>) {
    const status = statusOf(clock);
    const period = windowCycleTicksOf(clock);
    const rate = makesText(clock, clock.copies);
    const cause = clock.checkedLanes?.cause;
    const lines = [
        'Factorio Clock Generator',
        config ? sharedBuildSummary(config, itemLabel) : copiesText(clock.copies),
        ...(config?.machines ?? []).map(machine => `Machine ${machine.id} · ${recipeLabel(machine.recipe)}`),
        '',
        strategyNameOf(clock),
        [status.text, status.detail, status.proof?.text].filter(Boolean).join(' · '),
        [`${rateVerbs(clock.counts).title} ${rate.value}`, rate.sub].filter(Boolean).join(' · '),
        `Period · ${formatNumberText(period, { max_decimals: 2 })} ticks (${secondsText(period)})`,
        '',
        'Checks',
        ...tests.flatMap(box => [`${box.name}: ${box.result}. ${box.detail}`, ...(box.counts ?? [])]),
    ];
    const longer = longerCheckDisplayOf(clock);
    if (longer) lines.push(longer.header_label);
    if (recovery_detail === UNCLOCKED_RECOVERY_UNAVAILABLE) lines.push(recovery_detail);
    if (cause) lines.push('', 'Shared lanes', ...textPartsOf(cause));
    for (const insight of clock.insights) {
        if (insight.scope !== 'clock') continue;
        const note = insight.id === 'unstable' ? diagnosticsNoteOf(insight, status.kind === 'oscillates') : insight;
        lines.push('', [`${note.title}.`, note.what, note.why, note.explanation].filter(Boolean).join(' '));
    }
    return lines.map(nameIdsIn).join('\n') + '\n';
}

export function ClockReportActions(props: ReportProps) {
    const labels = useGameNames();
    const [feedback, setFeedback] = useState('');
    const copy = async () => {
        const report = reportText(props, labels);
        try {
            await navigator.clipboard.writeText(report);
            setFeedback('Report copied');
        } catch {
            setFeedback('Could not copy. Download the text file instead.');
        }
    };
    return <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 1 }}>
        <Typography role="status" variant="caption" color="textSecondary">{feedback}</Typography>
        <Button color="inherit" sx={{ textTransform: 'none' }} onClick={copy}>Copy report</Button>
        <Button color="inherit" sx={{ textTransform: 'none' }}
            onClick={() => downloadText(reportText(props, labels), 'clock-report.txt', 'text/plain;charset=utf-8')}>
            Download .txt
        </Button>
    </Box>;
}
