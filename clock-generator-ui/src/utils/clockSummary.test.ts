import { describe, expect, it } from 'vitest';
import type { ClockRanking, ClockVerdict, OscillationFacts, CheckedLanes } from 'clock-generator/browser';
import { cardWarningOf, copyBlueprintLabelOf, rateWarningOf } from './rateWarning';
import { startCheckSummary } from './modelAssumptions';
import {
    REASON_WORDS,
    SUMMARY_COPY,
    attemptResultOf,
    outputTermOf,
    signalsText,
    makesText,
    recoversOf,
    oscillationWords,
    statusOf,
    wakeUpsText,
    type SummaryClock,
} from './clockSummary';
import { AUTOMATION_240, viewOf, ELECTROMAGNETIC_330 } from '../test/checkedLanesFixtures';
import { shownRateOf, type RatedClock } from './shownRate';

const TARGET = 240;

type Loss = NonNullable<SummaryClock['assessment']['disturbance_trial']>;

interface ClockOptions extends Partial<ClockRanking> {
    verdict?: ClockVerdict;
    belt_label?: string;
    deadlock?: boolean;
    deciders?: number;
    /** Over the recovery result its verdict gives; null when its recovery was not tried */
    loss?: Partial<Loss> | null;
}

/** A stable clock at the target rate, made for the belt asked for, with 10 wake-ups, 4 windows and 4 deciders, unless told otherwise */
function clock(id: string, options: ClockOptions = {}): SummaryClock {
    const { verdict = 'stable', belt_label = 'moving (+4 ticks)', deadlock = false, deciders = 4, loss, ...ranking } = options;
    const full: ClockRanking = {
        meets_target_rate: true,
        rate_off_target: 0,
        holds_expected_output: true,
        wake_ups_per_minute: 10,
        window_count: 4,
        ...ranking,
    };
    const tried: Loss | null = verdict === 'unstable' ? null : {
        survives: verdict === 'stable', broken_by: verdict === 'no recovery' ? ['an input stops arriving'] : [], recovered_after_window_cycles: verdict === 'stable' ? 1 : null,
    };
    return {
        id, label: `Engine name of ${id}`, verdict, beltLabel: belt_label, deciders,
        deadlockRisk: deadlock ? 'Deadlock risk: inserters 1 and 2 both bring the same item.' : null,
        ranking: full,
        assessment: {
            holds: verdict !== 'unstable',
            items_per_second: TARGET + full.rate_off_target,
            wake_ups_per_minute: full.wake_ups_per_minute,
            disturbance_trial: loss === null || tried === null ? null : { ...tried, ...loss },
            start_dependence: null,
        },
    };
}

describe('sampled starts remain separate from rate and recovery', () => {
    it('names a target-rate dependent clock and retains its evaluated recovery and actual sample counts', () => {
        const dependent = clock('dependent', { verdict: 'unstable', meets_target_rate: false });
        dependent.assessment = { ...dependent.assessment, holds: true,
            disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 2 },
            start_dependence: { verdict: 'start-dependent', expected_output_items: 240,
                starts: ['cold', 'ascending'].map((id, i) => ({ id, label: id, reaches_target: i === 0,
                    output_items_per_window_cycle: i === 0 ? 240 : 120, cycle: null, off_bins: null, span_items: null, long_run_keeps_up: i === 0 })) } };
        expect(statusOf(dependent)).toEqual({ kind: 'start-dependent', text: 'Start-dependent' });
        expect(recoversOf(dependent)).toMatchObject({ kind: 'yes', value: SUMMARY_COPY.recoversYes });
        expect(rateWarningOf(dependent)).toContain('some sampled starts');
        expect(rateWarningOf(dependent)).not.toContain('240 of 240');
        expect(startCheckSummary([dependent], { startDependenceRequested: true, complete: true })).toBe('Tried from 2 other starting states, across 1 of 1 clocks.');
        const unavailable = clock('unavailable');
        expect(startCheckSummary([unavailable], { startDependenceRequested: false, complete: true })).toBe('Other starting states were not tried.');
        expect(startCheckSummary([unavailable], { startDependenceRequested: true, complete: true })).toBe('Results for other starting states are unavailable.');
        expect(startCheckSummary([dependent, unavailable], { startDependenceRequested: true, complete: false })).toBe('This generation is incomplete. Tried from 2 other starting states, across 1 of 2 clocks. Results for other starting states are unavailable for 1.');
        expect(startCheckSummary([], { startDependenceRequested: true, complete: true })).toBe('No clocks were available to check.');
        expect(recoversOf(clock('untried', { loss: null }))).toMatchObject({ kind: 'not-tested', value: SUMMARY_COPY.recoversUnavailable });
        // the loss trials' baseline missed its output: no cause, so no verdict on recovery
        const baseline = clock('baseline', { verdict: 'no recovery', meets_target_rate: false, loss: { broken_by: [] } });
        expect(recoversOf(baseline)).toMatchObject({ value: SUMMARY_COPY.recoversUnavailable, detail: SUMMARY_COPY.recoversBaselineUnavailableDetail });
        expect(statusOf(baseline)).toEqual({ kind: 'error', text: 'Error', detail: SUMMARY_COPY.errorBaselineMissed });
    });
});

