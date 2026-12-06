import type { RunCounts } from 'clock-generator/browser';

/** Measurements for the native calls a generation worker completed. */
export interface CoreTaskCounts {
    session: boolean;
    answered: number;
    answered_by: Record<string, number>;
    panics: number;
    core_ms: number;
    task_ms: number;
    open_ms: number;
    memory_bytes: number;
    error?: string;
}

const add = (into: Record<string, number>, from: Record<string, number>) => {
    for (const [key, n] of Object.entries(from)) into[key] = (into[key] ?? 0) + n;
};

export function taskCountsOf(counts: RunCounts | undefined, times: { task_ms: number; open_ms: number; memory_bytes: number }): CoreTaskCounts {
    const answered_by: Record<string, number> = counts?.answered ?? {};
    return { session: true, answered: Object.values(answered_by).reduce((sum, n) => sum + n, 0), answered_by,
        panics: counts?.panics ?? 0, core_ms: counts?.core_ms ?? 0, ...times };
}

/** A generation's counts on the main thread, summed over its plan and tasks */
export interface CoreTally {
    started_ms: number;
    tasks: number;
    /** Tasks run without the core's job (it could not be opened), and why */
    without_session: number;
    errors: string[];
    answered: number;
    answered_by: Record<string, number>;
    panics: number;
    core_ms: number;
    open_ms: number;
    peak_memory_bytes: number;
}

export function newCoreTally(started_ms: number): CoreTally {
    return { started_ms, tasks: 0, without_session: 0, errors: [], answered: 0, answered_by: {}, panics: 0,
        core_ms: 0, open_ms: 0, peak_memory_bytes: 0 };
}

export function addCoreCounts(tally: CoreTally, counts: CoreTaskCounts): void {
    tally.tasks++;
    if (!counts.session) tally.without_session++;
    if (counts.error !== undefined && !tally.errors.includes(counts.error)) tally.errors.push(counts.error);
    tally.answered += counts.answered;
    add(tally.answered_by, counts.answered_by);
    tally.panics += counts.panics;
    tally.core_ms += counts.core_ms;
    tally.open_ms += counts.open_ms;
    tally.peak_memory_bytes = Math.max(tally.peak_memory_bytes, counts.memory_bytes);
}

const seconds = (ms: number) => Math.round(ms) / 1000;

/** Native calls across the workers and the elapsed time from Generate to the last result. */
export function coreSummaryOf(tally: CoreTally, now_ms: number, outcome: 'done' | 'stopped' | 'failed') {
    return {
        outcome,
        seconds: seconds(now_ms - tally.started_ms),
        tasks: tally.tasks,
        answered: tally.answered,
        answered_by: tally.answered_by,
        core_seconds: seconds(tally.core_ms),
        open_seconds: seconds(tally.open_ms),
        peak_memory_mib: Math.round(tally.peak_memory_bytes / 2 ** 20),
        panics: tally.panics,
        ...(tally.without_session > 0 && { tasks_without_core: tally.without_session, errors: tally.errors }),
    };
}

/** The prefix of the console lines, which the browser check reads */
export const CORE_LOG_PREFIX = 'clock-generator core:';
