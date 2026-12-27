import type { ItemRef } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import type { ClockAlternativeView } from '../worker/resultTypes';
import { AUTOMATION_240, errorCaseViews, TRIALS_NOT_MADE_REASON, viewOf } from '../test/checkedLanesFixtures';
import { SUMMARY_COPY } from './clockSummary';
import type { TrialCount } from 'clock-generator/browser';
import { testPipelineOf, trialCountText, type TestBox } from './testPipeline';
import { oscillatingOf } from '../test/oscillationFixture';

/** Each box as "state: result | detail" */
const said = (clock: ClockAlternativeView) => testPipelineOf(clock).map((box: TestBox) => `${box.state}: ${box.result} | ${box.detail}`);
const namesOf = (clock: ClockAlternativeView) => testPipelineOf(clock).map(box => box.name);
const clock = (id: string) => viewOf(AUTOMATION_240, id);

describe('the tests of a clock, from the result\'s data', () => {
    it('names the three tests in the ruled order, with the copies the headline counts', () => {
        expect(namesOf(clock('time_study_windows'))).toEqual(['One copy alone', 'All 9 copies together', 'Loss of inputs']);
    });

    it('reports held and missed rates from the single-clock and shared-lane checks', () => {
        expect(said(clock('takt_batches_observed_swings_4'))).toEqual([
            'failed: Makes 180/s of 240/s | At steady state.',
            'not-run: Not run | One copy alone does not hold its rate.',
            'not-run: Not run | One copy alone does not hold its rate.',
        ]);

        expect(said(clock('time_study_windows'))).toEqual([
            'passed: Holds 240/s | At steady state.',
            'passed: Holds 240/s | On the lanes the copies share.',
            'passed: Recovers | After a supply stop and after an output blockage.',
        ]);

        expect(said(clock('takt_batches_observed'))).toEqual([
            'passed: Holds 240/s | At steady state.',
            'failed: Makes 234.07/s of 240/s | On the lanes the copies share.',
            'passed: One copy recovers | The copies are not tried: they do not hold their rate.',
        ]);
    });

    it('all the copies pass and the copies do not recover (the trials on the copies, made only after one copy recovers)', () => {
        const pitch = clock('pitch_pickups');
        expect(pitch.assessment.disturbance_trial?.on_copies?.survives).toBe(false);
        expect(said(pitch)).toEqual([
            'passed: Holds 240/s | At steady state.',
            'passed: Holds 240/s | On the lanes the copies share.',
            'failed: The copies do not recover | One copy alone recovers.',
        ]);
    });

    it('a loss and one copy does not recover', () => {
        const one = clock('takt_batches_swings_1');
        expect(one.assessment.disturbance_trial?.on_copies).toBeUndefined();
        expect(said(one)).toEqual([
            'passed: Holds 240/s | At steady state.',
            'failed: Makes 234.46/s of 240/s | On the lanes the copies share.',
            'failed: One copy does not recover | It does not go back to its rate by itself.',
        ]);
    });

    it('a build of one copy: the inserters together do not apply where no lane is used by several, whatever one copy does', () => {
        const one = { ...clock('time_study_windows'), copies: 1, checkedLanes: undefined };
        expect(namesOf(one)[1]).toBe('Inserters together');
        expect(said(one)[1]).toBe('does-not-apply: Does not apply | No lane is used by several inserters.');
        expect(said({ ...clock('takt_batches_observed_swings_4'), copies: 1, checkedLanes: undefined })[1]).toBe('does-not-apply: Does not apply | No lane is used by several inserters.');
        // one copy that does not hold: the clock alone, and the test that comes after it does not run
        expect(said({ ...clock('takt_batches_observed_swings_4'), copies: 1 })).toEqual([
            'failed: Makes 180/s of 240/s | At steady state.',
            'not-run: Not run | The clock alone does not hold its rate.',
            'not-run: Not run | The clock alone does not hold its rate.',
        ]);
    });

    it('a build of fewer than one copy keeps the words of copies and has no second copy', () => {
        const part = { ...clock('time_study_windows'), copies: 0.5, checkedLanes: undefined };
        expect(namesOf(part)[1]).toBe('All copies together');
        expect(said(part)[1]).toBe('does-not-apply: Does not apply | The build has no second copy.');
    });

    it('says the rate of a fluid in its unit', () => {
        const fluid = (id: string) => ({ ...clock(id), assessment: { ...clock(id).assessment, product_kind: 'fluid' as const } });
        expect(said(fluid('time_study_windows'))[0]).toBe('passed: Holds 240 fluid/s | At steady state.');
        expect(said(fluid('takt_batches_observed_swings_4'))[0]).toBe('failed: Makes 180 fluid/s of 240 fluid/s | At steady state.');
    });

    // a build of one copy whose inserters take from one lane: the engine checks the lane with all of them, and the box shows it
    it('explains a one-copy build\'s shared-lane check and resulting recovery trial', () => {
        const loss = { ...clock('takt_batches_observed'), copies: 1 };
        expect(namesOf(loss)).toEqual(['Clock alone', 'Inserters together', 'Loss of inputs']);
        expect(said(loss)[1]).toBe('failed: Makes 234.07/s of 240/s | On the lanes several of its inserters take from.');
        expect(said({ ...clock('time_study_windows'), copies: 1 })[1]).toBe('passed: Holds 240/s | On the lanes several of its inserters take from.');

        expect(said({ ...clock('takt_batches_observed'), copies: 1 })[2]).toBe('passed: Recovers alone | The inserters together are not tried: they do not hold their rate.');
    });

    it('a build of one copy: the trials on the inserters together that could not be made or do not recover', () => {
        const stable = { ...clock('time_study_windows'), copies: 1 };
        const trial = stable.assessment.disturbance_trial!;
        const withCopies = (on_copies: object) => ({ ...stable, assessment: { ...stable.assessment, disturbance_trial: { ...trial, on_copies } } }) as ClockAlternativeView;
        expect(said(withCopies({ ...trial.on_copies!, not_tried: 'out of memory' }))[2]).toBe('passed: Recovers alone | The inserters together could not be tried: out of memory.');
        expect(said(withCopies({ ...trial.on_copies!, survives: false }))[2]).toBe('failed: The inserters together do not recover | It recovers alone.');
    });

    it('a build of one copy where no lane they take from is run: the second test says so in the words of inserters', () => {
        const stable = { ...clock('time_study_windows'), copies: 1 };
        const not_run = { ...stable, checkedLanes: { ...stable.checkedLanes!, line: { ...stable.checkedLanes!.line, run_with_copies: false } } };
        expect(said(not_run)[1]).toBe('does-not-apply: Does not apply | No lane several inserters take from is run.');
    });

    it('no run with the copies where no lane they take from is run: the second test does not apply', () => {
        const stable = clock('time_study_windows');
        const not_run = { ...stable, checkedLanes: { ...stable.checkedLanes!, line: { ...stable.checkedLanes!.line, run_with_copies: false } } };
        expect(said(not_run)[1]).toBe('does-not-apply: Does not apply | No lane the copies take from is run with them.');
    });

    it('reports the reason when loss trials end without a result', () => {
        const cases: [Parameters<typeof errorCaseViews>[0], string][] = [
            ['no-result', `${SUMMARY_COPY.errorNoResult}.`],
            ['not-tried', 'The loss trials could not be made: no item of the build stops arriving.'],
            ['baseline-missed', `${SUMMARY_COPY.errorBaselineMissed}.`],
        ];
        for (const [kind, detail] of cases) {
            const views = errorCaseViews(kind);
            expect(TRIALS_NOT_MADE_REASON.startsWith('the loss trials')).toBe(true);
            expect(said(views[AUTOMATION_240.selected_index])[2]).toBe(`error: No result | ${detail}`);
        }
    });

    it('a check of the shared lanes that gave no result is not run, and a clock kept before the copies were run', () => {
        const stable = clock('time_study_windows');
        const stopped = { ...stable, assessment: { ...stable.assessment, shared_lane_losses: [{ kind: 'not_checked', reason: 'the belt has no lanes', text: '' }] } } as unknown as ClockAlternativeView;
        expect(said(stopped)[1]).toBe('not-run: Not run | The lanes could not be checked: the belt has no lanes.');
        expect(said({ ...stable, checkedLanes: undefined })[1]).toBe('not-run: Not run | This clock was made before this test.');
    });

    it('a check of the shared lanes the generator cannot do yet, by the code of the loss: not run, and a missing feature', () => {
        const stable = clock('time_study_windows');
        const notChecked = (loss: object) => ({ ...stable, assessment: { ...stable.assessment, shared_lane_losses: [{ kind: 'not_checked', text: '', ...loss }] } }) as unknown as ClockAlternativeView;
        // the code carries it, whatever the reason says
        expect(said(notChecked({ reason: 'a run with a made-up entity', code: 'missing_feature' }))[1])
            .toBe('not-run: Not run | The generator cannot do this check at this time: a run with a made-up entity.');
        expect(said(notChecked({ reason: 'a run with a made-up entity' }))[1]).toBe('not-run: Not run | The lanes could not be checked: a run with a made-up entity.');
        // a loss the check found stays failed
        expect(said(clock('takt_batches_observed'))[1]).toBe('failed: Makes 234.07/s of 240/s | On the lanes the copies share.');
    });

    it('trials on the copies that could not be made: one copy recovers, and why', () => {
        const stable = clock('time_study_windows');
        const trial = stable.assessment.disturbance_trial!;
        const untried = { ...stable, assessment: { ...stable.assessment, disturbance_trial: { ...trial, on_copies: { ...trial.on_copies!, not_tried: 'out of memory' } } } };
        expect(said(untried)[2]).toBe('passed: One copy recovers | The copies could not be tried: out of memory.');
    });
});

