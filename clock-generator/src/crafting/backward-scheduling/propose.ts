import { EnableControlMode } from "../../common/enable-control-types";
import type { WindowCycle } from "../../common/subtick-window-cycle";
import type { Config } from "../../config/schema";
import { fraction, mod } from "../../data-types/fraction";
import { decimalOf, ratioOf, type Ratio } from "../../entities/traits/ratio";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { balance, flowsOf, modelOf } from "./build-model";
import type { WalkCount } from "./build-walk";
import {
    ClockChecks, lastCyclesOf, LimitedWalks, TickLimitError, type Candidate, type PeriodPlan, type Place, type Windows, type WorkSize,
} from "./clock-checks";
import { DistinctClocks, duesOf, envelope, goesOverEnd, judgedOf, merged, terminalsOf, type TickRange } from "./clock-parts";
import { CopiesChecks } from "./copies-checks";
import { copiesModelOf } from "./copies-model";
import { fractionalPeriodOf, onFractionalPeriod } from "./fractional-period";
import { handPlanOf, placeHands, type HandPlan } from "./place-hands";
import { inOrder, settle, startsOnDemand, type PlannedStarts } from "./settle";
import { joinedHands } from "./spare-windows";

/** Chosen, not derived: it counts the ticks that all walks of a build make. Of 171 builds that were measured, the largest needs 1,355 million. */
const DEFAULT_TICK_LIMIT = 1_500_000_000;
/** Chosen: the ticks of the walks after which no more clocks are asked whether they hold with their windows moved a tick */
const MARGIN_TICKS = 5_000_000;
/** Chosen: the most clocks that each way of planning offers, and the clocks that hold without a wasted look after which no more are tried */
const MAX_CLOCKS = 6;
const ENOUGH_CLOCKS = 4;
/** Chosen: the window lengths that are tried for the inserters that take from no belt. The long one catches a hand that comes late. */
const WINDOW_LENGTHS = [6, 1];
/** Chosen: the periods that share one spare enable window. Fewer of them cost fewer wakeups, more bring a lost hand back sooner. */
const SPARE_PERIODS = 8;
/** Chosen: the periods that share one spare enable window in the clock that is tried in front, where the best one has wakeups with `SPARE_PERIODS` */
const RARE_SPARE_PERIODS = 32;
/** Chosen: the longest window cycle, in ticks, with a spare enable window in only one of its periods */
const LONGEST_SPARE_CYCLE = 9000;
/** Chosen: the ticks of a period from which on one spare enable window in it can be too few */
const LONG_PERIOD = 2400;
/**
 * Chosen: the window cycles that a planning run is asked for, as multiples of the period. The periods that a clock can cover with
 * its spare enable windows must be among them (`SPARE_PERIODS` here, 1 to 4 or 8 in lane-pace.ts): a build is refused when none can be planned.
 * `RARE_SPARE_PERIODS` need not be, since a clock with it is offered only where it can be planned as it is.
 */
const REPEATS = [1, 2, 3, 4, 5, 6, 8];
/** Chosen: the ticks a period can have, times the root of its inserters, until fewer cycles and rounds are walked */
const FULL_WORK_TICKS = 2500;
/** Chosen: the wasted looks a minute below which a clock counts as having none */
const FEW_MISSES = 0.5;

type EnableControl = NonNullable<NonNullable<Config["inserters"][number]["overrides"]>["enable_control"]>;

/** A clock that was calculated. Its windows cover the whole window cycle, and an inserter without windows is always enabled. */
export interface ProposedClock {
    readonly window_cycle_ticks: number;
    /** The same exactly, only where it is no whole number of ticks. The windows then have bounds in parts of a tick. */
    readonly exact_ticks?: Ratio;
    readonly windows: Readonly<Windows>;
    /**
     * Whether the walk kept the output at the setpoint from every start and after every stop, on every copy where the copies share
     * a lane. The simulator can still refuse the clock.
     */
    readonly is_proven: boolean;
    /** What the walk found against the clock, null where it is proven */
    readonly refused_for: ClockFault | null;
}

