import type { Config } from 'clock-generator/browser';
import { canRecommendClock, combineClockAlternativeRuns } from 'clock-generator/light';
import type { ClockAlternativeView } from '../worker/types';
import type { TargetCounts } from './targetCounts';

/** What the selection rule is given by the config a generation ran with */
export interface PickRule {
    /** "Search for fewer wake-ups": the slower searches ran whether they were needed or not */
    searched_for_fewer_wake_ups: boolean;
}

/** The fields of a clock the recommendation is worked out from, so the tests need not build a whole view */
type PickableClock = Pick<ClockAlternativeView, 'id' | 'verdict' | 'ranking' | 'beltLabel' | 'deadlockRisk' | 'inserterWindowCount'> & Partial<Pick<ClockAlternativeView, 'checkedLanes' | 'outputSwingQualified'>> & {
    assessment: Pick<ClockAlternativeView['assessment'], 'items_per_second'> & Partial<Pick<ClockAlternativeView['assessment'], 'start_dependence' | 'disturbance_trial' | 'shared_lane_losses'>>;
    /** What the rate counts, which the sentences say in their words: none is the item made */
    counts?: TargetCounts;
};

/** A row of the clock table: the clock, its index in the list, which selecting it goes by, and its rank (1 first) */
interface ClockRow<T> {
    alternative: T;
    index: number;
    rank: number;
}

export function pickRuleOf(config: Config): PickRule {
    return {
        searched_for_fewer_wake_ups: config.overrides?.search_for_fewer_wake_ups === true,
    };
}

/**
 * Index of the clock the selection rule picks from `alternatives`: what the engine selects for the same clocks, worked
 * out with its own function over one run. Null when there are none.
 */
export function recommendedIndexOf(alternatives: (Pick<PickableClock, 'ranking' | 'outputSwingQualified'> & { id?: string })[]): number | null {
    const eligible = alternatives.flatMap((clock, index) => canRecommendClock(clock.id) ? [{ ...clock, index }] : []);
    if (eligible.length === 0) {
        return null;
    }
    const ranked = combineClockAlternativeRuns([{ signature: 'recommended', alternatives: eligible }], it => it.ranking);
    const index = ranked.order.find(index => eligible[index].outputSwingQualified === true) ?? ranked.selected_index;
    return eligible[index].index;
}

/**
 * The clocks in the engine's order, as indexes into `alternatives`: the recommended clock first. The clocks are the
 * worker's combination of every run so far, in the order it lists them, so ranking them as one run gives the order of
 * that combination.
 */
export function rankOrderOf(alternatives: Pick<PickableClock, 'ranking'>[]): number[] {
    return combineClockAlternativeRuns([{ signature: 'ranked', alternatives }], it => it.ranking).order;
}

/**
 * The order of the clock table's rows while a run adds clocks, as the ids of the clocks: the order it held, of the clocks
 * still there, then the clocks that arrived since, by their ranks. A table that holds nothing yet holds the clocks there by
 * their ranks. The worker lists the clocks by their task, so a clock that arrives can move the index of every other one.
 */
export function heldOrderOf(held: readonly string[], alternatives: Pick<ClockAlternativeView, 'id' | 'ranking'>[]): string[] {
    const ranked = rankOrderOf(alternatives).map(index => alternatives[index].id);
    const there = new Set(ranked);
    const kept = held.filter(id => there.has(id));
    const kept_ids = new Set(kept);
    return [...kept, ...ranked.filter(id => !kept_ids.has(id))];
}

/**
 * The rows of the clock table in two groups, the stable clocks (`isStable`), then the others under a divider, each row
 * with its rank in the engine's order and each group sorted by it, so the ranks run straight through both groups. While
 * a run adds clocks, each group is in the `held` order (heldOrderOf) and each row shows its rank so far.
 */
export function partitionClockRows<T extends Pick<ClockAlternativeView, 'id' | 'ranking'>>(
    alternatives: T[],
    options: {
        /** The Status column says Stable */
        isStable: (alternative: T) => boolean;
        /** While a run adds clocks: the order of the rows, by clock id; a clock it does not name comes after, by rank */
        held?: readonly string[];
    },
): { stable: ClockRow<T>[]; unstable: ClockRow<T>[] } {
    const ranked = rankOrderOf(alternatives).map((index, at) => ({ alternative: alternatives[index], index, rank: at + 1 }));
    const { held } = options;
    const placeOf = (order: readonly string[], id: string) => {
        const at = order.indexOf(id);
        return at === -1 ? order.length : at;
    };
    // a stable sort: the clocks the order does not name keep their ranks' order
    const rows = held === undefined ? ranked : [...ranked].sort((a, b) => placeOf(held, a.alternative.id) - placeOf(held, b.alternative.id));
    return {
        stable: rows.filter(({ alternative }) => options.isStable(alternative)),
        unstable: rows.filter(({ alternative }) => !options.isStable(alternative)),
    };
}