describe('the trials of a loss that breaks the clock, as numbers under the loss of inputs', () => {
    const label = (item: ItemRef) => ({ 'copper-plate': 'Copper plate', 'automation-science-pack': 'Automation science pack', 'iron-ore': 'Iron ore' })[item.name] ?? item.name;
    const copper = (run: number, recovered: number, first: TrialCount['first_not_recovered'], planned = 16): TrialCount =>
        ({ loss: { kind: 'supply', items: [{ name: "copper-plate", quality: "normal" }] }, planned, run, recovered, first_not_recovered: first });
    const countsOf = (view: ClockAlternativeView) => testPipelineOf(view, label)[2].counts;
    /** The clock with the counts in its trials of one copy, or on the copies, as the engine gives them */
    const withCounts = (view: ClockAlternativeView, trial_counts: TrialCount[], on: 'one copy' | 'copies') => {
        const trial = view.assessment.disturbance_trial!;
        const disturbance_trial = on === 'one copy' ? { ...trial, trial_counts } : { ...trial, on_copies: { ...trial.on_copies!, trial_counts } };
        return { ...view, assessment: { ...view.assessment, disturbance_trial } } as ClockAlternativeView;
    };

    // the 72-tick clock of the sample's nine copies: on the copies, 14 of the 16 copper plate stops recover, and the 13th is the
    // first that does not (the engine's trial_counts)
    it('on the copies: how many of all the stops it recovers from, and the first it does not, by its tick in the window cycle and its length', () => {
        const pitch = withCounts(clock('pitch_pickups'), [copper(16, 14, { cut_at: 0, loss_ticks: 1371, until_stopped: false })], 'copies');
        expect(said(pitch)[2]).toBe('failed: The copies do not recover | One copy alone recovers.');
        expect(countsOf(pitch)).toEqual(['Recovers from 14 of 16 copper plate supply stops. Not from the stop at tick 0 of the window cycle, for 1371 ticks.']);
    });

    it('on one copy: a stop that runs its course, an output blockage, and one line for each loss that breaks the clock', () => {
        const blockage: TrialCount = { loss: { kind: 'output', items: [{ name: "automation-science-pack", quality: "normal" }] }, planned: 16, run: 16, recovered: 0,
            first_not_recovered: { cut_at: 0, loss_ticks: 216, until_stopped: true } };
        const one = withCounts(clock('takt_batches_swings_1'), [copper(16, 2, { cut_at: 36, loss_ticks: 1944, until_stopped: true }), blockage], 'one copy');
        expect(said(one)[2]).toBe('failed: One copy does not recover | It does not go back to its rate by itself.');
        expect(countsOf(one)).toEqual([
            'Recovers from 2 of 16 copper plate supply stops. Not from the stop at tick 36 of the window cycle, until the build stops.',
            'Recovers from 0 of 16 automation science pack output blockages. Not from the blockage at tick 0 of the window cycle, until the build stops.',
        ]);
    });

    it('counts over every trial, one loss and more, and gives an excess no length', () => {
        const all = copper(16, 15, { cut_at: 18, loss_ticks: 466, until_stopped: false });
        expect(trialCountText(all, label)).toBe('Recovers from 15 of 16 copper plate supply stops. Not from the stop at tick 18 of the window cycle, for 466 ticks.');
        const excess: TrialCount = { loss: { kind: 'excess', items: [{ name: "iron-ore", quality: "normal" }] }, planned: 4, run: 4, recovered: 1, first_not_recovered: { cut_at: 18, loss_ticks: 0, until_stopped: false } };
        expect(trialCountText(excess, label)).toBe('Recovers from 1 of 4 iron ore excesses. Not from the excess at tick 18 of the window cycle.');
        const one: TrialCount = { ...excess, planned: 1, run: 1, recovered: 0 };
        expect(trialCountText(one, label)).toBe('Recovers from 0 of 1 iron ore excess. Not from the excess at tick 18 of the window cycle.');
    });

    it('shows nothing new for a clock that recovers, or a result made before the count', () => {
        expect(countsOf(clock('time_study_windows'))).toBeUndefined();
        expect(countsOf(clock('pitch_pickups'))).toBeUndefined();
        expect(countsOf(clock('takt_batches_swings_1'))).toBeUndefined();
    });
});

describe('the first box of a clock whose status is Oscillates', () => {
    it('says the status, as the chip does, where the clock does not hold at the setpoint', () => {
        expect(said(oscillatingOf(clock('time_study_windows')))[0]).toBe('failed: Oscillates | At steady state.');
    });

    it('Deadlock risk, and not that the clock does not hold, where only the rule on a rocket silo refuses it', () => {
        const refused = oscillatingOf(clock('time_study_windows'));
        expect(said({ ...refused, asBuilt: { ...refused.asBuilt!, output_reason: undefined, silo_deadlock_risk: 'Rocket silo 1 gets two items.' } })).toEqual([
            'failed: Deadlock risk | At steady state.', 'not-run: Not run | Deadlock risk.', 'not-run: Not run | Deadlock risk.']);
    });

    it('says the rate first where the clock is off the setpoint', () => {
        const off = oscillatingOf(clock('time_study_windows'));
        const shown = { ...off, ranking: { ...off.ranking, rate_off_target: -48 }, assessment: { ...off.assessment, items_per_second: 192 } };
        expect(said(shown)[0]).toBe('failed: Makes 192/s of 240/s | At steady state.');
    });
});
