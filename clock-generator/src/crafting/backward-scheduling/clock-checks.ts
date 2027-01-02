import { pushTo } from "../../common/group-by";
import { OpenRange } from "../../data-types";
import { mod } from "../../data-types/fraction";
import type { ReadableEntityRegistry } from "../../entities";
import { deciderBuildOrder } from "../installation/decider-order";
import { itemKey, type BuildModel, type TransfersByItem } from "./build-model";
import { walk, type WalkCount } from "./build-walk";
import { CYCLES_BEFORE_STOP, lossesOf, merged, transferGroupsOf, transferMoments, windowsOf, wrap, type TransferGroup, type TickRange } from "./clock-parts";
import { withSpareWindows, type SpareWindows } from "./spare-windows";
import type { SupplyStop, WalkOptions, WalkPlan, WalkResult } from "./walk-state";

/** Chosen: the most ticks that a build is given to fill or to empty in a stop, besides one period */
const MAX_STOP_TICKS = 1800;
/** Chosen: a clock whose window cycle has several periods is checked for its margin over this part of the window cycles */
const MARGIN_SHARE = 4;
const TICKS_PER_MINUTE = 3600;
/** The window cycles for which the simulator warms a build up before it counts the output (`DEFAULT_WARMUP_WINDOW_CYCLES`) */
const WARM_UP_CYCLES = 10;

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

    /** Walks through the build, or through `model` where that is another one */
    walk(plan: WalkPlan, options: WalkOptions, model: BuildModel = this.model): WalkResult {
        if (this.is_at_limit) throw new TickLimitError();
        return walk(model, plan, options, this.count);
    }
}

/** What the clocks of a build have in common */
export interface PeriodPlan {
    readonly model: BuildModel;
    readonly entity_registry: ReadableEntityRegistry;
    /** The ticks of the shortest period in which every inserter makes whole hands */
    readonly period_ticks: number;
    /** The output cycles in it, each with one swing of the output inserter */
    readonly output_cycles: number;
    /** The hands of each inserter in the period, without those that have windows of their own */
    readonly hands: Map<string, number>;
    readonly flows: TransfersByItem;
    readonly own_windows: Windows;
    readonly terminals: readonly string[];
    /** The inserters that a clock is accepted by (`judgedOf`) */
    readonly judged: readonly string[];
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
    /** The ticks after a hand of a transfer group at which a clock is started, and at which a stop ends */
    readonly transfer_moments: number;
}

/** The starts of the hands that a clock is made from, and how they were found */
export interface Place {
    readonly starts: Starts;
    /** `lane` for hands at the pace of a shared lane */
    readonly source: "calculated" | "settled" | "demand" | "latest" | "lane";
}

/** What the walk of all copies found of a clock, with the lanes that they share between them */
export interface CopiesResult {
    /** Whether every copy keeps its output, from empty machines and full lanes */
    readonly holds: boolean;
    /** What the first copy that falls short makes of its output, 1 where none does */
    readonly output_share: number;
    /** The looks a minute that found no hand, on average over the copies */
    readonly misses: number;
    /** The wakeups a minute, on average over the copies */
    readonly wakeups: number;
    /** The most ticks that an inserter took for a hand from a belt */
    readonly longest_pickup: number;
    /** Whether one copy alone keeps its output from every start, null while it was not asked */
    holds_alone: boolean | null;
    /** Whether every copy also keeps its output after a stop, null while it was not asked, so also where one copy alone fails. */
    recovers: boolean | null;
}

/** A clock with what the walk found of it */
export interface Candidate {
    readonly order: number;
    readonly place: Place;
    readonly window_length: number;
    readonly spare: SpareWindows;
    /** The windows and the ticks that they cover: one period, or several where not each has a spare enable window */
    readonly windows: Windows;
    readonly window_cycle_ticks: number;
    readonly cycles: number;
    /** The starts from which it held, up to the first from which it did not */
    starts_held: number;
    holds: boolean;
    recovers: boolean;
    /** Whether it also holds where a machine is left with a part of a transfer group, null while it was not asked */
    completes_transfer_groups: boolean | null;
    /** The most looks a minute that found no hand, over the starts */
    misses: number;
    /** The wakeups a minute with the clock started at its first tick, as the simulator counts them. 0 where only `on_copies` has them. */
    wakeups: number;
    is_proven: boolean;
    /** Whether it holds with each group of windows moved a tick, null while it was not asked */
    has_margin: boolean | null;
    /** What the walk of all copies found, null where none was made */
    on_copies: CopiesResult | null;
}