/** A clock with a loss on a lane its copies share, and the reason code of its cause where one is given */
function withLoss(base: SummaryClock, code?: 'belt_gaps'): SummaryClock {
    return { ...base, assessment: { ...base.assessment, shared_lane_losses: [{} as never] },
        checkedLanes: { cause: { ...(code !== undefined && { reason: { code, data: { missed: 6, with_gap: 3 } } }) } } as never };
}

/** A clock that only the rule on a rocket silo's cargo refuses */
const deadlockRisk = (base: SummaryClock): SummaryClock => ({ ...base, asBuilt: { silo_deadlock_risk: 'Rocket silo 1 gets two items.' } as never });

/** A clock whose shared lanes were not checked: its one loss, of kind `not_checked`, with the code of a missing feature where given */
function notChecked(base: SummaryClock, code?: 'missing_feature'): SummaryClock {
    return { ...base, assessment: { ...base.assessment,
        shared_lane_losses: [{ kind: 'not_checked', reason: 'a run with a made-up entity', text: '', ...(code !== undefined && { code }) }] } };
}

describe('outputTermOf', () => {
    it('summarizes the evaluated output for each clock outcome', () => {
        const cases: [string, SummaryClock, ReturnType<typeof outputTermOf>][] = [
            ['is Stable for a stable clock at the setpoint', clock('a'), { term: 'Stable' }],
            ['is Stable for a clock with no recovery at the setpoint: its own chip says that', clock('a', { verdict: 'no recovery' }), { term: 'Stable' }],
            ['is Underproduces below the setpoint, with the rate', clock('a', { verdict: 'unstable', meets_target_rate: false, rate_off_target: -48 }),
                { term: 'Underproduces', detail: 'makes 192/s of 240/s' }],
            ['is Overproduces above the setpoint, with the rate, whatever the verdict', clock('a', { verdict: 'unstable', meets_target_rate: false, rate_off_target: 10 }),
                { term: 'Overproduces', detail: 'makes 250/s of 240/s' }],
            ['is Overproduces for a stable clock over the setpoint', clock('a', { meets_target_rate: false, rate_off_target: 12.5, stable_above_target: true }),
                { term: 'Overproduces', detail: 'makes 252.5/s of 240/s' }],
            ['is Stable for a rounded clock that runs fast and meets the target by the selection\'s rule', clock('a', { rate_off_target: 0.24, runs_fast: 0.001 }),
                { term: 'Stable' }],
            ['is Overproduces for a rounded clock that runs fast and does not meet the target', clock('a', { meets_target_rate: false, rate_off_target: 0.24 }),
                { term: 'Overproduces', detail: 'makes 240.24/s of 240/s' }],
            ['is Underproduces at the setpoint with a loss on a shared lane, with the words for its reason code',
                withLoss(clock('a', { verdict: 'unstable' }), 'belt_gaps'), { term: 'Underproduces', detail: 'Missed pickups due to belt gaps' }],
            ['is Underproduces at the setpoint with a loss on a shared lane and no reason code, with nothing beside it',
                withLoss(clock('a', { verdict: 'unstable' })), { term: 'Underproduces' }],
            ['is No lane check at the setpoint where the generator cannot do the check of the shared lanes yet (the code of the loss)',
                notChecked(clock('a', { verdict: 'unstable' }), 'missing_feature'), { term: 'No lane check', detail: 'the generator cannot do this check at this time' }],
            ['is Deadlock risk at the setpoint where only the rule on a rocket silo\'s cargo refuses the clock',
                deadlockRisk(clock('a', { verdict: 'unstable' })), { term: 'Deadlock risk' }],
            ['is Underproduces, not Deadlock risk, for a clock of such a build that falls short',
                deadlockRisk(clock('a', { verdict: 'unstable', meets_target_rate: false, rate_off_target: -48 })), { term: 'Underproduces', detail: 'makes 192/s of 240/s' }],
            ['is No lane check at the setpoint where the check of the shared lanes stopped with an error',
                notChecked(clock('a', { verdict: 'unstable' })), { term: 'No lane check', detail: 'the lanes could not be checked' }],
            ['is Overproduces at the setpoint with no shared-lane loss where the judged output is above the expected output',
                { ...clock('a', { verdict: 'unstable' }), asBuilt: { actual_output_items: 352 } as never, expectedOutputItems: 336 }, { term: 'Overproduces' }],
            ['is Underproduces at the setpoint with no shared-lane loss where the judged output is below the expected output',
                { ...clock('a', { verdict: 'unstable' }), asBuilt: { actual_output_items: 320 } as never, expectedOutputItems: 336 }, { term: 'Underproduces' }],
            // neither number decides (no clock of the samples comes here): Underproduces, as the verdict unstable said before
            ['is Underproduces at the setpoint with no shared-lane loss where the judged output is not known',
                { ...clock('a', { verdict: 'unstable' }), asBuilt: null, expectedOutputItems: 336 }, { term: 'Underproduces' }],
            ['is Underproduces at the setpoint with no shared-lane loss where the judged output is the expected output',
                { ...clock('a', { verdict: 'unstable' }), asBuilt: { actual_output_items: 336 } as never, expectedOutputItems: 336 }, { term: 'Underproduces' }],
        ];
        for (const [, given, expected] of cases) {
            expect(outputTermOf(given)).toEqual(expected);
        }
    });

    it('says the rate with the verb of a target that counts the item destroyed', () => {
        const destroyed = { ...clock('a', { meets_target_rate: false, rate_off_target: -40 }), counts: 'destroyed' as const };
        expect(outputTermOf(destroyed).detail).toBe('destroys 200/s of 240/s');
    });
    it('says no rate beside a clock with no enable windows whose rate was not checked', () => {
        const base = clock('fluid', { verdict: 'unstable', meets_target_rate: false, rate_off_target: -48, no_enable_windows: true, wake_ups_per_minute: null });
        const unchecked: SummaryClock = { ...base, assessment: { ...base.assessment, product_kind: 'fluid' }, asBuilt: null };
        expect(outputTermOf(unchecked).detail).toBeUndefined();
    });
});