/** The output falls short, or it does not come back after a stop, or a machine can stand for good with a part of its ingredients */
type ClockFault = "output" | "stop" | "transfer_group";

/** Why no clock was made */
export type ProposalRefusal =
    /** No period gives whole hands: the inserter whose own setting prevents it, where it is one, and the error */
    | { readonly code: "no_whole_hand_period"; readonly inserter: string | null; readonly error: unknown }
    /** No planning run can be made on the period or on a repeat of it, so none on the window cycle of any clock */
    | { readonly code: "no_planning_run"; readonly period_ticks: number }
    | { readonly code: "no_clock_proven"; readonly clocks_tried: number }
    | { readonly code: "walk_limit"; readonly limit_ticks: number };

/** A clock that is offered, with what the walks found against it */
type Offered = Candidate & Pick<ProposedClock, "refused_for">;

export type Proposal = { readonly work: WalkCount } & (
    | {
        readonly clocks: ProposedClock[];
        /** The clocks selected by each way of planning, first with output turns and then without */
        readonly clocks_by_way: readonly [ProposedClock[], ProposedClock[]];
    }
    | { readonly refusal: ProposalRefusal }
);

/** An inserter whose own enable control does not fit a clock of whole hands */
type OwnControlRefusal = { readonly inserter: string; readonly error: Error };
type BuildPlan = PeriodPlan & { readonly exact_ticks: Ratio };

/** The windows that the config gives an inserter, repeated over the period, and none for one that is always enabled */
function ownWindowsOf(id: string, control: EnableControl, period_ticks: number): TickRange[] | OwnControlRefusal {
    if (control.mode === EnableControlMode.ALWAYS) return [];
    if (control.mode !== EnableControlMode.CLOCKED) return { inserter: id, error: new Error(`${id} is ${control.mode}`) };
    const { ranges, window_cycle_ticks: own_ticks } = control;
    if (!own_ticks || period_ticks % own_ticks) {
        return { inserter: id, error: new Error(`${id} is CLOCKED on ${own_ticks ?? "no stated"} ticks, which does not divide ${period_ticks}`) };
    }
    return merged(Array.from({ length: period_ticks / own_ticks }, (_, cycle) =>
        ranges.map((range): TickRange => [range.start + cycle * own_ticks, range.end + cycle * own_ticks])).flat());
}

/** The plan of a build on the shortest period of whole ticks, and the shortest period with whole hands, which can have parts of a tick */
function planOf(config: Config): BuildPlan | OwnControlRefusal {
    const model = modelOf(config), flows = flowsOf(config);
    balance(model, flows.hands);
    // as many times the output cycles as it takes to have whole ticks
    const ticks = flows.ticks.multiply(flows.cycles), period_ticks = ticks.get_numerator, output_cycles = flows.cycles * ticks.get_denominator;
    const hands = new Map<string, number>();
    for (const [id, items] of flows.hands) {
        if (!id.startsWith("inserter")) continue;
        const count = [...items.values()].reduce((sum, it) => sum.add(it), fraction(0)).multiply(output_cycles).round();
        if (count > 0) hands.set(id, count);
    }
    const own_windows: Windows = {};
    for (const [index, inserter] of config.inserters.entries()) {
        const id = `inserter:${inserter.id ?? index + 1}`, control = inserter.overrides?.enable_control;
        if (!control || control.mode === EnableControlMode.AUTO || !hands.has(id)) continue;
        const own = ownWindowsOf(id, control, period_ticks);
        if ("error" in own) return own;
        if (control.mode === EnableControlMode.CLOCKED) own_windows[id] = own;
        hands.delete(id);
    }
    const terminals = terminalsOf(model, hands);
    return {
        model, entity_registry: createEntityRegistryFromConfig(config), period_ticks, output_cycles, hands, flows: flows.hands, own_windows, terminals: terminals.map(it => it.id), judged: judgedOf(model, hands),
        dues: duesOf(terminals, hands, period_ticks), exact_ticks: ratioOf(ticks),
    };
}

