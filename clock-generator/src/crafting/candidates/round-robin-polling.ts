import { planningPeriodOf, type PlanningConfig } from "../../config/planning-period";
import { itemLabel } from "../../data/item-ref";
import { ItemMap, sameItem, sameRecipe, type RecipeRef } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { composedPeriod, exactCycleLcm } from "../../config/setpoint-rate";
import type { Config } from "../../config";
import type { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { gcdNumberSigned } from "../../data-types/fraction";
import type { Ratio } from "../../entities/traits/ratio";
import { OpenRange } from "../../data-types";
import { Entity, EntityId, handSizeFor, Inserter, isNeverBlockingSink, Machine, MiningDrill, miningDrillMaxInsertion, ReadableEntityRegistry } from "../../entities";
import { DRILL_ITEMS_PER_SWING } from "../planner/balance";
import { EntityTransferCountMap, type EntityTransferCount, type OutputPath } from "../sequence/cycle/swing-counts";
import { SwingDistribution } from "../sequence/cycle/swing-distribution";
import { BlueprintGenerationResult, GenerateClockOptions, GuardedTaker, UnclockedRun, alwaysEnabledByConfig, checkedClock, clockBeltOf, clockOfPlan, fractionalSwingsOf, unclockedRun } from "../plan/unclocked-run";
import { checkTaktPlanningHands, checkedTaktClock, taktOutputHandsApply, TaktOutputHandsError } from "../plan/takt-output-hands";
import { alwaysEnabledInserters, byProductOnlyInserters, fuelOnlyInserters, isByProductOnlyInserter, unplannedInserterClocks, type InserterClock } from "../sequence/unplanned-inserter-clock";
import { disturbanceTrialVerdictOf, isWakeLessLongRunPeriod, runClockOnBuild } from "../trial";
import { laneHandRoomTicks } from "../clock";
import { DropTieBreak, dropTieBreak } from "../../config/drop-spacing";
import { TurnGroup } from "../turn-groups";
import type { AlwaysOnReason } from "../enable-control-router";
import { sharedItemDeadlockRisks } from "../deadlock-risk";
import { rankingWindowCount } from "../rank";
import { turnOffsets } from "./taker-turns";
import { targetItemOf, targetMachinesOf } from "../sequence/cycle/target-ends";
import { offerCheckedGroupedPart, offerPart, partsWanted, wayEvent } from "./coordinated-sources-parts";
import { CodedError, reasonOf, type MakerReason } from "../maker-log";
import { withTickPurpose } from "../tick-ledger";

/** Ticks added to the shortest window that starts the last hand: one for the tick a combinator takes, one of margin */
const WINDOW_MARGIN_TICKS = 2;
/** Ticks after the start of its group at which an input window opens: the output swing is under way */
const INPUT_OFFSET_TICKS = 2;
/** A drill drops what it mined in the tick after it mined it, so a window of one tick drops nothing */
const MIN_DRILL_WINDOW_TICKS = 2;
/** Ticks a stage opens after the one before it, for the inserters that fill the machine a taker takes from: staged, then compact */
const FEEDER_OFFSETS_TICKS = [16, 1];
/** Ticks every group of windows is moved either way to see that the clock does not hold at one placement only */
export const MARGIN_SHIFT_TICKS = 1;

/** How the windows of one way are made: see roundRobinPollingClock, which makes them in every way and ranks the clocks */
export interface RoundRobinPollingOptions {
    /**
     * An inserter whose machine would take more than one hand over the hands it moves (a surplus hand it keeps) gets a window
     * for its hands and no more; without this every window has the extra start that the limit of a machine refuses
     */
    surplus_guard: boolean;
    /**
     * The surplus guard decided per taker (DESIGN 3.1, R-busy), where `surplus_guard` is one switch for every taker: only an
     * inserter that would keep a surplus hand, takes from a machine or a chest, and whose window with the extra start would leave
     * it enabled all window cycle (busy) gets the window for its hands, `(hands - 1) x cycle + 2` ticks, and is gated; every other
     * inserter keeps the extra start
     */
    per_taker_guard?: boolean;
    /**
     * With `per_taker_guard`: the machines whose takers keep the extra start all the same (and so stay enabled all window cycle where it
     * leaves them busy). The remake of a guarded clock that holds and does not get back from every loss (`roundRobinPollingClock`)
     * names the machines the target is counted at
     */
    unguarded_sinks?: ReadonlySet<string>;
    /** Ticks after a taker's window opens that the window of an inserter filling the machine it takes from opens */
    feeder_offset: number;
    /** The takers whose windows open on the same tick share one window: the longest any of them needs */
    share_windows: boolean;
    /**
     * An output inserter that takes from a machine and drops into a sink that never blocks (terminal-rate.ts) gets a
     * window of one swing more than its hands, as a drain into a chest does, in place of one for its hands alone: the
     * sink takes every hand, so the hand a machine made ahead of its share goes out with the next one instead of holding
     * the machine at its output block
     */
    output_room?: boolean;
}

/** Opt-in route facts for pure construction; existing generated clocks retain their original construction path. */
export interface RoundRobinPollingComposition {
    /** Real computed controls remain outside planned transfer accounting, not outside the physical build. */
    readonly retained_clocks: ReadonlyMap<string, InserterClock>;
    readonly output_paths: readonly OutputPath[];
    /** Accepted direct placement has no hand, window or invented delivery latency. */
    readonly direct_sources: ReadonlyMap<string, readonly string[]>;
}

const DEFAULT_OPTIONS: RoundRobinPollingOptions = { surplus_guard: false, feeder_offset: 1, share_windows: false };

/** Why the grouped hands rule does not apply to a build; the clock then keeps the windows it was planned with */
export class RoundRobinPollingNotApplicable extends Error { }

export interface RoundRobinPollingHandLimit {
    inserter: string;
    machine: string;
    hands_required: number;
    hands_fit: number;
}

export class RoundRobinPollingHandLimitError extends RoundRobinPollingNotApplicable {
    constructor(readonly hand_limit: RoundRobinPollingHandLimit) {
        const { inserter, machine, hands_required, hands_fit } = hand_limit;
        super(`${hands_required} hands of ${inserter} do not follow each other under the limit of ${machine} (${hands_fit} do)`);
    }
}

/**
 * A way of placing the windows in which a machine filled in turn would hold its product at its ingredient block when its
 * turn opens (`heldAtTurn`): it would take nothing in its turn. That way is not offered; another way may be.
 */
export class TurnWithoutRoom extends RoundRobinPollingNotApplicable { }

function refuse(reason: string): never {
    throw new RoundRobinPollingNotApplicable(reason);
}

/**
 * The windows of the takers that open on the same tick made one: the earliest start and the latest end any of them needs,
 * which is the longest window from that tick. The takers that are left open all window cycle have none to share.
 */
function sharedWindows(windows: Map<string, OpenRange[]>, takers: Taker[], window_cycle_ticks: number): void {
    const open = new Map<string, { ticks: number; ids: string[] }>();
    for (const taker of takers) {
        const ranges = windows.get(taker.inserter.entity_id.id);
        if (ranges === undefined) continue;
        const key = `${ranges[0].start_inclusive}`;
        const known = open.get(key) ?? { ticks: 0, ids: [] };
        known.ticks = Math.max(known.ticks, taker.window_ticks);
        known.ids.push(taker.inserter.entity_id.id);
        open.set(key, known);
    }
    for (const [key, { ticks, ids }] of open) {
        for (const id of ids) windows.set(id, OpenRange.wrappedFromStartAndDuration(Number(key), ticks, window_cycle_ticks));
    }
}

/**
 * The turns of a chain (the turn rule, `turnOffsets`): the takers of one machine's product that fill machines of one recipe
 * and are enabled in some same tick, each a turn of its own in the order of their sinks, with a window a window cycle, the longest
 * any of them has. Where they take turns, the windows of the second open a share of the window cycle after the first's, and so on,
 * each the length it was given.
 *
 * The inserters that hand a turned machine's product on (`hands_out`: into a chest or onto a belt) move with its turn, so
 * every machine filled in turn is emptied at the same point of its own turn. Left where they were, one turn would fall
 * while its machine holds its output block, when the machine takes nothing and its taker picks nothing up, and the other
 * turns would not: what the one taker leaves goes to the next, and one machine would get less than the others in every
 * window cycle (Factorio 2.1.21, the original #100 scaffold: 93 against 94 supercapacitors in 16 window cycles). The groups that take
 * turns are returned, each in the order of its turns, for the check that every turn has room (`turnsWithoutRoom`).
 */
function chainTurns(entity_registry: ReadableEntityRegistry, windows: Map<string, OpenRange[]>, takers: readonly Taker[], window_cycle_ticks: number,
    hands_out: readonly Inserter[] = [], log?: (line: string) => void): TurnedTakers[] {
    const turned: TurnedTakers[] = [];
    type Competing = { machine: Machine; item: ItemRef; recipe: RecipeRef; takers: Taker[] };
    const contested = new Map<string, ItemMap<Competing>>();
    const competitors: Competing[] = [];
    for (const taker of takers) {
        if (taker.drain === true || !EntityId.isMachine(taker.source) || !EntityId.isMachine(taker.sink) || !windows.has(taker.inserter.entity_id.id)) continue;
        const machine = entity_registry.getEntityByIdOrThrow(taker.source) as Machine;
        const recipe = (entity_registry.getEntityByIdOrThrow(taker.sink) as Machine).metadata.recipe.ref;
        for (const item of taker.inserter.filtered_items) {
            if (!machine.outputs.some(output => sameItem(output.item_name, item))) continue;
            const key = `${taker.source.id}|${recipe.name}|${recipe.quality}`;
            const products = contested.get(key) ?? new ItemMap<Competing>();
            const known = products.get(item);
            if (known === undefined) {
                const next = { machine, item, recipe, takers: [taker] };
                products.set(item, next);
                competitors.push(next);
            } else known.takers.push(taker);
            contested.set(key, products);
        }
    }
    const byNumber = (a: EntityId, b: EntityId) => a.number - b.number;
    for (const { machine, item, recipe, takers: group } of competitors) {
        if (group.length < 2) continue;
        const ranges = group.map(taker => windows.get(taker.inserter.entity_id.id)!);
        const enabled = new Uint8Array(window_cycle_ticks);
        let together = false;
        for (const taker_ranges of ranges) {
            const own = new Uint8Array(window_cycle_ticks);
            for (const range of taker_ranges) for (let tick = range.start_inclusive; tick <= range.end_inclusive; tick++) own[tick] = 1;
            for (let tick = 0; tick < window_cycle_ticks; tick++) {
                if (own[tick] === 1 && enabled[tick] === 1) together = true;
                enabled[tick] |= own[tick];
            }
        }
        if (!together) continue;
        // each taker is a turn of its own, in the order of the machines they fill; a window a window cycle, the longest of them
        const ordered = [...group].sort((a, b) => byNumber(a.sink, b.sink) || byNumber(a.inserter.entity_id, b.inserter.entity_id));
        const other_draw = log === undefined ? undefined : {
            per_tick: takers.filter(it => it.drain !== true && it.source.id === machine.entity_id.id && EntityId.isMachine(it.sink)
                && !sameRecipe((entity_registry.getEntityByIdOrThrow(it.sink) as Machine).metadata.recipe.ref, recipe))
                .reduce((sum, it) => sum + (it.items_of.get(item) ?? 0), 0) / window_cycle_ticks,
            log,
        };
        const offsets = turnOffsets(machine, item, ordered.map(taker => [taker.inserter]), window_cycle_ticks, Math.max(...group.map(taker => taker.window_ticks)), other_draw);
        if (offsets === null) continue;
        const first = windows.get(ordered[0].inserter.entity_id.id)![0].start_inclusive;
        const moved = new Set<string>();
        ordered.forEach((taker, turn) => {
            if (turn === 0) return;
            const id = taker.inserter.entity_id.id;
            const shift = first + offsets[turn] - windows.get(id)![0].start_inclusive;
            windows.set(id, OpenRange.wrappedFromStartAndDuration(first + offsets[turn], taker.window_ticks, window_cycle_ticks));
            if (moved.has(taker.sink.id)) return;
            moved.add(taker.sink.id);
            for (const out of hands_out) {
                const ranges = windows.get(out.entity_id.id);
                if (out.source.entity_id.id === taker.sink.id && ranges !== undefined) windows.set(out.entity_id.id, shiftedWindows(ranges, shift, window_cycle_ticks));
            }
        });
        turned.push({ item, takers: ordered });
    }
    return turned;
}

/** The takers of one item of a machine that take turns, in the order of their turns */
interface TurnedTakers {
    item: ItemRef;
    takers: Taker[];
}

/** The tick a window opens: the start of its range that no other range of it runs into (a window may wrap the window cycle) */
function openingTick(ranges: readonly OpenRange[], window_cycle_ticks: number): number {
    return (ranges.find(range => !ranges.some(other => (other.end_inclusive + 1) % window_cycle_ticks === range.start_inclusive)) ?? ranges[0]).start_inclusive;
}

/**
 * What a machine holds of its product when a turn to fill it opens at `turn_start`, by arithmetic: what it makes at its rate
 * in the ticks since the last hand out of it started (`hand_starts`, ticks in the window cycle): what its last output window left
 * after that hand, and what it made since the window closed. A hand out takes what the machine made since the hand before.
 */
export function heldAtTurn(machine: Machine, turn_start: number, hand_starts: readonly number[], window_cycle_ticks: number): number {
    const since = Math.min(...hand_starts.map(start => (((turn_start - start) % window_cycle_ticks) + window_cycle_ticks) % window_cycle_ticks));
    return machine.output.production_rate.amount_per_tick.toDecimal() * since;
}

/**
 * Whether a machine that holds `held` of its product has room for the turn that fills it: below its ingredient block less one
 * payout (a craft it finishes as the turn opens). At the block it takes no ingredients, and its taker, holding a part hand,
 * picks nothing up (Factorio 2.1.21, the original #100 scaffold).
 */
export function roomAtTurn(machine: Machine, held: number): boolean {
    return machine.output.outputBlock === null || held < machine.output.outputBlock.ingredients_blocked_at - machine.output.ingredient.amount;
}

/**
 * The machines filled in turn (`turned`, from chainTurns) that would hold their product at the block when their turn opens,
 * as a player reads it; empty where every turn has room. A machine whose product is handed on in no window (an inserter
 * enabled all the time, or placed straight into the next machine) holds none of it.
 */
function turnsWithoutRoom(entity_registry: ReadableEntityRegistry, windows: ReadonlyMap<string, OpenRange[]>, turned: readonly TurnedTakers[],
    hands_out: ReadonlyMap<Inserter, number>, window_cycle_ticks: number): string[] {
    const reasons: string[] = [];
    for (const { item: taken, takers } of turned) for (const taker of takers) {
        const machine = entity_registry.getEntityByIdOrThrow(taker.sink) as Machine;
        const ranges = windows.get(taker.inserter.entity_id.id);
        const hand_starts: number[] = [];
        let always = false;
        for (const [out, hands] of hands_out) {
            if (out.source.entity_id.id !== taker.sink.id) continue;
            const out_ranges = windows.get(out.entity_id.id);
            if (out_ranges === undefined) { always = true; continue; }
            const opens = openingTick(out_ranges, window_cycle_ticks);
            for (let hand = 0; hand < hands; hand++) hand_starts.push((opens + hand * out.animation.total.ticks) % window_cycle_ticks);
        }
        if (ranges === undefined || always || hand_starts.length === 0) continue;
        const held = heldAtTurn(machine, openingTick(ranges, window_cycle_ticks), hand_starts, window_cycle_ticks);
        if (machine.output.outputBlock === null || roomAtTurn(machine, held)) continue;
        const item = machine.output.item_name;
        reasons.push(`${taker.sink.id} would still hold about ${Math.round(held * 10) / 10} ${itemLabel(item)} when its turn to take `
            + `${itemLabel(taken)} from ${taker.source.id} begins, and it takes no ingredients from `
            + `${machine.output.outputBlock.ingredients_blocked_at} ${itemLabel(item)}: that turn would bring it nothing`);
    }
    return reasons;
}

/** The windows moved `ticks` later in the window cycle (earlier when negative) */
function shiftedWindows(ranges: OpenRange[], ticks: number, window_cycle_ticks: number): OpenRange[] {
    return OpenRange.reduceRanges(ranges.flatMap(range =>
        OpenRange.wrappedFromStartAndDuration(range.start_inclusive + ticks, range.end_inclusive - range.start_inclusive + 1, window_cycle_ticks)));
}

/**
 * The ticks a drill is enabled in a window cycle to bring `items` to its machine: the items over what it mines in an enabled tick,
 * that is at most what the machine takes at once (the drill stops dropping at its limit and keeps the rest), rounded up, and
 * at least MIN_DRILL_WINDOW_TICKS. The drill's bars keep what a tick mines beyond a whole item, so over the window cycles it mines
 * its rate in every tick it is enabled.
 */
export function drillWindowTicks(drill: MiningDrill, machine: Machine, items: number): number {
    const per_tick = Math.min(drill.production_rate.amount_per_tick.toDecimal(), miningDrillMaxInsertion(drill, machine));
    return Math.max(MIN_DRILL_WINDOW_TICKS, Math.ceil(items / per_tick - 1e-9));
}

interface Taker {
    inserter: Inserter;
    source: EntityId;
    sink: EntityId;
    /** Items the taker moves a window cycle */
    items: number;
    /** Of them, the items of each item it carries */
    items_of: ItemMap<number>;
    window_ticks: number;
    /** Takes a machine's product into a chest that others take from: a taker of that machine, whose hand the machine does not hold ready */
    drain?: boolean;
    /** The hands of a taker the surplus guard is on for: its window starts them and no extra one */
    guarded_hands?: number;
}

/** Whole hands a window cycle of an item moved `count` hands a cycle over `cycles` cycles: the next whole number (rule F) */
function wholeHands(count: number, cycles: number): number {
    return Math.ceil(count * cycles - 1e-9);
}

/**
 * The cycles of a clock made of grouped hands: what every inserter that takes an output out of the build needs to move
 * whole hands. The hands of the inserters that fill a machine, or a chest a machine is filled from, are made whole by
 * rounding them up (rule F, below), so they set nothing. Null where the plan has no such inserter.
 */
export function roundRobinPollingCycles(entity_registry: ReadableEntityRegistry, swing_counts: EntityTransferCountMap, composition?: RoundRobinPollingComposition, rate?: Ratio): number | null {
    let lcm = 1;
    let found = false;
    const transfers = new Map(Array.from(swing_counts.entries(), ([entity_id, transfer]) => [entity_id.id, transfer] as const));
    const inserters = entity_registry.getAll().filter(Entity.isInserter);
    const chests_taken_from = new Set(inserters.filter(it => EntityId.isMachine(it.sink.entity_id) && EntityId.isChest(it.source.entity_id)).map(it => it.source.entity_id.id));
    for (const path of composition?.output_paths ?? []) if (path.container !== null) chests_taken_from.add(path.container.entity_id.id);
    for (const inserter of inserters) {
        if (composition?.retained_clocks.has(inserter.entity_id.id)) continue;
        // an inserter that fills a machine, or a chest that machines are filled from, has its hands rounded up
        if (EntityId.isMachine(inserter.sink.entity_id) || chests_taken_from.has(inserter.sink.entity_id.id)) continue;
        const transfer = transfers.get(inserter.entity_id.id);
        if (transfer === undefined) continue;
        found = true;
        // the hands of the inserter in all, not each lane's or item's part: an export onto two lanes at 1/2 + 1/2 is one hand
        const denominator = transfer.total_transfer_count.getDenominator;
        lcm = rate ? exactCycleLcm(lcm, denominator, rate) : lcm / gcdNumberSigned(lcm, denominator) * denominator;
    }
    return found ? lcm : null;
}

/**
 * Hands in one run, in groups: the windows of a build whose machines get their ingredients from sources that are
 * read (a machine, a chest, a belt, a mining drill into the machine) and hand their products on to a belt or a chest.
 * Made from the plan's hand counts and these rules of the game (Factorio 2.1.21):
 *
 * - a stack inserter swings once every `cycle` ticks while it is enabled and the sink takes its hand, and a machine
 *   takes a hand while it holds less than its insertion limit, so an inserter whose `h` hands a window cycle follow each
 *   other without reaching the limit (`computeMaxSwingsPerSubCycle`) moves them all in one window that opens at the tick
 *   its first hand starts. The window is long enough to start every hand the machine can take, `S` of them, and no
 *   longer: `(S - 1) x cycle + 2` ticks (the last hand starts inside it, and a combinator takes a tick), and the room for
 *   one more hand more where it picks up from a belt (laneHandRoomTicks). `S` is `h + 1` where the machine's limit refuses another hand after
 *   `h` (room for at most `h + 1`), and `h` where it would take it (more room than that: another hand is a surplus) and
 *   the surplus guard is on for it: for every such inserter that takes from a machine or a chest (`surplus_guard`), or only
 *   for those the extra start would leave busy all the time (`per_taker_guard`);
 * - rule F: an inserter that fills a machine and moves a fraction of a hand per cycle (15/8) is planned at the next whole
 *   number of hands, which makes its count whole in one cycle. The machine's limit refuses the surplus, so it moves the
 *   fraction on average. The window cycle is the cycles in which the inserters that take the output out move whole hands
 *   (`roundRobinPollingCycles`);
 * - a machine makes a source's output at a rate and holds up to its output block, so the takers of one source cannot
 *   all draw their hands together: more than the block plus what the source makes in the window is not there. The
 *   machines taking from one source are split into the fewest groups for which each group's draw fits, and the groups
 *   open their windows evenly over the window cycle;
 * - an output inserter swings once a window cycle, in a window of one tick at the start of its machine's group (an output of
 *   more hands in a window of `h x cycle + 1` ticks), and its machine's input windows open at or after it, never before:
 *   a machine is refilled after its hand has left;
 * - an inserter whose hands, rounded up, take the window cycle (a window of its hands and the offset reaches it) is busy all the time:
 *   a window would only make gaps between hands that follow each other, so it has none and stays enabled;
 * - a mining drill drops the whole of what it mined in a tick it is enabled, up to the machine's limit, and the machine
 *   holds the rest for the next window, so its window is as many ticks as it takes to mine what its machine takes of it
 *   in a window cycle (`drillWindowTicks`), at least two; the drills of one group of machines share one window, the longest any of
 *   them needs, which opens with the group's inputs;
 * - where a source machine is itself filled by other inserters (a chain of machines), the windows go in the order of the
 *   chain, from the output: the output machines' inputs from belts and chests, then those from machines, each stage
 *   when the previous one's window ends, and the inserters that fill a source machine a tick after the one that takes
 *   from it, so the machine is emptied before it is filled. One group serves such a chain (the draw against a source's
 *   block and rate is not the test there; the clock-only runs are). Takers of one machine that it cannot serve together
 *   take turns (`turnOffsets`), and every machine filled in turn must have room when its turn opens: what it made since the
 *   last hand out of it started, below its ingredient block less one payout (`heldAtTurn`, `roomAtTurn`).
 *
 * Throws RoundRobinPollingNotApplicable where the build does not fit this, or the hands do not follow each other under the limit,
 * and TurnWithoutRoom where a turn would open while its machine holds its block.
 */
export function roundRobinPollingWindows(
    entity_registry: ReadableEntityRegistry,
    swing_counts: EntityTransferCountMap,
    recipe_lcm: number,
    window_cycle_ticks: number,
    options: RoundRobinPollingOptions = DEFAULT_OPTIONS,
    /** Where the output inserters stand on a shared belt: among groupings that serve the sources equally, the one whose hands fit on the belt */
    drop_tie_break: DropTieBreak | null = null,
): Map<string, OpenRange[]> {
    return roundRobinPollingPlan(entity_registry, swing_counts, recipe_lcm, window_cycle_ticks, options, drop_tie_break).windows;
}

/** The windows of `roundRobinPollingWindows` and the groups that take turns in them */
export interface RoundRobinPollingPlan {
    windows: Map<string, OpenRange[]>;
    /**
     * The groups of machines that take turns, in the order of their turns, with the inserters and drills of each in the order of
     * the turn: what lays the clock's combinators out by group. Empty where the build is one group (one turn, or a chain of
     * machines, which one group serves).
     */
    turns: TurnGroup[];
    /** The ids of the takers busy all the time, whose hands take the whole window cycle: they have no window */
    busy: string[];
    /**
     * The takers the surplus guard is on for that have a window of their hands alone (not shared with a longer one), each with
     * the tick it opens: what the per-hand variant splits (`perHandWindowsClock`)
     */
    guarded: GuardedTaker[];
    /** Rule F changed a count: an inserter that fills a machine moves a fraction of a hand a cycle, planned at the next whole number */
    hands_rounded_up: boolean;
}

/** Hands an output inserter moves a window cycle of `recipe_lcm` cycles: a whole number above none, or Round-Robin Polling refuses it */
function outputHandsOf(transfers: ReadonlyMap<string, EntityTransferCount>, recipe_lcm: number, inserter: Inserter): number {
    const transfer = transfers.get(inserter.entity_id.id);
    if (transfer === undefined) refuse(`${inserter.entity_id.id} is not in the plan's hand counts`);
    const exact = transfer.total_transfer_count.toDecimal() * recipe_lcm;
    const whole = Math.round(exact);
    if (whole <= 0 || Math.abs(exact - whole) > 1e-9) refuse(`${inserter.entity_id.id} moves ${exact} hands each window cycle, not a whole number`);
    return whole;
}

/** A taker as the walk of `roundRobinPollingStructure` finds it: a drain with its window, or a taker into a machine with its hands */
type WalkedTaker = (Taker & { drain: true })
    | (Omit<Taker, "window_ticks" | "guarded_hands" | "drain"> & { drain?: undefined; count: number; cycle: number; more_room_than_a_hand_over: boolean });

/** What the walk of a build's inserters finds that Round-Robin Polling makes its windows of */
interface RoundRobinPollingStructure {
    /** The machines something is put into, and the chests a machine fills that others take from */
    sinks: Set<string>;
    /** A machine or a chest that something takes from is itself filled */
    chained: boolean;
    takers: WalkedTaker[];
    outputs: Inserter[];
    hands_rounded_up: boolean;
}

/**
 * The refusals of `roundRobinPollingPlan` that the build's sources, sinks and hands decide, in its order, and what it makes its
 * windows of: one walk of the inserters, which `canRoundRobinPollingShorten` takes too. With `hand_limit` a taker into a machine
 * whose hands do not follow each other under its insertion limit is refused where the walk comes to it
 * (RoundRobinPollingHandLimitError); without, the walk goes on. Throws RoundRobinPollingNotApplicable where the rule refuses the build.
 */
function roundRobinPollingStructure(
    entity_registry: ReadableEntityRegistry,
    transfers: ReadonlyMap<string, EntityTransferCount>,
    recipe_lcm: number,
    inserters: readonly Inserter[],
    drills: readonly MiningDrill[],
    composition: RoundRobinPollingComposition | undefined,
    hand_limit: boolean,
): RoundRobinPollingStructure {
    // the machines something is put into by an inserter or a drill
    const sinks = new Set<string>();
    for (const inserter of inserters) {
        if (EntityId.isMachine(inserter.sink.entity_id)) sinks.add(inserter.sink.entity_id.id);
    }
    for (const drill of drills) {
        if (!EntityId.isMachine(drill.sink_id)) refuse(`${drill.entity_id.id} drops into something that is not a machine`);
        sinks.add(drill.sink_id.id);
    }
    if (sinks.size === 0) refuse("nothing is put into a machine");

    let hands_rounded_up = false;
    const takers: WalkedTaker[] = [];
    const outputs: Inserter[] = [];
    // the chests something takes from to fill a machine: an inserter that fills one from a machine is a taker of that machine
    const chests_taken_from = new Set(inserters.filter(it => EntityId.isMachine(it.sink.entity_id) && EntityId.isChest(it.source.entity_id)).map(it => it.source.entity_id.id));
    for (const path of composition?.output_paths ?? []) if (path.container !== null) chests_taken_from.add(path.container.entity_id.id);
    for (const inserter of inserters) {
        if (EntityId.isMachine(inserter.source.entity_id) && chests_taken_from.has(inserter.sink.entity_id.id)) sinks.add(inserter.sink.entity_id.id);
    }
    // a chain: a machine or a chest that something takes from is itself filled
    const chained = inserters.some(it => EntityId.isMachine(it.sink.entity_id) && sinks.has(it.source.entity_id.id))
        || (composition?.direct_sources.size ?? 0) > 0;
    for (const inserter of inserters) {
        const { source, sink } = inserter;
        if (EntityId.isMachine(sink.entity_id)) {
            if (!EntityId.isMachine(source.entity_id) && !EntityId.isChest(source.entity_id) && !(chained && EntityId.isBelt(source.entity_id))) {
                refuse(`${inserter.entity_id.id} takes from ${source.entity_id.id}, not from a machine${chained ? ", a chest or a belt" : " or a chest"}`);
            }
            const carried = transfers.get(inserter.entity_id.id)?.item_transfers ?? [];
            if (carried.length === 0 || (!chained && carried.length !== 1)) refuse(`${inserter.entity_id.id} carries ${carried.length} items`);
            const machine = entity_registry.getEntityByIdOrThrow(sink.entity_id) as Machine;
            const cycle = inserter.animation.total.ticks;
            let count = 0;
            let items = 0;
            const items_of = new ItemMap<number>();
            let more_room_than_a_hand_over = false;
            for (const item of carried) {
                const input = machine.getInsertableInput(item.item_name);
                if (input === undefined) refuse(`${sink.entity_id.id} has no input for ${itemLabel(item.item_name)}`);
                const hands = wholeHands(item.transfer_count.toDecimal(), recipe_lcm);
                // outside a chain the hands must be whole as planned; a chain rounds them up (rule F)
                if (chained && Math.abs(item.transfer_count.toDecimal() * recipe_lcm - hands) > 1e-9) hands_rounded_up = true;
                if (!chained && Math.abs(item.transfer_count.toDecimal() * recipe_lcm - hands) > 1e-9) {
                    refuse(`${inserter.entity_id.id} moves ${item.transfer_count.toDecimal() * recipe_lcm} hands a period, not a whole number`);
                }
                const hand = Math.min(handSizeFor(inserter, item.item_name), input.automated_insertion_limit.quantity);
                const room = SwingDistribution.computeMaxSwingsPerSubCycle({
                    automated_insertion_limit: input.automated_insertion_limit.quantity,
                    consumption_rate_per_tick: input.consumption_rate.rate_per_tick,
                    stack_size: inserter.metadata.stack_size,
                    animation_total_ticks: cycle,
                });
                if (hand_limit && hands > room) throw new RoundRobinPollingHandLimitError({
                    inserter: inserter.entity_id.id, machine: sink.entity_id.id, hands_required: hands, hands_fit: room,
                });
                if (room > hands + 1) more_room_than_a_hand_over = true;
                count += hands;
                items += hands * hand;
                items_of.set(item.item_name, (items_of.get(item.item_name) ?? 0) + hands * hand);
            }
            takers.push({ inserter, source: source.entity_id, sink: sink.entity_id, items, items_of, count, cycle, more_room_than_a_hand_over });
        } else if (EntityId.isMachine(source.entity_id) && EntityId.isChest(sink.entity_id) && chests_taken_from.has(sink.entity_id.id)) {
            // it takes what the machine made, and the chest takes every hand: one swing more than the hands, and the draw is not tested
            const carried = transfers.get(inserter.entity_id.id)?.item_transfers ?? [];
            if (carried.length === 0) refuse(`${inserter.entity_id.id} carries nothing in the plan`);
            const hands = carried.reduce((sum, item) => sum + wholeHands(item.transfer_count.toDecimal(), recipe_lcm), 0);
            takers.push({ inserter, source: source.entity_id, sink: sink.entity_id, items: 0, items_of: new ItemMap<number>(), drain: true,
                window_ticks: hands * inserter.animation.total.ticks + WINDOW_MARGIN_TICKS });
        } else {
            if (!sinks.has(source.entity_id.id)) refuse(`${inserter.entity_id.id} takes ${source.entity_id.id}, which nothing is put into, to ${sink.entity_id.id}`);
            if (!EntityId.isBelt(sink.entity_id) && !EntityId.isChest(sink.entity_id)) refuse(`${inserter.entity_id.id} puts into ${sink.entity_id.id}`);
            const hands = outputHandsOf(transfers, recipe_lcm, inserter);
            if (hands !== 1 && !chained) refuse(`${inserter.entity_id.id} moves ${hands} hands each window cycle, not one`);
            outputs.push(inserter);
        }
    }
    if (takers.length === 0 || outputs.length === 0) refuse("the build has no input hands or no output hands");
    return { sinks, chained, takers, outputs, hands_rounded_up };
}

/** The windows of `roundRobinPollingWindows`, with the groups whose turns they are */
export function roundRobinPollingPlan(
    entity_registry: ReadableEntityRegistry,
    swing_counts: EntityTransferCountMap,
    recipe_lcm: number,
    window_cycle_ticks: number,
    options: RoundRobinPollingOptions = DEFAULT_OPTIONS,
    drop_tie_break: DropTieBreak | null = null,
    composition?: RoundRobinPollingComposition,
    /** Where the turn rule reports what the takers into other recipes take (`turnOffsets`); not reported without it */
    log?: (line: string) => void,
): RoundRobinPollingPlan {
    // its turns are whole ticks of the window cycle, and every hand of a window cycle lands on the same tick of the next:
    // a p/q-tick window cycle moves them by a part of a tick from one window cycle to the next
    if (!Number.isInteger(window_cycle_ticks)) refuse(`not offered on a fractional window cycle (${window_cycle_ticks} ticks)`);
    const entities = entity_registry.getAll();
    const transfers = new Map(Array.from(swing_counts.entries(), ([entity_id, transfer]) => [entity_id.id, transfer] as const));
    const computed_clocks = composition?.retained_clocks.size ? unplannedInserterClocks(entity_registry, window_cycle_ticks) : new Map<string, InserterClock>();
    for (const [id, clock] of composition?.retained_clocks ?? []) {
        const inserter = entities.filter(Entity.isInserter).find(it => it.entity_id.id === id);
        const computed = computed_clocks.get(id);
        if (inserter === undefined || clock.kind !== "by-product" || !isByProductOnlyInserter(entity_registry, inserter)
            || transfers.has(id) || clock.inserter_id.id !== id || clock.own_clock || window_cycle_ticks % clock.modulus !== 0
            || computed === undefined || computed.modulus !== clock.modulus
            || computed.window.start_inclusive !== clock.window.start_inclusive || computed.window.end_inclusive !== clock.window.end_inclusive) {
            refuse(`${id} is not a retained unplanned by-product clock`);
        }
    }
    const inserters = entities.filter(Entity.isInserter).filter(it => !composition?.retained_clocks.has(it.entity_id.id));
    const lane_hand_room = laneHandRoomTicks(entity_registry);

    const outputHands = (inserter: Inserter): number => outputHandsOf(transfers, recipe_lcm, inserter);
    const drills = entities.filter(Entity.isDrill);
    const { sinks, chained, outputs, hands_rounded_up, takers: walked } = roundRobinPollingStructure(entity_registry, transfers, recipe_lcm, inserters, drills,
        composition, true);
    // each taker into a machine gets the window its hands take, with the room of a belt it takes from and the extra start
    const takers: Taker[] = walked.map(taker => {
        if (taker.drain === true) return taker;
        const { inserter, count, cycle, more_room_than_a_hand_over, ...made } = taker;
        const room = EntityId.isBelt(taker.source) ? lane_hand_room.get(inserter.entity_id.id) ?? 0 : 0;
        const surplus_kept = more_room_than_a_hand_over && !EntityId.isBelt(taker.source);
        // per taker, the guard is for a taker the extra start would leave busy all window cycle (`open_all_window_cycle`, below)
        const busy_with_extra_start = count * cycle + WINDOW_MARGIN_TICKS + room + INPUT_OFFSET_TICKS >= window_cycle_ticks;
        const guarded = surplus_kept && (options.surplus_guard
            || (options.per_taker_guard === true && busy_with_extra_start && options.unguarded_sinks?.has(taker.sink.id) !== true));
        const starts = guarded ? count : count + 1;
        return { inserter, ...made, window_ticks: (starts - 1) * cycle + WINDOW_MARGIN_TICKS + room, ...(guarded && { guarded_hands: count }) };
    });
    const output_ticks = (output: Inserter): number => {
        const hands = outputHands(output);
        if (options.output_room === true && EntityId.isMachine(output.source.entity_id)
            && isNeverBlockingSink(entity_registry.getEntityByIdOrThrow(output.sink.entity_id))) return hands * output.animation.total.ticks + WINDOW_MARGIN_TICKS;
        return hands === 1 ? 1 : hands * output.animation.total.ticks + 1;
    };
    // an inserter whose hands (rounded up) take the whole window cycle, or all but the offset of its window, is busy all the time: a window
    // would only put gaps between hands that follow each other, so it is left enabled
    const open_all_window_cycle = (taker: Taker): boolean => taker.window_ticks + INPUT_OFFSET_TICKS >= window_cycle_ticks;
    const gated = takers.filter(it => !open_all_window_cycle(it));
    if (gated.length === 0) refuse(`every taker is busy the whole period of ${window_cycle_ticks} ticks`);
    const longest = Math.max(...gated.map(it => it.window_ticks));
    const leaveOpen = (made: Map<string, OpenRange[]>): Pick<RoundRobinPollingPlan, "windows" | "busy" | "guarded"> => {
        const busy = takers.filter(open_all_window_cycle).map(taker => taker.inserter.entity_id.id);
        for (const id of busy) made.delete(id);
        const guarded = takers.flatMap(taker => {
            const ranges = made.get(taker.inserter.entity_id.id);
            if (taker.guarded_hands === undefined || ranges === undefined
                || ranges.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0) !== taker.window_ticks) return [];
            return [{ inserter_id: taker.inserter.entity_id.id, start: openingTick(ranges, window_cycle_ticks), hands: taker.guarded_hands,
                cycle_ticks: taker.inserter.animation.total.ticks }];
        });
        return { windows: made, busy, guarded };
    };

    // the machines, in the order of their ids, and the fewest groups every source can serve
    const machines = Array.from(sinks).sort((a, b) => Number(a.split(":")[1]) - Number(b.split(":")[1]));
    const sources = new Map<string, { machine: Machine | null; draws: Map<string, number> }>();
    for (const taker of takers.filter(it => it.drain !== true)) {
        const known = sources.get(taker.source.id) ?? { machine: EntityId.isMachine(taker.source)
            ? entity_registry.getEntityByIdOrThrow(taker.source) as Machine : null, draws: new Map<string, number>() };
        known.draws.set(taker.sink.id, (known.draws.get(taker.sink.id) ?? 0) + taker.items);
        sources.set(taker.source.id, known);
    }
    /** Which group a machine is in, by the order the machines are dealt out in (round robin, or in blocks of neighbours) */
    const assignment = (order: string[], groups: number, blocks: boolean): Map<string, number> =>
        new Map(order.map((machine, index) => [machine, blocks ? Math.floor(index * groups / order.length) : index % groups] as const));
    const fits = (groups: number, group_of: ReadonlyMap<string, number> = assignment(machines, groups, false)): boolean =>
        Array.from(sources.values()).every(source => {
            if (source.machine === null || source.machine.output.outputBlock === null) return true;
            const available = source.machine.output.outputBlock.held_limit + source.machine.output.production_rate.amount_per_tick.toDecimal() * longest;
            const drawn = new Array<number>(groups).fill(0);
            machines.forEach(machine => { drawn[group_of.get(machine)!] += source.draws.get(machine) ?? 0; });
            return drawn.every(it => it <= available);
        });
    // the draw against what a source holds and makes in a window is the rule for sources that only give; a source that is
    // filled in turn (a chain) is placed in one group, and the clock-only check and the shifted runs judge it
    let groups = 1;
    while (!chained && groups <= machines.length && !fits(groups)) groups++;
    if (groups > machines.length) refuse("a source cannot serve even one machine at a time");

    // Machines dealt out round robin in the order of their ids serve the sources as well as machines dealt out in the order
    // of the belt they drop on, so where the output inserters stand on a shared belt the grouping is chosen by what lands
    // on what: the dealings that serve every source are compared by the pairs of hands that land on each other, and the
    // first with the fewest wins (the round robin by ids on a tie). This is arithmetic on the places, no run of the build.
    let group_of = assignment(machines, groups, false);
    if (groups > 1 && !chained && drop_tie_break !== null) {
        const place_of = (machine: string): { line: number; along: number } => {
            const places = outputs.filter(it => it.source.entity_id.id === machine).map(it => drop_tie_break.places.get(it.entity_id.number));
            return places.find(it => it !== undefined) ?? { line: Infinity, along: 0 };
        };
        const on_the_belt = [...machines].sort((a, b) => {
            const [left, right] = [place_of(a), place_of(b)];
            return left.line - right.line || left.along - right.along || machines.indexOf(a) - machines.indexOf(b);
        });
        const collisions = (dealt: ReadonlyMap<string, number>): number => {
            const starts = new Map<number, number[]>();
            for (const output of outputs) {
                const start = Math.round(dealt.get(output.source.entity_id.id)! * window_cycle_ticks / groups);
                starts.set(output.entity_id.number, [...(starts.get(output.entity_id.number) ?? []), start]);
            }
            return drop_tie_break.collisions(starts);
        };
        let fewest = collisions(group_of);
        for (const blocks of [false, true]) {
            const dealt = assignment(on_the_belt, groups, blocks);
            if (fewest === 0 || !fits(groups, dealt)) continue;
            const pairs = collisions(dealt);
            if (pairs < fewest) { fewest = pairs; group_of = dealt; }
        }
    }

    const windows = new Map<string, OpenRange[]>();
    if (chained) {
        if (drills.length > 0) refuse("a chain of machines with drills");
        // from the output: the output windows, the inputs of the output machines from belts, chests and the machines that
        // nothing fills, then those from machines that are filled, each stage when the one before ends
        const output_machines = new Set(outputs.map(it => it.source.entity_id.id));
        for (const output of outputs) windows.set(output.entity_id.id, OpenRange.wrappedFromStartAndDuration(0, output_ticks(output), window_cycle_ticks));
        const top = takers.filter(it => output_machines.has(it.sink.id));
        const filled = (taker: Taker): boolean => sinks.has(taker.source.id);
        // the first inputs open as the output's last hand starts, as in a build of one hand
        let next = Math.max(...outputs.map(it => (outputHands(it) - 1) * it.animation.total.ticks)) + INPUT_OFFSET_TICKS;
        for (const stage of [top.filter(it => !filled(it)), top.filter(filled)]) {
            if (stage.length === 0) continue;
            for (const taker of stage) windows.set(taker.inserter.entity_id.id, OpenRange.wrappedFromStartAndDuration(next, taker.window_ticks, window_cycle_ticks));
            next += Math.max(...stage.map(it => it.window_ticks));
        }
        const placed = (taker: Taker): boolean => windows.has(taker.inserter.entity_id.id);
        const startOf = (taker: Taker): number => windows.get(taker.inserter.entity_id.id)![0].start_inclusive;
        // the inserters that fill a machine a tick after the one that takes from it, and so on down the chain
        const feed = (taker: Taker, depth: number): void => {
            if (depth > takers.length) refuse("the chain of machines loops");
            for (const feeder of takers.filter(it => it.sink.id === taker.source.id)) {
                windows.set(feeder.inserter.entity_id.id, OpenRange.wrappedFromStartAndDuration(startOf(taker) + options.feeder_offset, feeder.window_ticks, window_cycle_ticks));
                feed(feeder, depth + 1);
            }
        };
        if (composition === undefined) {
            for (const taker of top.filter(filled)) feed(taker, 0);
        } else {
            const feedSite = (site: string, start: number, path: ReadonlySet<string> = new Set()): void => {
                if (path.has(site)) refuse("the chain of machines loops");
                const next = new Set(path).add(site);
                for (const feeder of takers.filter(it => it.sink.id === site)) {
                    const at = start + options.feeder_offset;
                    windows.set(feeder.inserter.entity_id.id, OpenRange.wrappedFromStartAndDuration(at, feeder.window_ticks, window_cycle_ticks));
                    feedSite(feeder.source.id, at, next);
                }
                for (const source of composition.direct_sources.get(site) ?? []) feedSite(source, start, next);
            };
            for (const taker of top.filter(filled)) feedSite(taker.source.id, startOf(taker));
        }
        const unplaced = takers.find(it => !placed(it));
        if (unplaced !== undefined) refuse(`${unplaced.inserter.entity_id.id} fills ${unplaced.sink.id}, which is neither an output machine nor taken from`);
        const drains = takers.filter(it => it.drain === true);
        const hands_out = new Map<Inserter, number>([
            ...outputs.map(it => [it, outputHands(it)] as const),
            ...drains.map(it => [it.inserter, (it.window_ticks - WINDOW_MARGIN_TICKS) / it.inserter.animation.total.ticks] as const),
        ]);
        const turned = chainTurns(entity_registry, windows, takers, window_cycle_ticks, [...hands_out.keys()], log);
        if (options.share_windows) sharedWindows(windows, gated, window_cycle_ticks);
        const made = leaveOpen(windows);
        const without_room = turnsWithoutRoom(entity_registry, made.windows, turned, hands_out, window_cycle_ticks);
        if (without_room.length > 0) throw new TurnWithoutRoom(without_room.join("; "));
        return { ...made, turns: [], hands_rounded_up };
    }
    const start_of = (machine: string): number => Math.round(group_of.get(machine)! * window_cycle_ticks / groups);
    for (const taker of takers) {
        windows.set(taker.inserter.entity_id.id, OpenRange.wrappedFromStartAndDuration(start_of(taker.sink.id) + INPUT_OFFSET_TICKS, taker.window_ticks, window_cycle_ticks));
    }
    for (const output of outputs) {
        windows.set(output.entity_id.id, OpenRange.wrappedFromStartAndDuration(start_of(output.source.entity_id.id), output_ticks(output), window_cycle_ticks));
    }
    if (options.share_windows) sharedWindows(windows, gated, window_cycle_ticks);
    // a drill's window is computed from what its machine takes of it, and the drills of one group have one window: the longest
    const drill_ticks = new Map<number, number>();
    for (const drill of drills) {
        const transfer = transfers.get(drill.entity_id.id);
        if (transfer === undefined) refuse(`${drill.entity_id.id} is not in the plan's hand counts`);
        const sink = entity_registry.getEntityByIdOrThrow(drill.sink_id) as Machine;
        const mined = transfer.item_transfers.reduce((sum, item) => sum + item.transfer_count.toDecimal(), 0) * recipe_lcm * DRILL_ITEMS_PER_SWING;
        const group = group_of.get(drill.sink_id.id)!;
        drill_ticks.set(group, Math.max(drill_ticks.get(group) ?? 0, drillWindowTicks(drill, sink, mined)));
    }
    for (const drill of drills) {
        windows.set(drill.entity_id.id, OpenRange.wrappedFromStartAndDuration(start_of(drill.sink_id.id) + INPUT_OFFSET_TICKS, drill_ticks.get(group_of.get(drill.sink_id.id)!)!, window_cycle_ticks));
    }
    // each group's turn begins with its output swings; then its inputs, then its drills, each by entity number. The inserters left
    // enabled all the time are named as well: a window that one of them is given later stands in its group
    const byNumber = (a: { entity_id: EntityId }, b: { entity_id: EntityId }) => a.entity_id.number - b.entity_id.number;
    const turns: TurnGroup[] = groups === 1 ? [] : Array.from({ length: groups }, (_, group) => ({
        start: Math.round(group * window_cycle_ticks / groups),
        entity_ids: [
            ...outputs.filter(it => group_of.get(it.source.entity_id.id) === group).sort(byNumber),
            ...takers.map(it => it.inserter).filter(it => group_of.get(it.sink.entity_id.id) === group).sort(byNumber),
            ...drills.filter(it => group_of.get(it.sink_id.id) === group).sort(byNumber),
        ].map(it => it.entity_id.id),
    }));
    return { ...leaveOpen(windows), turns, hands_rounded_up };
}

