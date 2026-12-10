import { whyNotStable, whyNotStableClockOf } from 'clock-generator/light';
import type { NotMadeClock, WhyNotStable, WhyNotStableCause } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/types';
import { laneCheckNotRunOf } from './clockSummary';

/** The heading of the card's note on why no clock is stable, by its cause */
export const WHY_NOT_STABLE_TITLE: Record<WhyNotStableCause, string> = {
    'taker order': 'Why no clock is stable: the order inserters take from one machine',
    'moving lane phases': 'Why no clock is stable: moving lane phases',
    'output chest full': 'Why no clock is stable: an output chest fills up',
    'export belt short': 'Why no clock is stable: an export belt gets too little',
    'results not taken out': 'Why no clock is stable: its results are not all taken out',
    'shared lane short': 'Why no clock is stable: a copy gets too few items from a shared lane',
    'join full': 'Why no clock is stable: a side belt is full at its join onto the output belt',
    'no recovery': 'Why no clock is stable: it has no recovery',
    'nothing holds': 'Why no clock is stable: nothing holds the rate',
};

/** The heading in place of the cause's, where the recommended clock's only loss on a shared lane is that its lanes were not checked */
const WHY_NOT_STABLE_NO_LANE_CHECK_TITLE = {
    missingFeature: 'Why no clock is stable: the generator cannot do the check of the shared lanes at this time',
    stopped: 'Why no clock is stable: the check of the shared lanes gave no result',
};

/**
 * The heading of the card's note on why no clock is stable: from the recommended clock's loss where its only loss on a shared
 * lane is that the lanes were not checked (`laneCheckNotRunOf`), as no copy was found short there; else by the cause. The
 * cause itself stays as the engine gives it.
 */
export function whyNotStableTitleOf(why: WhyNotStable, recommended: Pick<ClockAlternativeView, 'assessment'> | undefined): string {
    const notRun = recommended === undefined ? undefined : laneCheckNotRunOf(recommended);
    if (why.cause === 'shared lane short' && notRun) {
        return notRun.missingFeature ? WHY_NOT_STABLE_NO_LANE_CHECK_TITLE.missingFeature : WHY_NOT_STABLE_NO_LANE_CHECK_TITLE.stopped;
    }
    return WHY_NOT_STABLE_TITLE[why.cause];
}

/**
 * Why the recommended clock of a generation does not meet goal 1, in the words the engine's result gives it
 * (`why_not_stable`), worked out from the clocks as they are on screen; null when it does, or while there are none.
 * The target is the recommended clock's rate less how far it is off it, as every clock of a run has the same target.
 */
export function whyNotStableOf(
    alternatives: ClockAlternativeView[],
    recommendedIndex: number | null,
    notMade: NotMadeClock[],
): WhyNotStable | null {
    const recommended = recommendedIndex === null ? undefined : alternatives[recommendedIndex];
    if (!recommended) {
        return null;
    }
    const clocks = alternatives.map(clock => whyNotStableClockOf({ ...clock, as_built: clock.asBuilt, expected_output_items: clock.expectedOutputItems }));
    return whyNotStable(clocks, recommendedIndex!, {
        target_items_per_second: recommended.assessment.items_per_second - recommended.ranking.rate_off_target,
        not_made: notMade,
        ...(recommended.assumptions?.entityNames !== undefined && { entity_names: recommended.assumptions.entityNames }),
        ...(recommended.assumptions?.beltBufferChests !== undefined && { belt_buffer_chests: recommended.assumptions.beltBufferChests }),
    });
}
