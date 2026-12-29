import { EnableControlMode } from "../../common/enable-control-types";
import type { Config } from "../../config/schema";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { balance, flowsOf, modelOf } from "./build-model";
import type { WalkCount } from "./build-walk";
import {
    ClockChecks, isDrill, lastCyclesOf, LimitedWalks, TickLimitError, type Candidate, type PeriodPlan, type Place, type Windows, type WorkSize,
} from "./clock-checks";
import { DistinctClocks, duesOf, envelope, gcd, judgedOf, merged, mod, terminalsOf, type TickRange } from "./clock-parts";
import { CopiesChecks } from "./copies-checks";
import { copiesModelOf } from "./copies-model";
import { handPlanOf, placeHands, type HandPlan } from "./place-hands";
import { joinedHands } from "./spare-starts";
import type { HandRecord, WalkResult } from "./walk-state";

/** Chosen, not derived: it counts the ticks that all walks of a build make. Of 171 builds that were measured, the largest needs 1,355 million. */
const DEFAULT_TICK_LIMIT = 1_500_000_000;
/** Chosen: the ticks of the walks after which no more clocks are asked whether they hold with their windows moved a tick */
const MARGIN_TICKS = 5_000_000;
/** Chosen: the most clocks that are offered, and the clocks that hold without a wasted look after which no more are tried */
const MAX_CLOCKS = 6;
const ENOUGH_CLOCKS = 4;
/** Chosen: the window lengths that are tried for the inserters that take from no belt. The long one catches a hand that comes late. */
const WINDOW_LENGTHS = [6, 1];
/** Chosen: the periods that share one spare start. Fewer spare starts cost fewer wakeups, more bring a lost hand back sooner. */
const SPARE_PERIODS = 8;
/** Chosen: the longest window cycle, in ticks, with a spare start in only one of its periods */
const LONGEST_SPARE_CYCLE = 9000;
/** Chosen: the ticks of a period from which on one spare start in it can be too few */
const LONG_PERIOD = 2400;
/**
 * Chosen: the window cycles that a planning run is asked for, as multiples of the period. The periods that a clock can cover with
 * its spare starts must be among them (`SPARE_PERIODS` here, 1 to 4 or 8 in lane-pace.ts): a build is refused when none can be planned.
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
type ClockFault = "output" | "stop" | "open_kit";

/** Why no clock was made */
export type ProposalRefusal =
    /** No period gives whole hands: the inserter whose own setting prevents it, where it is one, and what was thrown */
    | { readonly code: "no_whole_hand_period"; readonly inserter: string | null; readonly error: unknown }
    /** No planning run can be made on the period or on a repeat of it, so none on the window cycle of any clock */
    | { readonly code: "no_planning_run"; readonly period_ticks: number }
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
    return {
        model, entity_registry: createEntityRegistryFromConfig(config), period_ticks, hands, flows: flows.hands, own_windows, terminals: terminals.map(it => it.id), judged: judgedOf(model, hands),
        dues: duesOf(terminals, hands, period_ticks),
    };
}

const startsAt = (hands: ReadonlyMap<string, number[]>): Place["starts"] => new Map([...hands].map(([id, ticks]) => [id, { hands: ticks, parts: [] }]));

/**
 * The latched start of each hand of an inserter, and by how many ticks the hand came late. One hand that is late from the empty
 * machines on makes every later one answer the start before its own. Where all of them are late enough for the next start, they
 * answer that one.
 */
function answersOf(ticks: readonly number[], hands: readonly HandRecord[], period_ticks: number): { start: number; late: number }[] {
    let answers = hands.flatMap(({ latched_start, late = 0 }) => latched_start === undefined ? [] : [{ start: latched_start, late }]);
    const gaps = ticks.map((tick, start) => mod(ticks[(start + 1) % ticks.length] - tick, period_ticks));
    for (let turn = 1; turn < ticks.length && answers.every(({ start, late }) => late >= gaps[start]); turn++) {
        answers = answers.map(({ start, late }) => ({ start: (start + 1) % ticks.length, late: late - gaps[start] }));
    }
    return answers;
}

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
            const made = run.record.slice(run.record.length - last).flatMap(cycle => cycle.get(id) ?? []);
            for (const { start, late: delay } of answersOf(ticks, made, period_ticks)) {
                delays[start] = Math.max(delays[start], delay);
                answered[start]++;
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
    return { rounds: part(24, 4), settle_cycles: part(40, 8), demand_cycles: part(30, 6), check_cycles: part(30, 8), starts: part(12, 3), kit_moments: part(16, 4) };
}

const isKept = ({ holds, recovers }: Candidate) => holds && recovers;

