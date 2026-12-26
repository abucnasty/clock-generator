import type { OscillationFacts, SharedLaneReasonCode } from 'clock-generator/browser';
import { clockProofOf } from 'clock-generator/light';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { DEFAULT_JUDGED_START, startNameOf, type JudgedStart } from './judgedStart';
import { formatNumberText } from './numberText';
import { lossesOf, notTriedOf } from './rateWarning';
import { rateNotChecked, shownOffTargetOf, shownRateOf } from './shownRate';
import { rateVerbs, type TargetCounts } from './targetCounts';

/** The fields of a clock its summary is worked out from, so the tests need not build a whole view */
export type SummaryClock = Pick<ClockAlternativeView, 'id' | 'label' | 'verdict' | 'ranking' | 'beltLabel' | 'deadlockRisk' | 'assessment' | 'deciders'>
    & Partial<Pick<ClockAlternativeView, 'strategy' | 'roundedWindowCycleTicks' | 'roundedRunsFast' | 'checkedLanes' | 'asBuilt' | 'expectedOutputItems' | 'copies'>>
    & { counts?: TargetCounts };

/**
 * The smallest distance from the target rate that names a clock by its rate, as the Copy button's "below target"
 * (1.14): less than this prints as the target itself at two decimals.
 */
const MIN_OFF_TARGET = 0.005;