/** The last window cycles of a walk that stand for all that follow: those in which it repeats, else its last quarter */
export function lastCyclesOf({ repeat, record }: WalkResult): number {
    return repeat || Math.max(1, record.length >> 2);
}

/** Whether each of the inserters makes its hands over the window cycles */
function makesHands(cycles: WalkResult["record"], judged: readonly string[], hands: ReadonlyMap<string, number>): boolean {
    return judged.every(id => cycles.reduce((sum, cycle) => sum + (cycle.get(id)?.length ?? 0), 0) >= hands.get(id)! * cycles.length);
}

/**
 * The window cycles right after the simulator's warm-up, as many as `lastCyclesOf` gives, since the simulator counts the output from
 * there on. Null where the walk does not repeat and ends before them.
 */
function cyclesAfterWarmUp(run: WalkResult): WalkResult["record"] | null {
    const { record, repeat } = run, last = lastCyclesOf(run);
    if (!repeat && WARM_UP_CYCLES + last > record.length) return null;
    // a walk that repeats ends there, and its last window cycles come again
    const repeated = record.length - repeat;
    return Array.from({ length: last }, (_, index) => WARM_UP_CYCLES + index)
        .map(cycle => record[cycle < record.length ? cycle : repeated + (cycle - repeated) % repeat]);
}

/** The ticks in which every machine gets as much of its ingredients as it holds */
export function fillTicksOf({ model, period_ticks, hands }: PeriodPlan): number {
    const fill_ticks = model.inserters.filter(it => hands.has(it.id)).flatMap(({ id, items }) => items.map(item => {
        const sink = model.nodes.get(item.to)!;
        const limit = sink.kind === "machine" ? sink.input_limits.limits.find(it => itemKey(it.item) === item.key)?.limit : undefined;
        return limit ? (limit + item.hand) / item.hand * period_ticks / hands.get(id)! : 0;
    }));
    return Math.max(0, ...fill_ticks);
}

/** How long a stop has to be: until the build is full or empty, and one period more */
export function stopTicksOf(fill_ticks: number, period_ticks: number): number {
    return Math.min(MAX_STOP_TICKS, Math.ceil(fill_ticks)) + period_ticks;
}

/** For each inserter with windows the ticks of the window cycle on which it may start, with the clock `start` ticks on */
export function openTicksOf(windows: Readonly<Windows>, window_cycle_ticks: number, start = 0): Map<string, Uint8Array> {
    const opened = new Map<string, Uint8Array>();
    for (const id in windows) {
        const open = new Uint8Array(window_cycle_ticks);
        // the signal of a tick reaches the inserter on the next one
        for (const [first, last] of windows[id]) for (let tick = first; tick <= last; tick++) open[mod(tick + 1 - start, window_cycle_ticks)] = 1;
        opened.set(id, open);
    }
    return opened;
}

/** The place of each entity with windows in the order in which the clock's entities are wired to their deciders, as the simulator has it */
export function wiredPlacesOf(entity_registry: ReadableEntityRegistry, windows: Readonly<Windows>): Map<string, number> {
    return deciderBuildOrder(new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(([first, last]) => OpenRange.from(first, last))])), entity_registry);
}

/** What was counted for each window cycle of a walk, a minute, over the last ones */
export function aMinute(counts: readonly number[], last_cycles: number, window_cycle_ticks: number): number {
    return counts.slice(-last_cycles).reduce((sum, it) => sum + it, 0) / last_cycles * TICKS_PER_MINUTE / window_cycle_ticks;
}

