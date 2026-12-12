import { describe, expect, it } from 'vitest';
import type { ClockRanking, ClockVerdict, Config } from 'clock-generator/browser';
import { combineClockAlternativeRuns } from 'clock-generator/light';
import {
    RECOMMENDED_COPY,
    fewestDecidersReason,
    heldOrderOf,
    partitionClockRows,
    pickRuleOf,
    rankOrderOf,
    recommendationReason,
    recommendedIndexOf,
    searchesRunLine,
    type PickRule,
} from './recommendedClock';
import { ELECTROMAGNETIC_330_TWO_SWINGS, viewsOf } from '../test/checkedLanesFixtures';

interface Clock {
    id: string;
    verdict: ClockVerdict;
    beltLabel: string;
    deadlockRisk: string | null;
    inserterWindowCount: number;
    ranking: ClockRanking;
    assessment: { items_per_second: number };
}

const TARGET = 240;

interface ClockOptions extends Partial<ClockRanking> {
    verdict?: ClockVerdict;
    beltLabel?: string;
    /** The build has a deadlock risk */
    deadlock?: boolean;
    /** The windows the table shows; the ranking's `window_count` unless given */
    shownWindows?: number;
}

/**
 * A stable clock at the target rate on a moving belt, made for it, with 10 wake-ups and 4 windows, on a build without a
 * deadlock risk, unless told otherwise
 */
function clock(id: string, options: ClockOptions = {}): Clock {
    const { verdict = 'stable', beltLabel = 'moving (+4 ticks)', deadlock = false, shownWindows, ...ranking } = options;
    const full: ClockRanking = {
        meets_target_rate: true,
        rate_off_target: 0,
        holds_expected_output: true,
        wake_ups_per_minute: 10,
        window_count: 4,
        ...ranking,
    };
    return {
        id,
        verdict,
        beltLabel,
        deadlockRisk: deadlock ? 'Deadlock risk: inserters 1 and 2 both bring the same item.' : null,
        inserterWindowCount: shownWindows ?? full.window_count,
        ranking: full,
        assessment: { items_per_second: TARGET + full.rate_off_target },
    };
}

/** A clock that does not meet the target rate: `off` items a second from it */
const short = (id: string, off: number, holds = true, options: ClockOptions = {}) => clock(id, {
    meets_target_rate: false,
    rate_off_target: off,
    holds_expected_output: holds,
    verdict: holds ? 'no recovery' : 'unstable',
    ...options,
});

const WHEN_NEEDED: PickRule = { searchedForFewerWakeUps: false };
const SEARCHED: PickRule = { searchedForFewerWakeUps: true };

/** The id of the clock the rule picks from `clocks`; null for none */
const picked = (clocks: Clock[]) => {
    const index = recommendedIndexOf(clocks);
    return index === null ? null : clocks[index].id;
};

/** The reason for the clock the rule picks from `clocks`, after the run */
const reason = (clocks: Clock[]) =>
    recommendationReason(clocks, recommendedIndexOf(clocks), true);