/** The engine's numbers of a long run whose mean is the expected output and whose bins are uneven (`as_built.output_reason`) */
function oscillation(made: number[] | null, options: Partial<OscillationFacts> = {}): OscillationFacts {
    return { expected: 288, window_cycles_per_bin: 1, tolerance: 16, bins: made?.length ?? 90, proven: true, repeat_window_cycles: made?.length ?? 90,
        ...(made !== null && { made }), ...options };
}

/** A clock at the setpoint that does not hold, whose long run has the numbers given */
function oscillating(facts: OscillationFacts, copies = 1): SummaryClock {
    return { ...clock('o', { verdict: 'unstable' }), copies, expectedOutputItems: 288,
        asBuilt: { holds: false, actual_output_items: 288, start_phases_checked: 1, output_reason: { code: 'oscillation', data: facts } } };
}

/** 26 window cycles of 288 items, but those given */
const repeatOf = (pairs: [number, number][]) => {
    const made = new Array<number>(26).fill(288);
    for (const [at, items] of pairs) made[at] = items;
    return made;
};

describe('Oscillates: a clock whose long run makes the expected output on average, with window cycles off it', () => {
    it('explains oscillation from the measured periods and output', () => {
        const cases: [string, OscillationFacts, number, string][] = [
            ['one high and one low window cycle, the repeat proven', oscillation(repeatOf([[1, 432], [17, 144]])), 1,
                'makes 432 then 144 items a window cycle, 288 expected · repeats every 26 window cycles'],
            ['one low then one high, in the order they come', oscillation(repeatOf([[3, 144], [9, 432]])), 1,
                'makes 144 then 432 items a window cycle, 288 expected · repeats every 26 window cycles'],
            ['several window cycles off: the lowest and the highest', oscillation(repeatOf([[0, 320], [3, 352], [9, 240], [20, 240]])), 1,
                'makes 240 to 352 items a window cycle, 288 expected · repeats every 26 window cycles'],
            ['two off on the same side: the lowest and the highest', oscillation(repeatOf([[1, 320], [2, 320], [5, 272], [6, 272], [7, 272], [8, 272]])), 1,
                'makes 272 to 320 items a window cycle, 288 expected · repeats every 26 window cycles'],
            ['a sampled run: no repeat said', oscillation(repeatOf([[1, 432], [17, 144]]), { proven: false, repeat_window_cycles: null }), 1,
                'makes 432 then 144 items a window cycle, 288 expected'],
            ['a list the engine cut: its highest and lowest', oscillation(null, { cut: { highest: { at: 5, items: 432 }, lowest: { at: 84, items: 144 } } }), 1,
                'makes 144 to 432 items a window cycle, 288 expected · repeats every 90 window cycles'],
            ['bins of a fractional window cycle\'s repeat', oscillation(repeatOf([[1, 432], [17, 144]]), { window_cycles_per_bin: 19, repeat_window_cycles: 26 * 19 }), 1,
                'makes 432 then 144 items each 19 window cycles, 288 expected · repeats every 494 window cycles'],
            ['a build of more copies: the items are of one copy', oscillation(repeatOf([[1, 432], [17, 144]])), 9,
                'one copy makes 432 then 144 items a window cycle, 288 expected · repeats every 26 window cycles'],
            ['a build of half a copy: the items are of one full copy', oscillation(repeatOf([[1, 432], [17, 144]])), 0.5,
                'one copy makes 432 then 144 items a window cycle, 288 expected · repeats every 26 window cycles'],
        ];
        for (const [, facts, copies, words] of cases) {
            expect(oscillationWords(facts, copies)).toBe(words);
            expect(outputTermOf(oscillating(facts, copies))).toEqual({ term: 'Oscillates', detail: words });
            expect(statusOf(oscillating(facts, copies))).toEqual({ kind: 'oscillates', text: 'Oscillates', detail: words });
        }
    });

    it('says the verb of a target that counts the item destroyed', () => {
        expect(oscillationWords(oscillation(repeatOf([[1, 432], [17, 144]])), 1, 'destroyed')).toMatch(/^destroys 432 then 144/);
    });

    it('comes after the rate off the setpoint and after a loss on a shared lane', () => {
        const facts = oscillation(repeatOf([[1, 432], [17, 144]]));
        const off = { ...oscillating(facts), ranking: { ...oscillating(facts).ranking, meets_target_rate: false, rate_off_target: -48 } };
        off.assessment = { ...off.assessment, items_per_second: 192 };
        expect(statusOf(off)).toEqual({ kind: 'underproduces', text: 'Underproduces', detail: 'makes 192/s of 240/s' });
        expect(statusOf(withLoss(oscillating(facts))).kind).toBe('underproduces');
    });

    it('says Oscillates with the reason when available', () => {
        expect(statusOf(oscillating(oscillation(repeatOf([[1, 432], [17, 144]]))))).toEqual({ kind: 'oscillates', text: 'Oscillates',
            detail: 'makes 432 then 144 items a window cycle, 288 expected · repeats every 26 window cycles' });

        const plain = { ...clock('a', { verdict: 'unstable' }), asBuilt: { holds: false, actual_output_items: 288, start_phases_checked: 1 }, expectedOutputItems: 288 };
        expect(statusOf(plain)).toEqual({ kind: 'underproduces', text: 'Underproduces' });
    });
});