/** Every user-facing string of the clock summary, in one place for the glossary and for review */
export const SUMMARY_COPY = {
    // a clock's status (statusOf): the card's chip and the compare tables' Status
    stable: 'Stable',
    proved: 'Proved to repeat. Safe for 10 hours and more.',
    sampled: (window_cycles: number) => `Held in ${window_cycles} sampled window cycle${window_cycles === 1 ? '' : 's'}. Not proved for longer.`,
    underproduces: 'Underproduces',
    overproduces: 'Overproduces',
    oscillates: 'Oscillates',
    noRecovery: 'No recovery',
    error: 'Error',
    startDependent: 'Start-dependent',
    noLaneCheck: 'No lane check',
    deadlockRisk: 'Deadlock risk',
    // beside No lane check: why the check of the shared lanes gave no result
    noLaneCheckMissingFeature: 'the generator cannot do this check at this time',
    noLaneCheckStopped: 'the lanes could not be checked',
    // beside Underproduces or Overproduces off the setpoint: the rate it makes
    makesOf: (rate: string, target: string, counts?: TargetCounts, fluid = false) => {
        const unit = fluid ? ' fluid/s' : '/s';
        return `${rateVerbs(counts).third} ${rate}${unit} of ${target}${unit}`;
    },
    // beside Oscillates (oscillationWords): what the window cycles off the expected output make, and the repeat where it is proven
    oscillatesThen: (verb: string, first: string, second: string, unit: string, expected: string) => `${verb} ${first} then ${second} items ${unit}, ${expected} expected`,
    oscillatesRange: (verb: string, lowest: string, highest: string, unit: string, expected: string) => `${verb} ${lowest} to ${highest} items ${unit}, ${expected} expected`,
    oscillatesRepeats: (window_cycles: number) => `repeats every ${formatNumberText(window_cycles)} window cycles`,
    aWindowCycle: 'a window cycle',
    eachWindowCycles: (window_cycles: number) => `each ${formatNumberText(window_cycles)} window cycles`,
    oneCopyVerb: (verb: string) => `one copy ${verb}`,
    // beside Error: why the loss trials gave no answer, where the engine gives no reason of its own
    errorBaselineMissed: 'The run with no supply stop or output blockage did not make its expected output',
    errorNoResult: 'The loss trials gave no result',
    // the help of the Status column: each status the column can show, once
    statusHelp: [
        ['Stable', 'It holds the setpoint, and it goes back to its rate by itself after a supply stop or an output blockage.'],
        ['Underproduces', 'It makes less than the setpoint.'],
        ['Overproduces', 'It makes more than the setpoint.'],
        ['Oscillates', 'It makes the setpoint on average, but not in every window cycle.'],
        ['No recovery', 'It holds the setpoint, but it does not go back to its rate by itself after a supply stop or an output blockage.'],
        ['Error', 'The loss trials gave no answer. The line under the clock\'s name gives the reason.'],
        ['Start-dependent', 'It holds the setpoint from some start points and not from others.'],
        ['No lane check', 'The check of the lanes its copies share gave no result. The clock is not counted as stable.'],
        ['Deadlock risk', 'It holds the setpoint, but a rocket silo gets items from different sources. If the build does not use up one of them, it may fill the silo and stop the build.'],
    ] as const,
    // under the statuses in the help of the Status column: how the clocks are checked
    statusChecks: (start: JudgedStart) => `The simulator checks the blueprint's enable windows from ${startNameOf(start)}, including clock-phase checks where available. `
        + 'Extended sampled-start checks are separate and optional; Model and tested starts reports what actually ran. '
        + 'Clocks that hold are also assessed for recovery after a supply stop or an output blockage; an unavailable result is not a pass.',
    fewestWakeUps: 'Fewest wakeups',
    fewestDeciders: 'Fewest deciders',
    // the card's tiles
    makes: (rate: string) => `${rate}/s`,
    allCopies: (copies: number) => `all ${copies} copies`,
    wakeUps: (per_minute: number) => `${per_minute} a minute`,
    wakeUpsNotCounted: 'Not counted',
    oneCopy: 'one copy',
    // on a build with a loop of machines, whose wake-ups depend on where its clock is when the build starts, a clock's figure is their average
    wakeUpsAverage: (starts: number) => `average of ${starts} start points`,
    wakeUpsFromStart: (per_minute: number, start: JudgedStart) => `${per_minute} from ${startNameOf(start)}`,
    recoversYes: 'Yes',
    recoversNo: 'No',
    recoversNotTested: 'Not tested',
    recoversUnavailable: 'Unavailable',
    recoversYesDetail: 'In the simulator, it goes back to its rate by itself after a supply stop or an output blockage.',
    recoversNoDetail: (losses: string, not_tried = '') => losses
        ? `In the simulator, after ${losses} for a while, it does not go back to its rate by itself.${not_tried}`
        : 'In the simulator, after a supply stop or an output blockage, it does not go back to its rate by itself.',
    recoversNotTestedDetail: 'No usable recovery result is available for this clock.',
    recoversNotTriedDetail: (reason: string) => `Recovery could not be tried in the simulator: ${reason.replace(/\.$/, '')}.`,
    recoversBaselineUnavailableDetail: 'Recovery is unavailable: the undisturbed baseline for the loss trials did not hold its expected output.',
    // on the card, where no clocked inserter picks up from a belt
    beltLineNone: 'No inserter on the clock picks up from a belt.',
};

/**
 * The words beside the term Underproduces for each reason code the engine gives (`checked_lanes.cause.reason.code`):
 * one entry for every code, so that the build fails on a code with no words
 */
export const REASON_WORDS: Record<SharedLaneReasonCode, string> = {
    belt_gaps: 'Missed pickups due to belt gaps',
    target_full: 'Output swings blocked: target full',
    // no words: the chip stands alone
    unknown: '',
};

const isStartDependent = (clock: Pick<SummaryClock, 'assessment'>): boolean =>
    clock.assessment.start_dependence?.verdict === 'start-dependent';

/** A rate as the summary prints it: at most two decimals ("240", "12.5") */
const rateText = (rate: number) => formatNumberText(rate);

/** The rate a clock was made for: its own rate less how far it is off the target */
export const targetOf = (clock: Pick<SummaryClock, 'ranking' | 'assessment'>) =>
    clock.assessment.items_per_second - clock.ranking.rate_off_target;

export const isOffTarget = (clock: Pick<SummaryClock, 'ranking'>) => Math.abs(clock.ranking.rate_off_target) >= MIN_OFF_TARGET;