describe('recommendedIndexOf', () => {
    it('matches the engine pick across clock outcomes', () => {
        const cases: [string, Clock[], string | null][] = [
            ['is null for no clocks', [], null],
            ['picks the fewest wakeups among the clocks that keep making the rate',
                [clock('a', { wake_ups_per_minute: 12 }), short('near', 0.5), clock('b', { wake_ups_per_minute: 8 })], 'b'],
            ['picks the fewest wakeups whatever belt a clock takes from', [clock('backed', { beltLabel: 'backed-up', wake_ups_per_minute: 2 }),
                clock('moving', { wake_ups_per_minute: 9 })], 'backed'],
            ['picks the nearest to the target rate when none holds it', [short('far', -3), short('near', 0.4), short('above', 2)], 'near'],
            ['breaks a tie on wakeups with the fewest windows', [clock('a', { window_count: 6 }), clock('b', { window_count: 3 })], 'b'],
            ['breaks a tie on windows too with the first listed', [clock('first'), clock('second')], 'first'],
        ];
        for (const [, clocks, id] of cases) {
            expect(picked(clocks)).toBe(id);
        }
    });

    it('equals what the engine selects for the same clocks split over several runs', () => {
        const runs = [
            { signature: 'batched', alternatives: [clock('a', { wake_ups_per_minute: 15 }), short('b', 1)] },
            { signature: 'uneven', alternatives: [clock('c', { wake_ups_per_minute: 7, window_count: 9 })] },
            { signature: 'shifted', alternatives: [clock('d', { wake_ups_per_minute: 7, window_count: 5 }), short('e', 1)] },
        ];
        const engine = combineClockAlternativeRuns([runs[2], null, runs[0], runs[1]], it => it.ranking);
        expect(recommendedIndexOf(engine.alternatives)).toBe(engine.selected_index);
        expect(engine.alternatives[engine.selected_index].id).toBe('d');
    });

    it('follows the winning clock, not its place, when an earlier-ordered clock is put ahead of it', () => {
        const winner = clock('winner', { wake_ups_per_minute: 5 });
        const after = [clock('late', { wake_ups_per_minute: 20 }), clock('a'), winner];
        expect(recommendedIndexOf([clock('a'), winner])).toBe(1);
        expect(recommendedIndexOf(after)).toBe(2);
        expect(picked(after)).toBe('winner');
    });
});