/** The answer of a check, no where the limit comes before it */
export function unlessLimited(check: () => boolean): boolean {
    try {
        return check();
    } catch (error) {
        if (error instanceof TickLimitError) return false;
        throw error;
    }
}

/** Where a walk of a clock begins, and the stop in it. The clock begins `start` ticks on. */
export interface WalkStart {
    readonly start?: number;
    readonly stop?: SupplyStop;
    /** Whether the walk counts the wakeups */
    readonly counts_wakeups?: boolean;
}

/** Checks clocks by walking through the build with their windows */
export class ClockChecks {
    readonly candidates: Candidate[] = [];
    private readonly seen = new Map<string, Candidate>();
    private readonly plan: PeriodPlan;
    private readonly walks: LimitedWalks;
    private readonly size: WorkSize;
    private readonly counts_wakeups: boolean;
    private readonly stop_ticks: number;
    private readonly stops: readonly SupplyStop[];
    private readonly transfer_groups: readonly TransferGroup[];

    /** `counts_wakeups` is no where the walks of all copies count them */
    constructor(plan: PeriodPlan, walks: LimitedWalks, size: WorkSize, counts_wakeups: boolean) {
        this.counts_wakeups = counts_wakeups;
        this.plan = plan;
        this.walks = walks;
        this.size = size;
        this.stop_ticks = stopTicksOf(fillTicksOf(plan), plan.period_ticks);
        this.stops = lossesOf(plan.model, plan.judged, plan.period_ticks, this.stop_ticks);
        this.transfer_groups = transferGroupsOf(plan);
    }

    /**
     * Whether the output is kept over the last window cycles, from empty machines and with the clock `start` ticks on. Without a stop it
     * must also be there right after the simulator's warm-up. A walk that is too short to show that is judged by its last window cycles alone.
     */
    private run({ windows, window_cycle_ticks }: Pick<Candidate, "windows" | "window_cycle_ticks">, cycles: number,
        { start = 0, stop, counts_wakeups }: WalkStart = {}): { holds: boolean; misses: number; wakeups: number } {
        const { period_ticks, judged } = this.plan, periods = window_cycle_ticks / period_ticks;
        const hands = new Map([...this.plan.hands].map(([id, count]) => [id, count * periods]));
        const opened = openTicksOf(windows, window_cycle_ticks, start);
        const run = this.walks.walk({ cycle_ticks: window_cycle_ticks, hands, dues: new Map(), slack: 0 },
            { cold: true, windows: opened, wired_places: wiredPlacesOf(this.plan.entity_registry, windows), cycles, stop, counts_wakeups });
        const last = lastCyclesOf(run), after_warm_up = stop ? null : cyclesAfterWarmUp(run);
        return {
            holds: makesHands(run.record.slice(-last), judged, hands) && (!after_warm_up || makesHands(after_warm_up, judged, hands)),
            misses: aMinute(run.misses, last, window_cycle_ticks),
            wakeups: aMinute(run.wakeups, last, window_cycle_ticks),
        };
    }

    /** Whether the output is kept again after a stop */
    private recoversFrom(candidate: Candidate, stop: SupplyStop): boolean {
        return this.run(candidate, Math.ceil(stop.to / candidate.window_cycle_ticks) + candidate.cycles, { stop }).holds;
    }

