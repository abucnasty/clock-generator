import { itemLabel as defaultItemLabel, type ItemRef } from "clock-generator/light";
import type { TrialCount } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/resultTypes';
import { formatNumberText } from './numberText';
import { notTriedReasonOf, SUMMARY_COPY, targetOf } from './clockSummary';
import { isOffTarget, shownRateOf, containerDeadlockRiskOf } from './shownRate';
import { rateVerbs } from './targetCounts';

/**
 * The tests a clock goes through, as the Diagnostics tab draws them: one copy alone, all the copies together, and the loss
 * of inputs. Each box's state and words come from the result's data alone (the engine's facts), never from its sentences.
 */

/** The fields of a clock its tests are read from */
export type PipelineClock = Pick<ClockAlternativeView, 'assessment' | 'ranking' | 'copies'>
    & Partial<Pick<ClockAlternativeView, 'checkedLanes' | 'counts' | 'asBuilt'>>;

/** What a box says of its test */
export type TestState = 'passed' | 'failed' | 'not-run' | 'does-not-apply' | 'error';

export interface TestBox {
    test: 'one-copy' | 'all-copies' | 'losses';
    /** The test's name */
    name: string;
    state: TestState;
    /** The result, in bold */
    result: string;
    /** One line under it */
    detail: string;
    /** Under the result of the loss of inputs, before the detail: one line for each loss that breaks the clock, with its trials as numbers (trialCountText) */
    counts?: string[];
}

/** Names of the items of the engine's data, as the site shows them ("Copper plate"); without one, the id */
type ItemLabel = (item: ItemRef) => string;

/** Every string of the graphic, in one place for the glossary and for review */
export const TEST_PIPELINE_COPY = {
    heading: 'Tests of this clock',
    states: { passed: 'Passed', failed: 'Failed', 'not-run': 'Not run', 'does-not-apply': 'Does not apply', error: 'Error' } satisfies Record<TestState, string>,
    // a build of one copy has no copy to run alone: the tests say the clock alone, then the inserters together
    oneCopy: (copies: number) => copies === 1 ? 'Clock alone' : 'One copy alone',
    // a build of one copy has no copies to put together: its inserters are what the test runs together on their lanes
    allCopies: (copies: number) => copies > 1 ? `All ${formatNumberText(copies)} copies together` : copies === 1 ? 'Inserters together' : 'All copies together',
    losses: 'Loss of inputs',
    holds: (target: string, unit: string) => `Holds ${target}${unit}`,
    makesOf: (rate: string, target: string, unit: string, verb: string) => `${verb} ${rate}${unit} of ${target}${unit}`,
    doesNotHold: 'Does not hold its rate',
    // the start is said once, in Model and tested starts
    steadyState: 'At steady state.',
    /** Where the test ran: the lanes the copies share, or in a build of one copy the lanes several of its inserters take from */
    onSharedLanes: (copies: number) => copies > 1 ? 'On the lanes the copies share.' : 'On the lanes several of its inserters take from.',
    notRun: 'Not run',
    oneCopyFails: (copies: number) => copies === 1 ? 'The clock alone does not hold its rate.' : 'One copy alone does not hold its rate.',
    doesNotApply: 'Does not apply',
    oneCopyBuild: (copies: number) => copies === 1 ? 'No lane is used by several inserters.' : 'The build has no second copy.',
    noLaneRun: (copies: number) => copies === 1 ? 'No lane several inserters take from is run.' : 'No lane the copies take from is run with them.',
    keptBefore: 'This clock was made before this test.',
    noResult: 'No result',
    lanesNotChecked: (reason: string) => `The lanes could not be checked: ${sentenceEnd(reason)}`,
    // the simulator does not run this check yet: a feature the generator does not have
    checkNotAvailable: (reason: string) => `The generator cannot do this check at this time: ${sentenceEnd(reason)}`,
    recovers: 'Recovers',
    oneCopyRecovers: (copies: number) => copies === 1 ? 'Recovers alone' : 'One copy recovers',
    afterLosses: 'After a supply stop and after an output blockage.',
    copiesNotTried: (copies: number) => copies === 1 ? 'The inserters together are not tried: they do not hold their rate.' : 'The copies are not tried: they do not hold their rate.',
    copiesCouldNotBeTried: (reason: string, copies: number) => `${copies === 1 ? 'The inserters together' : 'The copies'} could not be tried: ${sentenceEnd(reason)}`,
    copiesDoNotRecover: (copies: number) => copies === 1 ? 'The inserters together do not recover' : 'The copies do not recover',
    oneCopyAloneRecovers: (copies: number) => copies === 1 ? 'It recovers alone.' : 'One copy alone recovers.',
    doesNotRecover: 'Does not recover',
    oneCopyDoesNotRecover: (copies: number) => copies === 1 ? 'Does not recover alone' : 'One copy does not recover',
    notBackByItself: 'It does not go back to its rate by itself.',
    // the trials of a loss that breaks the clock (trialCountText): the loss, one and more, and the first it does not recover from
    lossWords: {
        supply: { one: 'supply stop', many: 'supply stops', first: 'stop' },
        output: { one: 'output blockage', many: 'output blockages', first: 'blockage' },
        excess: { one: 'excess', many: 'excesses', first: 'excess' },
    } satisfies Record<TrialCount['loss']['kind'], { one: string; many: string; first: string }>,
    recoversFrom: (recovered: number, of: number, item: string, losses: string) =>
        `Recovers from ${formatNumberText(recovered)} of ${formatNumberText(of)} ${item} ${losses}.`,
    // the tick counts from 0 at the tick the clock counts 1, where the window cycle starts
    notFrom: (first: string, cut_at: number, lasts: string) => `Not from the ${first} at tick ${formatNumberText(cut_at)} of the period${lasts}.`,
    forTicks: (ticks: number) => `, for ${formatNumberText(ticks)} ticks`,
    untilStopped: ', until the build stops',
};

