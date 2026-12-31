import {
    RANKING_MODEL,
    rankFinishedList,
    withLongerRun,
    type RatedClockLoss,
    type SelectedClockCheck,
} from 'clock-generator/light';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { WorkerRequest } from '@/worker/types';
import type { OrdinaryRow } from '@/features/results';
import { occurrenceOf, outputIdentity, pickOf, type KeptPick } from '@/features/results/selection';
import { matchingTargetIndex } from '@/features/results/storage/keptResults';
import { fullClockName } from '@/utils/strategyNames';
import type { ResultsView } from './simulationWorkerState';

/** Public state of an active or failed manual longer stability check. */
export interface LongerCheckRun {
    status: 'running' | 'failed';
    /** Build key (`generatedFor.key`) that owns this check. */
    build_key: string;
    /** Identity of the clock being checked. */
    clock_id: string;
    occurrence?: string;
    output: string;
    /** Display label of the clock being checked. */
    clock_label: string;
    /** Failure detail when `status === 'failed'`; the clock stays unchecked. */
    message?: string;
}

/** Internal worker-bound record for the one manual longer check in flight. */
export interface PendingLongerCheck {
    request_id: number;
    worker: Worker;
    build_key: string;
    generated_at: number;
    clock_id: string;
    occurrence?: string;
    output: string;
    clock_label: string;
}

type PublishedClock = ClockAlternativeView & { ordinary?: OrdinaryRow; occurrence?: string };

/** Whether a listed clock still has no longer-check outcome and can be checked manually. */
function isUncheckedClock(clock: Pick<ClockAlternativeView, 'longer_check' | 'assessment'>): boolean {
    const answer = clock.longer_check?.answer ?? clock.assessment?.longer_run?.answer ?? 'unchecked';
    return answer === 'unchecked';
}

/**
 * Pick one worker for an independent manual longer check, preferring a usable worker at the
 * back of the pool that is not busy with validation or priced-proof work.
 */
function pickLongerCheckWorker(
    workers: readonly Worker[],
    unusable: ReadonlySet<Worker>,
    busy: readonly (Worker | undefined)[],
): { worker: Worker; needs_replace: boolean } | null {
    if (workers.length === 0) return null;
    const busy_set = new Set(busy.filter((worker): worker is Worker => worker !== undefined));
    for (let i = workers.length - 1; i >= 0; i--) {
        const worker = workers[i];
        if (!unusable.has(worker) && !busy_set.has(worker)) return { worker, needs_replace: false };
    }
    for (let i = workers.length - 1; i >= 0; i--) {
        const worker = workers[i];
        if (!unusable.has(worker)) return { worker, needs_replace: false };
    }
    return { worker: workers[workers.length - 1], needs_replace: true };
}

export function failedLongerCheckRun(active: PendingLongerCheck, message: string): LongerCheckRun {
    return {
        status: 'failed',
        build_key: active.build_key,
        clock_id: active.clock_id,
        occurrence: active.occurrence,
        output: active.output,
        clock_label: active.clock_label,
        message,
    };
}

export function beginManualLongerCheck(args: {
    view: ResultsView;
    index: number;
    workers: readonly Worker[];
    unusable: ReadonlySet<Worker>;
    busy: readonly (Worker | undefined)[];
    pending_checks: { readonly current: { readonly worker: Worker } | null };
    nextRequestId: () => number;
    replaceWorker: (worker: Worker) => Worker | undefined;
}): { pending: PendingLongerCheck; run: LongerCheckRun; request: Extract<WorkerRequest, { type: 'longer-check' }> } | null {
    if (args.pending_checks.current !== null) return null;
    const clock = args.view.alternatives[args.index];
    const generated_for = args.view.generated_for;
    if (!clock?.finished || !generated_for?.config || !isUncheckedClock(clock)) return null;
    const picked = pickLongerCheckWorker(args.workers, args.unusable, args.busy);
    if (!picked) return null;
    const worker = picked.needs_replace ? args.replaceWorker(picked.worker) : picked.worker;
    if (!worker) return null;
    const request_id = args.nextRequestId();
    const pending: PendingLongerCheck = {
        request_id,
        worker,
        build_key: generated_for.key,
        generated_at: generated_for.generatedAt,
        clock_id: clock.id,
        occurrence: occurrenceOf(clock),
        output: outputIdentity(clock),
        clock_label: fullClockName(clock),
    };
    return {
        pending,
        run: {
            status: 'running',
            build_key: pending.build_key,
            clock_id: pending.clock_id,
            occurrence: pending.occurrence,
            output: pending.output,
            clock_label: pending.clock_label,
        },
        request: {
            type: 'longer-check',
            requestId: request_id,
            config: generated_for.config,
            clock: clock.finished,
        },
    };
}