describe('attemptResultOf', () => {
    it('says a swing count that holds holds the rate, and one that does not underproduces or overproduces by its output', () => {
        expect(attemptResultOf({ holds: true, actual_output_items: 32, expected_output_items: 32 })).toBe('Holds the rate');
        expect(attemptResultOf({ holds: false, actual_output_items: 16, expected_output_items: 32 })).toBe('Underproduces');
        expect(attemptResultOf({ holds: false, actual_output_items: 352, expected_output_items: 336 })).toBe('Overproduces');
    });
});

describe('REASON_WORDS', () => {
    it('has the words for each reason code the engine gives', () => {
        expect(Object.keys(REASON_WORDS).sort()).toEqual(['belt_gaps', 'target_full', 'unknown']);
        expect(REASON_WORDS.belt_gaps).toBe('Missed pickups due to belt gaps');
        expect(REASON_WORDS.target_full).not.toBe('');
        // a loss with no diagnostic: the chip stands alone
        expect(REASON_WORDS.unknown).toBe('');
    });
});

describe('recoversOf', () => {
    it('reports whether the clock recovers and in which simulation', () => {
        expect(recoversOf(clock('a'))).toMatchObject({ kind: 'yes', value: SUMMARY_COPY.recoversYes });

        const result = recoversOf(clock('a', { verdict: 'no recovery', loss: { broken_by: ['coal stops arriving', 'iron plate is not taken away'] } }));
        expect(result.kind).toBe('no');
        expect(result.detail).toContain('coal stops arriving, or after iron plate is not taken away');
        expect(recoversOf(clock('b', { verdict: 'no recovery' })).detail).toContain('an input stops arriving');

        const not_tried = ' Not tried, since one failure is enough: iron plate stops arriving, iron gear wheel is not taken away.';
        const stopped = clock('a', { verdict: 'no recovery', loss: { broken_by: ['coal stops arriving'], not_tried: ['iron plate stops arriving', 'iron gear wheel is not taken away'] } });
        expect(recoversOf(stopped).detail).toBe(`${SUMMARY_COPY.recoversNoDetail('coal stops arriving')}${not_tried}`);
        expect(rateWarningOf(stopped)).toContain(`after coal stops arriving for a while, the build does not go back to its rate by itself in the simulator.${not_tried}`);
        // all tried: nothing is said
        expect(recoversOf(clock('b', { verdict: 'no recovery', loss: { broken_by: ['coal stops arriving'] } })).detail).not.toContain('Not tried');

        expect(recoversOf(clock('a')).detail).toMatch(/^In the simulator, /);
        expect(recoversOf(clock('b', { verdict: 'no recovery' })).detail).toMatch(/^In the simulator, /);
    });

    it('describes recovery only when the trials provide a result', () => {
        const reason = 'A clock of 47.537 ticks does not repeat in whole ticks, so its output cannot be counted by the period';
        const untried = clock('a', { loss: null });
        untried.assessment.disturbance_trial_not_tried = reason;
        expect(recoversOf(untried)).toEqual({ kind: 'not-tested', value: SUMMARY_COPY.recoversUnavailable, detail: SUMMARY_COPY.recoversNotTriedDetail(reason) });
        // the why itself, and the window cycle that closes it
        expect(recoversOf(untried).detail).toContain(`: ${reason}.`);

        expect(recoversOf(clock('a', { verdict: 'unstable' }))).toMatchObject({ kind: 'not-tested', value: SUMMARY_COPY.recoversNotTested });
    });
});