/**
 * The trials of a loss that breaks the clock, in one line, from the engine's numbers (`trial_counts`): how many it recovers
 * from of all its trials, then the first it does not recover from, by its tick in the window cycle (counted from 0 at the
 * tick the clock counts 1) and its length. "Recovers from 15 of 16 copper plate supply stops. Not from the stop at tick 18
 * of the window cycle, for 466 ticks."
 */
export function trialCountText(count: TrialCount, itemLabel: ItemLabel): string {
    const item = count.loss.items.map(id => itemLabel(id)).join(' and ');
    const words = TEST_PIPELINE_COPY.lossWords[count.loss.kind];
    const first = count.first_not_recovered;
    // an excess is placed at once: it has no length
    const lasts = count.loss.kind === 'excess' ? '' : first.until_stopped ? TEST_PIPELINE_COPY.untilStopped : TEST_PIPELINE_COPY.forTicks(first.loss_ticks);
    return `${TEST_PIPELINE_COPY.recoversFrom(count.recovered, count.run, item.charAt(0).toLowerCase() + item.slice(1),
        count.run === 1 ? words.one : words.many)} ${TEST_PIPELINE_COPY.notFrom(words.first, first.cut_at, lasts)}`;
}

/** The losses that break the clock with their trials as numbers: those of one copy, else those on the copies; none for a result made before the count */
function trialCountsOf(clock: PipelineClock): TrialCount[] {
    const trial = clock.assessment.disturbance_trial;
    return [...trial?.trial_counts ?? [], ...trial?.on_copies?.trial_counts ?? []];
}

/** A reason as the end of a sentence: its full stop, once */
function sentenceEnd(reason: string): string {
    return /[.!?]$/.test(reason) ? reason : `${reason}.`;
}

/** A reason as a sentence of its own: capitalised, with its full stop */
function sentenceOf(reason: string): string {
    return sentenceEnd(reason.charAt(0).toUpperCase() + reason.slice(1));
}

/** The rate a box says, as the card says it: "Holds 240/s" at the target, else "Makes 234.07/s of 240/s"; a fluid's in "fluid/s" */
function rateResult(clock: PipelineClock, rate: number): string {
    const target = targetOf(clock);
    const text = (value: number) => formatNumberText(value);
    const unit = clock.assessment.product_kind === 'fluid' ? ' fluid/s' : '/s';
    return isOffTarget({ ranking: { ...clock.ranking, rate_off_target: rate - target } })
        ? TEST_PIPELINE_COPY.makesOf(text(rate), text(target), unit, rateVerbs(clock.counts).title)
        : TEST_PIPELINE_COPY.holds(text(target), unit);
}

