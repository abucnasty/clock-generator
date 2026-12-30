import type { Config } from "../../config/schema";
import { STACK_PARTS, type BeltLane } from "./belt-lane";
import type { InserterItem } from "./build-model";
import { aMinute, openTicksOf, wiredPlacesOf, type Candidate, type LimitedWalks, type PeriodPlan, type WalkStart, type Windows } from "./clock-checks";
import { merged, mod, type TickRange } from "./clock-parts";
import type { CopiesModel, LaneRun } from "./copies-model";
import { handPlanOf, placeHandsByItem, type PlacedHand } from "./place-hands";
import type { SpareWindows } from "./spare-windows";
import type { WalkResult } from "./walk-state";

/** Chosen: the part of a lane's items from which on the lane counts as full */
const FULL_LANE = 0.95;
/** Chosen: the steps in which the inputs are moved over the time between two output hands */
const PHASE_STEPS = 36;
/** Chosen: the window cycles of a walk for one of these steps, by the ticks and the inserters of the build */
const PHASE_WORK = 200_000;
const PHASE_CYCLES = { least: 10, most: 70, least_repeated: 8 };
/** Chosen: the longest window cycle, in ticks */
const LONGEST_CYCLE = 9000;
/** Chosen: the window lengths that are tried for the output inserters */
const OUTPUT_WINDOWS = [1, 6];
/** Chosen: the rows of steps that hold, of which a clock is made */
const ROWS_USED = 2;
/** Chosen: the rounds in which the hands from a belt are moved apart */
const SPACING_ROUNDS = 3;
/** Chosen: where only a few output hands have a spare enable window after them, those are the first two of eight */
const FEW_SPARES = { hands: 2, of: 8 };
/** Chosen: the wasted looks a minute below which a clock counts as having none */
const FEW_MISSES = 0.5;

/** A clock that was made at the pace of the lanes, with the steps of its inputs that hold in a row */
export interface PacedClock {
    readonly candidate: Candidate;
    readonly origin: string;
    readonly held_ticks: number;
}

type PlacedHands = Map<string, PlacedHand[]>;

/** A shared lane with what takes from it, and how far from its start in parts of a tile. A taker that reaches two lanes counts for a half on each. */
export interface LaneUse {
    readonly lane: BeltLane;
    readonly takers: { readonly inserter: string; readonly item: InserterItem; readonly share: number; readonly parts_from_entry: number }[];
}

/** The last window cycles of a walk that stand for all that follow: those in which it repeats, else its last half */
export function lastHalfOf({ repeat, record }: WalkResult): number {
    return repeat || Math.max(1, record.length >> 1);
}

export function laneUsesOf({ takers }: LaneRun): LaneUse[] {
    const uses = new Map<BeltLane, LaneUse>();
    for (const { inserter, item, reaches } of takers) {
        for (const { lane, edge, length } of reaches) {
            const use = uses.get(lane) ?? { lane, takers: [] };
            use.takers.push({ inserter: inserter.original_id, item, share: 1 / reaches.length, parts_from_entry: edge - length / 2 });
            uses.set(lane, use);
        }
    }
    return [...uses.values()];
}

/** The calculated hands with their items, null where there are none or an inserter gets none */
function calculatedHands(config: Config, plan: PeriodPlan): PlacedHands | null {
    let placed: PlacedHands;
    try {
        placed = placeHandsByItem(handPlanOf(config, plan.model.facts, plan.flows), plan);
    } catch {
        return null;
    }
    const hands: PlacedHands = new Map();
    for (const id of plan.hands.keys()) {
        const own = placed.get(id);
        if (!own?.length) return null;
        hands.set(id, [...own].sort((a, b) => a.tick - b.tick));
    }
    return hands;
}

/**
 * The longest wait of a hand on a lane that never stands: a stack keeps its place on the moving belt, and each copy comes to
 * it `copy_parts` further on. A hand is `stacks` stacks, one behind the other. The wait is in the parts of a tile that the belt
 * moves meanwhile: it moves a whole number of them in a tick, so every time is a whole number here.
 */