const startsAt = (hands: ReadonlyMap<string, number[]>): Place["starts"] => new Map([...hands].map(([id, ticks]) => [id, { hands: ticks, parts: [] }]));

/** The hands by calculation, null where the build has none that can be placed */
function handPlanOrNull(config: Config, { model, flows }: PeriodPlan): HandPlan | null {
    try {
        return handPlanOf(config, model.facts, flows);
    } catch {
        return null;
    }
}

/** The calculated starts on whole ticks, null where an inserter gets none */
function calculatedStarts(plan: PeriodPlan, hand_plan: HandPlan, with_drain: boolean, output_turns: boolean): PlannedStarts | null {
    const { period_ticks, hands } = plan;
    let placed: ReturnType<typeof placeHands>;
    try {
        placed = placeHands(hand_plan, plan, with_drain, output_turns);
    } catch {
        return null;
    }
    const starts: PlannedStarts = new Map();
    for (const id of hands.keys()) {
        const takes = placed.get(id);
        if (!takes?.length) return null;
        // takes on one tick are one start, which ends a hand where one of them does
        const ends = new Map<number, boolean>();
        for (const { tick, ends_hand } of takes) {
            const start = mod(tick + 1, period_ticks);
            ends.set(start, ends_hand || ends.get(start) === true);
        }
        starts.set(id, inOrder([...ends].map(([tick, ends_hand]) => ({ tick, ends_hand }))));
    }
    return starts;
}

/** The starts to make clocks from, one after the other: first the calculated ones, then those of walks on demand */
function* placesOf(config: Config, plan: PeriodPlan, walks: LimitedWalks, size: WorkSize, output_turns: boolean): Generator<Place> {
    const { model, period_ticks, hands, dues } = plan;
    const hand_plan = handPlanOrNull(config, plan);
    for (const with_drain of hand_plan ? [true, false] : []) {
        const planned = calculatedStarts(plan, hand_plan!, with_drain, output_turns);
        if (!planned) continue;
        if (!with_drain) yield { starts: startsAt(new Map([...planned].map(([id, takes]) => [id, takes.map(it => it.tick)]))), source: "calculated" };
        for (const slack of [1, 2]) {
            const settled = settle(plan, walks, planned, slack, size, !output_turns);
            if (settled) yield { starts: startsAt(settled), source: "settled" };
        }
    }
    for (const cold of [true, false]) {
        const run = walks.walk({ cycle_ticks: period_ticks, hands, dues, slack: 2 }, { cold, cycles: size.demand_cycles });
        const settled = settle(plan, walks, startsOnDemand(plan, run), 2, size, !output_turns);
        if (settled) yield { starts: startsAt(settled), source: "demand" };
        yield { starts: envelope(run, model, hands, period_ticks, lastCyclesOf(run)), source: "latest" };
    }
}

/** Chosen: the most and the least of each kind of work. The scale lies between them. */
function workSizeOf({ model, period_ticks }: PeriodPlan): WorkSize {
    const scale = Math.min(1, FULL_WORK_TICKS / (period_ticks * Math.sqrt(model.inserters.length)));
    const part = (most: number, least: number) => Math.max(least, Math.round(most * scale));
    return { rounds: part(24, 4), settle_cycles: part(40, 8), demand_cycles: part(30, 6), check_cycles: part(30, 8), starts: part(12, 3), transfer_moments: part(16, 4) };
}

const isKept = ({ holds, recovers }: Candidate) => holds && recovers;

type WayDiscovery = {
    readonly candidate: Candidate;
    readonly place: Place;
    readonly window_length: number;
    readonly spare: Candidate["spare"];
};