/**
 * The loss of a clock whose shared lanes were not checked (kind `not_checked`), where it is its only loss on them: the
 * reason the check stopped with, and whether that is a feature the generator does not have (code `missing_feature`);
 * undefined for a clock with no such loss, or with a loss the check found
 */
function laneCheckNotRunOf(clock: Pick<SummaryClock, 'assessment'>): { reason: string; missing_feature: boolean } | undefined {
    const losses = clock.assessment.shared_lane_losses ?? [];
    const loss = losses[0];
    if (losses.length !== 1 || !('kind' in loss) || loss.kind !== 'not_checked') return undefined;
    return { reason: loss.reason, missing_feature: loss.code === 'missing_feature' };
}

/** What the engine says of a clock at the setpoint that it does not count as stable only because a rocket silo of the build may fill */
export const siloDeadlockRiskOf = (clock: Pick<SummaryClock, 'ranking' | 'asBuilt'>): string | undefined =>
    isOffTarget(clock) ? undefined : clock.asBuilt?.silo_deadlock_risk;

/** What a clock makes against the setpoint, in one word, and what is said beside it */
interface OutputTerm {
    term: typeof SUMMARY_COPY.stable | typeof SUMMARY_COPY.underproduces | typeof SUMMARY_COPY.overproduces | typeof SUMMARY_COPY.oscillates
        | typeof SUMMARY_COPY.noLaneCheck | typeof SUMMARY_COPY.deadlockRisk;
    /**
     * "makes 180/s of 240/s" off the setpoint; the words for the engine's reason code on a shared-lane loss, where it gives
     * one; the window cycles off the expected output beside Oscillates
     */
    detail?: string;
}

/**
 * The words beside Oscillates, from the engine's numbers (`as_built.output_reason`, code `oscillation`): what the bins off
 * the expected output make and what a bin expects, and how often the run repeats where the repeat is proven. One bin high
 * and one low, in the order they come: "makes 432 then 144 items a window cycle, 288 expected"; any other shape (more bins
 * off, or a list the engine cut) by its lowest and highest bin: "makes 240 to 352 items a window cycle, 288 expected".
 * The items are of one full copy (the long run's), and a build of more copies, or of a part copy, says so: "one copy makes …".
 */
export function oscillationWords(facts: OscillationFacts, copies = 1, counts?: TargetCounts): string {
    const verb = copies !== 1 ? SUMMARY_COPY.oneCopyVerb(rateVerbs(counts).third) : rateVerbs(counts).third;
    const unit = facts.window_cycles_per_bin === 1 ? SUMMARY_COPY.aWindowCycle : SUMMARY_COPY.eachWindowCycles(facts.window_cycles_per_bin);
    const expected = formatNumberText(facts.expected);
    const made = facts.made;
    const off = made?.filter(items => Math.abs(items - facts.expected) > facts.tolerance) ?? [];
    const words = off.length === 2 && (off[0] - facts.expected) * (off[1] - facts.expected) < 0
        ? SUMMARY_COPY.oscillatesThen(verb, formatNumberText(off[0]), formatNumberText(off[1]), unit, expected)
        : SUMMARY_COPY.oscillatesRange(verb, formatNumberText(made ? Math.min(...made) : facts.cut!.lowest.items),
            formatNumberText(made ? Math.max(...made) : facts.cut!.highest.items), unit, expected);
    return facts.proven && facts.repeat_window_cycles !== null ? `${words} · ${SUMMARY_COPY.oscillatesRepeats(facts.repeat_window_cycles)}` : words;
}

