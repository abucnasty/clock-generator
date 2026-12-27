import { EnableControlMode } from "../../common/enable-control-types";
import type { Config } from "../../config/schema";
import { balance, flowsOf, itemKey, modelOf, type BuildModel, type HandsByItem } from "./build-model";
import { walk, type WalkCount } from "./build-walk";
import { duesOf, envelope, gcd, lossesOf, merged, mod, openKits, terminalsOf, windowsOf, wrap, type TickRange } from "./clock-parts";
import { handPlanOf, placeHands, type HandPlan } from "./place-hands";
import type { SupplyStop, WalkOptions, WalkPlan, WalkResult } from "./walk-state";

/** Chosen: it counts the ticks that all walks of a build make. The largest build of 171 that gets a clock needs 25 million. */
const DEFAULT_TICK_LIMIT = 100_000_000;
/** Chosen: the ticks of the walks after which no more clocks are asked whether they hold with their windows moved a tick */
const MARGIN_TICKS = 5_000_000;
/** Chosen: the most clocks that are offered, and the clocks that hold without a wasted look after which no more are tried */
const MAX_CLOCKS = 6;
const ENOUGH_CLOCKS = 4;
/** Chosen: the window lengths that are tried for the inserters that take from no belt. The long one catches a hand that comes late. */
const WINDOW_LENGTHS = [6, 1];
/** Chosen: the window cycles that a planning run is asked for, as multiples of the period */
const REPEATS = [1, 2, 3, 4, 5, 6, 8];
/** Chosen: the ticks a period can have, times the root of its inserters, until fewer cycles and rounds are walked */
const FULL_WORK_TICKS = 2500;
/** Chosen: the most ticks that a build is given to fill or to empty in a stop, besides one period */
const MAX_STOP_TICKS = 1800;
/** Chosen: the wasted looks a minute below which a clock counts as having none */
const FEW_MISSES = 0.5;
const TICKS_PER_MINUTE = 3600;

type Windows = Record<string, TickRange[]>;
type EnableControl = NonNullable<NonNullable<Config["inserters"][number]["overrides"]>["enable_control"]>;
type Starts = Parameters<typeof windowsOf>[0];

/** A clock that was calculated. Its windows cover the whole window cycle, and an inserter without windows is always enabled. */
export interface ProposedClock {
    readonly window_cycle_ticks: number;
    readonly windows: Readonly<Windows>;
    /** Whether the walk kept the output at the setpoint from every start and after every stop. The simulator can still refuse the clock. */
    readonly is_proven: boolean;
}

/** Why no clock was made */
export type ProposalRefusal =
    /** No period gives whole hands: the inserter whose own setting prevents it, where it is one, and what was thrown */
    | { readonly code: "no_whole_hand_period"; readonly inserter: string | null; readonly error: unknown }
    | { readonly code: "copies_share_a_lane"; readonly copies: number; readonly inserter: string }
    /** The machine that can stand with a part of an ingredient, the item, and an inserter that brings it */
    | { readonly code: "open_kit"; readonly machine: string; readonly item: string; readonly inserter: string }
    | { readonly code: "no_clock_proven"; readonly clocks_tried: number }
    | { readonly code: "walk_limit"; readonly limit_ticks: number };

export type Proposal = { readonly work: WalkCount } & ({ readonly clocks: ProposedClock[] } | { readonly refusal: ProposalRefusal });

/** An inserter whose own enable control does not fit a clock of whole hands */
class OwnControlError extends Error {
    readonly inserter: string;

    constructor(inserter: string, message: string) {
        super(message);
        this.inserter = inserter;
    }
}

class TickLimitError extends Error { }

