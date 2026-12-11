import type { ClockAlternativeView } from '../worker/types';
import { STALE_COPY_LABEL } from './resultsStaleness';
import { shownRateOf } from './shownRate';
import { sentenceFigure, sentencePercent } from './numberText';
import { rateNotChecked } from './clockSummary';

/**
 * The smallest shortfall a Copy button names. A clock less than this under the target prints as the target itself at
 * two decimals, and "240/s, below target" would read as nonsense.
 */
const MIN_SHORTFALL = 0.005;

const COPY_BLUEPRINT_LABEL = 'Copy blueprint';

/** Label of every Copy button while a generation is still making clocks */
const COPY_CURRENT_BEST_LABEL = 'Copy current best';

/** Tooltip of the Copy buttons while a generation is still making clocks */
export const COPY_CURRENT_BEST_TOOLTIP = 'More clocks are still being made. This copies the best one so far.';

/** The causes a clock does not recover from, in a sentence part: "coal stops arriving, or after iron plate is not taken away" */
export function lossesOf(alternative: Pick<ClockAlternativeView, 'assessment'>): string {
    return alternative.assessment.disturbance_trial?.broken_by.join(', or after ') ?? '';
}

/**
 * The sentence for the losses that were not tried because the clock already failed one, to follow another sentence
 * (" Not tried, since one failure is enough: coal stops arriving, iron plate is not taken away."); empty when all were tried
 */
export function notTriedOf(alternative: Pick<ClockAlternativeView, 'assessment'>): string {
    const notTried = alternative.assessment.disturbance_trial?.not_tried ?? [];
    return notTried.length === 0 ? '' : ` Not tried, since one failure is enough: ${notTried.join(', ')}.`;
}

/**
 * What to tell whoever copies the blueprint of a clock: that it does not hold the target rate, as happens when no
 * clock does and the one nearest to it is selected; that it holds it and does not recover after a supply
 * stop or an output blockage; and that its build has a deadlock risk, with the two inserters that share an item. Null for a stable clock
 * at the target rate on a build without the risk.
 */
export function rateWarningOf(
    alternative: (Pick<ClockAlternativeView, 'verdict' | 'assessment' | 'ranking' | 'deadlockRisk' | 'checkedLanes'> & Partial<Pick<ClockAlternativeView, 'asBuilt'>>) | undefined,
): string | null {
    if (!alternative) {
        return null;
    }
    const of_the_clock = clockWarningOf(alternative);
    return [of_the_clock, alternative.deadlockRisk].filter(part => part !== null).join(' ') || null;
}

/** The engine's note on a build with a deadlock risk (its insight), whose What names the two inserters and the machine */
const DEADLOCK_RISK_NOTE = 'deadlock-risk';

/**
 * What the card and the install dialog warn of: as rateWarningOf, with the deadlock risk said as "Deadlock risk:" and the
 * sentences that name the two inserters and the machine (the What of the engine's note on the risk). The note under
 * "About this build" keeps how a deadlock comes about. A result without that note keeps the engine's whole text.
 */
export function cardWarningOf(
    alternative: (Pick<ClockAlternativeView, 'verdict' | 'assessment' | 'ranking' | 'deadlockRisk' | 'checkedLanes' | 'insights'> & Partial<Pick<ClockAlternativeView, 'asBuilt'>>) | undefined,
): string | null {
    if (!alternative) {
        return null;
    }
    const note = alternative.deadlockRisk === null ? undefined : alternative.insights.find(insight => insight.id === DEADLOCK_RISK_NOTE);
    const deadlock = note === undefined ? alternative.deadlockRisk : `Deadlock risk: ${note.what}`;
    return [clockWarningOf(alternative), deadlock].filter(part => part !== null).join(' ') || null;
}