describe('recommendationReason', () => {
    const { recoveryDoesNotDecide } = RECOMMENDED_COPY;
    const { fewestWakeUps, wakeUpsNotCounted, tieOnWakeUps, tieOnWakeUpsUncounted, tieOnWindows } = RECOMMENDED_COPY;
    // the clocks a pick at 240/s is compared with: those that keep making it and recover, or with a deadlock risk those that hold it
    const recovering = 'the clocks that keep making 240/s and go back to it after a stop';
    const holding = 'the clocks that hold 240/s';
    const others = [clock('b', { wake_ups_per_minute: 20 }), clock('c', { wake_ups_per_minute: 30 })];
    // the reason for the pick of [clock('a'), ...others]: no build-wide belt answer, whatever belt the clocks are made for
    const fewest = 'Fewest wakeups of the clocks that keep making 240/s and go back to it after a stop.';

    /** `text` is `expected`, in sentences one space apart */
    const sentences = (text: string, expected: string) => {
        expect(text).toBe(expected);
        expect(text).toMatch(/^[A-Z]\S*( \S+)*\.$/);
        expect(text).not.toMatch(/\.[A-Z]/);
    };
    /** The reason for the pick from `clocks` is `expected` */
    const says = (_: string, clocks: Clock[], expected: string) => sentences(reason(clocks), expected);

    it('explains which evidence supports the recommendation', () => {
        const cases: [string, Clock[], string][] = [
            ['says the pick has the fewest wakeups among the clocks that keep making the rate and go back to it after a stop', [clock('a'), ...others], fewest],
            ['says "hold" only on a build with a deadlock risk, where a clock that holds the rate counts without recovering',
                [clock('a', { deadlock: true }), clock('b', { deadlock: true, wake_ups_per_minute: 20 })], fewestWakeUps(holding)],
            ['adds that the recovery trials do not decide for a clock that holds the rate without recovering',
                [clock('a', { deadlock: true, verdict: 'no recovery' }), clock('b', { deadlock: true, wake_ups_per_minute: 20 })],
                fewestWakeUps(holding) + recoveryDoesNotDecide],
            ['names no belt for a clock made for a backed-up belt', [clock('a', { beltLabel: 'backed-up' }), ...others], fewest],
            ['names no belt when no clocked inserter picks up from a belt', [clock('a', { beltLabel: '' }), ...others], fewestWakeUps(recovering)],
            ['says how many clocks tie on wakeups and that the one with fewer enable windows was picked: one',
                [clock('a', { window_count: 3 }), clock('b', { wake_ups_per_minute: 10.0004 }), ...others], fewest + tieOnWakeUps(1)],
            ['says how many clocks tie on wakeups and that the one with fewer enable windows was picked: 2',
                [clock('a', { window_count: 3 }), clock('b'), clock('c', { window_count: 8 })], fewest + tieOnWakeUps(2)],
            ['says the windows are counted without the extra ones when the table does not show the pick with fewer',
                [clock('a', { window_count: 3, shownWindows: 7 }), clock('b', { window_count: 4, shownWindows: 6 })], fewest + tieOnWakeUpsUncounted(1)],
            ['says the first listed was picked when the windows tie too', [clock('a'), clock('b'), ...others], fewest + tieOnWindows(1)],
            ['says when the pick is the only clock that holds the rate and recovers',
                [short('b', 1), clock('a'), short('c', -1)], 'The only clock that holds 240/s and has recovery.'],
            ['says when the pick is the only clock that holds the rate on a build with a deadlock risk',
                [clock('a', { deadlock: true }), short('b', 1)], 'The only clock that holds 240/s.'],
            ['goes by the windows when the wakeups were not counted',
                [clock('a', { wake_ups_per_minute: null, window_count: 3 }), clock('b', { wake_ups_per_minute: null })],
                wakeUpsNotCounted(recovering) + tieOnWakeUps(1)],
        ];
        for (const row of cases) says(...row);
    });


    // Pitch Pickups of 1 swing and Takt Batches of 2 swings at 452 wakeups a minute: 138 signals against 100
    it('credits the lower signal count when wakeups tie or are missing', () => {
        const pick = clock('fewer', { wake_ups_per_minute: 452, signals_per_minute: 100, recovery_window_cycles: 10 });
        const more = clock('more', { wake_ups_per_minute: 452, signals_per_minute: 138, recovery_window_cycles: 6 });
        sentences(recommendationReason([more, pick], 1, true, false),
            'Fewest wakeups of the clocks that keep making 240/s and go back to it after a stop.' + RECOMMENDED_COPY.tieOnSignals(1, true));

        const fewer = clock('fewer', { wake_ups_per_minute: null, signals_per_minute: 100 });
        const moreWithoutWakeups = clock('more', { wake_ups_per_minute: null, signals_per_minute: 138 });
        sentences(reason([moreWithoutWakeups, fewer]), wakeUpsNotCounted(recovering)
            + ' One other clock is level with it on the earlier ranking rules, so the one with fewer signals was picked.');
    });

    it('explains the saved recovery cycle count when the clocks tie on wakeups and signals', () => {
        const pick = clock('fast', { wake_ups_per_minute: 0, signals_per_minute: 50, recovery_window_cycles: 3 });
        const slow = clock('slow', { wake_ups_per_minute: 0, signals_per_minute: 50.0004, recovery_window_cycles: 33 });
        expect(picked([slow, pick])).toBe('fast');
        expect(reason([slow, pick])).toContain('fewer saved recovery cycles');
    });

    it('explains the shorter window cycle when elapsed recovery ties', () => {
        const short = clock('short', { signals_per_minute: 30, recovery_window_cycles: 3, window_count: 6 });
        const long = clock('long', { signals_per_minute: 30, recovery_window_cycles: 1, window_count: 2 });
        Object.assign(short.ranking, { recovery_ticks: 720, window_cycle_ticks: 240 });
        Object.assign(long.ranking, { recovery_ticks: 720, window_cycle_ticks: 720 });
        expect(picked([long, short])).toBe('short');
        expect(reason([long, short])).toContain('shorter window cycle');
    });

    it('explains the shorter window cycle when both rates are missing and elapsed recovery ties', () => {
        const uncounted = { wake_ups_per_minute: null, signals_per_minute: null, recovery_ticks: 480 };
        const short = clock('short', { ...uncounted, window_cycle_ticks: 240, window_count: 6 });
        const long = clock('long', { ...uncounted, window_cycle_ticks: 720, window_count: 2 });
        expect(picked([long, short])).toBe('short');
        expect(reason([long, short])).toContain('shorter window cycle');
    });

    it('explains why elapsed recovery evidence ranks ahead of a saved cycle count', () => {
        const costs = { wake_ups_per_minute: 0, signals_per_minute: 30 };
        const saved = clock('saved', { ...costs, recovery_window_cycles: 1 });
        const current = clock('current', { ...costs, recovery_window_cycles: 3, recovery_ticks: 720, window_cycle_ticks: 240 });
        expect(picked([saved, current])).toBe('current');
        expect(reason([saved, current])).toContain('has a recovery time in ticks');
        expect(reason([saved, current])).not.toContain('sooner');
    });

    it('says the pick recovers sooner when it ties on wakeups with clocks that take longer to get back', () => {
        const pick = clock('fast', { wake_ups_per_minute: 0, recovery_ticks: 480, window_count: 9 });
        const slow = clock('slow', { wake_ups_per_minute: 0, recovery_ticks: 720, window_count: 2 });
        sentences(recommendationReason([pick, slow], 0, true, false),
            'Fewest wakeups of the clocks that keep making 240/s and go back to it after a stop.' + RECOMMENDED_COPY.tieOnRecovery(1));
    });

    describe('when no clock meets the rate', () => {
        const { nearest, nearestAt, nearestHolds } = RECOMMENDED_COPY;
        const none = 'No clock holds 240/s and has recovery.';

        it('explains the closest available rate when no clock meets the target', () => {
            const cases: [string, Clock[], string][] = [
                ['says how near the pick runs', [short('far', -3), short('near', -0.5)], none + nearestAt('239.5')],
                ['says the pick holds its output when an equally near clock does not', [short('drifts', -0.5, false), short('holds', 0.5)],
                    none + nearestAt('240.5') + nearestHolds('backpressure')],
                ['does not say so when no other clock is equally near', [short('drifts', -2, false), short('holds', 0.5)], none + nearestAt('240.5')],
                ['does not call a clock at the target rate the nearest: it holds the rate from a clean start',
                    [short('more', 0, true, { wake_ups_per_minute: 30 }), short('fewer', 0), short('far', -2)],
                    `${none} This one holds 240/s from the backpressure start with the fewest wakeups.`],
                ['says a clock at the rate that does not hold its output only runs at it', [short('drifts', 0, false)],
                    `${none} This one runs at 240/s with the fewest wakeups.`],
                ['says a clock at the rate that holds its output holds it, without the fewest wakeups when they were not counted',
                    [short('uncounted', 0, true, { wake_ups_per_minute: null })], `${none} This one holds 240/s from the backpressure start.`],
                ['does not print the same rate twice when the pick is off by less than the printed figure', [short('close', 0.002)], none + nearest],
                ['says no clock holds the rate on a build with a deadlock risk', [short('near', -0.5, false, { deadlock: true })],
                    'No clock holds 240/s.' + nearestAt('239.5')],
                ['says a stable clock over the target is picked before an unstable one nearer to it, and how far over',
                    [short('near', -0.5, false), short('over', 6, true, { verdict: 'stable', stable_above_target: true })],
                    none + RECOMMENDED_COPY.stableOver('246', '2.5%')],
            ];
            for (const row of cases) says(...row);
        });
    });

    it('explains why a running or stopped search might have a different recommendation', () => {
        const cases: [string, boolean, string][] = [
            ['says the pick may change while clocks are still being made', false, RECOMMENDED_COPY.provisional],
            ['says a better clock may not have been made after a run the player stopped', true, RECOMMENDED_COPY.stopped],
        ];
        for (const [, stopped, lead] of cases) {
            sentences(recommendationReason([clock('a'), ...others], 0, false, stopped), lead + fewest);
        }
    });

    it('is empty when nothing is recommended', () => {
        expect(recommendationReason([], null, true)).toBe('');
        expect(recommendationReason([clock('a')], null, false)).toBe('');
    });

    it('prints the target rate as the rate warning does', () => {
        const at = (rate: number) => reason([{ ...clock('a'), assessment: { items_per_second: rate } }]);
        expect([at(240), at(12.5), at(1 / 3)]).toEqual(['240', '12.5', '0.33'].map(rate => `The only clock that holds ${rate}/s and has recovery.`));
    });
});