/**
 * What a clock makes against the setpoint: the term its status reads (statusOf), and how a selected clock differs. A rounded clock the engine accepts as meeting
 * the target (`ranking.runs_fast`: at most 0.1% over it) is Stable. Off the setpoint, by the rate the page shows
 * (shownRateOf: that of all the copies on a clock with a loss on a lane they share):
 * below, Underproduces; above, Overproduces; with the rate beside it. At the setpoint, a clock that is not unstable is
 * Stable; an unstable one whose lanes its copies share were not checked No lane check, with why (no rate was measured on
 * them); an unstable one with a loss on a lane its copies share Underproduces, with the words for the engine's reason;
 * one that only the rule on a rocket silo's cargo refuses (`silo_deadlock_risk`) Deadlock risk; one whose long run makes the expected output on average with bins off it (the engine's reason `oscillation`) Oscillates,
 * with its numbers; any other unstable one by its judged output against the expected output: above, Overproduces; else
 * Underproduces.
 */
export function outputTermOf(clock: Pick<SummaryClock, 'verdict' | 'ranking' | 'assessment' | 'checkedLanes' | 'asBuilt' | 'expectedOutputItems' | 'counts' | 'copies'>): OutputTerm {
    if (clock.ranking.meets_target_rate && clock.ranking.runs_fast !== undefined) return { term: SUMMARY_COPY.stable };
    const off_target = shownOffTargetOf(clock);
    if (Math.abs(off_target) >= MIN_OFF_TARGET) {
        const term = off_target < 0 ? SUMMARY_COPY.underproduces : SUMMARY_COPY.overproduces;
        return rateNotChecked(clock) ? { term }
            : { term, detail: SUMMARY_COPY.makesOf(rateText(shownRateOf(clock)), rateText(targetOf(clock)), clock.counts, clock.assessment.product_kind === 'fluid') };
    }
    if (clock.verdict !== 'unstable') return { term: SUMMARY_COPY.stable };
    const not_run = laneCheckNotRunOf(clock);
    if (not_run) {
        return { term: SUMMARY_COPY.noLaneCheck, detail: not_run.missing_feature ? SUMMARY_COPY.noLaneCheckMissingFeature : SUMMARY_COPY.noLaneCheckStopped };
    }
    if ((clock.assessment.shared_lane_losses?.length ?? 0) > 0) {
        const code = clock.checkedLanes?.cause?.reason?.code;
        return { term: SUMMARY_COPY.underproduces, ...(code !== undefined && { detail: REASON_WORDS[code] }) };
    }
    if (siloDeadlockRiskOf(clock) !== undefined) return { term: SUMMARY_COPY.deadlockRisk };
    const reason = clock.asBuilt?.output_reason;
    if (reason?.code === 'oscillation') return { term: SUMMARY_COPY.oscillates, detail: oscillationWords(reason.data, clock.copies, clock.counts) };
    const judged = clock.asBuilt?.actual_output_items;
    const above = judged !== undefined && clock.expectedOutputItems !== undefined && judged > clock.expectedOutputItems;
    return { term: above ? SUMMARY_COPY.overproduces : SUMMARY_COPY.underproduces };
}

/**
 * The result of a swing count the back-off tried: "Holds the rate"; else by its actual output against the expected
 * output, above it Overproduces, otherwise Underproduces
 */
export function attemptResultOf(attempt: { holds: boolean; actual_output_items: number; expected_output_items: number }): string {
    if (attempt.holds) return 'Holds the rate';
    return attempt.actual_output_items > attempt.expected_output_items ? SUMMARY_COPY.overproduces : SUMMARY_COPY.underproduces;
}

/** A clock's status, as one word: which one, its word, and what is said beside it */
export interface ClockStatus {
    kind: 'start-dependent' | 'underproduces' | 'overproduces' | 'oscillates' | 'no-lane-check' | 'deadlock-risk' | 'no-recovery' | 'error' | 'stable';
    text: string;
    /**
     * Beside Underproduces or Overproduces: the rate, or the words for the engine's reason code (outputTermOf); beside
     * Oscillates: its numbers; beside No lane check: why the check gave no result; beside Error: its reason
     */
    detail?: string;
    proof?: { status: 'proved' | 'sampled'; text: string };
}