/** The walks of one build. None begins once their ticks have reached the limit. */
class LimitedWalks {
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
interface PeriodPlan {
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
interface WorkSize {
    /** The rounds that settle the starts, and the window cycles of each */
    readonly rounds: number;
    readonly settle_cycles: number;
    readonly demand_cycles: number;
    readonly check_cycles: number;
    /** The places in the window cycle from which a clock is started */
    readonly starts: number;
}

/** The starts of the hands that a clock is made from, and how they were found */
interface Place {
    readonly starts: Starts;
    readonly source: "calculated" | "settled" | "demand" | "latest";
}

/** A clock with what the walk found of it */
interface Candidate {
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

/** The windows that the config gives an inserter, repeated over the period, and none for one that is always enabled */
function ownWindowsOf(id: string, control: EnableControl, period_ticks: number): TickRange[] {
    if (control.mode === EnableControlMode.ALWAYS) return [];
    if (control.mode !== EnableControlMode.CLOCKED) throw new OwnControlError(id, `${id} is ${control.mode}`);
    const { ranges, window_cycle_ticks: own_ticks } = control;
    if (!own_ticks || period_ticks % own_ticks) {
        throw new OwnControlError(id, `${id} is CLOCKED on ${own_ticks ?? "no stated"} ticks, which does not divide ${period_ticks}`);
    }
    return merged(Array.from({ length: period_ticks / own_ticks }, (_, cycle) =>
        ranges.map((range): TickRange => [range.start + cycle * own_ticks, range.end + cycle * own_ticks])).flat());
}

function planOf(config: Config): PeriodPlan {
    const model = modelOf(config), flows = flowsOf(config);
    balance(model, flows.hands);
    const { ticks_numerator, ticks_denominator, cycles } = flows, divisor = gcd(ticks_numerator * cycles, ticks_denominator);
    const period_ticks = ticks_numerator * cycles / divisor, output_cycles = cycles * ticks_denominator / divisor;
    const hands = new Map<string, number>();
    for (const [id, items] of flows.hands) {
        if (!id.startsWith("inserter")) continue;
        const count = Math.round([...items.values()].reduce((sum, it) => sum + it, 0) * output_cycles);
        if (count > 0) hands.set(id, count);
    }
    const own_windows: Windows = {};
    for (const [index, inserter] of config.inserters.entries()) {
        const id = `inserter:${inserter.id ?? index + 1}`, control = inserter.overrides?.enable_control;
        if (!control || control.mode === EnableControlMode.AUTO || !hands.has(id)) continue;
        const own = ownWindowsOf(id, control, period_ticks);
        if (control.mode === EnableControlMode.CLOCKED) own_windows[id] = own;
        hands.delete(id);
    }
    const terminals = terminalsOf(model, hands);
    return { model, period_ticks, hands, flows: flows.hands, own_windows, terminals: terminals.map(it => it.id), dues: duesOf(terminals, hands, period_ticks) };
}

/** The last window cycles of a walk that stand for all that follow: those in which it repeats, else its last quarter */
function lastCyclesOf({ repeat, record }: WalkResult): number {
    return repeat || Math.max(1, record.length >> 2);
}

const startsAt = (hands: ReadonlyMap<string, number[]>): Starts => new Map([...hands].map(([id, ticks]) => [id, { hands: ticks, parts: [] }]));

/** Walks with latched starts and moves each start by the ticks that its hand came late, until none is late. Gives the best round. */
function settle(plan: PeriodPlan, walks: LimitedWalks, first: Map<string, number[]>, slack: number, size: WorkSize): Map<string, number[]> {
    const { period_ticks, hands, dues } = plan;
    let starts = first;
    let best: { cost: number; starts: Map<string, number[]> } | null = null;
    for (let round = 0; round < size.rounds; round++) {
        const run = walks.walk({ cycle_ticks: period_ticks, hands, dues, slack }, { cold: true, starts, cycles: size.settle_cycles });
        const last = lastCyclesOf(run), next = new Map<string, number[]>();
        let late = 0, missing = 0;
        for (const [id, ticks] of starts) {
            const delays = ticks.map(() => 0), answered = ticks.map(() => 0);
            for (const cycle of run.record.slice(run.record.length - last)) {
                for (const { latched_start, late: delay = 0 } of cycle.get(id) ?? []) {
                    if (latched_start === undefined) continue;
                    delays[latched_start] = Math.max(delays[latched_start], delay);
                    answered[latched_start]++;
                }
            }
            missing += answered.reduce((sum, count) => sum + Math.max(0, last - count), 0);
            late += delays.reduce((sum, delay) => sum + delay, 0);
            next.set(id, ticks.map((tick, start) => mod(tick + delays[start], period_ticks)));
        }
        const cost = missing / last * period_ticks + late;
        if (!best || cost < best.cost) best = { cost, starts };
        if (late === 0) break;
        starts = next;
    }
    return best!.starts;
}

/** Puts ticks into the widest gaps of the period until there are as many as hands */
function filledUp(ticks: number[], count: number, period_ticks: number): number[] {
    let filled = ticks;
    while (filled.length && filled.length < count) {
        let widest = 0, at = 0;
        filled.forEach((tick, index) => {
            const gap = (index + 1 < filled.length ? filled[index + 1] : filled[0] + period_ticks) - tick;
            if (gap > widest) {
                widest = gap;
                at = index;
            }
        });
        filled = [...filled, mod(filled[at] + (widest >> 1), period_ticks)].sort((a, b) => a - b);
    }
    return filled;
}

/** The starts that a walk on demand made in the window cycle with the most planned hands */
function startsOnDemand({ hands: planned, period_ticks }: PeriodPlan, run: WalkResult): Map<string, number[]> {
    const cycles = lastCyclesOf(run), last = run.record.slice(-cycles), hands = new Map(planned);
    for (const [id, count] of planned) {
        const made = last.map(cycle => cycle.get(id)?.length ?? 0);
        // an inserter whose hands were filled only in part makes more of them than planned
        if (Math.abs(made.reduce((sum, it) => sum + it, 0) - count * cycles) > cycles / 2) hands.set(id, Math.max(...made) + 1);
    }
    let fullest = last[last.length - 1], most = -1;
    for (const cycle of [...last].reverse()) {
        const made = [...hands].reduce((sum, [id, count]) => sum + Math.min(count, cycle.get(id)?.length ?? 0), 0);
        if (made > most) {
            most = made;
            fullest = cycle;
        }
    }
    const starts = new Map<string, number[]>();
    for (const [id, count] of hands) {
        const made = (fullest.get(id) ?? []).map(hand => mod(hand.topped ? hand.end : hand.start, period_ticks));
        const ticks = filledUp([...new Set(made)].slice(0, count).sort((a, b) => a - b), count, period_ticks);
        if (ticks.length) starts.set(id, ticks);
    }
    return starts;
}

/** The hands by calculation, null where the build has none that can be placed */
function handPlanOrNull(config: Config, { model, flows }: PeriodPlan): HandPlan | null {
    try {
        return handPlanOf(config, model.facts, flows);
    } catch {
        return null;
    }
}

/** The calculated starts on whole ticks, null where an inserter gets none */
function calculatedStarts({ period_ticks, hands }: PeriodPlan, hand_plan: HandPlan, with_drain: boolean): Map<string, number[]> | null {
    let placed: Map<string, number[]>;
    try {
        placed = placeHands(hand_plan, Math.round(period_ticks / hand_plan.output_cycle.toDecimal()), with_drain);
    } catch {
        return null;
    }
    const starts = new Map<string, number[]>();
    for (const id of hands.keys()) {
        const ticks = placed.get(id);
        if (!ticks?.length) return null;
        starts.set(id, [...new Set(ticks.map(tick => mod(Math.floor(tick) + 1, period_ticks)))].sort((a, b) => a - b));
    }
    return starts;
}

/** The starts to make clocks from, one after the other: first the calculated ones, then those of walks on demand */
function* placesOf(config: Config, plan: PeriodPlan, walks: LimitedWalks, size: WorkSize): Generator<Place> {
    const { model, period_ticks, hands, dues } = plan;
    const hand_plan = handPlanOrNull(config, plan);
    for (const with_drain of hand_plan ? [true, false] : []) {
        const starts = calculatedStarts(plan, hand_plan!, with_drain);
        if (!starts) continue;
        if (!with_drain) yield { starts: startsAt(starts), source: "calculated" };
        for (const slack of [1, 2]) yield { starts: startsAt(settle(plan, walks, starts, slack, size)), source: "settled" };
    }
    for (const cold of [true, false]) {
        const run = walks.walk({ cycle_ticks: period_ticks, hands, dues, slack: 2 }, { cold, cycles: size.demand_cycles });
        yield { starts: startsAt(settle(plan, walks, startsOnDemand(plan, run), 2, size)), source: "demand" };
        yield { starts: envelope(run, model, hands, period_ticks, lastCyclesOf(run)), source: "latest" };
    }
}

/** Chosen: the most and the least of each kind of work. The scale lies between them. */
function workSizeOf({ model, period_ticks }: PeriodPlan): WorkSize {
    const scale = Math.min(1, FULL_WORK_TICKS / (period_ticks * Math.sqrt(model.inserters.length)));
    const part = (most: number, least: number) => Math.max(least, Math.round(most * scale));
    return { rounds: part(24, 4), settle_cycles: part(40, 8), demand_cycles: part(30, 6), check_cycles: part(30, 8), starts: part(12, 3) };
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

const isDrill = (id: string) => id.startsWith("drill");

/** Checks clocks by walking through the build with their windows */
class ClockChecks {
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

const isKept = ({ holds, recovers }: Candidate) => holds && recovers;

/** First the clocks that hold and recover, with the fewest wasted looks, then those that hold from the most starts */
function compareCandidates(a: Candidate, b: Candidate): number {
    return Number(isKept(b)) - Number(isKept(a)) || Number(b.holds) - Number(a.holds)
        || (isKept(a) ? Math.round(a.misses) - Math.round(b.misses) : b.starts_held - a.starts_held) || a.order - b.order;
}

/** The windows of a clock that differ, by their number: each needs a combinator of its own */
function windowCountOf({ windows }: Candidate): number {
    const different = new Set(Object.entries(windows).filter(([id]) => !isDrill(id)).map(([, ranges]) => JSON.stringify(ranges)));
    return [...different].reduce((sum, ranges) => sum + (JSON.parse(ranges) as TickRange[]).length, 0);
}

/**
 * Marks the best clocks as proven and gives those that are offered, the first one first. Where the limit stopped the checks
 * (`is_limited`), only proven clocks are offered, since the check of another one can be unfinished.
 */
function chosenOf(checks: ClockChecks, count: WalkCount, is_limited: boolean): Candidate[] {
    const sorted = [...checks.candidates].sort(compareCandidates);
    const proven = sorted.filter(isKept).slice(0, MAX_CLOCKS), ranked = is_limited ? proven : sorted;
    if (proven.length === 0) return [];
    for (const it of proven) it.is_proven = true;

    const margin_limit = count.ticks + MARGIN_TICKS;
    const hasMargin = (it: Candidate) => count.ticks < margin_limit && checks.hasMargin(it);
    const chosen: Candidate[] = [];
    const take = (it: Candidate | undefined) => {
        if (it && !chosen.includes(it) && chosen.length < MAX_CLOCKS) chosen.push(it);
    };
    take(proven.find(hasMargin));
    take(ranked[0]);
    take(ranked.find(it => it.window_length !== ranked[0].window_length));
    // one of each way to find the starts, since the simulator can refuse all clocks of one way
    for (const source of ["settled", "demand", "latest", "calculated"]) take(proven.find(it => it.source === source && !chosen.includes(it)));
    ranked.forEach(take);

    // of the clocks that are as good as the first, those with the fewest windows come first
    const misses = Math.round(chosen[0].misses);
    const equal = chosen.filter(it => it.is_proven && Math.round(it.misses) === misses && hasMargin(it));
    return [...[...equal].sort((a, b) => windowCountOf(a) - windowCountOf(b)), ...chosen.filter(it => !equal.includes(it))];
}

/** The windows of a clock over several periods */
function repeated(windows: Windows, period_ticks: number, times: number): Windows {
    return Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id, isDrill(id) ? [[0, times * period_ticks - 1]]
        : merged(Array.from({ length: times }, (_, cycle) => ranges.map(([first, last]): TickRange => [first + cycle * period_ticks, last + cycle * period_ticks])).flat())]));
}

/** The first refusal that needs no walk, null where the build has none */
function refusalBeforeWalks(config: Config, plan: PeriodPlan): ProposalRefusal | null {
    const copies = config.setpoint.copies ?? 1;
    const taker = plan.model.inserters.find(it => it.source.kind === "lane");
    if (copies > 1 && taker) return { code: "copies_share_a_lane", copies, inserter: taker.id };
    const [kit] = openKits(plan);
    return kit ? { code: "open_kit", machine: kit.machine, item: kit.item, inserter: kit.feeders[0] } : null;
}

/**
 * Calculates up to six clocks for a build, the best first, or says why there is none. The starts of the hands are calculated from
 * the output back to the input, and a walk through the build checks each clock. It runs no simulator, and only reads `config`.
 *
 * `plansPeriod` says whether a planning run of the build can be made on a window cycle of so many ticks: a clock is repeated
 * until it can. No walk begins once all of them have made `limit` ticks.
 */
export function proposeClocks(config: Config, plansPeriod: (ticks: number) => boolean, limit: number = DEFAULT_TICK_LIMIT): Proposal {
    let plan: PeriodPlan;
    try {
        plan = planOf(config);
    } catch (error) {
        const inserter = error instanceof OwnControlError ? error.inserter : null;
        return { refusal: { code: "no_whole_hand_period", inserter, error }, work: { walks: 0, ticks: 0 } };
    }
    const refusal = refusalBeforeWalks(config, plan);
    if (refusal) return { refusal, work: { walks: 0, ticks: 0 } };

    const walks = new LimitedWalks(plan.model, limit), work = walks.count, size = workSizeOf(plan);
    const checks = new ClockChecks(plan, walks, size);
    let is_limited = false;
    try {
        for (const place of placesOf(config, plan, walks, size)) {
            if (checks.candidates.filter(it => isKept(it) && it.misses < FEW_MISSES).length >= ENOUGH_CLOCKS) break;
            if (walks.is_at_limit) throw new TickLimitError();
            for (const length of WINDOW_LENGTHS) checks.check(place, length);
        }
    } catch (error) {
        if (!(error instanceof TickLimitError)) throw error;
        is_limited = true;
    }
    const offered = chosenOf(checks, work, is_limited);
    // the checks of the margin can reach the limit too
    const chosen = walks.is_at_limit ? offered.filter(it => it.is_proven) : offered;
    if (chosen.length === 0) {
        return { refusal: is_limited ? { code: "walk_limit", limit_ticks: limit } : { code: "no_clock_proven", clocks_tried: checks.candidates.length }, work };
    }
    const { period_ticks } = plan, times = REPEATS.find(it => plansPeriod(period_ticks * it)) ?? 1;
    return {
        clocks: chosen.map(({ windows, is_proven }) => ({ window_cycle_ticks: times * period_ticks, windows: repeated(windows, period_ticks, times), is_proven })),
        work,
    };
}