// a clock with no enable windows makes what the build makes unclocked: it comes after every clock with enable windows where no
// clock meets the target rate and none is stable above it, however near it is
describe('the reason for a pick with enable windows where a clock with none is nearer', () => {
    const NEAREST_WITH_WINDOWS = 'Of the clocks with enable windows, this one is nearest to the setpoint.';
    const none = 'No clock holds 240/s and has recovery.';
    type Assessment = { items_per_second: number; disturbance_trial?: null | { survives: boolean; broken_by: string[] };
        start_dependence?: { verdict: 'start-dependent' } | null };
    /** A clock off the target by `off`, with enable windows unless `noWindows`, its recovery tried unless told otherwise */
    const off = (id: string, offBy: number, options: ClockOptions & { noWindows?: boolean; assessment?: Partial<Assessment> } = {}) => {
        const { noWindows = false, assessment = {}, ...ranking } = options;
        const made = short(id, offBy, ranking.holds_expected_output ?? false, { ...ranking, ...(noWindows && { no_enable_windows: true, window_count: 0 }) });
        return { ...made, assessment: { ...made.assessment, disturbance_trial: { survives: false, broken_by: ['iron plate stops arriving'] }, start_dependence: null, ...assessment } };
    };
    const reasonFor = (clocks: ReturnType<typeof off>[], pick: string) =>
        recommendationReason(clocks as unknown as Parameters<typeof recommendationReason>[0], clocks.findIndex(it => it.id === pick), true, false);

    it('is the pick the engine selects', () => {
        expect(picked([off('no-windows', 1.66, { noWindows: true }), off('windows', -21.92)] as unknown as Clock[])).toBe('windows');
    });

    it('explains which clock can be recommended when some have no enable windows', () => {
        const cases: [string, ReturnType<typeof off>[], string][] = [
            ['with no usable recovery result: that, then that it is nearest of the clocks with enable windows',
                [off('no-windows', 1, { noWindows: true }), off('windows', -2, { assessment: { disturbance_trial: null } })],
                `Recommended by the engine's rule at 238/s. No usable recovery result is available. ${NEAREST_WITH_WINDOWS}`],
            ['of a pick that depends on how it is started: that, then that it is nearest of the clocks with enable windows',
                [off('no-windows', 1, { noWindows: true }), off('windows', -2, { assessment: { start_dependence: { verdict: 'start-dependent' } } })],
                'No clock qualifies under the engine\'s ranking rule. This one is assessed at 238/s and reaches the setpoint from only some sampled starts. '
                    + `See Model and tested starts. ${NEAREST_WITH_WINDOWS}`],
            ['at the rate, where a clock with no enable windows at the rate holds its output and the pick does not',
                [off('no-windows', 0, { noWindows: true, holds_expected_output: true }), off('windows', 0)],
                `${none} ${NEAREST_WITH_WINDOWS}`],
            ['off the rate, where a clock with no enable windows is nearer',
                [off('no-windows', 1, { noWindows: true }), off('windows', -2)],
                `${none} ${NEAREST_WITH_WINDOWS}`],
        ];
        for (const [, clocks, expected] of cases) {
            const reason = reasonFor(clocks, 'windows');
            expect(reason).toBe(expected);
            expect(reason).not.toContain('This one runs nearest to it');
            expect(reason).not.toMatch(/This one (holds|runs at) 240/);
        }
    });

    it('says the pick holds its output where an equally near clock with enable windows does not, and not where only one with none does not', () => {
        const pick = off('windows', -0.5, { holds_expected_output: true });
        const drifts = off('drifts', 0.5);
        const noWindows = off('no-windows', 0.5, { noWindows: true });
        expect(reasonFor([pick, drifts, noWindows], 'windows')).toBe(none + RECOMMENDED_COPY.nearestAt('239.5') + RECOMMENDED_COPY.nearestHolds('backpressure'));
        expect(reasonFor([pick, noWindows], 'windows')).toBe(none + RECOMMENDED_COPY.nearestAt('239.5'));
    });

    // control
    it('keeps today\'s reason for a pick with no enable windows whose rate was checked', () => {
        expect(reasonFor([off('far', 3, { noWindows: true }), off('near', -0.5, { noWindows: true })], 'near')).toBe(none + RECOMMENDED_COPY.nearestAt('239.5'));
    });
});