/** Checks the clocks of a place: with exact hands, and where those do not hold or waste looks, with spare enable windows */
function checkPlace(
    checks: ClockChecks,
    place: Place,
    period_ticks: number,
    way_seen: Set<Candidate>,
    onDiscovery: (candidate: Candidate, place: Place, window_length: number, spare: Candidate["spare"]) => void,
): void {
    const exact = WINDOW_LENGTHS.map(length => checks.check(place, length, { kind: "none" }, way_seen, onDiscovery)).filter(it => it !== null);
    if (!exact.some(it => isFree(checks, it))) {
        for (const length of WINDOW_LENGTHS) {
            for (const periods of SPARE_PERIODS * period_ticks <= LONGEST_SPARE_CYCLE ? [SPARE_PERIODS, 1] : [1]) {
                checks.check(place, length, { kind: "one_in", periods }, way_seen, onDiscovery);
            }
        }
    }
    if (period_ticks > LONG_PERIOD && !exact.some(isKept)) {
        for (const length of WINDOW_LENGTHS) checks.check(place, length, { kind: "after_every_hand" }, way_seen, onDiscovery);
    }
}

/** Whether a clock is good and has no wasted looks */
function isFree(checks: ClockChecks, candidate: Candidate): boolean {
    return candidate.misses < FEW_MISSES && checks.isGood(candidate);
}

/** First the clocks that hold and recover, with the fewest wasted looks, then those that hold from the most starts */
function compareCandidates(a: Candidate, b: Candidate): number {
    return Number(isKept(b)) - Number(isKept(a)) || Number(b.holds) - Number(a.holds)
        || (isKept(a) ? Math.round(a.misses) - Math.round(b.misses) : b.starts_held - a.starts_held) || a.order - b.order;
}

/** The windows that open in a tick on average. Inserters with the same windows count once, since they share a signal. A window over the end opens once, one of the whole cycle never. */
function openingsOf({ windows, window_cycle_ticks }: Candidate): number {
    const different = new Set(Object.values(windows).map(ranges => JSON.stringify(ranges)));
    return [...different].reduce((sum, key) => {
        const ranges = JSON.parse(key) as TickRange[];
        return sum + ranges.length - Number(goesOverEnd(ranges, window_cycle_ticks));
    }, 0) / window_cycle_ticks;
}

/**
 * The part of the window cycle in which an inserter is enabled, summed over the inserters. One that stays enabled can fall asleep
 * and be woken again and again. One that is switched off asleep is woken once at the most until it is switched on again.
 */
function openTimeOf({ windows, window_cycle_ticks }: Candidate): number {
    return Object.values(windows).flat()
        .reduce((sum, [first, last]) => sum + last - first + 1, 0) / window_cycle_ticks;
}

/** The wakeups a minute of a clock: where all copies were walked, those of a copy on average */
const wakeupsOf = ({ wakeups, on_copies }: Candidate) => Math.round(on_copies?.wakeups ?? wakeups);

/**
 * Those of the clocks that cost less than `clock`, the best first: with no more wakeups and no more openings, and with fewer of one.
 * Where both are the same and `clock` wastes looks, less open time costs less too. A clock without wakeups is left as it is.
 */
function cheaperThan(clock: Candidate, clocks: readonly Candidate[]): Candidate[] {
    const wakeups = wakeupsOf(clock), openings = openingsOf(clock);
    if (wakeups === 0) return [];
    const compare = (a: Candidate, b: Candidate) => wakeupsOf(a) - wakeupsOf(b) || openingsOf(a) - openingsOf(b)
        || (Math.round(clock.misses) > 0 ? openTimeOf(a) - openTimeOf(b) : 0);
    return clocks.filter(it => wakeupsOf(it) <= wakeups && openingsOf(it) <= openings && compare(it, clock) < 0).sort(compare);
}

/** The first of the clocks that has a margin, or one with a margin that costs less than it */
function leadOf(clocks: readonly Candidate[], hasMargin: (clock: Candidate) => boolean): Candidate | undefined {
    return clocks.flatMap(it => [...cheaperThan(it, clocks), it]).find(hasMargin);
}