/**
 * Whether the clock holds, and still holds when every group of windows (the inserters and drills that have the same
 * windows) is moved a tick either way with the others where they are: one run of the build on each, from the cold start.
 * A clock that holds at one placement and not next to it is not offered (working rule 3). The reason it is not, or null.
 */
export function holdsWithMargin(plan: UnclockedRun, windows: Map<string, OpenRange[]>, window_cycle_ticks: number): string | null {
    const failure = marginFailureOf(plan, windows, window_cycle_ticks);
    return failure === null ? null : marginText(failure);
}

/** Where a clock does not hold with its margin: as it stands, or with a group of windows moved a tick (the group's windows and the inserters that have them) */
export type MarginFailure = { check: "as_placed" } | { check: "shifted"; shift_ticks: number; windows: string; inserters: string[] };

/** The reason of a margin failure, as a code of the maker log */
export function marginReasonOf(failure: MarginFailure): MakerReason {
    return reasonOf("margin_check", { check: failure.check, shift_ticks: failure.check === "shifted" ? failure.shift_ticks : null,
        group_size: failure.check === "shifted" ? failure.inserters.length : null });
}

/** The sentence a margin failure has in a result */
export function marginText(failure: MarginFailure): string {
    return failure.check === "as_placed" ? "the enable windows do not hold"
        : `the enable windows ${failure.windows} (${failure.inserters.join(", ")}) do not hold ${failure.shift_ticks > 0 ? "+" : ""}${failure.shift_ticks} tick`;
}

