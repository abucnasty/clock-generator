import { describe, expect, it } from 'vitest';
import type { ClockRanking, ClockVerdict, Config } from 'clock-generator/browser';
import { combineClockAlternativeRuns } from 'clock-generator/light';
import { clockTableOf, heldOrderOf } from './table/clockTable';
import {
    defaultSelectionIndexOf,
    displayedRecommendedIndexOf,
    pickRuleOf,
    prismUncertaintyOf,
    rankOrderOf,
    recommendedIndexOf,
    restoredRecommendation,
    type PickRule,
} from './recommendedClock';
import {
    estimatePrismClock,
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
    PRISM_RANKING_MODEL,
    RANKING_MODEL,
    type PrismClockCounts,
    type PrismPartId,
    type PrismUnpricedItemId,
} from 'clock-generator/light';
import { AUTOMATION_240, ELECTROMAGNETIC_330_TWO_SWINGS, viewsOf } from '@/test/checkedLanesFixtures';

interface Clock {
    id: string;
    verdict: ClockVerdict;
    belt_label: string;
    deadlock_risk: string | null;
    inserter_window_count: number;
    ranking: ClockRanking;
    assessment: { items_per_second: number };
}

const TARGET = 240;

interface ClockOptions extends Partial<ClockRanking> {
    verdict?: ClockVerdict;
    belt_label?: string;
    /** The build has a deadlock risk */
    deadlock?: boolean;
    /** The windows the table shows; the ranking's `window_count` unless given */
    shown_windows?: number;
}

/**
 * A stable clock at the target rate on a moving belt, made for it, with 10 wake-ups and 4 windows, on a build without a
 * deadlock risk, unless told otherwise
 */
