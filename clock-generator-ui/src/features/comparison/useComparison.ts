import { createElement, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { Config } from 'clock-generator/browser';
import { recoversOf, statusOf, type ClockStatus } from '@/utils/clockSummary';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { checkBuild, runBackwardScheduling } from './backwardSchedulingClient';
import { betterRunOf, isShownStable, type BetterRun, type OutputWait } from './clockOrder';
import { GeneratorRun, type GeneratorRunProps } from './GeneratorRun';

type Side = 'generator' | 'backward_scheduling';

/** One of the two runs. Its times start when it is asked for, on workers that have loaded the game data. */
export interface ComparedRun {
    state: 'waiting' | 'running' | 'done' | 'cancelled' | 'failed';
    /** On the clock of `performance.now()`, for the time so far */
    started_at: number | null;
    /** When the earliest of the clocks that are Stable now was first shown as Stable; null while there is none */
    first_stable_ms: number | null;
    /** Up to the last result or the cancel; null before */
    total_ms: number | null;
    /** The best clock of a run that is done; null where it made none. A count of null was not counted. */
    best: { status: ClockStatus; wake_ups_per_minute: number | null; signals_per_minute: number | null; recovery: ReturnType<typeof recoversOf> } | null;
    /** Why Backward Scheduling made no clock */
    reason: string | null;
}

export interface Comparison {
    /** `refused`: the check of the build refused it, and no run started */
    state: 'ready' | 'checking' | 'running' | 'done' | 'cancelled' | 'refused' | 'failed';
    generator: ComparedRun;
    backward_scheduling: ComparedRun;
    /** Only where both runs are done */
    better: BetterRun | null;
    /** What the check said of a refused build, or the error of a failed run */
    error: string | null;
}

const WAITING: ComparedRun = { state: 'waiting', started_at: null, first_stable_ms: null, total_ms: null, best: null, reason: null };
const READY: Comparison = { state: 'ready', generator: WAITING, backward_scheduling: WAITING, better: null, error: null };

const bestOf = (clock: ClockAlternativeView): NonNullable<ComparedRun['best']> => ({
    status: statusOf(clock), recovery: recoversOf(clock),
    wake_ups_per_minute: clock.assessment.wake_ups_per_minute, signals_per_minute: clock.assessment.signals_per_minute ?? null,
});

/** The run that goes on ends in `state`; a finished one keeps its figures */
const ended = (run: ComparedRun, state: 'cancelled' | 'failed', now: number): ComparedRun =>
    run.state === 'running' ? { ...run, state, total_ms: now - run.started_at! } : run;
const endedAs = (comparison: Comparison, state: 'cancelled' | 'failed', error: string | null, now: number): Comparison => ({
    ...comparison, state, error, generator: ended(comparison.generator, state, now), backward_scheduling: ended(comparison.backward_scheduling, state, now),
});

/** A clock is the same one while its schedule is: a second pass of the generator can give another schedule the same ID */
const scheduleOf = ({ id, output_binding }: ClockAlternativeView): string => JSON.stringify([id, output_binding]);

/** Times one run and reports its figures */
function stopwatch(report: (patch: Partial<ComparedRun>) => void) {
    const first_shown = new Map<string, number>();
    let started_at = 0;
    return {
        start() {
            started_at = performance.now();
            report({ state: 'running', started_at });
        },
        show(clocks: ClockAlternativeView[]) {
            const now = performance.now() - started_at;
            const stable = clocks.filter(isShownStable).map(scheduleOf);
            for (const schedule of stable) if (!first_shown.has(schedule)) first_shown.set(schedule, now);
            report({ first_stable_ms: stable.length === 0 ? null : Math.min(...stable.map(schedule => first_shown.get(schedule)!)) });
        },
        end(best: ClockAlternativeView | null, reason: string | null) {
            report({ state: 'done', total_ms: performance.now() - started_at, best: best && bestOf(best), reason });
        },
    };
}

/**
 * Compares the generator with Backward Scheduling alone: the check of the build, then the two runs, one after the other. Each starts
 * on new workers, and those of the generator have ended before the second run begins. Render `runner`: it holds the run of the generator.
 */
export function useComparison(): {
    comparison: Comparison;
    compare: (config: Config) => Promise<void>;
    cancel: () => void;
    /** Stops the comparison and removes its result, for a build that changed */
    clear: () => void;
    runner: ReactNode;
} {
    const [comparison, setComparison] = useState(READY);
    const [generator_run, setGeneratorRun] = useState<GeneratorRunProps & { key: number } | null>(null);
    const stop_ref = useRef<AbortController | null>(null);
    const key_ref = useRef(0);

    const stop = useCallback(() => {
        stop_ref.current?.abort();
        stop_ref.current = null;
        setGeneratorRun(null);
    }, []);
    useEffect(() => stop, [stop]);

    const compare = useCallback(async (config: Config) => {
        stop();
        const controller = new AbortController(), { signal } = controller;
        stop_ref.current = controller;
        const update = (change: (before: Comparison) => Comparison) => { if (!signal.aborted) setComparison(change); };
        const watch = (side: Side) => stopwatch(patch => update(before => ({ ...before, [side]: { ...before[side], ...patch } })));
        setComparison({ ...READY, state: 'checking' });
        try {
            const refusal = await checkBuild(config, signal);
            signal.throwIfAborted();
            if (refusal !== null) {
                update(before => ({ ...before, state: 'refused', error: refusal }));
                stop_ref.current = null;
                return;
            }
            update(before => ({ ...before, state: 'running' }));

            const generator = watch('generator');
            const made = await new Promise<{ best: ClockAlternativeView | null; wait: OutputWait }>((resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                setGeneratorRun({
                    key: ++key_ref.current, config, onStart: generator.start, onClocks: generator.show,
                    onEnd: (best, wait) => {
                        generator.end(best, null);
                        resolve({ best, wait });
                    },
                    onFail: message => reject(new Error(message)),
                });
            });
            signal.throwIfAborted();
            // its workers end here, before the second run gets its own
            flushSync(() => setGeneratorRun(null));

            const backward_scheduling = watch('backward_scheduling');
            const { best, refusal: reason } = await runBackwardScheduling({ config, signal, wait: made.wait,
                onStart: backward_scheduling.start, onClocks: backward_scheduling.show });
            signal.throwIfAborted();
            backward_scheduling.end(best, reason);
            update(before => ({ ...before, state: 'done', better: betterRunOf(made.best, best, made.wait) }));
            stop_ref.current = null;
        } catch (error) {
            if (signal.aborted) return;
            const now = performance.now();
            update(before => endedAs(before, 'failed', error instanceof Error ? error.message : String(error), now));
            stop();
        }
    }, [stop]);

    const cancel = useCallback(() => {
        if (stop_ref.current === null) return;
        const now = performance.now();
        stop();
        setComparison(before => endedAs(before, 'cancelled', null, now));
    }, [stop]);
    const clear = useCallback(() => {
        stop();
        setComparison(READY);
    }, [stop]);

    return { comparison, compare, cancel, clear, runner: generator_run && createElement(GeneratorRun, generator_run) };
}