describe('makesText and wakeUpsText', () => {
    it('names the total scope unless there is exactly one copy', () => {
        expect(makesText(clock('a'), 11)).toEqual({ value: SUMMARY_COPY.makes('240'), sub: SUMMARY_COPY.allCopies(11) });
        expect(makesText(clock('a'), 1)).toEqual({ value: SUMMARY_COPY.makes('240'), sub: '' });
    });

    it('preserves fractional copies in the rate and wakeups', () => {
        for (const copies of [0.0625, 0.9999, 1.0001]) {
            const result = clock('a', { rate_off_target: -0.125, wake_ups_per_minute: 17.6 });
            expect(makesText(result, copies)).toEqual({ value: SUMMARY_COPY.makes('239.88'), sub: `all ${copies} copies` });
            // rounded as the table rounds them, for one copy
            expect(wakeUpsText(result)).toEqual({ value: SUMMARY_COPY.wakeUps(18), sub: SUMMARY_COPY.oneCopy });
        }
    });

    it('rounds the rate to two decimals', () => {
        expect(makesText(clock('a', { rate_off_target: -0.123 }), 1).value).toBe(SUMMARY_COPY.makes('239.88'));
    });

    it('says where the wakeups are the average of the start points, and the cold start\'s figure where it is far off it', () => {
        const averaged = (cold: number, figures: number[]): SummaryClock => {
            const base = clock('a');
            const mean = [cold, ...figures].reduce((sum, it) => sum + it, 0) / (figures.length + 1);
            return { ...base, assessment: { ...base.assessment, wake_ups_per_minute: mean,
                wake_ups_from_starts: { places: [0, ...figures.map((_, index) => 28 * (index + 1))], wake_ups_per_minute: [cold, ...figures], mean } } };
        };
        expect(wakeUpsText(averaged(978.6, Array(11).fill(1182.6)))).toEqual({ value: '1166 a minute', sub: 'one copy, average of 12 start points; 979 from the backpressure start' });
        expect(wakeUpsText(averaged(978.6, Array(11).fill(1182.6)), 'cold')).toEqual({ value: '1166 a minute', sub: 'one copy, average of 12 start points; 979 from the cold start' });
        expect(wakeUpsText(averaged(1258.3, [1258.3, 1257.9, 1278.2, 1277.5, 1207.7, 1207.7, 1207.5, 1277.5, 1277.5, 1226.3, 1226.5])))
            .toEqual({ value: '1247 a minute', sub: 'one copy, average of 12 start points' });
    });

    it('says "Not counted" when they were not', () => {
        expect(wakeUpsText(clock('a', { wake_ups_per_minute: null }))).toEqual({ value: SUMMARY_COPY.wakeUpsNotCounted, sub: '' });
    });
});