/** The kind of the status each term of outputTermOf reads, but Stable */
const OUTPUT_KIND = {
    [SUMMARY_COPY.underproduces]: 'underproduces',
    [SUMMARY_COPY.overproduces]: 'overproduces',
    [SUMMARY_COPY.oscillates]: 'oscillates',
    [SUMMARY_COPY.noLaneCheck]: 'no-lane-check',
    [SUMMARY_COPY.deadlockRisk]: 'deadlock-risk',
} as const satisfies Record<string, ClockStatus['kind']>;

/** Why the loss trials of a clock were not run: the engine's message; undefined where they were run */
export function notTriedReasonOf(clock: Pick<SummaryClock, 'assessment'>): string | undefined {
    return clock.assessment.disturbance_trial_not_tried;
}

/**
 * Why the loss trials gave no answer, beside Error: the engine's reason where the trials could not be run
 * (`notTriedReasonOf`); that the run with nothing cut did not make its expected output; or that there is no recovery result
 */
function errorReasonOf(clock: Pick<SummaryClock, 'assessment'>): string {
    if (clock.assessment.disturbance_trial?.survives === false) return SUMMARY_COPY.errorBaselineMissed;
    const not_tried = notTriedReasonOf(clock);
    if (clock.assessment.disturbance_trial == null && not_tried) return not_tried;
    return SUMMARY_COPY.errorNoResult;
}

/**
 * A clock's status: the one rule the card's chip, the compare table's Status and the full table's Status read. The first that
 * matches: it is start-dependent; its output term is Underproduces, Overproduces, Oscillates, No lane check or Deadlock risk (outputTermOf, with what is said beside it);
 * it has no recovery; its loss trials gave no answer (Error, with the reason); else it is Stable.
 */
export function statusOf(clock: Pick<SummaryClock, 'id' | 'verdict' | 'ranking' | 'assessment' | 'checkedLanes' | 'asBuilt' | 'expectedOutputItems' | 'counts' | 'copies'>): ClockStatus {
    if (isStartDependent(clock)) return { kind: 'start-dependent', text: SUMMARY_COPY.startDependent };
    const output = outputTermOf(clock);
    if (output.term !== SUMMARY_COPY.stable) {
        return { kind: OUTPUT_KIND[output.term], text: output.term, ...(output.detail !== undefined && { detail: output.detail }) };
    }
    const recovery = recoversOf(clock).kind;
    if (clock.verdict === 'no recovery' && recovery === 'no') return { kind: 'no-recovery', text: SUMMARY_COPY.noRecovery };
    if (clock.verdict === 'no recovery' || recovery === 'not-tested') return { kind: 'error', text: SUMMARY_COPY.error, detail: errorReasonOf(clock) };
    const proof = clock.verdict === 'stable' ? clockProofOf(clock.assessment) : { status: 'none' } as const;
    return { kind: 'stable', text: SUMMARY_COPY.stable,
        ...(proof.status === 'proved' && { proof: { status: 'proved', text: SUMMARY_COPY.proved } }),
        ...(proof.status === 'sampled' && { proof: { status: 'sampled', text: SUMMARY_COPY.sampled(proof.window_cycles) } }),
    };
}

/** Whether the build goes back to its rate by itself after a supply stop or an output blockage: a word, an icon's kind and a sentence */
export function recoversOf(clock: Pick<SummaryClock, 'verdict' | 'assessment'>): {
    kind: 'yes' | 'no' | 'not-tested';
    value: string;
    detail: string;
} {
    const loss = clock.assessment.disturbance_trial;
    if (loss?.survives === true) return { kind: 'yes', value: SUMMARY_COPY.recoversYes, detail: SUMMARY_COPY.recoversYesDetail };
    if (loss?.survives === false && loss.broken_by.length > 0) return { kind: 'no', value: SUMMARY_COPY.recoversNo, detail: SUMMARY_COPY.recoversNoDetail(lossesOf(clock), notTriedOf(clock)) };
    if (loss?.survives === false) return { kind: 'not-tested', value: SUMMARY_COPY.recoversUnavailable, detail: SUMMARY_COPY.recoversBaselineUnavailableDetail };
    const not_tried = notTriedReasonOf(clock);
    return { kind: 'not-tested', value: clock.assessment.holds ? SUMMARY_COPY.recoversUnavailable : SUMMARY_COPY.recoversNotTested,
        detail: not_tried !== undefined ? SUMMARY_COPY.recoversNotTriedDetail(not_tried) : SUMMARY_COPY.recoversNotTestedDetail };
}

