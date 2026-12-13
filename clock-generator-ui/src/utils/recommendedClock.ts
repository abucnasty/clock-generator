import type { Config } from 'clock-generator/browser';
import { combineClockAlternativeRuns, legacyRecoveryKey, nearerWithoutWindows, periodKey, recoveryKey, signalsKey } from 'clock-generator/light';
import type { ClockAlternativeView } from '../worker/types';
import { DEFAULT_JUDGED_START, startNameOf, type JudgedStart } from './judgedStart';
import { shownRateOf } from './shownRate';
import { sentenceFigure, sentencePercent } from './numberText';
import { rateVerbs, type TargetCounts } from './targetCounts';

/** What the selection rule is given by the config a generation ran with */
export interface PickRule {
    /** "Search for fewer wake-ups": the slower searches ran whether they were needed or not */
    searchedForFewerWakeUps: boolean;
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

/** Every user-facing string of the clock pick, in one place for the glossary */
export const RECOMMENDED_COPY = {
    chip: 'Recommended',
    chipWhileGenerating: 'Best so far',
    intro: 'Each clock was tested in the simulator. Select a row to show it in Selected clock above. Fewer wakeups are '
        + 'better: each one costs a little UPS.',
    backToRecommended: 'Back to recommended',
    backWhileGenerating: 'Back to best so far',
    unstableDivider: 'Clocks that are not Stable',
    /** The Rank column and its help, including the saved recovery fallback. */
    rank: 'Rank',
    rankLead: 'The clocks are ranked by these, in order. Each one decides only between clocks that are equal on the ones before it.',
    rankKeys: (start: JudgedStart) => [
        'It holds the setpoint and has recovery. On a build with a deadlock risk, it holds the setpoint. After these come '
            + 'clocks rounded to whole ticks that run at most 0.1% fast, then clocks whose recovery could not be tried, then '
            + 'stable clocks over the setpoint, then all other clocks.',
        'Of all other clocks, a clock with no enable windows comes after every clock with enable windows.',
        'It is nearer to the setpoint, over or under it.',
        `It holds its output from ${startNameOf(start)}.`,
        'It has fewer wakeups. On a build with a loop of machines, the average over 12 start points is compared. A count ranks ahead of a missing count.',
        'It has fewer signals. A count ranks ahead of a missing count.',
        'It goes back to its rate in fewer ticks after a supply stop or an output blockage. '
            + 'A recovery time in ticks ranks ahead of a saved cycle count. '
            + 'Fewer recovery cycles decide between saved clocks with only cycle counts. A saved count ranks ahead of missing recovery data.',
        'It has a shorter window cycle. A known cycle length ranks ahead of a missing one.',
        'It has fewer enable windows.',
    ],
    rankTie: 'Clocks that are equal on all nine keep the order they were made in.',
    rankFirst: 'Rank 1 is the recommended clock.',
    runSearched: 'The slower searches for fewer wakeups were run.',
    runSearchedWhenNeeded: 'The slower searches were only run if no other clock held the rate and had recovery, apart from the two that can still find fewer wakeups on a short clock.',
    provisional: 'More clocks are still being made, so this may change. ',
    stopped: 'You stopped this run early, so a better clock may not have been made yet. ',
    /**
     * The clocks the pick was compared with: those that hold the rate and recover, or on a build with a deadlock risk
     * those that hold the rate (the glossary's words, not the table's old "Stable")
     */
    contenders: (rate: string, deadlock: boolean, counts?: TargetCounts) =>
        deadlock ? `the clocks that hold ${rate}/s` : `the clocks that keep ${rateVerbs(counts).ing} ${rate}/s and go back to it after a stop`,
    fewestWakeUps: (contenders: string) => `Fewest wakeups of ${contenders}.`,
    fewestDeciders: (contenders: string) => `Fewest deciders of ${contenders}. This is the least wiring to do by hand.`,
    onlyContender: (rate: string, deadlock: boolean) =>
        deadlock ? `The only clock that holds ${rate}/s.` : `The only clock that holds ${rate}/s and has recovery.`,
    wakeUpsNotCounted: (contenders: string) => `Wakeups could not be counted for ${contenders}.`,
    tieOnWakeUps: (others: number) =>
        ` ${othersText(others)} on the earlier ranking rules, so the one with fewer enable windows was picked.`,
    tieOnWakeUpsUncounted: (others: number) =>
        ` ${othersText(others)} on the earlier ranking rules, so the enable window count decided. `
        + 'The ranking excludes the extra enable windows that only cut wakeups. The table includes them.',
    tieOnSignals: (others: number, wakeUpsCounted: boolean) =>
        ` ${othersText(others)} on ${wakeUpsCounted ? 'wakeups' : 'the earlier ranking rules'}, so the one with fewer signals was picked.`,
    tieOnRecordedSignals: ' The signal count decided. A count ranks ahead of a missing count.',
    tieOnRecovery: (others: number) =>
        ` ${othersText(others)} on the earlier ranking rules, so the one that goes back to its rate sooner after a supply stop or an output blockage was picked.`,
    tieOnRecordedRecovery: ' This clock has a recovery time in ticks. Rank compares these times first, with saved cycle counts and missing times after them.',
    tieOnSavedRecovery: ' This clock was picked by its fewer saved recovery cycles.',
    tieOnRecordedSavedRecovery: ' This clock has a saved recovery cycle count, which ranks ahead of missing recovery data.',
    tieOnPeriod: (others: number) =>
        ` ${othersText(others)} on the earlier ranking rules, so the one with the shorter window cycle was picked.`,
    tieOnRecordedPeriod: ' This clock has a window cycle length, which ranks ahead of a missing length.',
    tieOnWindows: (others: number) =>
        ` ${othersText(others)} on every ranking rule, so the first one in the list is shown.`,
    recoveryDoesNotDecide: ' The recovery trials do not decide on this build.',
    noneHolds: (rate: string, deadlock: boolean) => deadlock ? `No clock holds ${rate}/s.` : `No clock holds ${rate}/s and has recovery.`,
    atRateHolds: (rate: string, fewest: boolean, start: JudgedStart) =>
        ` This one holds ${rate}/s from ${startNameOf(start)}${fewest ? ' with the fewest wakeups' : ''}.`,
    atRateRuns: (rate: string, fewest: boolean) => ` This one runs at ${rate}/s${fewest ? ' with the fewest wakeups' : ''}.`,
    nearest: ' This one runs nearest to it.',
    nearestAt: (itsRate: string) => ` This one runs nearest to it, at ${itsRate}/s.`,
    nearestHolds: (start: JudgedStart) => ` Of the equally near clocks, it is the one that holds its output from ${startNameOf(start)}.`,
    /** In place of a claim that the pick is the nearest of all clocks, where a clock with no enable windows was nearer */
    nearestWithWindows: 'Of the clocks with enable windows, this one is nearest to the setpoint.',
    stableOver: (itsRate: string, percent: string) => ` This one is stable and runs over it, at ${itsRate}/s (${percent} over): `
        + 'a stable clock over the setpoint is picked before a clock nearer to it that is unstable or runs under it.',
};

/** "One other clock is level with it" / "2 other clocks are level with it" */
function othersText(others: number): string {
    return others === 1 ? 'One other clock is level with it' : `${others} other clocks are level with it`;
}

/** Wake-ups as the selection compares them: to a thousandth */
const wakeUpsKey = (wakeUps: number | null) => wakeUps === null ? null : Math.round(wakeUps * 1000);

/** Rate off the target as the selection compares it: to a thousandth of an item a second */
const offTargetKey = (rateOffTarget: number) => Math.round(Math.abs(rateOffTarget) * 1000);

export function pickRuleOf(config: Config): PickRule {
    return {
        searchedForFewerWakeUps: config.overrides?.search_for_fewer_wake_ups === true,
    };
}

/**
 * Index of the clock the selection rule picks from `alternatives`: what the engine selects for the same clocks, worked
 * out with its own function over one run. Null when there are none.
 */
export function recommendedIndexOf(alternatives: Pick<PickableClock, 'ranking' | 'outputSwingQualified'>[]): number | null {
    if (alternatives.length === 0) {
        return null;
    }
    const ranked = combineClockAlternativeRuns([{ signature: 'recommended', alternatives }], it => it.ranking);
    return ranked.order.find(index => alternatives[index].outputSwingQualified === true) ?? ranked.selected_index;
}

/**
 * Why the rule picks the clock at `recommendedIndex`, in a sentence or two for after "Recommended: {label}.". While
 * the clocks are still being made (`final` false) it says the pick may change; after a run the user stopped
 * (`stopped`), that a better clock may not have been made. Empty when nothing is recommended.
 */
export function recommendationReason(
    alternatives: PickableClock[],
    recommendedIndex: number | null,
    final: boolean,
    stopped = false,
    start: JudgedStart = DEFAULT_JUDGED_START,
): string {
    const pick = recommendedIndex === null ? undefined : alternatives[recommendedIndex];
    if (!pick) {
        return '';
    }
    const contenders = pick.outputSwingQualified === true ? alternatives.filter(clock => clock.outputSwingQualified === true) : alternatives;
    const reason = reasonOf(contenders, pick, start);
    if (final) {
        return reason;
    }
    return (stopped ? RECOMMENDED_COPY.stopped : RECOMMENDED_COPY.provisional) + reason;
}

/**
 * What the name Fewest deciders means for a clock that has it (see `plainClockName`), in the words of the pick's reason:
 * "Fewest deciders of the clocks that keep making 240/s and recover: the least wiring to do by hand."
 */
export function fewestDecidersReason(
    clock: Pick<PickableClock, 'ranking' | 'deadlockRisk' | 'assessment' | 'counts'>,
): string {
    const rate = sentenceFigure(clock.assessment.items_per_second - clock.ranking.rate_off_target);
    const contenders = RECOMMENDED_COPY.contenders(rate, clock.deadlockRisk !== null, clock.counts);
    return RECOMMENDED_COPY.fewestDeciders(contenders);
}

function reasonOf(alternatives: PickableClock[], pick: PickableClock, start: JudgedStart): string {
    const { ranking } = pick;
    const rate = sentenceFigure(pick.assessment.items_per_second - ranking.rate_off_target);
    // a clock with no enable windows was nearer: the pick is the nearest of the clocks with windows only, which the engine's
    // own order says (the pick then has windows and is in the last tier)
    const nearerWithout = nearerWithoutWindows(alternatives.map(it => it.ranking), alternatives.indexOf(pick));
    if (pick.assessment.disturbance_trial === null && pick.assessment.start_dependence?.verdict !== 'start-dependent') {
        return `Recommended by the engine's rule at ${sentenceFigure(shownRateOf(pick))}/s. No usable recovery result is available.`
            + (nearerWithout ? ` ${RECOMMENDED_COPY.nearestWithWindows}` : '');
    }
    // on a build with a deadlock risk a clock that holds the rate meets it, recovering or not; elsewhere it is Stable
    const deadlock = pick.deadlockRisk !== null;
    if (!ranking.meets_target_rate) {
        return nearestReason(alternatives, pick, rate, deadlock, start, nearerWithout);
    }
    const recovery = pick.verdict === 'no recovery' ? RECOMMENDED_COPY.recoveryDoesNotDecide : '';
    const others = alternatives.filter(other => other !== pick && other.ranking.meets_target_rate);
    if (others.length === 0) {
        return RECOMMENDED_COPY.onlyContender(rate, deadlock) + recovery;
    }
    const contenders = RECOMMENDED_COPY.contenders(rate, deadlock, pick.counts);
    const wakeUps = ranking.wake_ups_per_minute === null
        ? RECOMMENDED_COPY.wakeUpsNotCounted(contenders)
        : RECOMMENDED_COPY.fewestWakeUps(contenders);
    return wakeUps + tieOf(pick, others) + recovery;
}

/**
 * Explain the key that separates the pick from its closest contenders in rank order.
 * The window column includes extra windows that the ranking omits.
 */
function tieOf(pick: PickableClock, others: PickableClock[]): string {
    const wakeUps = wakeUpsKey(pick.ranking.wake_ups_per_minute);
    const tiedOnWakeUps = others.filter(other => wakeUpsKey(other.ranking.wake_ups_per_minute) === wakeUps);
    if (tiedOnWakeUps.length === 0) {
        return '';
    }
    const signals = (clock: PickableClock) => signalsKey(clock.ranking);
    const tiedOnSignals = tiedOnWakeUps.filter(other => signals(other) === signals(pick));
    if (tiedOnSignals.length === 0) {
        return tiedOnWakeUps.some(other => signals(other) === Infinity)
            ? RECOMMENDED_COPY.tieOnRecordedSignals
            : RECOMMENDED_COPY.tieOnSignals(tiedOnWakeUps.length, wakeUps !== null);
    }
    const recovery = recoveryKey(pick.ranking);
    const tiedOnTicks = tiedOnSignals.filter(({ ranking }) => recoveryKey(ranking) === recovery);
    if (tiedOnTicks.length === 0) {
        return tiedOnSignals.some(({ ranking }) => recoveryKey(ranking) === Infinity)
            ? RECOMMENDED_COPY.tieOnRecordedRecovery
            : RECOMMENDED_COPY.tieOnRecovery(tiedOnSignals.length);
    }
    const legacy = legacyRecoveryKey(pick.ranking);
    const tiedOnRecovery = tiedOnTicks.filter(({ ranking }) => legacyRecoveryKey(ranking) === legacy);
    if (tiedOnRecovery.length === 0) {
        return tiedOnTicks.some(({ ranking }) => legacyRecoveryKey(ranking) === Infinity)
            ? RECOMMENDED_COPY.tieOnRecordedSavedRecovery
            : RECOMMENDED_COPY.tieOnSavedRecovery;
    }
    const period = periodKey(pick.ranking);
    const tiedOnPeriod = tiedOnRecovery.filter(other => periodKey(other.ranking) === period);
    if (tiedOnPeriod.length === 0) {
        return tiedOnRecovery.some(({ ranking }) => periodKey(ranking) === Infinity)
            ? RECOMMENDED_COPY.tieOnRecordedPeriod
            : RECOMMENDED_COPY.tieOnPeriod(tiedOnRecovery.length);
    }
    const tiedOnWindows = tiedOnPeriod.filter(other => other.ranking.window_count === pick.ranking.window_count);
    if (tiedOnWindows.length > 0) {
        return RECOMMENDED_COPY.tieOnWindows(tiedOnWindows.length);
    }
    const fewerOnScreen = tiedOnPeriod.every(other => pick.inserterWindowCount < other.inserterWindowCount);
    return fewerOnScreen
        ? RECOMMENDED_COPY.tieOnWakeUps(tiedOnPeriod.length)
        : RECOMMENDED_COPY.tieOnWakeUpsUncounted(tiedOnPeriod.length);
}

/** Why the pick when no clock qualifies: actual modeled-start rate and sampled starts remain distinct. */
function nearestReason(alternatives: PickableClock[], pick: PickableClock, rate: string, deadlock: boolean, start: JudgedStart, nearerWithout: boolean): string {
    const { ranking } = pick;
    const withWindows = nearerWithout ? ` ${RECOMMENDED_COPY.nearestWithWindows}` : '';
    if (pick.assessment.start_dependence?.verdict === 'start-dependent') {
        return `No clock qualifies under the engine's ranking rule. This one is assessed at ${sentenceFigure(shownRateOf(pick))}/s and reaches the setpoint from only some sampled starts. See Model and tested starts.${withWindows}`;
    }
    const lead = RECOMMENDED_COPY.noneHolds(rate, deadlock);
    if (ranking.stable_above_target === true) {
        const target = pick.assessment.items_per_second - ranking.rate_off_target;
        return lead + RECOMMENDED_COPY.stableOver(sentenceFigure(shownRateOf(pick)), sentencePercent(ranking.rate_off_target / target));
    }
    const counted = ranking.wake_ups_per_minute !== null;
    const near = offTargetKey(ranking.rate_off_target);
    if (near === 0) {
        if (nearerWithout) return lead + withWindows;
        // at the rate as the selection compares it, so holding the output decided, then the wake-ups
        // the rate it shows: on a loss on a shared lane, what all the copies made, not the target
        return lead + (ranking.holds_expected_output
            ? RECOMMENDED_COPY.atRateHolds(sentenceFigure(shownRateOf(pick)), counted, start)
            : RECOMMENDED_COPY.atRateRuns(sentenceFigure(shownRateOf(pick)), counted));
    }
    const itsRate = sentenceFigure(shownRateOf(pick));
    // a pick with windows is compared with the clocks with windows only: one with none comes after it, holding or not
    const compared = ranking.no_enable_windows === true ? alternatives : alternatives.filter(other => other.ranking.no_enable_windows !== true);
    const holdsOverEquallyNear = ranking.holds_expected_output && compared.some(other => other !== pick
        && offTargetKey(other.ranking.rate_off_target) === near && !other.ranking.holds_expected_output);
    return lead + (nearerWithout ? withWindows : itsRate === rate ? RECOMMENDED_COPY.nearest : RECOMMENDED_COPY.nearestAt(itsRate))
        + (holdsOverEquallyNear ? RECOMMENDED_COPY.nearestHolds(start) : '');
}

/** The last line of the Rank column's help: whether the slower searches ran */
export function searchesRunLine(rule: PickRule | null): string {
    return rule?.searchedForFewerWakeUps ? RECOMMENDED_COPY.runSearched : RECOMMENDED_COPY.runSearchedWhenNeeded;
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
    const keptIds = new Set(kept);
    return [...kept, ...ranked.filter(id => !keptIds.has(id))];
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