/**
 * Test 1: one copy alone, the clock-only check (`assessment.holds`). Failed off the setpoint, its rate; at it, the status
 * Oscillates where the engine gives its reason (`as_built.output_reason`, as the status reads it) or Deadlock risk, else that it does not hold
 */
function oneCopyBox(clock: PipelineClock): TestBox {
    const box = { test: 'one-copy' as const, name: TEST_PIPELINE_COPY.oneCopy(clock.copies), detail: TEST_PIPELINE_COPY.steadyState };
    const rate = clock.assessment.items_per_second;
    if (clock.assessment.holds) return { ...box, state: 'passed', result: rateResult(clock, rate) };
    const result = isOffTarget(clock) ? rateResult(clock, rate)
        : containerDeadlockRiskOf(clock) !== undefined ? SUMMARY_COPY.deadlockRisk : clock.asBuilt?.output_reason?.code === 'oscillation' ? SUMMARY_COPY.oscillates : TEST_PIPELINE_COPY.doesNotHold;
    return { ...box, state: 'failed', result };
}

/** Why the tests after the first are not run, where one copy alone does not pass it */
const whyNotRunOf = (clock: PipelineClock): string =>
    containerDeadlockRiskOf(clock) !== undefined ? `${SUMMARY_COPY.deadlockRisk}.` : TEST_PIPELINE_COPY.oneCopyFails(clock.copies);

/**
 * Whether the run of the copies stopped with an error: a loss of kind `not_checked`, with its reason, and whether it is a
 * feature the generator does not have (code `missing_feature`)
 */
function lanesNotChecked(clock: PipelineClock): { reason: string; missing_feature: boolean } | undefined {
    const loss = clock.assessment.shared_lane_losses?.find(it => 'kind' in it && it.kind === 'not_checked');
    return loss && 'reason' in loss && typeof loss.reason === 'string'
        ? { reason: loss.reason, missing_feature: 'code' in loss && loss.code === 'missing_feature' } : undefined;
}

/**
 * Test 2: all the copies together on the lanes they share, or every inserter of a build of one copy on the lanes several of
 * them take from. Does not apply to a build of one copy with no such lane; not run where one copy
 * alone does not hold, or where the check of the lanes gave no result (a loss of kind `not_checked`: why, and for a feature
 * the generator does not have, that it cannot do the check yet); failed on a loss on a shared lane (`shared_lane_losses`);
 * does not apply where no lane the copies take from is run (`checked_lanes.line.run_with_copies` false while one copy holds)
 */
function allCopiesBox(clock: PipelineClock): TestBox {
    const box = { test: 'all-copies' as const, name: TEST_PIPELINE_COPY.allCopies(clock.copies) };
    const checked = clock.checkedLanes;
    // the engine checks no lane of a build of one copy where no two of its inserters take from one lane
    if ((checked === undefined || checked === null) && clock.copies <= 1) {
        return { ...box, state: 'does-not-apply', result: TEST_PIPELINE_COPY.doesNotApply, detail: TEST_PIPELINE_COPY.oneCopyBuild(clock.copies) };
    }
    if (!clock.assessment.holds) return { ...box, state: 'not-run', result: TEST_PIPELINE_COPY.notRun, detail: whyNotRunOf(clock) };
    const stopped = lanesNotChecked(clock);
    if (stopped) {
        return { ...box, state: 'not-run', result: TEST_PIPELINE_COPY.notRun, detail: stopped.missing_feature
            ? TEST_PIPELINE_COPY.checkNotAvailable(stopped.reason) : TEST_PIPELINE_COPY.lanesNotChecked(stopped.reason) };
    }
    if ((clock.assessment.shared_lane_losses?.length ?? 0) > 0) {
        return { ...box, state: 'failed', result: rateResult(clock, shownRateOf(clock)), detail: TEST_PIPELINE_COPY.onSharedLanes(clock.copies) };
    }
    if (checked === undefined || checked === null) return { ...box, state: 'not-run', result: TEST_PIPELINE_COPY.notRun, detail: TEST_PIPELINE_COPY.keptBefore };
    if (!checked.line.run_with_copies) return { ...box, state: 'does-not-apply', result: TEST_PIPELINE_COPY.doesNotApply, detail: TEST_PIPELINE_COPY.noLaneRun(clock.copies) };
    return { ...box, state: 'passed', result: rateResult(clock, shownRateOf(clock)), detail: TEST_PIPELINE_COPY.onSharedLanes(clock.copies) };
}