describe('sentence numbers in recommendation text', () => {
    it('uses the same rate rounding in reasons and the Fewest deciders label', () => {
        const cases: [number, string][] = [
            [12.5, '12.5'], [1 / 3, '0.33'], [0.004, '0'],
        ];
        for (const [rate, text] of cases) {
            const result = { ...clock('a'), assessment: { items_per_second: rate } };
            expect(recommendationReason([result], 0, true)).toBe(`The only clock that holds ${text}/s and has recovery.`);
            expect(fewestDecidersReason(result)).toBe(`Fewest deciders of the clocks that keep making ${text}/s and go back to it after a stop. This is the least wiring to do by hand.`);
        }
    });

    it('formats the rate and excess of a stable clock above target', () => {
        const cases: [number, number, string, string, string][] = [
            [1.000049, 0.000049, '1', '1', 'under 0.01%'],
            [1.00005, 0.00005, '1', '1', '0.01%'],
            [12.5, 2.5, '10', '12.5', '25%'],
        ];
        for (const [rate, off, target, shown, percent] of cases) {
            const result = short('a', off, true, { verdict: 'stable', stable_above_target: true });
            result.assessment.items_per_second = rate;
            expect(recommendationReason([result], 0, true)).toBe(`No clock holds ${target}/s and has recovery. This one is stable and runs over it, at ${shown}/s (${percent} over): a stable clock over the setpoint is picked before a clock nearer to it that is unstable or runs under it.`);
        }
    });
});