/** Checks the clocks of a place: with exact hands, and where those do not hold or waste looks, with spare starts */
function checkPlace(checks: ClockChecks, place: Place, period_ticks: number): void {
    const exact = WINDOW_LENGTHS.map(length => checks.check(place, length)).filter(it => it !== null);
    if (!exact.some(it => isFree(checks, it))) {
        for (const length of WINDOW_LENGTHS) {
            for (const periods of SPARE_PERIODS * period_ticks <= LONGEST_SPARE_CYCLE ? [SPARE_PERIODS, 1] : [1]) checks.check(place, length, { kind: "one_in", periods });
        }
    }
    if (period_ticks > LONG_PERIOD && !exact.some(isKept)) {
        for (const length of WINDOW_LENGTHS) checks.check(place, length, { kind: "after_every_hand" });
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

/** The windows that open in a tick on average. Inserters with the same windows count once, since they share a signal. */
function openingsOf({ windows, window_cycle_ticks }: Candidate): number {
    const different = new Set(Object.entries(windows).filter(([id]) => !isDrill(id)).map(([, ranges]) => JSON.stringify(ranges)));
    return [...different].reduce((sum, ranges) => sum + (JSON.parse(ranges) as TickRange[]).length, 0) / window_cycle_ticks;
}

/** The clocks once more with their hands joined, those that are as good and have a margin, on every copy too. None from the limit on. */
function joinedOf(checks: ClockChecks, plan: PeriodPlan, copies: CopiesChecks | null, clocks: readonly Candidate[], misses: number): Candidate[] {
    const joined: Candidate[] = [];
    try {
        for (const { place, window_length, spare } of clocks) {
            const candidate = checks.check({ ...place, starts: joinedHands(plan, place.starts) }, window_length, spare);
            if (candidate) joined.push(candidate);
        }
    } catch (error) {
        if (!(error instanceof TickLimitError)) throw error;
    }
    return joined.filter(it => checks.isGood(it) && Math.round(it.misses) <= misses && checks.hasMargin(it))
        .flatMap(it => copies ? copies.asked(it) ?? [] : it).filter(it => faultOf(it) === null);
}

/** The best clocks that are good, each once, marked as proven. The kits are asked down the list until there are enough. */
function provenOf(checks: ClockChecks): Candidate[] {
    const proven: Candidate[] = [], distinct = new DistinctClocks();
    for (const candidate of checks.candidates.filter(isKept).sort(compareCandidates)) {
        if (proven.length >= MAX_CLOCKS) break;
        if (!distinct.add(candidate) || !checks.isGood(candidate)) continue;
        candidate.is_proven = true;
        proven.push(candidate);
    }
    return proven;
}

/** Whether the walk of all copies found nothing against a clock, or none was made */
const isKeptOnCopies = ({ closes_kits, on_copies }: Candidate) => !on_copies || on_copies.holds && closes_kits === true && on_copies.recovers === true;

/** What the walks found against a clock, null where they found nothing. A clock at the pace of the lanes says it in `on_copies` and `closes_kits`. */
function faultOf({ place, holds, recovers, closes_kits, on_copies }: Candidate): ClockFault | null {
    if (place.source !== "lane") {
        if (!holds) return "output";
        if (!recovers) return "stop";
    } else if (!on_copies?.holds || !on_copies.holds_alone) {
        return "output";
    }
    if (!closes_kits) return "open_kit";
    if (!on_copies || on_copies.holds && on_copies.recovers) return null;
    return on_copies.holds ? "stop" : "output";
}

/**
 * The clocks that are offered, the first one first, none where none is proven. Once the walks are at their limit only proven
 * clocks are offered, since the check of another one can be unfinished. `copies_at_belts` says whether the build has copies that
 * take from belts, and `copies` checks those that share a lane there. No clock is offered twice, and each was checked until
 * something was found against it.
 */
function chosenOf(checks: ClockChecks, plan: PeriodPlan, walks: LimitedWalks, copies_at_belts: boolean, copies: CopiesChecks | null): (Candidate & { refused_for: ClockFault | null })[] {
    const proven = provenOf(checks), chosen: Candidate[] = copies ? copies.choose(proven) : copies_at_belts ? [...proven] : [];
    // the pace of the lanes can give a clock where no other one is proven
    if (copies ? !chosen.some(isKeptOnCopies) : proven.length === 0) return [];
    // with copies on shared lanes the clocks that one copy accepts are among those that all copies were asked for
    const good = copies ? [...chosen] : proven;
    const ranked = walks.is_at_limit ? good : [...good, ...checks.candidates.filter(it => !proven.includes(it)).sort(compareCandidates)];

    const margin_limit = walks.count.ticks + MARGIN_TICKS;
    const hasMargin = (it: Candidate) => walks.count.ticks < margin_limit && checks.hasMargin(it);
    const distinct = new DistinctClocks();
    chosen.forEach(it => distinct.add(it));
    const take = (it: Candidate | undefined) => {
        if (it && chosen.length < MAX_CLOCKS && distinct.add(it)) chosen.push(it);
    };
    if (copies_at_belts) {
        const with_margin = chosen.filter(it => isKeptOnCopies(it) && hasMargin(it));
        chosen.sort((a, b) => Number(with_margin.includes(b)) - Number(with_margin.includes(a)));
    } else {
        take(proven.find(hasMargin));
    }
    take(ranked[0]);
    take(ranked.find(it => it.window_length !== ranked[0].window_length));
    // one of each way to find the starts, since the simulator can refuse all clocks of one way
    for (const source of ["settled", "demand", "latest", "calculated"]) take(good.find(it => it.place.source === source && !chosen.includes(it)));
    ranked.forEach(take);

    // of the clocks that are as good as the first, those that open the fewest windows come first
    const misses = Math.round(chosen[0].misses);
    const equal = chosen[0].is_proven ? chosen.filter(it => it.is_proven && Math.round(it.misses) === misses && isKeptOnCopies(it) && hasMargin(it)) : [];
    const joined = joinedOf(checks, plan, copies, equal, misses);
    const once = new DistinctClocks();
    const offered = [...[...equal, ...joined].sort((a, b) => openingsOf(a) - openingsOf(b)), ...chosen.filter(it => !equal.includes(it))]
        .filter(it => once.add(it)).slice(0, MAX_CLOCKS)
        // a clock that was taken beside enough proven ones was not asked for its kits yet, nor walked on all copies
        .flatMap(it => checks.isGood(it) && copies && !it.on_copies ? copies.asked(it) ?? [] : it)
        .map(it => ({ ...it, refused_for: faultOf(it), is_proven: faultOf(it) === null }));
    // the checks of the margin can reach the limit too
    return walks.is_at_limit ? offered.filter(it => it.is_proven) : offered;
}

/** The clock over several of its window cycles */
function repeated({ windows, window_cycle_ticks: ticks, is_proven, refused_for }: Candidate & Pick<ProposedClock, "refused_for">, times: number): ProposedClock {
    return { window_cycle_ticks: times * ticks, is_proven, refused_for, windows: Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id, isDrill(id) ? [[0, times * ticks - 1]]
        : merged(Array.from({ length: times }, (_, cycle) => ranges.map(([first, last]): TickRange => [first + cycle * ticks, last + cycle * ticks])).flat())])) };
}

