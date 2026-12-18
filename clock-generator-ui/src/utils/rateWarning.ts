import { SHORT_PERIOD_CLOCK_ID } from 'clock-generator/light';
import type { ClockAlternativeView } from '../worker/types';
import { STALE_COPY_LABEL } from './resultsStaleness';
import { shownRateOf } from './shownRate';
import { formatRateText, formatRateValue, sentencePercent } from './numberText';
import { rateNotChecked } from './clockSummary';

/**
 * The smallest shortfall a Copy button names. A clock less than this under the target prints as the target itself at
 * two decimals, and "240/s, below target" would read as nonsense.
 */
const MIN_SHORTFALL = 0.005;

const COPY_BLUEPRINT_LABEL = 'Copy blueprint';

/** Label for copying the best ordinary clock while a generation is still making clocks */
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
    const not_tried = alternative.assessment.disturbance_trial?.not_tried ?? [];
    return not_tried.length === 0 ? '' : ` Not tried, since one failure is enough: ${not_tried.join(', ')}.`;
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

export const UNCLOCKED_RECOVERY_UNAVAILABLE = 'No usable recovery result is available for the unclocked run.';

/**
 * What the card and the install dialog warn of. On No clock, the card summary gives the rate comparison, so the alert
 * keeps only rate information missing from that summary. The deadlock risk is said as "Deadlock risk:" and the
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
    return [clockWarningOf(alternative, alternative.ranking.no_enable_windows === true), deadlock].filter(part => part !== null).join(' ') || null;
}

function clockWarningOf(
    alternative: Pick<ClockAlternativeView, 'verdict' | 'assessment' | 'ranking' | 'checkedLanes'> & Partial<Pick<ClockAlternativeView, 'asBuilt'>>,
    no_clock_card = false,
): string | null {
    const warnings: string[] = [];
    const run = no_clock_card ? 'The unclocked run' : 'This clock';
    if (alternative.assessment.start_dependence?.verdict === 'start-dependent') {
        warnings.push(`${run} depends on how it is started: it reaches the setpoint from some sampled starts and reaches a different steady state from others. See Model and tested starts.`);
    } else if (alternative.assessment.start_dependence?.verdict === 'unstable') {
        warnings.push(`${run} did not reach the setpoint from any sampled start.`);
    }
    if (alternative.assessment.disturbance_trial?.survives === false || alternative.verdict === 'no recovery') {
        const losses = lossesOf(alternative);
        warnings.push(losses
            ? `${run} has no recovery: after ${losses} for a while, the build does not go back to its rate by itself in the simulator.${notTriedOf(alternative)}`
            : alternative.assessment.disturbance_trial === null
                ? no_clock_card ? UNCLOCKED_RECOVERY_UNAVAILABLE : 'No usable recovery result is available for this clock.'
                : 'Recovery could not be assessed: the simulator baseline for the loss trials was off its expected output.');
    }
    // the rate the page shows (shownRateOf); the target is the assessment's rate less how far it is off it
    const items_per_second = shownRateOf(alternative);
    const { rate_off_target, runs_fast, stable_above_target } = alternative.ranking;
    const target = alternative.assessment.items_per_second - rate_off_target;
    const product_kind = alternative.assessment.product_kind;
    const show_rate_comparison = !no_clock_card || formatRateValue(items_per_second) !== formatRateValue(alternative.assessment.items_per_second);
    // the rate of a clock with no enable windows whose run was not checked is the planning run's: not given
    if (rateNotChecked({ ranking: alternative.ranking, asBuilt: alternative.asBuilt })) {
        // no rate sentence
    } else if (runs_fast !== undefined) {
        const rounding = no_clock_card
            ? 'The modeled cycle time is rounded down to whole ticks, so the unclocked run is'
            : 'This clock’s window cycle time is rounded down to whole ticks, so it runs';
        warnings.push(`${rounding} ${sentencePercent(runs_fast)} fast: `
            // to three decimals: a rate 0.1% fast prints as the target at two
            + `${formatRateText(items_per_second, { product_kind, max_decimals: 3 })} for the ${formatRateText(target, { product_kind, max_decimals: 3 })} requested, `
            + 'within the 0.1% a rounded clock may run and what the machines can make.');
    } else if (stable_above_target === true) {
        // The percentage still tells the reader about a gap that the summary prints as 0/s.
        if (show_rate_comparison || Math.abs(rate_off_target) < MIN_SHORTFALL) {
            warnings.push(`${run} runs over the setpoint: ${formatRateText(items_per_second, { product_kind })} for the ${formatRateText(target, { product_kind })} requested, `
                + `${sentencePercent(rate_off_target / target)} over, in the simulator.`);
        }
    } else if (show_rate_comparison && Math.abs(rate_off_target) >= MIN_SHORTFALL) {
        const scope = no_clock_card ? ' across all copies' : '';
        warnings.push(`${run}’s output rate${scope} differs from the setpoint: it runs at ${formatRateText(items_per_second, { product_kind })}; requested `
            + `${formatRateText(target, { product_kind })} in the simulator.`);
    }
    if (alternative.assessment.holds === false) {
        // at the setpoint, a clock whose status is Oscillates (outputTermOf: the engine's reason `oscillation`) says what it means
        const oscillates = alternative.asBuilt?.output_reason?.code === 'oscillation' && Math.abs(rate_off_target) < MIN_SHORTFALL
            && (alternative.assessment.shared_lane_losses?.length ?? 0) === 0;
        const checks = no_clock_card ? 'the simulator' : 'the modeled clock checks';
        const period = no_clock_card ? 'period measured by the simulator' : 'window cycle';
        warnings.push(oscillates
            ? `${run} makes the setpoint on average, but not in every ${period}.`
            : `${run} does not hold its expected output in ${checks}.`);
    }
    return warnings.join(' ') || null;
}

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
    alternative: Pick<ClockAlternativeView, 'assessment' | 'ranking' | 'checkedLanes'> & Partial<Pick<ClockAlternativeView, 'id'>> | undefined,
    stale: boolean,
    running = false,
): string {
    if (stale) {
        return STALE_COPY_LABEL;
    }
    if (alternative?.id === SHORT_PERIOD_CLOCK_ID) {
        return 'Copy blueprint (simulator only)';
    }
    const label = running ? COPY_CURRENT_BEST_LABEL : COPY_BLUEPRINT_LABEL;
    if (alternative && isBelowTarget(alternative)) {
        const product_kind = alternative.assessment.product_kind;
        return `${label} (${formatRateText(shownRateOf(alternative), { product_kind })}, below setpoint)`;
    }
    return label;
}
