import { itemKey, type BuildModel, type HandsByItem } from "./build-model";
import { walk, type WalkCount } from "./build-walk";
import { lossesOf, merged, mod, windowsOf, wrap, type TickRange } from "./clock-parts";
import type { SupplyStop, WalkOptions, WalkPlan, WalkResult } from "./walk-state";

/** Chosen: the most ticks that a build is given to fill or to empty in a stop, besides one period */
const MAX_STOP_TICKS = 1800;
const TICKS_PER_MINUTE = 3600;

export type Windows = Record<string, TickRange[]>;
type Starts = Parameters<typeof windowsOf>[0];

export class TickLimitError extends Error { }

/** The walks of one build. None begins once their ticks have reached the limit. */
export class LimitedWalks {
    readonly count: WalkCount = { walks: 0, ticks: 0 };
    private readonly model: BuildModel;
    private readonly limit: number;

    constructor(model: BuildModel, limit: number) {
        this.model = model;
        this.limit = limit;
    }

    get is_at_limit(): boolean {
        return this.count.ticks >= this.limit;
    }

    walk(plan: WalkPlan, options: WalkOptions): WalkResult {
        if (this.is_at_limit) throw new TickLimitError();
        return walk(this.model, plan, options, this.count);
    }
}

/** What the clocks of a build have in common */
export interface PeriodPlan {
    readonly model: BuildModel;
    /** The ticks of the shortest period in which every inserter makes whole hands */
    readonly period_ticks: number;
    /** The hands of each inserter in the period, without those that have windows of their own */
    readonly hands: Map<string, number>;
    readonly flows: HandsByItem;
    readonly own_windows: Windows;
    readonly terminals: readonly string[];
    readonly dues: ReadonlyMap<string, number>;
}

/** How much is walked for each question: less on a build whose period is long or that has many inserters */
export interface WorkSize {
    /** The rounds that settle the starts, and the window cycles of each */
    readonly rounds: number;
    readonly settle_cycles: number;
    readonly demand_cycles: number;
    readonly check_cycles: number;
    /** The places in the window cycle from which a clock is started */
    readonly starts: number;
}

/** The starts of the hands that a clock is made from, and how they were found */
export interface Place {
    readonly starts: Starts;
    readonly source: "calculated" | "settled" | "demand" | "latest";
}

/** A clock with what the walk found of it */
export interface Candidate {
    readonly order: number;
    readonly source: Place["source"];
    readonly window_length: number;
    readonly windows: Windows;
    readonly cycles: number;
    /** The starts from which it held, up to the first from which it did not */
    starts_held: number;
    holds: boolean;
    recovers: boolean;
    /** The most looks a minute that found no hand, over the starts */
    misses: number;
    is_proven: boolean;
    /** Whether it holds with each group of windows moved a tick, null while it was not asked */
    has_margin: boolean | null;
}

/** The last window cycles of a walk that stand for all that follow: those in which it repeats, else its last quarter */
export function lastCyclesOf({ repeat, record }: WalkResult): number {
    return repeat || Math.max(1, record.length >> 2);
}

/** How long a stop has to be: until each machine is full of its ingredients, and one period more */
function stopTicksOf({ model, period_ticks, hands }: PeriodPlan): number {
    const fill_ticks = model.inserters.filter(it => hands.has(it.id)).flatMap(({ id, items }) => items.map(item => {
        const sink = model.nodes.get(item.to)!;
        const limit = sink.kind === "machine" ? sink.input_limits.limits.find(it => itemKey(it.item) === item.key)?.limit : undefined;
        return limit ? (limit + item.hand) / item.hand * period_ticks / hands.get(id)! : 0;
    }));
    return Math.min(MAX_STOP_TICKS, Math.ceil(Math.max(0, ...fill_ticks))) + period_ticks;
}

export const isDrill = (id: string) => id.startsWith("drill");