/**
 * What the clock makes, for all the copies, and the line under it: "240/s", "all 11 copies" (nothing for one copy). On a
 * clock with a loss on a lane its copies share, what all the copies made in their run together (shownRateOf).
 */
export function makesText(clock: Pick<SummaryClock, 'assessment' | 'checkedLanes'>, copies: number): { value: string; sub: string } {
    const rate = rateText(shownRateOf(clock));
    return {
        value: clock.assessment.product_kind === 'fluid' ? `${rate} fluid/s` : SUMMARY_COPY.makes(rate),
        sub: copies !== 1 ? SUMMARY_COPY.allCopies(copies) : '',
    };
}

/**
 * The share the cold start's figure may be off the average of the start points before the table and the card name it
 * beside the average
 */
const COLD_START_NAMED_SHARE = 0.1;

/**
 * Where a clock's wake-ups are the average of its start points: how many, and the cold start's figure where it is
 * more than COLD_START_NAMED_SHARE off the average; null where the figure is the cold start's own
 */
function wakeUpsAverageOf(clock: Pick<SummaryClock, 'assessment'>): { starts: number; cold_start: number | null } | null {
    const from_starts = clock.assessment.wake_ups_from_starts;
    if (from_starts === undefined) {
        return null;
    }
    const cold = from_starts.wake_ups_per_minute[0];
    const named = Math.abs(cold - from_starts.mean) > COLD_START_NAMED_SHARE * Math.max(Math.abs(from_starts.mean), Math.abs(cold));
    return { starts: from_starts.wake_ups_per_minute.length, cold_start: named ? cold : null };
}

/**
 * The wake-ups of one copy, rounded as the table rounds them: "18 a minute", "one copy"; "one copy, average of 12 start
 * points" where they are an average (with the cold start's figure where it is far off it); or "Not counted"
 */
export function wakeUpsText(clock: Pick<SummaryClock, 'assessment'>, start: JudgedStart = DEFAULT_JUDGED_START): { value: string; sub: string } {
    const per_minute = clock.assessment.wake_ups_per_minute;
    if (per_minute === null) {
        return { value: SUMMARY_COPY.wakeUpsNotCounted, sub: '' };
    }
    const average = wakeUpsAverageOf(clock);
    const sub = average === null ? SUMMARY_COPY.oneCopy
        : `${SUMMARY_COPY.oneCopy}, ${SUMMARY_COPY.wakeUpsAverage(average.starts)}`
            + (average.cold_start === null ? '' : `; ${SUMMARY_COPY.wakeUpsFromStart(Math.round(average.cold_start), start)}`);
    return { value: SUMMARY_COPY.wakeUps(Math.round(per_minute)), sub };
}

/** On fluid results, omit the empty total and keep any counted wakeups from the inserters feeding the build. */
export function showsWakeUps(clock: Pick<SummaryClock, 'assessment'>): boolean {
    return clock.assessment.product_kind !== 'fluid' || clock.assessment.wake_ups_per_minute !== 0;
}

/** The signals of one copy a minute, rounded as the wakeups are: "40 a minute", "one copy"; or "Not counted" */
export function signalsText(clock: Pick<SummaryClock, 'assessment'>): { value: string; sub: string } {
    const per_minute = clock.assessment.signals_per_minute;
    if (per_minute === null || per_minute === undefined) {
        return { value: SUMMARY_COPY.wakeUpsNotCounted, sub: '' };
    }
    return { value: SUMMARY_COPY.wakeUps(Math.round(per_minute)), sub: SUMMARY_COPY.oneCopy };
}