/**
 * Test 3: the loss of inputs (`disturbance_trial`). Not run where one copy alone does not hold. An error where the trials gave
 * no result: none was made, or the run with nothing cut missed its expected output (no loss named). The trials on the copies
 * (`on_copies`) are made only after one copy recovers: there, one copy recovered and the box says whether the copies do. Where
 * the copies lose swings on a shared lane they are not tried, and the box says what one copy does. A failed box has a line
 * for each loss that breaks the clock, with its trials as numbers, where the result gives them (trialCountText).
 */
function lossesBox(clock: PipelineClock, copies_fail: boolean, itemLabel: ItemLabel): TestBox {
    const box = { test: 'losses' as const, name: TEST_PIPELINE_COPY.losses };
    const counts = trialCountsOf(clock).map(count => trialCountText(count, itemLabel));
    const counted = counts.length > 0 ? { counts } : {};
    if (!clock.assessment.holds) return { ...box, state: 'not-run', result: TEST_PIPELINE_COPY.notRun, detail: whyNotRunOf(clock) };
    const trial = clock.assessment.disturbance_trial;
    if (trial === null || trial === undefined) {
        const reason = notTriedReasonOf(clock);
        return { ...box, state: 'error', result: TEST_PIPELINE_COPY.noResult, detail: reason === undefined ? `${SUMMARY_COPY.errorNoResult}.` : sentenceOf(reason) };
    }
    if (!trial.survives && trial.broken_by.length === 0) {
        return { ...box, state: 'error', result: TEST_PIPELINE_COPY.noResult, detail: `${SUMMARY_COPY.errorBaselineMissed}.` };
    }
    const copies = trial.on_copies;
    if (copies !== undefined) {
        if (copies.not_tried !== undefined) {
            return { ...box, state: 'passed', result: TEST_PIPELINE_COPY.oneCopyRecovers(clock.copies), detail: TEST_PIPELINE_COPY.copiesCouldNotBeTried(copies.not_tried, clock.copies) };
        }
        return copies.survives
            ? { ...box, state: 'passed', result: TEST_PIPELINE_COPY.recovers, detail: TEST_PIPELINE_COPY.afterLosses }
            : { ...box, state: 'failed', result: TEST_PIPELINE_COPY.copiesDoNotRecover(clock.copies), detail: TEST_PIPELINE_COPY.oneCopyAloneRecovers(clock.copies), ...counted };
    }
    if (trial.survives) {
        return copies_fail
            ? { ...box, state: 'passed', result: TEST_PIPELINE_COPY.oneCopyRecovers(clock.copies), detail: TEST_PIPELINE_COPY.copiesNotTried(clock.copies) }
            : { ...box, state: 'passed', result: TEST_PIPELINE_COPY.recovers, detail: TEST_PIPELINE_COPY.afterLosses };
    }
    return { ...box, state: 'failed', result: copies_fail ? TEST_PIPELINE_COPY.oneCopyDoesNotRecover(clock.copies) : TEST_PIPELINE_COPY.doesNotRecover, detail: TEST_PIPELINE_COPY.notBackByItself, ...counted };
}

/** The three tests of a clock, in the order the graphic draws them; the items named by `itemLabel` (the game's names on the site) */
export function testPipelineOf(clock: PipelineClock, itemLabel: ItemLabel = defaultItemLabel): [TestBox, TestBox, TestBox] {
    const two = allCopiesBox(clock);
    return [oneCopyBox(clock), two, lossesBox(clock, two.state === 'failed', itemLabel)];
}