/** `holdsWithMargin` with the failure as data: the first group moved a tick that does not hold, or the clock as it stands */
export function marginFailureOf(plan: UnclockedRun, windows: Map<string, OpenRange[]>, window_cycle_ticks: number): MarginFailure | null {
    const swings = fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks);
    const holdsOn = (on: Map<string, OpenRange[]>) =>
        withTickPurpose("margin_check", () => runClockOnBuild(plan.config, on, window_cycle_ticks, plan.logger, swings).stability_check.holds, { claim: true });
    if (!holdsOn(windows)) return { check: "as_placed" };
    const groups = new Map<string, string[]>();
    for (const [id, ranges] of windows) {
        const key = ranges.map(range => `${range.start_inclusive}-${range.end_inclusive}`).join(",");
        groups.set(key, [...(groups.get(key) ?? []), id]);
    }
    for (const [key, ids] of groups) {
        for (const ticks of [-MARGIN_SHIFT_TICKS, MARGIN_SHIFT_TICKS]) {
            const moved = new Map(windows);
            for (const id of ids) moved.set(id, shiftedWindows(windows.get(id)!, ticks, window_cycle_ticks));
            if (!holdsOn(moved)) {
                return { check: "shifted", shift_ticks: ticks, windows: key, inserters: ids };
            }
        }
    }
    return null;
}