describe('signalsText', () => {
    it('gives the measured signal count when one is available', () => {
        const counted = clock('a');
        counted.assessment = { ...counted.assessment, signals_per_minute: 40.4 };
        expect(signalsText(counted)).toEqual({ value: SUMMARY_COPY.wakeUps(40), sub: SUMMARY_COPY.oneCopy });

        const uncounted = clock('a');
        uncounted.assessment = { ...uncounted.assessment, signals_per_minute: null };
        expect(signalsText(uncounted)).toEqual({ value: SUMMARY_COPY.wakeUpsNotCounted, sub: '' });
        expect(signalsText(clock('b'))).toEqual({ value: SUMMARY_COPY.wakeUpsNotCounted, sub: '' });
    });
});

/** A clock with a result of an older engine or a trial that stopped: no recovery result, and the engine's reason where it gives one */
function untried(base: SummaryClock, reason?: string): SummaryClock {
    return { ...base, assessment: { ...base.assessment, disturbance_trial: null, ...(reason !== undefined && { disturbance_trial_not_tried: reason }) } };
}

describe('statusOf: the one status the chip, the Status column and the full table say', () => {
    it('reports a consistent status across clock outcomes', () => {
        const cases: [string, SummaryClock, ReturnType<typeof statusOf>][] = [
            ['is Stable for a clock that holds the rate and recovers', clock('a'), { kind: 'stable', text: 'Stable' }],
            ['says that a clock under the setpoint underproduces, before whether it recovers',
                clock('a', { verdict: 'no recovery', meets_target_rate: false, rate_off_target: -48 }), { kind: 'underproduces', text: 'Underproduces', detail: 'makes 192/s of 240/s' }],
            ['says that a clock whose verdict is unstable underproduces below the setpoint',
                clock('a', { verdict: 'unstable', meets_target_rate: false, rate_off_target: -48 }), { kind: 'underproduces', text: 'Underproduces', detail: 'makes 192/s of 240/s' }],
            ['says that a clock whose verdict is unstable overproduces above the setpoint',
                clock('a', { verdict: 'unstable', meets_target_rate: false, rate_off_target: 10 }), { kind: 'overproduces', text: 'Overproduces', detail: 'makes 250/s of 240/s' }],
            ['is Stable for a rate less than half a hundredth off', clock('a', { rate_off_target: -0.004 }), { kind: 'stable', text: 'Stable' }],
            ['is Stable for a rounded clock that runs fast and meets the target, as for any clock that meets it',
                clock('a', { rate_off_target: 0.24, runs_fast: 0.001 }), { kind: 'stable', text: 'Stable' }],
            ['says that a stable clock above the setpoint that does not meet the target overproduces',
                clock('a', { meets_target_rate: false, rate_off_target: 12.5, stable_above_target: true }), { kind: 'overproduces', text: 'Overproduces', detail: 'makes 252.5/s of 240/s' }],
            ['says that a clock whose verdict is unstable underproduces at the target rate too', withLoss(clock('b', { verdict: 'unstable' })), { kind: 'underproduces', text: 'Underproduces' }],
            ['gives the engine\'s reason beside Underproduces', withLoss(clock('a', { verdict: 'unstable' }), 'belt_gaps'),
                { kind: 'underproduces', text: 'Underproduces', detail: 'Missed pickups due to belt gaps' }],
            ['says No lane check, not Underproduces, of a clock whose shared lanes the generator cannot check yet',
                notChecked(clock('b', { verdict: 'unstable' }), 'missing_feature'), { kind: 'no-lane-check', text: 'No lane check', detail: 'the generator cannot do this check at this time' }],
            ['says Deadlock risk, not Underproduces, of a clock that only the rule on a rocket silo\'s cargo refuses',
                deadlockRisk(clock('b', { verdict: 'unstable' })), { kind: 'deadlock-risk', text: 'Deadlock risk' }],
            ['says No lane check, not Underproduces, of a clock whose check of the shared lanes stopped with an error',
                notChecked(clock('b', { verdict: 'unstable' })), { kind: 'no-lane-check', text: 'No lane check', detail: 'the lanes could not be checked' }],
            ['says No recovery of a clock that does not recover', clock('a', { verdict: 'no recovery' }), { kind: 'no-recovery', text: 'No recovery' }],
            ['says No recovery of a clock with a deadlock risk that meets the target: no special case',
                clock('a', { verdict: 'no recovery', deadlock: true }), { kind: 'no-recovery', text: 'No recovery' }],
            ['says that a clock underproduces before its recovery gave no answer', untried(clock('a', { verdict: 'unstable', meets_target_rate: false, rate_off_target: -48 })),
                { kind: 'underproduces', text: 'Underproduces', detail: 'makes 192/s of 240/s' }],
            ['says Error with the engine\'s reason, as data, where the loss trials could not be run',
                untried(clock('a'), 'the build has no loss to try'), { kind: 'error', text: 'Error', detail: 'the build has no loss to try' }],
            ['says Error where the run with nothing cut did not make its expected output',
                clock('a', { loss: { survives: false, broken_by: [] } }), { kind: 'error', text: 'Error', detail: SUMMARY_COPY.errorBaselineMissed }],
            ['says Error where there is no recovery result', untried(clock('a')), { kind: 'error', text: 'Error', detail: SUMMARY_COPY.errorNoResult }],
            ['says Error, not Stable, of a clock that is not unstable and whose recovery gave no answer', untried(clock('a'), 'stopped'),
                { kind: 'error', text: 'Error', detail: 'stopped' }],
            ['says Error of a clock with no recovery whose trials gave no answer', untried(clock('a', { verdict: 'no recovery' })),
                { kind: 'error', text: 'Error', detail: SUMMARY_COPY.errorNoResult }],
        ];
        for (const [, result, expected] of cases) {
            expect(statusOf(result)).toEqual(expected);
        }
    });

    it('says Start-dependent before the rate off the setpoint', () => {
        const dependent = clock('a', { verdict: 'unstable', meets_target_rate: false, rate_off_target: -48 });
        dependent.assessment = { ...dependent.assessment, start_dependence: { verdict: 'start-dependent', expected_output_items: 240, starts: [] } };
        expect(statusOf(dependent)).toEqual({ kind: 'start-dependent', text: 'Start-dependent' });
    });
});