describe('the start the texts name', () => {
    const clocks = [short('more', 0, true, { wake_ups_per_minute: 30 }), short('far', -2)];
    const said = (start?: 'cold' | 'backpressure') => recommendationReason(clocks, recommendedIndexOf(clocks), true, false, start);

    it('says the backpressure start by default, and the cold start only for a build judged from it', () => {
        expect(said()).toContain('This one holds 240/s from the backpressure start');
        expect(said('backpressure')).toBe(said());
        expect(said('cold')).toContain('This one holds 240/s from the cold start');
        expect(said()).not.toContain('cold');
    });

    it('names the start in the fourth key of the rank help', () => {
        expect(RECOMMENDED_COPY.rankKeys('backpressure')[3]).toBe('It holds its output from the backpressure start.');
        expect(RECOMMENDED_COPY.rankKeys('cold')[3]).toBe('It holds its output from the cold start.');
    });
});

describe('RECOMMENDED_COPY', () => {
    it('says "Best so far" and offers "Back to best so far" while clocks are still being made', () => {
        expect(RECOMMENDED_COPY).toMatchObject({ chipWhileGenerating: 'Best so far', backWhileGenerating: 'Back to best so far' });
    });

    it('says in the help of the Rank column what ranks first on a build with a deadlock risk', () => {
        expect(RECOMMENDED_COPY.rankKeys('backpressure')[0]).toContain('On a build with a deadlock risk, it holds the setpoint.');
    });

    it('names the nine keys of the engine\'s order in the help of the Rank column, in order, and rank 1 as the recommended clock', () => {
        const { rankFirst, rankTie } = RECOMMENDED_COPY;
        const rankKeys = RECOMMENDED_COPY.rankKeys('backpressure');
        expect(rankKeys).toHaveLength(9);
        // the tier, enable windows in the last group of the tier, the distance from the setpoint, holding the output, the wakeups,
        // the signals, the recovery, the window cycle, the enable windows
        ['rounded to whole ticks', 'no enable windows', 'nearer to the setpoint', 'holds its output', 'fewer wakeups', 'fewer signals', 'fewer ticks', 'shorter window cycle', 'fewer enable windows']
            .forEach((words, key) => expect(rankKeys[key]).toContain(words));
        expect(rankKeys[1]).toBe('Of all other clocks, a clock with no enable windows comes after every clock with enable windows.');
        expect(rankKeys[6]).toContain('A recovery time in ticks ranks ahead of a saved cycle count.');
        expect(rankKeys[6]).toContain('Fewer recovery cycles decide between saved clocks with only cycle counts.');
        expect(rankTie).toBe('Clocks that are equal on all nine keep the order they were made in.');
        expect(rankFirst).toBe('Rank 1 is the recommended clock.');
    });

    it('says one other clock is level with the pick, and 2 other clocks are', () => {
        const { tieOnWakeUps } = RECOMMENDED_COPY;
        expect(tieOnWakeUps(1)).toContain(' One other clock is level with it ');
        expect(tieOnWakeUps(2)).toContain(' 2 other clocks are level with it ');
    });
});

