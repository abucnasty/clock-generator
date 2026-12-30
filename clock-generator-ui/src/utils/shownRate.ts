import type { ClockAlternativeView } from '@/worker/resultTypes';

/** The fields of a clock its shown rate is read from */
export type RatedClock = {
    assessment: Pick<ClockAlternativeView['assessment'], 'items_per_second'> & Partial<Pick<ClockAlternativeView['assessment'], 'shared_lane_losses'>>;
} & Partial<Pick<ClockAlternativeView, 'checkedLanes'>>;

/**
 * The rate a page shows for a clock, for all its copies: on a clock with a loss on a lane its copies share, what the
 * output inserters of all the copies put down in the run of the copies (`checked_lanes.copies_made`); on any other clock,
 * and where the result has no such rate, its rate in the clock-only run (`assessment.items_per_second`). Every place that
 * shows a clock's rate reads this, and what it says of the setpoint reads `shownOffTargetOf`. The ranking and the target
 * read the assessment.
 */
export function shownRateOf(clock: RatedClock): number {
    const made = clock.checkedLanes?.copies_made;
    return (clock.assessment.shared_lane_losses?.length ?? 0) > 0 && made !== undefined ? made.items_per_second : clock.assessment.items_per_second;
}

/** How far the shown rate (shownRateOf) is off the target; without a rate of all the copies, the ranking's own figure */
export function shownOffTargetOf(clock: RatedClock & Pick<ClockAlternativeView, 'ranking'>): number {
    return clock.ranking.rate_off_target + (shownRateOf(clock) - clock.assessment.items_per_second);
}

/**
 * The clock has no enable windows and its run was not checked as built: its rate is then the planning run's, not the
 * unclocked run's, so no display gives it
 */
export function rateNotChecked(clock: Pick<ClockAlternativeView, 'ranking'> & Partial<Pick<ClockAlternativeView, 'asBuilt'>>): boolean {
    return clock.ranking.no_enable_windows === true && clock.asBuilt === null;
}

/**
 * The smallest distance from the target rate that names a clock by its rate, as the Copy button's "below target"
 * (1.14): less than this prints as the target itself at two decimals.
 */
export const MIN_OFF_TARGET = 0.005;

export const isOffTarget = (clock: Pick<ClockAlternativeView, 'ranking'>) => Math.abs(clock.ranking.rate_off_target) >= MIN_OFF_TARGET;

/** What the engine says of a clock at the setpoint that it does not count as stable only because a container of the build may fill */
export const containerDeadlockRiskOf = (clock: Pick<ClockAlternativeView, 'ranking'> & Partial<Pick<ClockAlternativeView, 'asBuilt'>>): string | undefined =>
    isOffTarget(clock) ? undefined : clock.asBuilt?.container_deadlock_risk;