/**
 * The ways the windows are placed: a window for every start the limit refuses, for the hands only where a surplus hand
 * would be kept, or for the hands only where a surplus hand would be kept and the extra start would leave the taker busy
 * all window cycle (the guard per taker); each with the feeders of a chain staged or compact. A tie in the ranking of their clocks
 * goes to the first in this order; a way that makes the same windows as one before it is not tried again.
 */
const SEPARATE_TRIES: RoundRobinPollingOptions[] = FEEDER_OFFSETS_TICKS.flatMap(feeder_offset => [
    { surplus_guard: false, feeder_offset, share_windows: false },
    { surplus_guard: true, feeder_offset, share_windows: false },
    { surplus_guard: false, per_taker_guard: true, feeder_offset, share_windows: false },
]);

/** The same ways with the windows of the takers that open together made one */
const SHARED_TRIES: RoundRobinPollingOptions[] = SEPARATE_TRIES.map(way => ({ ...way, share_windows: true }));

/** A way of placing the windows whose clock holds with its margin and from every start phase */
interface HoldingWay {
    way: RoundRobinPollingOptions;
    clock: BlueprintGenerationResult;
    /** The plan of the windows, and the takers left open with them: what the per-hand variant is made from */
    planned: RoundRobinPollingPlan;
    left_open: ReadonlyMap<string, AlwaysOnReason>;
}