    /**
     * Checks the clock of a place from several starts, and then after each stop. Null for a clock with windows that were checked
     * before in this way of planning.
     */
    check(
        place: Place,
        window_length: number,
        spare: SpareWindows = { kind: "none" },
        way_seen?: Set<Candidate>,
        onDiscovery?: (candidate: Candidate, place: Place, window_length: number, spare: SpareWindows) => void,
    ): Candidate | null {
        const { model, period_ticks, own_windows } = this.plan;
        const exact = { ...windowsOf(place.starts, model, period_ticks, window_length), ...own_windows };
        const { windows, window_cycle_ticks } = withSpareWindows(this.plan, exact, spare), key = JSON.stringify([window_cycle_ticks, windows]);
        const existing = this.seen.get(key);
        if (existing) {
            if (!way_seen || way_seen.has(existing)) return null;
            way_seen.add(existing);
            onDiscovery?.(existing, place, window_length, spare);
            return existing;
        }
        const cycles = Math.max(6, Math.round(this.size.check_cycles * period_ticks / window_cycle_ticks) + 4);
        const candidate: Candidate = { order: this.candidates.length, place, window_length, spare, windows, window_cycle_ticks, cycles,
            starts_held: 0, holds: false, recovers: false, completes_transfer_groups: null, misses: 0, wakeups: 0, is_proven: false, has_margin: null, on_copies: null };
        this.seen.set(key, candidate);
        this.candidates.push(candidate);
        way_seen?.add(candidate);
        onDiscovery?.(candidate, place, window_length, spare);
        for (let start = 0; start < this.size.starts; start++) {
            const { holds, misses, wakeups } = this.run(candidate, cycles, { start: Math.floor(start * window_cycle_ticks / this.size.starts), counts_wakeups: this.counts_wakeups && start === 0 });
            if (!holds) return candidate;
            candidate.starts_held++;
            if (start === 0) candidate.wakeups = wakeups;
            candidate.misses = Math.max(candidate.misses, misses);
        }
        candidate.holds = true;
        candidate.recovers = this.stops.every(stop => this.recoversFrom(candidate, stop));
        return candidate;
    }

    /**
     * Whether a clock holds, recovers and leaves no machine with a part of a transfer group.
     * The transfer groups are asked last, since they take the most work. No where the limit comes first.
     */
    isGood(candidate: Candidate): boolean {
        if (!candidate.holds || !candidate.recovers) return false;
        candidate.completes_transfer_groups ??= unlessLimited(() => this.completesTransferGroups(candidate, ({ start, stop }) =>
            stop ? this.recoversFrom(candidate, stop) : this.run(candidate, candidate.cycles, { start }).holds));
        return candidate.completes_transfer_groups;
    }

    /** Starts the clock just after each hand of the transfer groups, and ends a stop of the output and one of the item there. `holds` walks the clock so. */
    completesTransferGroups({ windows, window_cycle_ticks }: Candidate, holds: (from: WalkStart) => boolean): boolean {
        const { model, judged } = this.plan;
        const from = CYCLES_BEFORE_STOP * window_cycle_ticks, earliest = from + this.stop_ticks, inserters = new Set(judged), asked = new Set<number>();
        return transferMoments(model, this.transfer_groups, windows, window_cycle_ticks, this.size.transfer_moments).every(({ item, tick }) => {
            const stop = { from, to: earliest + mod(tick - earliest, window_cycle_ticks) };
            if (!asked.has(tick)) {
                asked.add(tick);
                if (!holds({ start: tick }) || !holds({ stop: { ...stop, inserters } })) return false;
            }
            return holds({ stop: { ...stop, item } });
        });
    }

    /** Whether a clock holds with each group of inserters that have the same windows moved a tick either way. No where the limit comes first. */
    hasMargin(candidate: Candidate): boolean {
        candidate.has_margin ??= unlessLimited(() => this.holdsMoved(candidate));
        return candidate.has_margin;
    }

    private holdsMoved({ windows, window_cycle_ticks, spare }: Candidate): boolean {
        const { own_windows } = this.plan;
        const groups = new Map<string, string[]>();
        for (const id in windows) {
            if (own_windows[id]) continue;
            const key = JSON.stringify(windows[id]);
            pushTo(groups, key, id);
        }
        const share = spare.kind === "one_in" && spare.periods > 1 ? MARGIN_SHARE : 1, cycles = Math.max(6, Math.floor(this.size.check_cycles / share));
        return [...groups.values()].every(ids => [1, -1].every(ticks => {
            const moved = { ...windows };
            for (const id of ids) moved[id] = merged(windows[id].flatMap(([first, last]) => wrap(first + ticks, last - first + 1, window_cycle_ticks)));
            return this.run({ windows: moved, window_cycle_ticks }, cycles).holds;
        }));
    }
}