/**
 * Calculates up to six clocks for a build, the best first, or says why there is none. The starts of the hands are calculated from
 * the output back to the input, and a walk through the build checks each clock, and where its copies
 * share a lane, a walk through all of them. It runs no simulator, and only reads `config`.
 *
 * `plansPeriod` says whether a planning run of the build can be made on a window cycle of so many ticks: a clock is repeated
 * until it can, and where no repeat can, the build is refused before any walk. No walk begins once all of them have made `limit`
 * ticks.
 */
export function proposeClocks(config: Config, plansPeriod: (ticks: number) => boolean, limit: number = DEFAULT_TICK_LIMIT): Proposal {
    let plan: PeriodPlan;
    try {
        plan = planOf(config);
    } catch (error) {
        const inserter = error instanceof OwnControlError ? error.inserter : null;
        return { refusal: { code: "no_whole_hand_period", inserter, error }, work: { walks: 0, ticks: 0 } };
    }
    // without a planned hand there is nothing that a check could count
    if (plan.judged.length === 0) return { refusal: { code: "no_clock_proven", clocks_tried: 0 }, work: { walks: 0, ticks: 0 } };
    const { period_ticks } = plan, times = REPEATS.find(it => plansPeriod(period_ticks * it));
    if (times === undefined) return { refusal: { code: "no_planning_run", period_ticks }, work: { walks: 0, ticks: 0 } };
    const walks = new LimitedWalks(plan.model, limit), work = walks.count, size = workSizeOf(plan);
    const checks = new ClockChecks(plan, walks, size);
    try {
        for (const place of placesOf(config, plan, walks, size)) {
            if (checks.candidates.filter(it => isFree(checks, it)).length >= ENOUGH_CLOCKS) break;
            if (walks.is_at_limit) break;
            checkPlace(checks, place, period_ticks);
        }
    } catch (error) {
        if (!(error instanceof TickLimitError)) throw error;
    }
    const copies_at_belts = config.setpoint.copies > 1 && plan.model.inserters.some(it => it.source.kind === "lane");
    const copies = copies_at_belts ? copiesModelOf(config, plan.model) : null;
    const chosen = chosenOf(checks, plan, walks, copies_at_belts, copies && new CopiesChecks(config, plan, copies, walks, checks));
    if (chosen.length === 0) {
        return { refusal: walks.is_at_limit ? { code: "walk_limit", limit_ticks: limit } : { code: "no_clock_proven", clocks_tried: checks.candidates.length }, work };
    }
    // a clock over several periods needs no repeat where they are a multiple of those that can be planned
    return { clocks: chosen.map(it => repeated(it, it.window_cycle_ticks === period_ticks || it.window_cycle_ticks / period_ticks % times ? times : 1)), work };
}