/** What a grouped hands clock with guarded takers was made from, for its per-hand variant (`perHandWindowsClock`) */
interface PerHandSource {
    made: UnclockedRun;
    options: GenerateClockOptions;
    planned: RoundRobinPollingPlan;
    left_open: ReadonlyMap<string, AlwaysOnReason>;
}

/**
 * The clocks of the grouped hands with guarded takers, by the windows object of the result (spreads of a result keep it), and what
 * each was made from: the variant is made on the plan and with the options of its clock, not on a plan made again. No serialized field.
 */
const per_hand_sources = new WeakMap<object, PerHandSource>();

/**
 * Of the clocks of the ways that hold, the one the selection ranks first (`combineClockAlternativeRuns`): one that gets
 * back from every backpressure loss, then one whose losses could not be tried, then the others; among those the fewest
 * wake-ups a minute, then the fewest windows, then the first tried. The losses are tried in that order, and only until
 * one gets back. On a build with a deadlock risk they do not decide (`rankingOf`) and are not tried. Shared windows are
 * kept only where they get back or could not be tried: null where none is.
 */
export function roundRobinPollingClockRank(entity_registry: Pick<ReadableEntityRegistry, "getAll">, clock: BlueprintGenerationResult): [number, number] {
    const wake_ups = clock.stability_check.as_built?.wake_ups?.wake_ups_per_minute;
    const windows = entity_registry.getAll().filter(Entity.isInserter)
        .reduce((sum, inserter) => sum + (clock.clock_windows[inserter.entity_id.id]?.length ?? 0), 0);
    // to a thousandth, as the selection counts them
    return [wake_ups === undefined ? Number.MAX_SAFE_INTEGER : Math.round(wake_ups * 1000), rankingWindowCount(windows, clock.clock_windows, clock.loop_windows)];
}