function longestWait(starts: readonly number[], stacks: number, period_ticks: number, copies: number, copy_parts: number, speed: number): number {
    const period_parts = period_ticks * speed, places = Math.round(period_parts / STACK_PARTS), is_taken = new Uint8Array(places);
    let longest = 0;
    for (let copy = 0; copy < copies; copy++) {
        for (const start of starts) {
            const first = Math.ceil(mod(start * speed - copy * copy_parts, period_parts) / STACK_PARTS);
            let found = 0, passed = 0;
            for (; found < stacks && passed < places; passed++) {
                const place = (first + passed) % places;
                if (is_taken[place]) continue;
                is_taken[place] = 1;
                found++;
            }
            longest = Math.max(longest, found < stacks ? Infinity : (passed - stacks) * STACK_PARTS);
        }
    }
    return longest;
}

/** Spreads the hands from each full lane evenly over the period where the copies then wait less for each other. It moves them in place. */
function paceHands(hands: PlacedHands, uses: readonly LaneUse[], period_ticks: number): void {
    for (const { lane, takers } of uses) {
        const stacksOf = (item: InserterItem) => Math.ceil(item.hand / lane.stack);
        const [first] = takers;
        const items = takers.reduce((sum, { inserter, item, share }) =>
            sum + (hands.get(inserter) ?? []).filter(it => it.item === item.key).length * stacksOf(item) * lane.stack * share, 0);
        if (items / period_ticks / lane.supply < FULL_LANE || takers.some(it => it.inserter !== first.inserter) || first.share < 1) continue;

        const own = hands.get(first.inserter)!.filter(it => it.item === first.item.key), ticks = own.map(it => it.tick);
        const copy_parts = takers.length > 1 ? takers[1].parts_from_entry - first.parts_from_entry : 0;
        const waitOf = (starts: number[]) => longestWait(starts.map(Math.round), stacksOf(first.item), period_ticks, takers.length, copy_parts, lane.speed);
        const even = ticks.map((_, hand) => hand * period_ticks / ticks.length), even_wait = waitOf(even);
        if (even_wait >= waitOf(ticks) && even_wait !== 0) continue;
        // the even hands, moved by what the hands lie after them on average. One division at the end is exact enough to round
        const total = ticks.reduce((sum, tick) => sum + tick, 0);
        own.forEach((hand, index) => {
            hand.tick = Math.round((total + (index - (ticks.length - 1) / 2) * period_ticks) / ticks.length);
        });
    }
}

type BeltWindow = (item: InserterItem) => number;

/** Moves the hands from a belt apart in place, so that an inserter that got its hand on the last tick of a window is back before the next one */
function spaceHands({ model, period_ticks }: PeriodPlan, hands: PlacedHands, beltWindow: BeltWindow): void {
    for (const { id, source, items: [item] } of model.inserters) {
        const own = hands.get(id);
        if (!own || source.kind !== "lane") continue;
        const gap = Math.min(Math.floor(period_ticks / own.length), beltWindow(item) - item.pickup + item.cycle);
        own.sort((a, b) => a.tick - b.tick);
        if (own.length < 2) continue;
        for (let round = 0; round < SPACING_ROUNDS; round++) {
            own.forEach((hand, index) => {
                const before = index ? own[index - 1].tick : own[own.length - 1].tick - period_ticks;
                hand.tick = Math.max(hand.tick, before + gap);
            });
        }
    }
}

/** Which output hands have a spare enable window in the middle of the gap after them */
type Spares = "none" | "few" | "all";

/** The ranges of the ticks that are marked */
export function rangesOf(marks: Uint8Array): TickRange[] {
    const ranges: TickRange[] = [];
    marks.forEach((mark, tick) => {
        if (!mark) return;
        const last = ranges[ranges.length - 1];
        if (last && last[1] === tick - 1) last[1] = tick;
        else ranges.push([tick, tick]);
    });
    return ranges;
}

