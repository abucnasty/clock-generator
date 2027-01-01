import { Alert, Box, Button, CircularProgress, Tooltip, Typography } from '@mui/material';
import { ticksText } from '@/utils/ruleTiming';
import { rateDecimal } from 'clock-generator/light';
import { useState } from 'react';
import type { ValidationState } from '../simulationWorkerState';
import { CHECK_TEXT, type CheckStatus } from '@/utils/checkThenGenerate';
import { ELEMENT_IDS, type Problem } from '@/utils/firstProblem';
import { formatNumberText } from '@/utils/numberText';
import { machineSwingsText } from '@/utils/swingCounts';
import { TransferPlanPanel } from '@/components/TransferPlanPanel';

const TICKS_PER_SECOND = 60;

interface CheckPlanSectionProps {
    validation: ValidationState;
    check_status: CheckStatus;
    /** A check or a generation is running */
    busy: boolean;
    onCheckOnly: () => void;
    /** The workflow bar's note: where Check only goes instead of checking; null when it checks */
    note: Problem | null;
    /** True in the Layout view, where there is no Build check panel */
    in_layout?: boolean;
}

/**
 * The transfer plan of the last check, in Advanced: the swings of each inserter and the items of each drill each period. Any check makes
 * it, Generate's or Check only's; an edit since marks it out of date.
 */
export function CheckPlanSection({
    validation,
    check_status,
    busy,
    onCheckOnly,
    note,
    in_layout = false,
}: CheckPlanSectionProps) {
    // the check whose plan was last shown, kept on screen while a check runs again: the page does not jump. A replaced build has none
    const current = validation.status === 'valid' ? validation : validation.status === 'none' ? null : undefined;
    const [last_check, setLastCheck] = useState<Extract<ValidationState, { status: 'valid' }> | null>(current ?? null);
    if (current !== undefined && current !== last_check) {
        setLastCheck(current);
    }
    const running = check_status === 'running';
    const checking_row = (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
            <CircularProgress size={16} color="inherit" aria-hidden />
            <Typography variant="body2">{CHECK_TEXT.checking}</Typography>
        </Box>
    );
    if (running && !last_check) {
        return checking_row;
    }
    if (check_status === 'invalid') {
        return <Typography variant="body2" color="textSecondary">{in_layout ? CHECK_TEXT.layoutPlanFailed : CHECK_TEXT.planFailed}</Typography>;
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
    const checked = running ? last_check : validation.status === 'valid' ? validation : null;
    if (!checked) {
        return null;
    }
    const plan = checked.validation;
    const { items_per_second, copies } = checked.config.setpoint;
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
                        {`Period: ${ticksText(plan.window_cycle_ticks)} ticks. `}
                        {is_fluid ? `The output is a fluid, so no output inserter swings. ${copies === 1 ? 'The build' : 'Each copy'} makes `
                            + `${formatNumberText(rateDecimal(items_per_second) / copies * plan.window_cycle_ticks / TICKS_PER_SECOND)} of it in a period.`
                            : plan.even_output_swings === undefined ? 'The transfer plan gives the swings of each inserter and the items of each drill. '
                                + 'Generating may still use fewer swings if this plan does not hold the rate.'
                            : `${machineSwingsText(plan.even_output_swings, plan.used_lcm, plan.counts)}, shared equally across `
                            + `${plan.counts === 'destroyed' ? 'the inserters that bring the item in' : 'its output inserters'}. `
                            + 'Generating may still use fewer swings in a row if this count does not hold the rate.'}
                    </Alert>
                )}
                <TransferPlanPanel transfer_plan={plan.transfer_plan} parts={plan.used_lcm} />
            </Box>
        </>
    );
}