function bestHolding(made: UnclockedRun, holding: HoldingWay[], shared: boolean): HoldingWay | null {
    const entity_registry = made.run.entity_registry;
    const ranked = holding.map((held, index) => ({ held, index, rank: roundRobinPollingClockRank(entity_registry, held.clock) }))
        .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.index - b.index)
        .map(it => it.held);
    if (!shared && sharedItemDeadlockRisks(entity_registry).length > 0) return ranked[0] ?? null;
    let untried: HoldingWay | null = null;
    for (const held of ranked) {
        const { disturbance_trial } = disturbanceTrialVerdictOf(made.config, held.clock, made.logger);
        if (disturbance_trial?.survives === true) return held;
        wayEvent(`${wayName(held.way)}${held.way.share_windows ? ", shared" : ""}`, held.clock.simulation_duration.ticks, "dropped",
            reasonOf("loss_trial_one_copy", { tried: disturbance_trial !== null }));
        if (disturbance_trial === null) untried ??= held;
    }
    return untried ?? (shared ? null : ranked[0] ?? null);
}

/**
 * Offers the clock of a way to the per-branch clock as a part (coordinated-sources-parts.ts), whether it holds or not, and the per-hand
 * shape of its windows where it guards takers of more than one hand (`perHandWindows`), whose own count the composition makes.
 * Nothing where no part is wanted.
 */