/** The windows of the hands in one period, those of the inputs moved by `shift` ticks. Each opens on the tick of its hand. The windows that the config gives stay as they are. */
function pacedWindows({ model, period_ticks, terminals, own_windows }: PeriodPlan, hands: PlacedHands, shift: number, output_window: number, beltWindow: BeltWindow, spares: Spares): Windows {
    const windows: Windows = {};
    for (const { id, source, items: [item] } of model.inserters) {
        const own = hands.get(id);
        if (!own) continue;
        const marks = new Uint8Array(period_ticks), is_output = terminals.includes(id);
        const open = (first: number, ticks: number) => {
            for (let tick = 0; tick < ticks; tick++) marks[mod(first + tick, period_ticks)] = 1;
        };
        const starts = [...new Set(own.map(({ tick }) => mod(tick + (is_output ? 0 : shift), period_ticks)))].sort((a, b) => a - b);
        starts.forEach((start, index) => {
            const gap = (index + 1 < starts.length ? starts[index + 1] : starts[0] + period_ticks) - start;
            open(start, Math.max(1, Math.min(source.kind === "lane" ? beltWindow(item) : output_window, gap - 1)));
            const has_spare = spares === "all" || spares === "few" && index % FEW_SPARES.of < FEW_SPARES.hands;
            if (has_spare && is_output && gap > 2 * item.cycle) open(start + Math.max(item.cycle, Math.round(gap / 2)), output_window);
        });
        windows[id] = rangesOf(marks);
    }
    for (const { placer, to } of model.placements) {
        if (placer.startsWith("drill") && model.nodes.get(to)?.kind !== "lane") windows[placer] = [[0, period_ticks - 1]];
    }
    return { ...windows, ...own_windows };
}

/** The windows of a period, repeated, with those of `last` in the last one */
function repeatedWindows(windows: Windows, last: Windows, periods: number, period_ticks: number): Windows {
    return Object.fromEntries(Object.keys(windows).map(id => [id, merged(Array.from({ length: periods }, (_, period) =>
        (period === periods - 1 ? last : windows)[id].map(([from, to]): TickRange => [from + period * period_ticks, to + period * period_ticks])).flat())]));
}

/** Whether one copy keeps its output from empty machines, after a stop too where there is one, and the looks a minute that found no hand */
export function walkAlone({ entity_registry, hands: planned, period_ticks, judged }: PeriodPlan, walks: LimitedWalks, windows: Windows, window_cycle_ticks: number, cycles: number,
    { start = 0, stop }: WalkStart = {}): { holds: boolean; misses: number } {
    const hands = new Map([...planned].map(([id, count]) => [id, count * window_cycle_ticks / period_ticks]));
    const run = walks.walk({ cycle_ticks: window_cycle_ticks, hands, dues: new Map(), slack: 0 },
        { cold: true, windows: openTicksOf(windows, window_cycle_ticks, start), wired_places: wiredPlacesOf(entity_registry, windows), cycles, stop });
    const last = lastHalfOf(run), record = run.record.slice(-last);
    const made = record.reduce((sum, cycle) => sum + judged.reduce((of_cycle, id) => of_cycle + (cycle.get(id)?.length ?? 0), 0), 0);
    const wanted = judged.reduce((sum, id) => sum + hands.get(id)! * last, 0);
    // a walk that does not repeat can end between two hands
    return { holds: made >= wanted - (run.repeat ? 0 : 1), misses: aMinute(run.misses, last, window_cycle_ticks) };
}

/** Steps of the inputs in a row on which the clock holds, with the step in their middle */
interface HeldSteps {
    readonly steps: number;
    readonly middle: number;
}