export interface AppliedLongerCheck {
    target_index: number;
    alternatives: ClockAlternativeView[];
    recommendation: number | null | undefined;
    axiom_default_index: number | null | undefined;
    pick: KeptPick;
}

/**
 * Apply one manual longer-check answer to its uniquely matched unchecked clock, preserving
 * published Axiom ranks for `holds`/`none` and recomputing Axiom table order and preferred
 * recommendation for `falls_short` using the ordinary planner's rules. Keeps any explicit user
 * pick pointing to the same clock. Returns null if the clock no longer matches uniquely or already
 * has an outcome.
 */
export function applyManualLongerCheck(
    alternatives: readonly ClockAlternativeView[],
    target: Pick<PendingLongerCheck, 'clock_id' | 'occurrence' | 'output'>,
    check: SelectedClockCheck<RatedClockLoss>,
    pick: KeptPick,
): AppliedLongerCheck | null {
    const target_index = matchingTargetIndex(alternatives, {
        id: target.clock_id,
        occurrence: target.occurrence,
        output: target.output,
        match: 'manual-check',
    });
    if (target_index === -1) return null;
    const before = alternatives[target_index];
    if (!isUncheckedClock(before)) return null;

    let updated: ClockAlternativeView;
    if (check.answer === 'holds') {
        updated = { ...before, longer_check: { answer: 'holds' } };
    } else if (check.answer === 'none') {
        updated = { ...withLongerRun(before, check), longer_check: { answer: 'none' } };
    } else {
        const marked = withLongerRun(before, check);
        updated = {
            ...marked,
            ...(before.outputSwingQualified !== undefined && { outputSwingQualified: false }),
            longer_check: check,
        };
    }

    const raw = alternatives.map((clock, index) => (index === target_index ? updated : clock));
    const has_ordinary = raw.some(row => (row as PublishedClock).ordinary !== undefined);

    let next_alternatives: ClockAlternativeView[] = raw;
    let recommendation: number | null | undefined;
    let axiom_default_index: number | null | undefined;

    if (check.answer === 'falls_short') {
        // Compute table order without output-wait preference, then choose preferred separately (matching ordinary planner).
        const table_order = rankFinishedList(raw, RANKING_MODEL.short_name).order;
        const axiom_ranks: number[] = [];
        table_order.forEach((index, place) => { axiom_ranks[index] = place + 1; });
        const has_output_swing = raw.some(row => row.outputSwingQualified !== undefined);
        const axiom_recommended = (has_output_swing
            ? table_order.find(index => raw[index].outputSwingQualified === true)
            : undefined) ?? table_order[0] ?? null;
        const axiom_recommendation = (has_output_swing
            ? table_order.find(index => raw[index].outputSwingQualified === true && raw[index].qualification?.qualifies)
            : undefined)
            ?? table_order.find(index => raw[index].qualification?.qualifies)
            ?? null;
        next_alternatives = has_ordinary
            ? raw.map((clock, index) => {
                const published = clock as PublishedClock;
                if (!published.ordinary) return clock;
                const ordinary: OrdinaryRow = {
                    ...published.ordinary,
                    rank: axiom_ranks[index],
                    recommended: index === axiom_recommended,
                    recommendation: index === axiom_recommendation,
                };
                return { ...clock, ordinary } as ClockAlternativeView;
            })
            : raw;
        recommendation = has_ordinary ? axiom_recommendation : undefined;
        axiom_default_index = axiom_recommended;
    }

    const before_output = outputIdentity(before);
    const pick_matches_target = pick !== null
        && pick.id === target.clock_id
        && pick.occurrence === target.occurrence
        && (pick.output === before_output || pick.output === target.output);
    const next_pick: KeptPick = pick_matches_target
        ? pickOf(next_alternatives[target_index], pick.label)
        : pick;

    return {
        target_index,
        alternatives: next_alternatives,
        recommendation,
        axiom_default_index,
        pick: next_pick,
    };
}
