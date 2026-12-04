/**
 * The switch of the Rust core in the generation workers, and what a tester reads of it: a line in the browser's console
 * after each generation. Nothing of it is on the page.
 *
 * - No `core` parameter in the address: TypeScript makes every run, and nothing here is read, loaded or logged.
 * - `?core=on`: the pool's workers are given the core (core/engine_wasm_session.wasm, compiled once on the main thread),
 *   which makes the runs it can answer; TypeScript makes the rest. Each generation ends with a console line.
 * - `?core=off`: TypeScript makes every run, and each generation ends with the same console line: the seconds to set
 *   against `?core=on` on the same page and build.
 */
import type { ShadowCounts } from 'clock-generator/browser';

export type CoreSwitch = 'on' | 'off';

/** The switch the address sets; null where it names none (or a value it does not know) */
export function coreSwitchOf(search: string): CoreSwitch | null {
    try {
        const value = new URLSearchParams(search).get('core');
        return value === 'on' || value === 'off' ? value : null;
    } catch {
        return null;
    }
}

/** What a worker with the core tells the main thread after each plan or task, before its result */
export interface CoreTaskCounts {
    /** Whether the core's job was open for the task; false where it could not be opened (`error` says why) */
    session: boolean;
    /**
     * Runs the core answered: at the run seam and at the hooks above it (the loss trials on the copies, the run of one copy
     * alone, the ladder run, the span run of the copies)
     */
    answered: number;
    /** The same, by where: `seam`, `copies`, `alone`, `ladder`, `span` */
    answered_by: Record<string, number>;
    /** Runs TypeScript made, by the seam's reason (every run TypeScript makes passes the seam once, a hook's too) */
    fallback: Record<string, number>;
    /** Of them, the runs a hook left to TypeScript, by the hook's reason (`copies: ...`, `alone: ...`, `ladder: ...`, `span: ...`) */
    hook_fallback: Record<string, number>;
    panics: number;
    /** Reads of a member the core was not asked for (each throws, and TypeScript makes the work again): by member */
    live_reads: Record<string, number>;
    /** ms in the core's calls, in building results from its answers, and in TypeScript's runs that fell back */
    core_ms: number;
    build_ms: number;
    typescript_ms: number;
    /** ms of the whole plan or task, and of opening the job where this task opened it */
    task_ms: number;
    open_ms: number;
    /** The module's memory after the task (it never shrinks until the session is dropped) */
    memory_bytes: number;
    error?: string;
}

const add = (into: Record<string, number>, from: Record<string, number>) => {
    for (const [key, n] of Object.entries(from)) into[key] = (into[key] ?? 0) + n;
};

/**
 * A task's counts from the run backend's: the seam and the four hooks above it. A run a hook leaves to TypeScript passes the
 * seam, which counts it (as a reader), so TypeScript's runs and seconds are the seam's alone; the hooks' reasons say why.
 */
export function taskCountsOf(counts: ShadowCounts | undefined, times: { task_ms: number; open_ms: number; memory_bytes: number }): CoreTaskCounts {
    const fallback: Record<string, number> = {};
    const hook_fallback: Record<string, number> = {};
    const live_reads: Record<string, number> = {};
    if (counts === undefined) {
        return { session: true, answered: 0, answered_by: {}, fallback, hook_fallback, panics: 0, live_reads, core_ms: 0, build_ms: 0, typescript_ms: 0, ...times };
    }
    const seam = counts.core_mode;
    const hooks = { copies: counts.copies_hook, alone: counts.alone_hook, ladder: counts.ladder_hook, span: counts.span_hook };
    add(fallback, seam.fallback);
    add(live_reads, seam.live_reads);
    const answered_by: Record<string, number> = { seam: seam.answered };
    let answered = seam.answered, panics = seam.panics, core_ms = seam.core_ms, build_ms = seam.build_ms;
    for (const [name, hook] of Object.entries(hooks)) {
        add(hook_fallback, Object.fromEntries(Object.entries(hook.fallback).map(([reason, n]) => [`${name}: ${reason}`, n])));
        answered_by[name] = hook.answered;
        answered += hook.answered;
        panics += hook.panics;
        core_ms += hook.core_ms;
        build_ms += hook.build_ms;
    }
    return { session: true, answered, answered_by, fallback, hook_fallback, panics, live_reads, core_ms, build_ms, typescript_ms: seam.fallback_ms, ...times };
}