/** The rows of steps that hold: first those without wasted looks, then the longer ones. The steps go round, the last one is beside the first. */
function heldRows(levels: readonly number[]): HeldSteps[] {
    const count = levels.length, rows: (HeldSteps & { level: number })[] = [];
    for (const level of [2, 1]) {
        if (levels.every(it => it >= level)) {
            rows.push({ level, steps: count, middle: Math.floor(count / 2) });
            continue;
        }
        levels.forEach((it, first) => {
            if (it < level || levels[mod(first - 1, count)] >= level) return;
            let steps = 1;
            while (levels[mod(first + steps, count)] >= level) steps++;
            rows.push({ level, steps, middle: mod(first + (steps >> 1), count) });
        });
    }
    return rows.sort((a, b) => b.level - a.level || b.steps - a.steps);
}

/**
 * Clocks at the pace of the lanes, for a build whose own clocks do not hold with all its copies. The hands from a full lane
 * come evenly, a window at a belt is a whole swing long, and the inputs are moved against the outputs to the middle of the
 * steps that hold. A part of a hand can leave in a spare enable window of the output inserters, of which there are as few as hold.
 */
export function* pacedClocks(config: Config, plan: PeriodPlan, copies: CopiesModel, walks: LimitedWalks): Generator<PacedClock> {
    const { model, period_ticks, terminals, hands: planned } = plan;
    // without an output inserter there is no pace to move the inputs against
    if (terminals.length === 0) return;
    const output_hands = Math.max(...terminals.map(id => planned.get(id)!)), hand_ticks = Math.round(period_ticks / output_hands);
    const step = Math.max(1, Math.round(hand_ticks / PHASE_STEPS));
    const cycles = Math.max(PHASE_CYCLES.least, Math.min(PHASE_CYCLES.most, Math.round(PHASE_WORK / (period_ticks * model.inserters.length))));
    const uses = laneUsesOf(copies.ways[0]());
    const spare_windows: { spares: Spares; periods: number }[] = [
        { spares: "none", periods: 1 }, { spares: "few", periods: Math.ceil(FEW_SPARES.of / output_hands) }, { spares: "all", periods: 1 },
    ];
    for (const shorter of [0, 2]) {
        const hands = calculatedHands(config, plan);
        if (!hands) return;
        const beltWindow: BeltWindow = item => item.cycle - shorter;
        paceHands(hands, uses, period_ticks);
        spaceHands(plan, hands, beltWindow);
        for (const { spares, periods } of spare_windows) {
            const window_cycle_ticks = periods * period_ticks, wide = periods === 1 ? step : 2 * step;
            if (window_cycle_ticks > LONGEST_CYCLE) continue;
            for (const window_length of OUTPUT_WINDOWS) {
                const inOnePeriod = (shift: number, with_spares: Spares) => pacedWindows(plan, hands, shift, window_length, beltWindow, with_spares);
                const windowsAt = (shift: number) => periods === 1 ? inOnePeriod(shift, spares)
                    : repeatedWindows(inOnePeriod(shift, "none"), inOnePeriod(shift, spares), periods, period_ticks);
                const levels = Array.from({ length: Math.ceil(hand_ticks / wide) }, (_, index) => {
                    const { holds, misses } = walkAlone(plan, walks, windowsAt(index * wide), window_cycle_ticks, Math.max(PHASE_CYCLES.least_repeated, Math.ceil(cycles / periods)));
                    return holds ? (misses < FEW_MISSES ? 2 : 1) : 0;
                });
                // a single step that holds is no place to stand in, unless the steps are as wide as the time between two hands
                const rows = heldRows(levels).filter(it => it.steps > 1 || hand_ticks <= 2 * step).slice(0, ROWS_USED);
                for (const { steps, middle } of rows) {
                    const spare: SpareWindows = periods > 1 ? { kind: "one_in", periods } : { kind: "none" };
                    const candidate: Candidate = {
                        order: 0, place: { starts: new Map(), source: "lane" }, window_length, spare, windows: windowsAt(middle * wide), window_cycle_ticks, cycles: 0,
                        starts_held: 0, holds: false, recovers: false, completes_transfer_groups: null, misses: 0, wakeups: 0, is_proven: false, has_margin: null, on_copies: null,
                    };
                    yield { candidate, origin: `lane ${shorter} ${spares} ${steps}`, held_ticks: steps * step };
                }
            }
        }
    }
}