describe('the help of the Status column', () => {
    it('names every status the column can show, each once', () => {
        const help = SUMMARY_COPY.statusHelp.map(([word, meaning]) => `${word}: ${meaning}`).join(' ');
        for (const word of ['Stable', 'Underproduces', 'Overproduces', 'Oscillates', 'No recovery', 'Error', 'Start-dependent', 'No lane check', 'Deadlock risk']) {
            expect(help.split(word).length - 1, word).toBe(1);
        }
        expect(SUMMARY_COPY.statusHelp.map(([word]) => word)).toEqual([SUMMARY_COPY.stable, SUMMARY_COPY.underproduces, SUMMARY_COPY.overproduces,
            SUMMARY_COPY.oscillates, SUMMARY_COPY.noRecovery, SUMMARY_COPY.error, SUMMARY_COPY.startDependent, SUMMARY_COPY.noLaneCheck, SUMMARY_COPY.deadlockRisk]);
    });
});

describe('SUMMARY_COPY', () => {
    it('uses the glossary words, not the old ones', () => {
        const texts = Object.values(SUMMARY_COPY)
            .flatMap(it => typeof it === 'string' ? [it] : Array.isArray(it) ? it.flat() : [(it as (...args: unknown[]) => string)('2', '3')]);
        for (const text of texts) {
            expect(text).not.toMatch(/potential|backpressure(?! start)|hands?\b|transfer|starved|jammed|wake window|wake-up/i);
            expect(text.length).toBeGreaterThan(0);
        }
    });
});