/** A generation's counts on the main thread, summed over its plan and tasks */
export interface CoreTally {
    core: CoreSwitch;
    started_ms: number;
    tasks: number;
    /** Tasks run without the core's job (it could not be opened), and why */
    without_session: number;
    errors: string[];
    answered: number;
    answered_by: Record<string, number>;
    fallback: Record<string, number>;
    hook_fallback: Record<string, number>;
    panics: number;
    live_reads: Record<string, number>;
    core_ms: number;
    build_ms: number;
    typescript_ms: number;
    open_ms: number;
    peak_memory_bytes: number;
}

export function newCoreTally(core: CoreSwitch, started_ms: number): CoreTally {
    return { core, started_ms, tasks: 0, without_session: 0, errors: [], answered: 0, answered_by: {}, fallback: {}, hook_fallback: {}, panics: 0,
        live_reads: {}, core_ms: 0, build_ms: 0, typescript_ms: 0, open_ms: 0, peak_memory_bytes: 0 };
}

export function addCoreCounts(tally: CoreTally, counts: CoreTaskCounts): void {
    tally.tasks++;
    if (!counts.session) tally.without_session++;
    if (counts.error !== undefined && !tally.errors.includes(counts.error)) tally.errors.push(counts.error);
    tally.answered += counts.answered;
    add(tally.answered_by, counts.answered_by);
    add(tally.fallback, counts.fallback);
    add(tally.hook_fallback, counts.hook_fallback);
    tally.panics += counts.panics;
    add(tally.live_reads, counts.live_reads);
    tally.core_ms += counts.core_ms;
    tally.build_ms += counts.build_ms;
    tally.typescript_ms += counts.typescript_ms;
    tally.open_ms += counts.open_ms;
    tally.peak_memory_bytes = Math.max(tally.peak_memory_bytes, counts.memory_bytes);
}

const seconds = (ms: number) => Math.round(ms) / 1000;

/**
 * The console line of a generation: its seconds on the main thread (from Generate to the last result), the runs the core
 * answered and the runs TypeScript made, with the seconds the workers spent in each (summed over the workers, so more
 * than the generation's own seconds where several ran at once; a browser's clock is coarse, so they are approximate)
 */
export function coreSummaryOf(tally: CoreTally, now_ms: number, outcome: 'done' | 'stopped' | 'failed') {
    const typescript_runs = Object.values(tally.fallback).reduce((sum, n) => sum + n, 0);
    return {
        core: tally.core,
        outcome,
        seconds: seconds(now_ms - tally.started_ms),
        ...(tally.core === 'on' && {
            tasks: tally.tasks,
            answered: tally.answered,
            answered_by: tally.answered_by,
            typescript_runs,
            core_seconds: seconds(tally.core_ms + tally.build_ms),
            typescript_seconds: seconds(tally.typescript_ms),
            open_seconds: seconds(tally.open_ms),
            peak_memory_mib: Math.round(tally.peak_memory_bytes / 2 ** 20),
            panics: tally.panics,
            ...(Object.keys(tally.live_reads).length > 0 && { live_reads: tally.live_reads }),
            ...(tally.without_session > 0 && { tasks_without_core: tally.without_session, errors: tally.errors }),
            typescript_reasons: Object.fromEntries(Object.entries(tally.fallback).sort((a, b) => b[1] - a[1])),
            hook_reasons: Object.fromEntries(Object.entries(tally.hook_fallback).sort((a, b) => b[1] - a[1])),
        }),
    };
}

/** The prefix of the console lines, which the browser check reads */
export const CORE_LOG_PREFIX = 'clock-generator core:';