function clockWarningOf(
    alternative: Pick<ClockAlternativeView, 'verdict' | 'assessment' | 'ranking' | 'checkedLanes'> & Partial<Pick<ClockAlternativeView, 'asBuilt'>>,
): string | null {
    const warnings: string[] = [];
    if (alternative.assessment.start_dependence?.verdict === 'start-dependent') {
        warnings.push('This clock depends on how it is started: it reaches the setpoint from some sampled starts and reaches a different steady state from others. See Model and tested starts.');
    } else if (alternative.assessment.start_dependence?.verdict === 'unstable') {
        warnings.push('This clock did not reach the setpoint from any sampled start.');
    }
    if (alternative.assessment.disturbance_trial?.survives === false || alternative.verdict === 'no recovery') {
        const losses = lossesOf(alternative);
        warnings.push(losses
            ? `This clock has no recovery: after ${losses} for a while, the build does not go back to its rate by itself in the simulator.${notTriedOf(alternative)}`
            : alternative.assessment.disturbance_trial === null
                ? 'No usable recovery result is available for this clock.'
                : 'Recovery could not be assessed: the simulator baseline for the loss trials was off its expected output.');
    }
    // the rate the page shows (shownRateOf); the target is the assessment's rate less how far it is off it
    const items_per_second = shownRateOf(alternative);
    const target = alternative.assessment.items_per_second - alternative.ranking.rate_off_target;
    const unit = alternative.assessment.product_kind === 'fluid' ? ' fluid/s' : '/s';
    const runsFast = alternative.ranking.runs_fast;
    // the rate of a clock with no enable windows whose run was not checked is the planning run's: not given
    if (rateNotChecked({ ranking: alternative.ranking, asBuilt: alternative.asBuilt })) {
        // no rate sentence
    } else if (runsFast !== undefined) {
        warnings.push(`This clock’s window cycle time is rounded down to whole ticks, so it runs ${sentencePercent(runsFast)} fast: `
            // to three decimals: a rate 0.1% fast prints as the target at two
            + `${Number(items_per_second.toFixed(3))}${unit} for the ${Number(target.toFixed(3))}${unit} requested, `
            + 'within the 0.1% a rounded clock may run and what the machines can make.');
    } else if (alternative.ranking.stable_above_target === true) {
        warnings.push(`This clock runs over the setpoint: ${sentenceFigure(items_per_second)}${unit} for the ${sentenceFigure(target)}${unit} requested, `
            + `${sentencePercent(alternative.ranking.rate_off_target / target)} over, in the simulator.`);
    } else if (Math.abs(alternative.ranking.rate_off_target) >= MIN_SHORTFALL) {
        warnings.push(`This clock’s output rate differs from the setpoint: it runs at ${sentenceFigure(items_per_second)}${unit}; requested `
            + `${sentenceFigure(target)}${unit} in the simulator.`);
    }
    if (alternative.assessment.holds === false) {
        // at the setpoint, a clock whose status is Oscillates (outputTermOf: the engine's reason `oscillation`) says what it means
        const oscillates = alternative.asBuilt?.output_reason?.code === 'oscillation' && Math.abs(alternative.ranking.rate_off_target) < MIN_SHORTFALL
            && (alternative.assessment.shared_lane_losses?.length ?? 0) === 0;
        warnings.push(oscillates ? OSCILLATES_WARNING : 'This clock does not hold its expected output in the modeled clock checks.');
    }
    return warnings.join(' ') || null;
}

/** The line of a clock whose status is Oscillates, in place of the one of a clock that does not hold */
const OSCILLATES_WARNING = 'This clock makes the setpoint on average, but not in every window cycle.';

/** Whether a clock runs short of the target rate by enough to say so on the Copy button */
export function isBelowTarget(alternative: Pick<ClockAlternativeView, 'ranking'> | undefined): boolean {
    return alternative !== undefined
        && !alternative.ranking.meets_target_rate
        && alternative.ranking.rate_off_target <= -MIN_SHORTFALL;
}

/**
 * What the workflow bar's Copy button says when it has not just been used: "Copy old clock…" while the clocks are for
 * an earlier build; "Copy current best" while a generation is still making clocks; with the clock's own rate when it
 * runs short of the target ("Copy blueprint (192/s, below target)", "Copy current best (192/s, below target)"); and
 * "Copy blueprint" otherwise. The other warnings are shown by the button's colour, its icon and its tooltip.
 */
export function copyBlueprintLabelOf(
    alternative: Pick<ClockAlternativeView, 'assessment' | 'ranking' | 'checkedLanes'> | undefined,
    stale: boolean,
    running = false,
): string {
    if (stale) {
        return STALE_COPY_LABEL;
    }
    const label = running ? COPY_CURRENT_BEST_LABEL : COPY_BLUEPRINT_LABEL;
    if (alternative && isBelowTarget(alternative)) {
        const unit = alternative.assessment.product_kind === 'fluid' ? ' fluid/s' : '/s';
        return `${label} (${sentenceFigure(shownRateOf(alternative))}${unit}, below setpoint)`;
    }
    return label;
}