export function offerWay(name: string, clock: BlueprintGenerationResult, guarded: readonly GuardedTaker[], checked_grouped_replan = false): void {
    if (!partsWanted()) return;
    const window_cycle_ticks = clock.simulation_duration.ticks;
    const always_on = clock.always_on_reasons;
    const offer = checked_grouped_replan ? offerCheckedGroupedPart : offerPart;
    offer({ name, window_cycle_ticks, windows: clock.clock_windows, counted: clock.stability_check.as_built?.wake_ups !== undefined,
        ...(always_on !== undefined && { always_on }) });
    const split = guarded.filter(taker => taker.hands > 1 && clock.clock_windows[taker.inserter_id] !== undefined);
    if (split.length === 0) return;
    const windows = { ...clock.clock_windows };
    for (const taker of split) {
        windows[taker.inserter_id] = Array.from({ length: taker.hands }, (_, j) => (taker.start + j * taker.cycle_ticks) % window_cycle_ticks)
            .sort((a, b) => a - b).map(tick => ({ start: tick, end: tick }));
    }
    offerPart({ name: `${name}, per hand`, window_cycle_ticks, windows, ...(always_on !== undefined && { always_on }) });
}

/** How a way is named in the planning log */
function wayName(way: RoundRobinPollingOptions): string {
    const guard = way.surplus_guard ? " with the surplus guard"
        : way.per_taker_guard !== true ? ""
        : ` with the surplus guard per taker${way.unguarded_sinks === undefined ? "" : ", the takers into the target machines unguarded"}`;
    return `${way.feeder_offset === FEEDER_OFFSETS_TICKS[0] ? "staged" : "compact"}${guard}`;
}

/**
 * The clock of the windows as the generator exports it, checked as a clock with windows of its own is (the clock-only runs
 * from the start phases and the long run): it holds when that check does
 */
export function finishedClock(
    made: UnclockedRun,
    windows: Map<string, OpenRange[]>,
    turns: TurnGroup[],
    options: GenerateClockOptions,
    /** The takers busy the whole window cycle, which the windows leave out */
    left_open: ReadonlyMap<string, AlwaysOnReason>,
    /** A constructed schedule's margins belong to its windows, never to the planning history's windows. */
    constructed?: Pick<BlueprintGenerationResult, "random_margins">,
    /** How far the clock-only check goes, and who is given it (see checkedClock); the whole check by default */
    check: Pick<NonNullable<Parameters<typeof checkedClock>[4]>, "through" | "on_as_built"> & { takt_hands?: boolean } = {},
): BlueprintGenerationResult {
    // the windows carry the room for one hand themselves (see roundRobinPollingWindows); the clock names the belt they are made for
    const exported = clockOfPlan(made, { ...options, lane_hand_room: "always" });
    const belt = clockBeltOf(made.config, made.run.entity_registry, windows);
    const named = { ...exported, ...(constructed === undefined ? {} : { random_margins: constructed.random_margins }), belt, turns };
    const { takt_hands, ...extras } = check;
    const finish = takt_hands === true ? checkedTaktClock : checkedClock;
    const result = finish(made, named, windows, { ...options, verify_as_built: true }, { left_open, ...extras });
    // the check of the plan's run is the same object for every clock made from the plan, and the next clock's check
    // overwrites it: this clock keeps a copy of its own
    return { ...result, stability_check: { ...result.stability_check, holds: result.stability_check.as_built?.holds ?? false } };
}

/**
 * The refusals of `roundRobinPollingClock` that come before it checks anything, in its order: inserters outside the plan,
 * then a fractional window cycle of the plan its windows are made on. Returns that plan (made again for the cycles of
 * `roundRobinPollingCycles` where those are not the plan's own and the config does not set them); throws
 * RoundRobinPollingNotApplicable where the rule refuses the build.
 */
function roundRobinPollingPlanRun(plan: UnclockedRun, options: GenerateClockOptions): UnclockedRun {
    if (plan.run.always_enabled_by_config.size > 0 || plan.run.inserter_clocks.size > 0 || alwaysEnabledInserters(plan.run.entity_registry).length > 0) {
        refuse("the build has inserters outside the plan");
    }
    let made = plan;
    const cycles = roundRobinPollingCycles(plan.run.entity_registry, plan.run.swing_counts, undefined, plan.run.output_cycle_plan.production_rate.exact_setpoint);
    if (cycles !== null && planningPeriodOf(plan.config) === undefined && cycles !== plan.run.recipe_lcm) {
        try {
            const replanned: PlanningConfig = { ...plan.config, overrides: { ...plan.config.overrides, lcm: cycles } };
            made = unclockedRun(replanned, options);
        } catch (error) {
            // This repeat belongs to the grouped windows. Other makers can still use the original plan.
            if (!(error instanceof CodedError) || error.reason.code !== "output_share_limit") throw error;
            refuse(error.message);
        }
    }
    const { duration } = made.run;
    if (duration.exact_ticks && duration.exact_ticks.denominator !== 1) refuse(`not offered on a fractional window cycle (${duration.ticks} ticks)`);
    return made;
}

/**
 * Whether the build has inserters the plan of Round-Robin Polling leaves out, so that `roundRobinPollingPlanRun` refuses it:
 * those the config sets always enabled, those that are always enabled by what they do, and those that get a clock of their own
 * outside the plan (fuel only, a by-product only: `unplannedInserterClocks` gives every one of them a clock where the config
 * sets none always enabled). Arithmetic on the entities only.
 */
export function hasInsertersOutsideRoundRobinPlan(config: Config, entity_registry: ReadableEntityRegistry): boolean {
    return alwaysEnabledByConfig(config).size > 0 || alwaysEnabledInserters(entity_registry).length > 0
        || fuelOnlyInserters(entity_registry).length > 0 || byProductOnlyInserters(entity_registry).length > 0;
}

/**
 * Whether Round-Robin Polling could make this cycle on a shorter whole window cycle than `effective_lcm` cycles give: the
 * cycles of `roundRobinPollingCycles` where the config sets no lcm, on a whole window cycle the long run counts wake-ups of,
 * on a build whose sources, sinks and hands it does not refuse (`roundRobinPollingStructure`, without the hand limit, which
 * the windows it would make decide). False where it refuses before that; arithmetic only, nothing is planned or run.
 * Throws what the arithmetic throws, other than a refusal of the rule.
 */
export function canRoundRobinPollingShorten(config: Config, entity_registry: ReadableEntityRegistry, cycle: OutputCyclePlan, effective_lcm: number): boolean {
    if (planningPeriodOf(config) !== undefined || hasInsertersOutsideRoundRobinPlan(config, entity_registry)) return false;
    const exact = cycle.production_rate.exact_setpoint;
    const rr_cycles = roundRobinPollingCycles(entity_registry, cycle.entity_transfer_map, undefined, exact);
    if (rr_cycles === null || rr_cycles === effective_lcm) return false;
    const rr_period = composedPeriod(cycle.total_duration_ticks, rr_cycles, exact);
    if (rr_period.getDenominator !== 1 || isWakeLessLongRunPeriod(rr_period.toDecimal())) return false;
    const transfers = new Map(Array.from(cycle.entity_transfer_map.entries(), ([entity_id, transfer]) => [entity_id.id, transfer] as const));
    const entities = entity_registry.getAll();
    const drills = entities.filter(Entity.isDrill);
    let chained: boolean;
    try {
        ({ chained } = roundRobinPollingStructure(entity_registry, transfers, rr_cycles, entities.filter(Entity.isInserter), drills, undefined, false));
    } catch (error) {
        if (error instanceof RoundRobinPollingNotApplicable) return false;
        throw error;
    }
    // a chain of machines with drills, and a drill outside the plan's hands, are refused when the windows are made
    if (chained && drills.length > 0) return false;
    if (!chained && drills.some(drill => !transfers.has(drill.entity_id.id))) return false;
    return true;
}

/**
 * Whether `roundRobinPollingClock` refuses the plan before it checks any clock (`roundRobinPollingPlanRun`), so that it
 * returns null. Runs at most the planning run of the refusal, never a check, and logs nothing of its own.
 */
