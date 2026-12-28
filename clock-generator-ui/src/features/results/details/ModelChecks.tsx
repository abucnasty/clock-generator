import { Typography } from '@mui/material';
import type { ReactNode } from 'react';
import type { SwingBackoffReport } from 'clock-generator/browser';
import type { ClockAlternativeView, GenerationAssumptions } from '@/worker/resultTypes';
import { Disclosure } from '@/controls/Disclosure';
import { LONGER_RUN_WITHOUT_ANSWER, START_LIMITS, modeledDetails, modeledStartText, phaseChecksText, startCheckSummary } from '@/utils/modelAssumptions';
import { useGameNames } from '@/hooks/useGameNames';
import { useJudgedStart } from '@/hooks/useJudgedStart';
import { formatNumberText } from '@/utils/numberText';
import { useBuildSection } from '@/hooks/useBuildSection';
import { SwingBackoffReportDisplay } from './SwingBackoffReportDisplay';

export function ModelChecks({ selected, generation, assumptions, swing_backoff_report = null }: {
    selected: ClockAlternativeView;
    generation: GenerationAssumptions | null;
    assumptions: ReactNode;
    swing_backoff_report?: SwingBackoffReport | null;
}) {
    const { itemLabel, recipeLabel } = useGameNames();
    const judged_start = useJudgedStart();
    const [assumptions_open, setAssumptionsOpen] = useBuildSection('model-assumptions');
    return <Disclosure summary="Model and tested starts" open={assumptions_open} onToggle={setAssumptionsOpen} sx={{ mt: 1, overflowWrap: 'anywhere' }} data-model-assumptions="">
        <Typography variant="body2" sx={{ mt: 1 }}>{modeledStartText(judged_start)}</Typography>
        <Typography variant="body2" sx={{ mt: 1 }}>{startCheckSummary([selected], generation)}</Typography>
        {modeledDetails(selected, itemLabel, recipeLabel).map(line => <Typography key={line} variant="body2" sx={{ mt: 1 }}>{line}</Typography>)}
        <Typography variant="body2" sx={{ mt: 1 }}>{phaseChecksText(selected.asBuilt?.start_phases_checked)}</Typography>
        {selected.assessment.longer_run?.answer === 'none' && <Typography variant="body2" sx={{ mt: 1 }}>{LONGER_RUN_WITHOUT_ANSWER}</Typography>}
        {selected.assessment.start_dependence?.starts.map(start => <Typography key={start.id} variant="body2" sx={{ mt: 0.5 }}>
            {start.label}: {start.reaches_target ? 'reaches target' : 'does not reach target'}{start.output_items_per_window_cycle === null ? '; steady-state rate unavailable' : `; ${formatNumberText(start.output_items_per_window_cycle)} items per period`}.
        </Typography>)}
        <Typography variant="body2" sx={{ mt: 1 }}>{START_LIMITS}</Typography>
        {assumptions}
        <SwingBackoffReportDisplay report={swing_backoff_report} shows="succeeded" counts={selected.counts} />
    </Disclosure>;
}