function clock(id: string, options: ClockOptions = {}): Clock {
    const { verdict = 'stable', belt_label = 'moving (+4 ticks)', deadlock = false, shown_windows, ...ranking } = options;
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
        belt_label,
        deadlock_risk: deadlock ? 'Deadlock risk: inserters 1 and 2 both bring the same item.' : null,
        inserter_window_count: shown_windows ?? full.window_count,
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

describe('recommendedIndexOf', () => {
    it('matches the engine pick across clock outcomes', () => {
        const cases: [string, Clock[], string | null][] = [
            ['is null for no clocks', [], null],
            ['picks the fewest wakeups among the clocks that keep making the rate',
                [clock('a', { wake_ups_per_minute: 12 }), short('near', 0.5), clock('b', { wake_ups_per_minute: 8 })], 'b'],
            ['picks the fewest wakeups whatever belt a clock takes from', [clock('backed', { belt_label: 'backed-up', wake_ups_per_minute: 2 }),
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

    it('breaks a tie on wakeups and signals with the fewer saved recovery cycles', () => {
        const pick = clock('fast', { wake_ups_per_minute: 0, signals_per_minute: 50, recovery_window_cycles: 3 });
        const slow = clock('slow', { wake_ups_per_minute: 0, signals_per_minute: 50.0004, recovery_window_cycles: 33 });
        expect(picked([slow, pick])).toBe('fast');
    });

    it('breaks a tie on elapsed recovery with the shorter window cycle, counted or not', () => {
        const short = clock('short', { signals_per_minute: 30, recovery_window_cycles: 3, window_count: 6 });
        const long = clock('long', { signals_per_minute: 30, recovery_window_cycles: 1, window_count: 2 });
        Object.assign(short.ranking, { recovery_ticks: 720, window_cycle_ticks: 240 });
        Object.assign(long.ranking, { recovery_ticks: 720, window_cycle_ticks: 720 });
        expect(picked([long, short])).toBe('short');

        const uncounted = { wake_ups_per_minute: null, signals_per_minute: null, recovery_ticks: 480 };
        expect(picked([clock('long', { ...uncounted, window_cycle_ticks: 720, window_count: 2 }),
            clock('short', { ...uncounted, window_cycle_ticks: 240, window_count: 6 })])).toBe('short');
    });

    it('ranks an elapsed recovery time ahead of a saved cycle count', () => {
        const costs = { wake_ups_per_minute: 0, signals_per_minute: 30 };
        const saved = clock('saved', { ...costs, recovery_window_cycles: 1 });
        const current = clock('current', { ...costs, recovery_window_cycles: 3, recovery_ticks: 720, window_cycle_ticks: 240 });
        expect(picked([saved, current])).toBe('current');
    });
});

// a clock with no enable windows makes what the build makes unclocked: it comes after every clock with enable windows where no
// clock meets the target rate and none is stable above it, however near it is
describe('a pick with enable windows where a clock with none is nearer', () => {
    type Assessment = { items_per_second: number; disturbance_trial?: null | { survives: boolean; broken_by: string[] };
        start_dependence?: { verdict: 'start-dependent' } | null };
    /** A clock off the target by `off`, with enable windows unless `noWindows`, its recovery tried unless told otherwise */
    const off = (id: string, off_by: number, options: ClockOptions & { no_windows?: boolean; assessment?: Partial<Assessment> } = {}) => {
        const { no_windows = false, assessment = {}, ...ranking } = options;
        const made = short(id, off_by, ranking.holds_expected_output ?? false, { ...ranking, ...(no_windows && { no_enable_windows: true, window_count: 0 }) });
        return { ...made, assessment: { ...made.assessment, disturbance_trial: { survives: false, broken_by: ['iron plate stops arriving'] }, start_dependence: null, ...assessment } };
    };

    it('is the pick the engine selects', () => {
        expect(picked([off('no-windows', 1.66, { no_windows: true }), off('windows', -21.92)] as unknown as Clock[])).toBe('windows');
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

const automation = viewsOf(AUTOMATION_240);
/** The rows of the table the page draws, the stable clocks and the others. What a test clock lacks comes from a kept clock of its verdict */
function tableRowsOf(clocks: Clock[], held?: readonly string[]) {
    const { rows } = clockTableOf(clocks.map(it => {
        const kept = automation.find(view => view.verdict === it.verdict)!;
        return { ...kept, ...it, assessment: { ...kept.assessment, ...it.assessment } };
    }), held);
    return { stable: rows.filter(row => row.status.kind === 'stable'), unstable: rows.filter(row => row.status.kind !== 'stable') };
}

describe('clockTableOf', () => {
    // in list order: 0 stable with 20 wakeups, 1 unstable 2/s short, 2 stable with 5, 3 no recovery 1/s short, 4 unstable 3/s short
    const clocks = [clock('a', { wake_ups_per_minute: 20 }), short('b', -2, false), clock('c', { wake_ups_per_minute: 5 }), short('d', -1), short('e', -3, false)];
    /** The groups by the indexes of their rows with their ranks */
    const groups = (rows: Clock[], options: { held?: readonly string[] } = {}) => {
        const { stable, unstable } = tableRowsOf(rows, options.held);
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
        const held_after = groups(after, { held: heldOrderOf(held, after) });
        expect(held_after.stable).toEqual([[3, 2], [1, 3], [0, 1]]);
        expect(held_after.unstable).toEqual([[4, 4], [2, 5], [5, 6]]);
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

describe('a recommended clock with a loss on a shared lane', () => {
    const views = viewsOf(ELECTROMAGNETIC_330_TWO_SWINGS);
    const index = ELECTROMAGNETIC_330_TWO_SWINGS.selected_index;

    it('is the clock the engine selected', () => {
        expect(recommendedIndexOf(views)).toBe(index);
        expect(views[index].checkedLanes!.copies_made!.items_per_second).toBeCloseTo(318.79, 2);
    });
});

it('uses returned ranks and nullable picks even when equal ids and raw metrics suggest another order', () => {
    const rows = [clock('same', { wake_ups_per_minute: 1 }), clock('same')].map((row, i) => ({
        ...row, ordinary: { rank: 2 - i, occurrence: 'slot-' + i, recommended: false, recommendation: false },
    }));
    expect(rankOrderOf(rows)).toEqual([1, 0]);
    expect(recommendedIndexOf(rows)).toBeNull();
    expect(heldOrderOf(['slot-0'], rows)).toEqual(['slot-0', 'slot-1']);
    const groups = tableRowsOf(rows, ['slot-0']);
    expect(groups.stable.map(row => row.rank)).toEqual([2, 1]);
    expect(restoredRecommendation(rows)).toBeNull();
    rows[1].ordinary.recommendation = true;
    expect(restoredRecommendation(rows)).toBe(1);
    rows[1].ordinary.recommended = true;
    expect(recommendedIndexOf(structuredClone(rows))).toBe(1);
});

it('retains legacy table ranks and output preference without losing top-level occurrences', () => {
    const legacy = [{ ...clock('first'), outputSwingQualified: true }, clock('best', { wake_ups_per_minute: 1 })];
    expect(restoredRecommendation(legacy)).toBeUndefined();
    expect(rankOrderOf(legacy)).toEqual([1, 0]);
    expect(recommendedIndexOf(legacy)).toBe(0);
    const twins = legacy.map((row, index) => ({ ...row, id: 'same', occurrence: 'top-' + index }));
    expect(heldOrderOf([], twins)).toEqual(['top-1', 'top-0']);
});

describe('Prism finished-list ranking and recommendation rules', () => {
    const countsFor = (
        priced_overrides: Partial<Record<PrismPartId, number>> = {},
        unpriced_overrides: Partial<Record<PrismUnpricedItemId, number>> = {},
    ): PrismClockCounts => ({
        priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
        unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>,
        borrowed: [],
        start_count: 1,
    });

    it('orders finished clocks via the engine, puts missing estimates last in group, and distinguishes uncertainty causes', () => {
        const axiom_first = {
            ...clock('axiom-first', { wake_ups_per_minute: 50 }),
            prism_estimate: estimatePrismClock(countsFor({ input_wake_ups: 180, deciders: 2, counters: 1 })),
            longer_check: { answer: 'holds' as const },
        };
        const prism_first = {
            ...clock('prism-first', { wake_ups_per_minute: 200 }),
            prism_estimate: estimatePrismClock(countsFor({ input_wake_ups: 360, deciders: 1, counters: 1 }, { belt_wake_ups: 12 })),
            longer_check: { answer: 'unchecked' as const },
        };
        const missing_estimate = {
            ...clock('no-estimate', { wake_ups_per_minute: 100 }),
            prism_estimate: null,
            longer_check: { answer: 'unchecked' as const },
        };
        const clocks = [axiom_first, missing_estimate, prism_first];
        expect(rankOrderOf(clocks, RANKING_MODEL.short_name)).toEqual([0, 1, 2]);
        expect(rankOrderOf(clocks, PRISM_RANKING_MODEL.short_name)).toEqual([2, 0, 1]);
        expect(defaultSelectionIndexOf(clocks, PRISM_RANKING_MODEL.short_name)).toBe(2);

        // Prism's first clock is unchecked -> not Recommended; Axiom's first clock passed -> not Recommended under Prism because it is #2.
        expect(displayedRecommendedIndexOf(clocks, PRISM_RANKING_MODEL.short_name, { is_running: false })).toBeNull();
        expect(displayedRecommendedIndexOf(clocks, PRISM_RANKING_MODEL.short_name, { is_running: true })).toBeNull();

        // Once Prism's first clock passes the longer check, only it becomes Recommended after generation, never while running.
        const passed = [axiom_first, missing_estimate, { ...prism_first, longer_check: { answer: 'holds' as const } }];
        expect(displayedRecommendedIndexOf(passed, PRISM_RANKING_MODEL.short_name, { is_running: true })).toBeNull();
        expect(displayedRecommendedIndexOf(passed, PRISM_RANKING_MODEL.short_name, { is_running: false })).toBe(2);

        // Explicit 'none' and 'falls_short' never qualify as Recommended.
        const unanswered = [axiom_first, missing_estimate, { ...prism_first, longer_check: { answer: 'none' as const } }];
        expect(displayedRecommendedIndexOf(unanswered, PRISM_RANKING_MODEL.short_name, { is_running: false })).toBeNull();

        // Unpriced difference (belt_wake_ups) marks pick uncertain without price uncertainty.
        const uncertainty = prismUncertaintyOf(clocks, PRISM_RANKING_MODEL.short_name);
        expect(uncertainty?.pick_index).toBe(2);
        expect(uncertainty?.uncertain).toBe(true);
        expect(uncertainty?.price_uncertain).toBe(false);
        expect(uncertainty?.unpriced_differences.map(item => item.id)).toEqual(['belt_wake_ups']);
        expect(prismUncertaintyOf(clocks, RANKING_MODEL.short_name)).toBeNull();
    });
});