export function roundRobinPollingRefusedBeforeAnyCheck(plan: UnclockedRun, options: GenerateClockOptions = {}): boolean {
    try {
        roundRobinPollingPlanRun(plan, options);
        return false;
    } catch (error) {
        if (error instanceof RoundRobinPollingNotApplicable) return true;
        throw error;
    }
}

/**
 * The clock of a plan with the windows of roundRobinPollingWindows, checked as a clock with windows of its own is: by the
 * clock-only runs from the start phases and the long run, and by the margin of `holdsWithMargin`. The plan is made again
 * for the cycles of `roundRobinPollingCycles` where those are not its own and the config does not set them. The windows are
 * made in every way of SEPARATE_TRIES, or of SHARED_TRIES where `options.shared_windows` asks for the windows to be
 * shared (those that make the same windows are one; a way with the guard per taker that holds and does not get back from a
 * loss is made once more, next, with the takers into the machines the target is counted at unguarded), and of those that hold
 * with their margin and from every start
 * phase the clock is the one `bestHolding` ranks first; where none holds from every start, the first that holds with its
 * margin. Null where the rule does not apply to the build. The Takt fallback checks its planning reference and the
 * final grouped windows against the item allowance. The final grouped windows have their own hold check.
 */
export function roundRobinPollingClock(
    plan: UnclockedRun,
    options: GenerateClockOptions = {},
    rejected_reference?: TaktOutputHandsError,
): BlueprintGenerationResult | null {
    let made = plan;
    let finished: BlueprintGenerationResult | null = null;
    let kept: HoldingWay | null = null;
    const holding: HoldingWay[] = [];
    const reasons: string[] = [];
    try {
        made = roundRobinPollingPlanRun(plan, options);
        const takt_hands = options.takt_window_room !== undefined && taktOutputHandsApply(made);
        if (takt_hands) {
            if (made === plan && rejected_reference !== undefined) throw rejected_reference;
            checkTaktPlanningHands(made);
        }
        const { entity_registry, swing_counts, recipe_lcm, duration } = made.run;
        const tried = new Set<string>();
        const drops = dropTieBreak(made.config, duration.ticks);
        const losses_decide = options.shared_windows === true || sharedItemDeadlockRisks(entity_registry).length === 0;
        const target_machines = new Set(targetMachinesOf(targetItemOf(made.config.setpoint), entity_registry)
            .map(machine => machine.entity_id.id));
        const ways = [...(options.shared_windows === true ? SHARED_TRIES : SEPARATE_TRIES)];
        for (let index = 0; index < ways.length; index++) {
            const way = ways[index];
            let planned: RoundRobinPollingPlan;
            try {
                planned = roundRobinPollingPlan(entity_registry, swing_counts, recipe_lcm, duration.ticks,
                    way, drops, undefined, line => plan.logger.log(`Round-Robin Polling: ${line}`));
            } catch (error) {
                // a turn without room is this way's: another way may place the turns with room
                if (!(error instanceof TurnWithoutRoom)) throw error;
                reasons.push(error.message);
                continue;
            }
            const { windows, turns, busy } = planned;
            const left_open = new Map<string, AlwaysOnReason>(busy.map(id => [id, { kind: "full-duty-cycle", window_cycle_ticks: duration.ticks }]));
            const key = JSON.stringify(Array.from(windows, ([id, ranges]) => [id, ranges.map(range => [range.start_inclusive, range.end_inclusive])]));
            if (tried.has(key)) continue;
            tried.add(key);
            const unmoved = marginFailureOf(made, windows, duration.ticks);
            if (unmoved !== null) {
                wayEvent(`${wayName(way)}${way.share_windows ? ", shared" : ""}`, duration.ticks, "refused", marginReasonOf(unmoved));
                reasons.push(marginText(unmoved));
                continue;
            }
            // the margin runs start from the cold start only: the clock has to hold from the other start phases too
            let clock_of_windows: BlueprintGenerationResult;
            try {
                clock_of_windows = finishedClock(made, windows, turns, options, left_open, undefined, { takt_hands });
            } catch (error) {
                if (!(error instanceof TaktOutputHandsError)) throw error;
                wayEvent(wayName(way), duration.ticks, "refused", error.reason);
                reasons.push(error.message);
                continue;
            }
            offerWay(`${wayName(way)}${way.share_windows ? ", shared" : ""}`, clock_of_windows, planned.guarded, takt_hands && made !== plan);
            if (clock_of_windows.stability_check.holds) {
                holding.push({ way, clock: clock_of_windows, planned, left_open });
                // the guard per taker that holds and does not get back from a loss is remade once, right after it, with the takers into
                // the machines the target is counted at enabled as before; no other remake and no search (DESIGN 3.1, R-busy)
                if (way.per_taker_guard === true && way.unguarded_sinks === undefined && losses_decide
                    && disturbanceTrialVerdictOf(made.config, clock_of_windows, made.logger).disturbance_trial?.survives === false) {
                    ways.splice(index + 1, 0, { ...way, unguarded_sinks: target_machines });
                }
                continue;
            }
            reasons.push(`the ${way.share_windows ? "shared " : ""}enable windows ${key} do not hold from every start`);
            // shared windows are kept only if they hold
            if (!way.share_windows) finished ??= clock_of_windows;
        }
        if (holding.length > 0) {
            const best = bestHolding(made, holding, options.shared_windows === true);
            plan.logger.log(`Round-Robin Polling: ${holding.map(it => `${wayName(it.way)} holds at ${it.clock.stability_check.as_built?.wake_ups?.wake_ups_per_minute ?? "?"} wakeups a minute`).join(", ")}; `
                + (best === null ? "none goes back to its rate by itself after every supply stop and output blockage" : `kept ${wayName(best.way)}`));
            kept = best;
            finished = best?.clock ?? finished;
            if (finished === null) reasons.push("no shared enable windows that hold let the clock go back to its rate by itself after every supply stop and output blockage");
        }
        if (finished === null) refuse(reasons.join("; "));
    } catch (error) {
        if (error instanceof RoundRobinPollingNotApplicable) {
            plan.logger.log(`Round-Robin Polling does not apply: ${error.message}`);
            return null;
        }
        throw error;
    }
    const guarded_takers = options.shared_windows === true ? [] : kept?.planned.guarded ?? [];
    const result: BlueprintGenerationResult = { ...finished!, round_robin_polling: { shared_windows: options.shared_windows === true,
        ...(kept?.planned.hands_rounded_up === true && { harmonic_window_cycle: true as const }),
        ...(guarded_takers.length > 0 && { guarded_takers }) } };
    if (guarded_takers.length > 0) per_hand_sources.set(result.clock_windows, { made, options, planned: kept!.planned, left_open: kept!.left_open });
    return result;
}

/**
 * The windows of a grouped hands clock with each guarded taker's one span (`guarded_takers`) split into a window of one tick at
 * each pick, `start + j x cycle` for j = 0 to hands - 1 (DESIGN 3.1, R-busy, the per-hand shape); every other window as it is. A
 * taker of one hand has nothing to split: its window of two ticks stays.
 */
export function perHandWindows(windows: ReadonlyMap<string, OpenRange[]>, guarded: readonly GuardedTaker[], window_cycle_ticks: number): Map<string, OpenRange[]> {
    const split = new Map(windows);
    for (const taker of guarded.filter(it => it.hands > 1)) {
        const ticks = Array.from({ length: taker.hands }, (_, j) => (taker.start + j * taker.cycle_ticks) % window_cycle_ticks).sort((a, b) => a - b);
        split.set(taker.inserter_id, ticks.map(tick => OpenRange.from(tick, tick)));
    }
    return split;
}

/**
 * The per-hand variant of a grouped hands clock with guarded takers (`perHandWindows`), on the plan and with the options its clock
 * was made with, checked as the clock is: the margin of `holdsWithMargin`, then the clock-only runs from the start phases and the
 * long run. Null for a clock with no guarded taker of more than one hand, or not made by `roundRobinPollingClock` here; throws where the
 * windows do not hold with their margin.
 */
export function perHandWindowsClock(clock: BlueprintGenerationResult): BlueprintGenerationResult | null {
    const source = per_hand_sources.get(clock.clock_windows);
    const guarded = clock.round_robin_polling?.guarded_takers;
    if (source === undefined || guarded === undefined || !guarded.some(it => it.hands > 1)) return null;
    const { made, options, planned, left_open } = source;
    const window_cycle_ticks = made.run.duration.ticks;
    const windows = perHandWindows(planned.windows, guarded, window_cycle_ticks);
    const unmoved = holdsWithMargin(made, windows, window_cycle_ticks);
    if (unmoved !== null) throw new RoundRobinPollingNotApplicable(`the per-hand enable windows: ${unmoved}`);
    const per_hand = finishedClock(made, windows, planned.turns, options, left_open, undefined,
        { takt_hands: options.takt_window_room !== undefined && options.shared_windows !== true });
    made.logger.log(`Round-Robin Polling, one enable window a swing: ${per_hand.stability_check.holds ? "holds" : "does not hold"} at `
        + `${per_hand.stability_check.as_built?.wake_ups?.wake_ups_per_minute ?? "?"} wakeups a minute`);
    return { ...per_hand, round_robin_polling: { shared_windows: false, ...(planned.hands_rounded_up && { harmonic_window_cycle: true as const }) } };
}
