import { Alert, Box, Button, CircularProgress, Tooltip, Typography } from '@mui/material';
import { ticksText } from '@/utils/ruleTiming';
import type { ConfigValidation } from 'clock-generator/browser';
import { useState } from 'react';
import type { ValidationState } from '../simulationWorkerState';
import { CHECK_TEXT, type CheckStatus } from '@/utils/checkThenGenerate';
import { ELEMENT_IDS, type Problem } from '@/utils/firstProblem';
import { HANDS_TEXT } from '@/utils/targetCounts';
import { swingCountText } from '@/utils/swingCounts';
import { TransferPlanPanel } from '@/components/TransferPlanPanel';

interface CheckPlanSectionProps {
    validation: ValidationState;
    check_status: CheckStatus;
    /** A check or a generation is running */
    busy: boolean;
    onCheckOnly: () => void;
    /** The workflow bar's note: where Check only goes instead of checking; null when it checks */
    note: Problem | null;
}

/**
 * The swing plan of the last check, in Advanced: how many swings each inserter makes each output cycle. Any check makes
 * it, Generate's or Check only's; an edit since marks it out of date.
 */
export function CheckPlanSection({
    validation,
    check_status,
    busy,
    onCheckOnly,
    note,
}: CheckPlanSectionProps) {
    // the plan last shown, kept on screen while a check runs again: the page does not jump. A replaced build has none
    const current = validation.status === 'valid' ? validation.validation : validation.status === 'none' ? null : undefined;
    const [last_plan, setLastPlan] = useState<ConfigValidation | null>(current ?? null);
    if (current !== undefined && current !== last_plan) {
        setLastPlan(current);
    }
    const running = check_status === 'running';
    const checking_row = (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
            <CircularProgress size={16} color="inherit" aria-hidden />
            <Typography variant="body2">{CHECK_TEXT.checking}</Typography>
        </Box>
    );
    if (running && !last_plan) {
        return checking_row;
    }
    if (check_status === 'invalid') {
        return <Typography variant="body2" color="textSecondary">{CHECK_TEXT.planFailed}</Typography>;
    }
    if (!running && validation.status !== 'valid') {
        // never checked, the build was replaced, or a failed check is out of date: there is no plan to show
        return (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <Typography variant="body2" color="textSecondary">{CHECK_TEXT.planEmpty}</Typography>
                {/* like the bar's Check only: with a problem in the build it says the problem, and goes to the bar's note */}
                <Tooltip title={note?.text ?? CHECK_TEXT.checkOnlyTooltip} arrow describeChild>
                    {/* a disabled button fires no events, so the tooltip listens on the wrapper */}
                    <span>
                        <Button
                            variant="text"
                            size="small"
                            onClick={onCheckOnly}
                            disabled={busy}
                            aria-describedby={note ? ELEMENT_IDS.blockReason : undefined}
                        >
                            {CHECK_TEXT.checkOnly}
                        </Button>
                    </span>
                </Tooltip>
            </Box>
        );
    }
    const is_out_of_date = check_status === 'out-of-date';
    // The last plan stays readable while checking.
    const plan = running ? last_plan : validation.status === 'valid' ? validation.validation : null;
    if (!plan) {
        return null;
    }
    // only a fluid leaves its machines with no swing: any other setpoint is planned with one or more
    const is_fluid = plan.output_swings_per_cycle === 0;
    return (
        <>
            {running ? checking_row : is_out_of_date ? (
                // not an alert: it follows every edit, and is not news to read out
                <Alert severity="warning" role="none" sx={{ mb: 1 }}>{CHECK_TEXT.planOutOfDate}</Alert>
            ) : null}
            {/* Old values remain available to read and scroll. */}
            <Box aria-busy={running || undefined}>
                {!is_out_of_date && (
                    // not an alert: the check's result is read out once, from the workflow bar
                    <Alert severity="success" role="none" sx={{ mb: 1 }}>
                        {is_fluid ? `The output is a fluid, so no output inserter swings. An output cycle has ${ticksText(plan.cycle_ticks)} ticks`
                            : plan.counts === 'destroyed' ? HANDS_TEXT.plan(plan.output_swings_per_cycle, plan.cycle_ticks)
                            : <>
                                Each output machine has {swingCountText(plan.output_swings_per_cycle, { kind: 'output cycle', ticks: plan.cycle_ticks }, 'output swing')},
                                {' '}shared equally across its output inserters</>}
                        , and the {plan.used_lcm === 1 ? 'window cycle time is' : 'clock repeats every'}{' '}
                        {ticksText(plan.window_cycle_ticks)} ticks ({plan.used_lcm} output
                        cycle{plan.used_lcm === 1 ? '' : 's'}).
                        {!is_fluid && ` Generating may still use fewer ${plan.counts === 'destroyed' ? 'hands' : 'swings'} if this count does not hold the rate.`}
                    </Alert>
                )}
                <TransferPlanPanel transfer_plan={plan.transfer_plan} />
            </Box>
        </>
    );
}