/** Checks clocks by walking through the build with their windows */
export class ClockChecks {
    readonly candidates: Candidate[] = [];
    private readonly seen = new Set<string>();
    private readonly plan: PeriodPlan;
    private readonly walks: LimitedWalks;
    private readonly size: WorkSize;
    private readonly stops: readonly SupplyStop[];

    constructor(plan: PeriodPlan, walks: LimitedWalks, size: WorkSize) {
        this.plan = plan;
        this.walks = walks;
        this.size = size;
        this.stops = lossesOf(plan.model, plan.terminals, plan.period_ticks, stopTicksOf(plan));
    }

    /** Whether the output is kept over the last window cycles, from empty machines and with the clock `start` ticks on */
    private run(windows: Windows, cycles: number, { start = 0, stop }: { start?: number; stop?: SupplyStop } = {}): { holds: boolean; misses: number } {
        const { period_ticks, hands, terminals } = this.plan;
        const opened = new Map<string, Uint8Array>();
        for (const id in windows) {
            if (isDrill(id)) continue;
            const open = new Uint8Array(period_ticks);
            // the signal of a tick reaches the inserter on the next one
            for (const [first, last] of windows[id]) for (let tick = first; tick <= last; tick++) open[mod(tick + 1 - start, period_ticks)] = 1;
            opened.set(id, open);
        }
        const run = this.walks.walk({ cycle_ticks: period_ticks, hands, dues: new Map(), slack: 0 }, { cold: true, windows: opened, cycles, stop });
        const last = lastCyclesOf(run), record = run.record.slice(-last);
        return {
            holds: terminals.every(id => record.reduce((sum, cycle) => sum + (cycle.get(id)?.length ?? 0), 0) >= hands.get(id)! * last),
            misses: run.misses.slice(-last).reduce((sum, it) => sum + it, 0) / last * TICKS_PER_MINUTE / period_ticks,
        };
    }

    /** Checks the clock of a place from several starts, and then after each stop. A clock with windows that were checked before is left out. */
    check({ starts, source }: Place, window_length: number): void {
        const { model, period_ticks, own_windows } = this.plan;
        const windows = { ...windowsOf(starts, model, period_ticks, window_length), ...own_windows }, key = JSON.stringify(windows);
        if (this.seen.has(key)) return;
        this.seen.add(key);
        const candidate: Candidate = { order: this.candidates.length, source, window_length, windows, cycles: Math.max(6, this.size.check_cycles + 4),
            starts_held: 0, holds: false, recovers: false, misses: 0, is_proven: false, has_margin: null };
        this.candidates.push(candidate);
        for (let start = 0; start < this.size.starts; start++) {
            const { holds, misses } = this.run(windows, candidate.cycles, { start: Math.floor(start * period_ticks / this.size.starts) });
            if (!holds) return;
            candidate.starts_held++;
            candidate.misses = Math.max(candidate.misses, misses);
        }
        candidate.holds = true;
        candidate.recovers = this.stops.every(stop => this.run(windows, Math.ceil(stop.to / period_ticks) + candidate.cycles, { stop }).holds);
    }

    /** Whether a clock holds with each group of inserters that have the same windows moved a tick either way. No where the limit comes first. */
    hasMargin(candidate: Candidate): boolean {
        candidate.has_margin ??= this.holdsMoved(candidate.windows);
        return candidate.has_margin;
    }

    private holdsMoved(windows: Windows): boolean {
        const { period_ticks, own_windows } = this.plan;
        const groups = new Map<string, string[]>();
        for (const id in windows) {
            if (isDrill(id) || own_windows[id]) continue;
            const key = JSON.stringify(windows[id]);
            groups.set(key, [...groups.get(key) ?? [], id]);
        }
        try {
            return [...groups.values()].every(ids => [1, -1].every(ticks => {
                const moved = { ...windows };
                for (const id of ids) moved[id] = merged(windows[id].flatMap(([first, last]) => wrap(first + ticks, last - first + 1, period_ticks)));
                return this.run(moved, Math.max(6, this.size.check_cycles)).holds;
            }));
        } catch (error) {
            if (error instanceof TickLimitError) return false;
            throw error;
        }
    }
}