describe('searchesRunLine', () => {
    it('says whether the searches ran, and names no belt', () => {
        const { runSearched: searched, runSearchedWhenNeeded: whenNeeded } = RECOMMENDED_COPY;
        expect(searchesRunLine(WHEN_NEEDED)).toBe(whenNeeded);
        expect(searchesRunLine(SEARCHED)).toBe(searched);
        expect(searchesRunLine(null)).toBe(whenNeeded);
    });
});

describe('pickRuleOf', () => {
    it('reads the search mode from the overrides, and nothing of the belts', () => {
        const config = (overrides?: Config['overrides']) => ({ overrides }) as Config;
        expect(pickRuleOf(config())).toEqual(WHEN_NEEDED);
        expect(pickRuleOf(config({ search_for_fewer_wake_ups: true }))).toEqual(SEARCHED);
    });
});

describe('rankOrderOf', () => {
    it('matches the engine order for a single run and for combined runs', () => {
        const clocks = [short('near', 0.5), clock('more', { wake_ups_per_minute: 12 }), clock('fewest', { wake_ups_per_minute: 8 }), short('far', -3)];
        expect(rankOrderOf(clocks).map(index => clocks[index].id)).toEqual(['fewest', 'more', 'near', 'far']);
        expect(rankOrderOf(clocks)[0]).toBe(recommendedIndexOf(clocks));
        expect(rankOrderOf([])).toEqual([]);

        const runs = [
            { signature: 'batched', alternatives: [clock('a', { wake_ups_per_minute: 15 }), short('b', 1)] },
            { signature: 'uneven', alternatives: [clock('c', { wake_ups_per_minute: 7, window_count: 9 })] },
            { signature: 'shifted', alternatives: [clock('d', { wake_ups_per_minute: 7, window_count: 5 }), short('e', 1)] },
        ];
        const engine = combineClockAlternativeRuns([runs[2], null, runs[0], runs[1]], it => it.ranking);
        expect(rankOrderOf(engine.alternatives)).toEqual(engine.order);
    });
});

describe('partitionClockRows', () => {
    type Options = Parameters<typeof partitionClockRows>[1];
    // in list order: 0 stable with 20 wakeups, 1 unstable 2/s short, 2 stable with 5, 3 no recovery 1/s short, 4 unstable 3/s short
    const clocks = [clock('a', { wake_ups_per_minute: 20 }), short('b', -2, false), clock('c', { wake_ups_per_minute: 5 }), short('d', -1), short('e', -3, false)];
    const isStable = (it: Clock) => it.verdict === 'stable';
    /** The groups by the indexes of their rows with their ranks */
    const groups = (rows: Clock[], options: Omit<Options, 'isStable'> = {}) => {
        const { stable, unstable } = partitionClockRows(rows, { ...options, isStable });
        const of = (group: typeof stable) => group.map(it => [it.index, it.rank]);
        return { stable: of(stable), unstable: of(unstable) };
    };

    it('puts the stable clocks first and every other after, each in the engine\'s order, numbered straight through', () => {
        expect(groups(clocks)).toEqual({ stable: [[2, 1], [0, 2]], unstable: [[3, 3], [1, 4], [4, 5]] });
    });

    it('lists the recommended clock in the other group when it is not stable', () => {
        // a build with a deadlock risk: a clock that holds the setpoint without recovery meets it, here with the fewest wakeups
        const deadlock = [clock('stable', { wake_ups_per_minute: 9 }), short('drifts', -1, false), clock('holds', { verdict: 'no recovery', wake_ups_per_minute: 2 })];
        expect(groups(deadlock)).toEqual({ stable: [[0, 2]], unstable: [[2, 1], [1, 3]] });
    });

    it('while a run goes, holds the rows: a clock that arrives and ranks first is added at the bottom of its group, the ranks of the others change in place', () => {
        const held = heldOrderOf([], clocks);
        const before = groups(clocks, { held });
        expect(before.stable).toEqual([[2, 1], [0, 2]]);
        // the worker lists the clocks by their task, so the new one can come first in the list and move every index on one
        const after = [clock('new', { wake_ups_per_minute: 1 }), ...clocks];
        const heldAfter = groups(after, { held: heldOrderOf(held, after) });
        expect(heldAfter.stable).toEqual([[3, 2], [1, 3], [0, 1]]);
        expect(heldAfter.unstable).toEqual([[4, 4], [2, 5], [5, 6]]);
    });

    it('while a run goes, adds a clock that is not stable at the bottom of the other group', () => {
        const held = heldOrderOf([], clocks);
        const after = [...clocks, short('near', -0.5)];
        expect(groups(after, { held: heldOrderOf(held, after) }))
            .toMatchObject({ stable: [[2, 1], [0, 2]], unstable: [[3, 4], [1, 5], [4, 6], [5, 3]] });
    });

    it('sorts the rows by their ranks once the run has ended', () => {
        const after = [clock('new', { wake_ups_per_minute: 1 }), ...clocks];
        expect(groups(after)).toMatchObject({ stable: [[0, 1], [3, 2], [1, 3]], unstable: [[4, 4], [2, 5], [5, 6]] });
    });

    it('puts a clock the held order does not name after those it names, by rank', () => {
        expect(groups(clocks, { held: ['a', 'e'] }))
            .toMatchObject({ stable: [[0, 2], [2, 1]], unstable: [[4, 5], [3, 3], [1, 4]] });
    });

    it('shows every clock in one group when none is stable', () => {
        expect(groups([short('far', -2), short('near', -1, false)])).toEqual({ stable: [], unstable: [[1, 1], [0, 2]] });
    });
});