/** The clocks once more with their hands joined, those that are as good and have a margin, on every copy too. None from the limit on. */
function joinedOf(checks: ClockChecks, plan: PeriodPlan, copies: CopiesChecks | null, clocks: readonly Candidate[], misses: number, way_seen: Set<Candidate>): Candidate[] {
    const joined: Candidate[] = [];
    try {
        for (const { place, window_length, spare } of clocks) {
            const candidate = checks.check({ ...place, starts: joinedHands(plan, place.starts) }, window_length, spare, way_seen);
            if (candidate) joined.push(candidate);
        }
    } catch (error) {
        if (!(error instanceof TickLimitError)) throw error;
    }
    return joined.filter(it => checks.isGood(it) && Math.round(it.misses) <= misses && checks.hasMargin(it))
        .flatMap(it => copies ? copies.asked(it) ?? [] : it).filter(it => faultOf(it) === null);
}

/** The best clocks that are good, each once, marked as proven. The transfer groups are asked down the list until there are enough. */
function provenOf(checks: ClockChecks, candidates: readonly Candidate[]): Candidate[] {
    const proven: Candidate[] = [], distinct = new DistinctClocks();
    for (const candidate of candidates.filter(isKept).sort(compareCandidates)) {
        if (proven.length >= MAX_CLOCKS) break;
        if (!distinct.add(candidate) || !checks.isGood(candidate)) continue;
        candidate.is_proven = true;
        proven.push(candidate);
    }
    return proven;
}

/** Whether the walk of all copies found nothing against a clock, or none was made */
const isKeptOnCopies = ({ completes_transfer_groups, on_copies }: Candidate) => !on_copies || on_copies.holds && completes_transfer_groups === true && on_copies.recovers === true;

/** What the walks found against a clock, null where they found nothing. A clock at the pace of the lanes says it in `on_copies` and `completes_transfer_groups`. */
function faultOf({ place, holds, recovers, completes_transfer_groups, on_copies }: Candidate): ClockFault | null {
    if (place.source !== "lane") {
        if (!holds) return "output";
        if (!recovers) return "stop";
    } else if (!on_copies?.holds || !on_copies.holds_alone) {
        return "output";
    }
    if (!completes_transfer_groups) return "transfer_group";
    if (!on_copies || on_copies.holds && on_copies.recovers) return null;
    return on_copies.holds ? "stop" : "output";
}

/**
 * The clocks that are offered, the first one first, none where none is proven. Once the walks are at their limit no other than proven
 * clocks are added, since the check of another one can be unfinished. `copies_at_belts` says whether the build has copies that
 * take from belts, and `copies` checks those that share a lane there. No clock is offered twice, and each was checked until
 * something was found against it.
 */