// the rate the engine gives for all the copies on their shared lanes (checked_lanes.copies_made), read from its own results
describe('the rate of a clock with a loss on a shared lane: what all the copies made together', () => {
    const takt = viewOf(AUTOMATION_240, 'takt_batches_observed');
    const stable = viewOf(AUTOMATION_240, 'time_study_windows');
    /** The same clock from an older result, which has no rate of the copies */
    const older = (view: SummaryClock): SummaryClock => ({ ...view, checkedLanes: { ...view.checkedLanes!, copies_made: undefined } });

    it('shows the copies\' measured rate in the summary', () => {
        expect(makesText(takt, 9)).toEqual({ value: '234.07/s', sub: 'all 9 copies' });
        expect(makesText(stable, 9)).toEqual({ value: '240/s', sub: 'all 9 copies' });
    });

    it('is compared with the setpoint in the status, and in the words beside it', () => {
        const detail = 'makes 234.07/s of 240/s';
        expect(outputTermOf(takt)).toEqual({ term: SUMMARY_COPY.underproduces, detail });
        expect(statusOf(takt)).toEqual({ kind: 'underproduces', text: SUMMARY_COPY.underproduces, detail });
        // no rate of the copies: the reason of the loss, as before
        expect(outputTermOf(older(takt))).toEqual({ term: SUMMARY_COPY.underproduces, detail: REASON_WORDS.target_full });
    });

    it.each([0, 2])('underproduces, warns and says so on Copy where one copy runs %s/s over the setpoint', rate_off_target => {
        const alone = clock('a', { verdict: 'unstable', meets_target_rate: false, rate_off_target });
        const lossy = withLoss(alone);
        const measured: SummaryClock = { ...lossy, checkedLanes: { ...lossy.checkedLanes!, copies_made: { items_per_second: 210, window_cycles: 30 } } };
        expect(statusOf(measured)).toEqual({ kind: 'underproduces', text: 'Underproduces', detail: 'makes 210/s of 240/s' });
        expect(cardWarningOf({ ...measured, insights: [] })).toContain('it runs at 210/s; requested 240/s');
        expect(copyBlueprintLabelOf(measured, false)).toBe('Copy blueprint (210/s, below setpoint)');
        // without the loss, the rate of one copy
        expect(copyBlueprintLabelOf(alone, false)).toBe('Copy blueprint');
        expect(statusOf(alone).kind).toBe(rate_off_target === 0 ? 'underproduces' : 'overproduces');
    });

    it('uses the clock-only rate when there is no applicable measurement from the copies', () => {
        expect(makesText(older(takt), 9).value).toBe('240/s');

        expect(makesText(viewOf(AUTOMATION_240, 'pitch_pickups'), 9).value).toBe('240/s');
        expect(makesText(viewOf(AUTOMATION_240, 'takt_batches_observed_swings_4'), 9).value).toBe('180/s');
    });

    it('is beside the chip of a clock off the setpoint that has a loss: "makes" the copies\' rate', () => {
        const off = { ...withLoss(clock('a', { verdict: 'unstable', meets_target_rate: false, rate_off_target: -60 })) };
        const measured: SummaryClock = { ...off, checkedLanes: { ...off.checkedLanes!, copies_made: { items_per_second: 171.5, window_cycles: 30 } } };
        expect(outputTermOf(measured)).toEqual({ term: SUMMARY_COPY.underproduces, detail: 'makes 171.5/s of 240/s' });
        expect(outputTermOf(off)).toEqual({ term: SUMMARY_COPY.underproduces, detail: 'makes 180/s of 240/s' });
    });
});

const made = (items_per_second: number): CheckedLanes => ({ copies_made: { items_per_second, window_cycles: 63 } }) as CheckedLanes;
const rated = (losses: number, checked_lanes?: CheckedLanes): RatedClock => ({
    assessment: { items_per_second: 240, shared_lane_losses: Array.from({ length: losses }, () => ({}) as never) },
    ...(checked_lanes !== undefined && { checkedLanes: checked_lanes }),
});

describe('shownRateOf', () => {
    it('gives what all the copies made in their run together on a clock with a loss on a shared lane', () => {
        expect(shownRateOf(rated(4, made(234.074074074)))).toBe(234.074074074);
    });

    it('uses the clock-only rate without an applicable result for the copies', () => {
        expect(shownRateOf(rated(0, made(239.5)))).toBe(240);
        expect(shownRateOf({ assessment: { items_per_second: 240 }, checkedLanes: made(239.5) })).toBe(240);

        expect(shownRateOf(rated(4, {} as CheckedLanes))).toBe(240);
        expect(shownRateOf(rated(4))).toBe(240);
    });

    it('reads the engine\'s results: the 216-tick automation science clock, and a stable clock of each', () => {
        expect(shownRateOf(viewOf(AUTOMATION_240, 'takt_batches_observed'))).toBeCloseTo(234.074074, 6);
        expect(shownRateOf(viewOf(AUTOMATION_240, 'time_study_windows'))).toBe(240);
        expect(shownRateOf(viewOf(ELECTROMAGNETIC_330, 'takt_batches_observed'))).toBe(330);
    });
});
