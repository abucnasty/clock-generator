import type { BehindTarget } from './shared-lane-verdict-types';
import { RATE_GRAIN, behindKey, deliveredRunOf, rateBehind } from './shared-lane-verdict-runs';
import type { RunOfCopies, TargetRates } from './shared-lane-verdict-runs';

/**
 * `rateBehind` of a reading of the rate judge's run, counted from the first window cycle its first reading (`first`) judges.
 * A reading by itself is judged over the second half of its run, warm-up and repeat included, so a later one can cover as
 * many window cycles as the one before or fewer, and a loss that never stops does not grow between them. From one start,
 * each reading covers the ones before it and the window cycles since: a loss that goes on always grows, and one that has
 * stopped by the first reading adds nothing.
 */
export function rateBehindSince(first: RunOfCopies, run: RunOfCopies, rates: TargetRates): BehindTarget[] {
    return rateBehind(deliveredRunOf({ ...run, from: first.from }), rates);
}

/**
 * The machines and output inserters whose behind side grew from `before` to `after` by more than the grain, and that are
 * behind by more than the grain in `after`: the behind side only, so a machine that runs ahead as its stock fills never counts
 */
export function growing(before: readonly BehindTarget[], after: readonly BehindTarget[]): BehindTarget[] {
    const was = new Map(before.map(it => [behindKey(it), it.behind] as const));
    return after.filter(it => it.behind > RATE_GRAIN && it.behind - (was.get(behindKey(it)) ?? 0) > RATE_GRAIN);
}