function chosenOf(
    checks: ClockChecks,
    plan: PeriodPlan,
    walks: LimitedWalks,
    copies_at_belts: boolean,
    copies: CopiesChecks | null,
    output_turns: boolean,
    candidates: readonly Candidate[],
    way_seen: Set<Candidate>,
    base_by_view: ReadonlyMap<Candidate, Candidate>,
    margin_cost: Map<Candidate, number>,
): Offered[] {
    const proven = provenOf(checks, candidates), chosen: Candidate[] = copies ? copies.choose(proven, output_turns) : copies_at_belts ? [...proven] : [];
    // the pace of the lanes can give a clock where no other one is proven
    if (copies ? !chosen.some(isKeptOnCopies) : proven.length === 0) return [];
    // with copies on shared lanes the clocks that one copy accepts are among those that all copies were asked for
    const good = copies ? [...chosen] : proven;
    const ranked = walks.is_at_limit ? good : [...good, ...candidates.filter(it => !proven.includes(it)).sort(compareCandidates)];

    let way_margin_used = 0;
    const asked_margin = new Set<Candidate>();
    const hasMargin = (it: Candidate) => {
        if (way_margin_used >= MARGIN_TICKS) return false;
        const base = base_by_view.get(it) ?? it;
        const cached = margin_cost.get(base);
        if (cached !== undefined && it.has_margin !== null) {
            if (!asked_margin.has(it)) {
                asked_margin.add(it);
                way_margin_used += cached;
            }
            return it.has_margin;
        }
        const before = walks.count.ticks;
        const ok = checks.hasMargin(it);
        const spent = walks.count.ticks - before;
        if (!asked_margin.has(it)) {
            asked_margin.add(it);
            way_margin_used += spent;
        }
        if (!margin_cost.has(base)) margin_cost.set(base, spent);
        return ok;
    };
    const distinct = new DistinctClocks();
    chosen.forEach(it => distinct.add(it));
    const take = (it: Candidate | undefined) => {
        if (it && chosen.length < MAX_CLOCKS && distinct.add(it)) chosen.push(it);
    };
    if (copies_at_belts) {
        const with_margin = chosen.filter(it => isKeptOnCopies(it) && hasMargin(it));
        const lead = leadOf(with_margin, () => true), rankOf = (it: Candidate) => Number(it === lead) + Number(with_margin.includes(it));
        chosen.sort((a, b) => rankOf(b) - rankOf(a));
    } else {
        take(leadOf(proven, hasMargin));
    }
    take(ranked[0]);
    take(ranked.find(it => it.window_length !== ranked[0].window_length));
    // one of each way to find the starts, since the simulator can refuse all clocks of one way
    for (const source of ["settled", "demand", "latest", "calculated"]) take(good.find(it => it.place.source === source && !chosen.includes(it)));
    ranked.forEach(take);

    // Of the clocks that are as good as the first, those that open the fewest windows come first, then those that are open for the least
    // time. Where the first wastes no look, less open time can save none, and long windows are kept to catch a hand that comes late.
    const misses = Math.round(chosen[0].misses);
    const compareEqual = (a: Candidate, b: Candidate) => openingsOf(a) - openingsOf(b) || (misses > 0 ? openTimeOf(a) - openTimeOf(b) : 0);
    const equal = chosen[0].is_proven ? chosen.filter(it => it.is_proven && Math.round(it.misses) === misses && isKeptOnCopies(it) && hasMargin(it)) : [];
    const joined = joinedOf(checks, plan, copies, equal, misses, way_seen);
    const once = new DistinctClocks();
    return [...[...equal, ...joined].sort(compareEqual), ...chosen.filter(it => !equal.includes(it))]
        .filter(it => once.add(it)).slice(0, MAX_CLOCKS)
        // a clock that was taken beside enough proven ones was not asked for its transfer groups yet, nor walked on all copies
        .flatMap(it => checks.isGood(it) && copies && !it.on_copies ? copies.asked(it) ?? [] : it)
        .map(it => ({ ...it, refused_for: faultOf(it), is_proven: faultOf(it) === null }));
}

/**
 * The clocks that are offered with one more in front, where it is proven, has a margin and costs less: the first one with a spare enable window
 * in fewer periods. Only a first clock with one in `SPARE_PERIODS` that has wakeups is asked, since other builds would walk for nothing.
 * `canCover` says whether a clock can have so many periods.
 */
function withRarerSpare(offered: Offered[], checks: ClockChecks, copies: CopiesChecks | null, canCover: (periods: number) => boolean, way_seen: Set<Candidate>): Offered[] {
    if (!offered[0]?.is_proven) return offered;
    const [first] = offered, { place, window_length, spare } = first;
    if (spare.kind !== "one_in" || spare.periods !== SPARE_PERIODS || wakeupsOf(first) === 0 || !canCover(RARE_SPARE_PERIODS)) return offered;
    try {
        const rarer = checks.check(place, window_length, { kind: "one_in", periods: RARE_SPARE_PERIODS }, way_seen);
        if (!rarer || !checks.isGood(rarer) || !checks.hasMargin(rarer)) return offered;
        const asked = copies ? copies.asked(rarer) : rarer;
        if (!asked || faultOf(asked) !== null || cheaperThan(first, [asked]).length === 0) return offered;
        return [{ ...asked, is_proven: true, refused_for: null }, ...offered].slice(0, MAX_CLOCKS);
    } catch (error) {
        if (!(error instanceof TickLimitError)) throw error;
        return offered;
    }
}

