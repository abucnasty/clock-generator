import { noTicks, totalTicks, type CoreTally, type CoreTaskCounts, type StageTicks } from '../worker/coreTally';
import type { ClockAlternativeRunView, ClockAlternativeView } from '../worker/types';

/**
 * What one worker request (the plan, or a task) simulated, kept on each clock it made: the ticks the request's runs
 * stepped, by stage, and the time the worker spent on the request, its setup included.
 */
export interface RequestStats {
    ticks: StageTicks;
    ms: number;
    /** The clocks the request made: the numbers are theirs together, never split between them */
    clocks: number;
    /** The plan request: it also made the planning run every other request starts from */
    planning?: true;
    /** The request that tried to tighten this clock after it was made, whether or not it replaced it */
    tightening?: true;
}

/** What every request of a generation simulated, counted once each: the plan, every task, every output swing pass */
export interface RunStats {
    ticks: StageTicks;
    /** From sending the plan to the last result: the workers run side by side within it */
    elapsed_ms: number;
    requests: number;
}

type RequestKind = { planning?: true; tightening?: true };

/** The stats of one request, from what its worker posted just before its result; undefined where it counted no ticks */
function requestStatsOf(counts: CoreTaskCounts | undefined, clocks: number, kind: RequestKind = {}): RequestStats | undefined {
    if (counts?.ticks === undefined) return undefined;
    return { ticks: counts.ticks, ms: counts.task_ms, clocks, ...kind };
}

/** The run so far, copied from the tally that goes on counting; undefined before any request was counted */
export function runStatsOf(tally: CoreTally, now_ms: number): RunStats | undefined {
    if (tally.tasks === 0) return undefined;
    return { ticks: { ...tally.ticks }, elapsed_ms: now_ms - tally.started_ms, requests: tally.tasks };
}

/** The clocks of a run view and of the runs listed after it */
const clocksOf = (run: ClockAlternativeRunView): ClockAlternativeView[] => [...run.alternatives, ...(run.also ?? []).flatMap(clocksOf)];

/**
 * Keeps on every clock of a request's run what the request simulated (`before` first: the requests that made the clock
 * a tightening replaces). Changes the run's own views: call it on a run just received, before anything reads it.
 */
export function withRequestStats(run: ClockAlternativeRunView | null, counts: CoreTaskCounts | undefined,
    kind: RequestKind = {}, before: readonly RequestStats[] = []): void {
    if (run === null) return;
    const clocks = clocksOf(run);
    const stats = requestStatsOf(counts, clocks.length, kind);
    if (stats === undefined) return;
    for (const clock of clocks) clock.madeBy = [...before, stats];
}

/**
 * Adds a tightening that left the clock as it was to the clock it was tried on. Changes that clock's own view, which the
 * generation holds; the page shows a copy of it at the next publication.
 */
export function withTriedTightening(clock: ClockAlternativeView | undefined, counts: CoreTaskCounts | undefined): void {
    const stats = requestStatsOf(counts, 1, { tightening: true });
    if (clock === undefined || stats === undefined) return;
    clock.madeBy = [...(clock.madeBy ?? []), stats];
}

/** Requests added up */
function totalOf(requests: readonly RequestStats[]): { ticks: StageTicks; ms: number } {
    const ticks = noTicks();
    let ms = 0;
    for (const request of requests) {
        ticks.prepare += request.ticks.prepare;
        ticks.warm_up += request.ticks.warm_up;
        ticks.judged += request.ticks.judged;
        ms += request.ms;
    }
    return { ticks, ms };
}

const whole = (n: number) => Math.round(n).toLocaleString('en-US');

/** Seconds as a reader reads them: 0.04 s, 2.4 s, 132 s */
export function secondsText(ms: number): string {
    const seconds = ms / 1000;
    return `${seconds < 1 ? seconds.toFixed(2) : seconds < 100 ? seconds.toFixed(1) : whole(seconds)} s`;
}

/** Simulated ticks a second of wall time, to three figures: "≈ 412,000 UPS"; null where there was no time or no tick */
export function upsText(ticks: number, ms: number): string | null {
    if (ticks <= 0 || ms <= 0) return null;
    const ups = ticks / (ms / 1000);
    const step = 10 ** Math.max(0, Math.floor(Math.log10(ups)) - 2);
    return `≈ ${whole(Math.round(ups / step) * step)} UPS`;
}

/** " (≈ 412,000 UPS)", or nothing where there is no rate */
const rateText = (ticks: StageTicks, ms: number) => {
    const ups = upsText(totalTicks(ticks), ms);
    return ups === null ? '' : ` (${ups})`;
};

/** The lines of "Stats for nerds" for a clock: its own numbers, what they include and share, then the whole run's */
export function nerdStatsLines(requests: readonly RequestStats[] | undefined, run: RunStats | undefined): string[] {
    const lines: string[] = [];
    if (requests !== undefined && requests.length > 0) {
        const { ticks, ms } = totalOf(requests);
        lines.push(`${whole(totalTicks(ticks))} simulated ticks (${whole(ticks.prepare)} preparation, ${whole(ticks.warm_up)} warm-up, ${whole(ticks.judged)} checking).`);
        lines.push(`Made and checked in ${secondsText(ms)}, including setup${rateText(ticks, ms)}.`);
        const made = requests.find(it => !it.tightening);
        if (made?.planning) lines.push('Includes the first simulation used to plan the build.');
        if (made !== undefined && made.clocks > 1) {
            lines.push(`The original ticks and time were shared by ${made.clocks} clocks. The run total counts that work once.`);
        }
        const tried = requests.filter(it => it.tightening);
        if (tried.length > 0) {
            const tightening = totalOf(tried);
            lines.push(`Trying to tighten this clock took ${secondsText(tightening.ms)} and simulated ${whole(totalTicks(tightening.ticks))} ticks.`);
        }
    }
    if (run !== undefined && run.requests > 0) {
        lines.push(`The whole run simulated ${whole(totalTicks(run.ticks))} ticks in ${secondsText(run.elapsed_ms)}${rateText(run.ticks, run.elapsed_ms)}.`);
    }
    return lines;
}