describe('heldOrderOf', () => {
    const clocks = [clock('a', { wake_ups_per_minute: 20 }), clock('b', { wake_ups_per_minute: 5 }), short('c', -1)];

    it('keeps displayed result rows in their held order', () => {
        const cases: [string, string[], Clock[], string[]][] = [
            ['holds the clocks there when the table first shows them by their ranks', [], clocks, ['b', 'a', 'c']],
            ['keeps the order it holds and adds the clocks that arrived after them, by rank', ['a', 'c'],
                [clock('new', { wake_ups_per_minute: 1 }), ...clocks, clock('later', { wake_ups_per_minute: 2 })], ['a', 'c', 'new', 'later', 'b']],
            ['drops a clock that is no longer there: a new run starts with none', ['a', 'b', 'c'], [], []],
            ['is the same order when nothing arrived', ['c', 'a', 'b'], clocks, ['c', 'a', 'b']],
        ];
        for (const [, held, alternatives, expected] of cases) {
            expect(heldOrderOf(held, alternatives)).toEqual(expected);
        }
    });
});

describe('RECOMMENDED_COPY.intro', () => {
    it('names the card a row is shown in by its heading, Selected clock (#658)', () => {
        expect(RECOMMENDED_COPY.intro).toContain('show it in Selected clock above');
        expect(RECOMMENDED_COPY.intro).not.toContain('Your clock');
    });
});

describe('the reason of a recommended clock with a loss on a shared lane', () => {
    const views = viewsOf(ELECTROMAGNETIC_330_TWO_SWINGS);
    const index = ELECTROMAGNETIC_330_TWO_SWINGS.selected_index;

    it('reports the shared-lane rate with a fallback to the retained clock-only rate', () => {
        expect(recommendedIndexOf(views)).toBe(index);
        expect(views[index].checkedLanes!.copies_made!.items_per_second).toBeCloseTo(318.79, 2);
        expect(recommendationReason(views, index, true)).toBe('No clock holds 330/s and has recovery. This one runs at 318.79/s with the fewest wakeups.');

        const older = views.map(view => ({ ...view, checkedLanes: { ...view.checkedLanes!, copies_made: undefined } }));
        expect(recommendationReason(older, index, true)).toBe('No clock holds 330/s and has recovery. This one runs at 330/s with the fewest wakeups.');
    });
});