/** The clock over several of its window cycles */
function repeated({ windows, window_cycle_ticks: ticks, is_proven, refused_for }: Offered, times: number): ProposedClock {
    return { window_cycle_ticks: times * ticks, is_proven, refused_for, windows: Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id,
        merged(Array.from({ length: times }, (_, cycle) => ranges.map(([first, last]): TickRange => [first + cycle * ticks, last + cycle * ticks])).flat())])) };
}

/**
 * Gives a clock over p whole ticks on the period p/q where it is the same clock there, null elsewhere. A build that destroys its target
 * keeps whole ticks, since room for results that come by chance was not tested on parts of a tick, and so does one with windows of its own.
 */
function fractionalClocksOf(config: Config, { exact_ticks, period_ticks, own_windows }: BuildPlan, plansPeriod: (cycle: WindowCycle) => boolean) {
    const fractional = fractionalPeriodOf(exact_ticks), is_out = fractional === null || config.setpoint.counts === "destroyed" || Object.keys(own_windows).length > 0;
    return ({ windows, window_cycle_ticks, is_proven, refused_for }: Offered): ProposedClock | null => {
        if (is_out || window_cycle_ticks !== period_ticks) return null;
        const folded = onFractionalPeriod(windows, fractional);
        return folded && plansPeriod(fractional) ? { window_cycle_ticks: decimalOf(fractional), exact_ticks: fractional, windows: folded, is_proven, refused_for } : null;
    };
}

/**
 * Calculates up to six clocks for each way of planning (first with output inserters taking turns, then without), the best first,
 * or says why there is none. Each distinct clock is offered once. The starts of the hands are calculated from
 * the output back to the input, and a walk through the build checks each clock, and where its copies
 * share a lane, a walk through all of them. It runs no simulator, and only reads `config`.
 *
 * `plansPeriod` says whether a planning run of the build can be made on a window cycle: a clock is repeated
 * until it can, and where no repeat can, the build is refused before any walk. One with parts of a tick is asked for only once a
 * clock fits it. No walk begins once all of them have made `limit` ticks.
 */
export function proposeClocks(config: Config, plansPeriod: (cycle: WindowCycle) => boolean, limit: number = DEFAULT_TICK_LIMIT): Proposal {
    let plan: BuildPlan | OwnControlRefusal;
    try {
        plan = planOf(config);
    } catch (error) {
        return { refusal: { code: "no_whole_hand_period", inserter: null, error }, work: { walks: 0, ticks: 0 } };
    }
    if ("error" in plan) return { refusal: { code: "no_whole_hand_period", ...plan }, work: { walks: 0, ticks: 0 } };
    // without a planned hand there is nothing that a check could count
    if (plan.judged.length === 0) return { refusal: { code: "no_clock_proven", clocks_tried: 0 }, work: { walks: 0, ticks: 0 } };
    const { period_ticks } = plan, times = REPEATS.find(it => plansPeriod(period_ticks * it));
    if (times === undefined) return { refusal: { code: "no_planning_run", period_ticks }, work: { walks: 0, ticks: 0 } };
    const walks = new LimitedWalks(plan.model, limit), work = walks.count, size = workSizeOf(plan);
    const copies_at_belts = config.setpoint.copies > 1 && plan.model.inserters.some(it => it.source.kind === "lane");
    const copies = copies_at_belts ? copiesModelOf(config, plan.model) : null;
    const checks = new ClockChecks(plan, walks, size, copies === null);
    const terminals = terminalsOf(plan.model, plan.hands);

    const searchWay = (output_turns: boolean): WayDiscovery[] => {
        const discoveries: WayDiscovery[] = [];
        if (walks.is_at_limit) return discoveries;
        const way_seen = new Set<Candidate>();
        const way_plan: PeriodPlan = output_turns ? plan : { ...plan, dues: duesOf(terminals, plan.hands, period_ticks, false) };
        try {
            for (const place of placesOf(config, way_plan, walks, size, output_turns)) {
                if ([...way_seen].filter(it => isFree(checks, it)).length >= ENOUGH_CLOCKS) break;
                if (walks.is_at_limit) break;
                checkPlace(checks, place, period_ticks, way_seen, (candidate, discovered_place, window_length, spare) => {
                    discoveries.push({ candidate, place: discovered_place, window_length, spare });
                });
            }
        } catch (error) {
            if (!(error instanceof TickLimitError)) throw error;
        }
        return discoveries;
    };

    const with_turns_discoveries = searchWay(true);
    const without_turns_discoveries = searchWay(false);
    const copies_checks = copies && new CopiesChecks(config, plan, copies, walks, checks);
    // such a clock is offered only where it needs no repeat, and each window cycle that is offered must be one that can be planned
    const canCover = (periods: number) => periods % times === 0 && periods * period_ticks <= LONGEST_SPARE_CYCLE && plansPeriod(periods * period_ticks);
    const margin_cost = new Map<Candidate, number>();

    const selectWay = (output_turns: boolean, discoveries: readonly WayDiscovery[]): Offered[] => {
        const base_by_view = new Map<Candidate, Candidate>();
        const way_candidates: Candidate[] = discoveries.map((discovery, order) => {
            const view: Candidate = {
                ...discovery.candidate,
                order,
                place: discovery.place,
                window_length: discovery.window_length,
                spare: discovery.spare,
                is_proven: false,
                on_copies: null,
            };
            base_by_view.set(view, discovery.candidate);
            return view;
        });
        const way_seen = new Set<Candidate>(discoveries.map(it => it.candidate));
        const chosen = chosenOf(checks, plan, walks, copies_at_belts, copies_checks, output_turns, way_candidates, way_seen, base_by_view, margin_cost);
        const with_rarer = withRarerSpare(chosen, checks, copies_checks, canCover, way_seen);
        for (let index = 0; index < discoveries.length; index++) {
            const base = discoveries[index].candidate, view = way_candidates[index];
            if (view.completes_transfer_groups !== null && base.completes_transfer_groups === null) base.completes_transfer_groups = view.completes_transfer_groups;
            if (view.has_margin !== null && base.has_margin === null) base.has_margin = view.has_margin;
            if (view.is_proven) base.is_proven = true;
        }
        return with_rarer;
    };

    const raw_with_turns = selectWay(true, with_turns_discoveries);
    const raw_without_turns = selectWay(false, without_turns_discoveries);
    // the checks of the margin and of the rarer spare enable window can reach the limit too, so this comes after all walks
    const offered_with_turns = walks.is_at_limit ? raw_with_turns.filter(it => it.is_proven) : raw_with_turns;
    const offered_without_turns = walks.is_at_limit ? raw_without_turns.filter(it => it.is_proven) : raw_without_turns;
    const merge_distinct = new DistinctClocks();
    const offered = [...offered_with_turns, ...offered_without_turns].filter(it => merge_distinct.add(it));
    if (offered.length === 0) {
        return { refusal: walks.is_at_limit ? { code: "walk_limit", limit_ticks: limit } : { code: "no_clock_proven", clocks_tried: checks.candidates.length }, work };
    }
    const onFractional = fractionalClocksOf(config, plan, plansPeriod);
    // a clock over several periods needs no repeat where they are a multiple of those that can be planned
    const finalize = (it: Offered): ProposedClock =>
        onFractional(it) ?? repeated(it, it.window_cycle_ticks === period_ticks || it.window_cycle_ticks / period_ticks % times ? times : 1);
    return {
        clocks: offered.map(finalize),
        clocks_by_way: [offered_with_turns.map(finalize), offered_without_turns.map(finalize)],
        work,
    };
}
