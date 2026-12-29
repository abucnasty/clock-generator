import type { ItemMap, ItemRef } from '../../data/item-ref';
import { FactorioInserterState } from '../../state/factorio-state-names';
import type { ItemStockSeries } from './machine-stock';

/**
 * The wake-up lists of the game, and what they cost a build (GOALS.md, goal 2).
 *
 * An inserter with nothing to move goes to sleep on the wake-up list of the machine it waits on. A machine wakes the
 * inserters that put into it when it starts a craft, and the inserters that take from it when it finishes a craft or
 * pays out a productivity bar (`wakeUps` below). A woken inserter looks for something to move, finds nothing or a
 * little, and goes back to sleep: with the debug option `show-wakeup-lists` the yellow line from the
 * inserter to the machine flickers. An inserter that the game updates while the clock has switched it off goes on no
 * list (once a full hand is dropped and its arm is back), and no alarm reaches it until the clock switches it on. But a
 * switch-off sends no alarm: an inserter that the clock switches off while it is in sleep stays on its wakeup list, and
 * the next alarm still gives it a wakeup, in which it finds that it is disabled (a ghost wakeup, which the rule
 * "kept-lists" counts: `countKeptLists`). A wake-up
 * is one such waking, and what a clock is there to spare a build.
 *
 * The game does not let a mod read its wake-up lists, so they are worked out here from what it does show: the state
 * of each inserter, which names what it waits for, and the products each machine has finished. The same working out
 * serves a simulated run and a recording of the game.
 */

/** The end of an inserter whose machine or container wakes it, or at the source its belt */
export type WatchedEnd = "source" | "sink";


/**
 * The list an inserter sleeps on, by the state the game shows for it while it waits: on the machine it takes from
 * while it waits for items, on the machine it puts into while it waits for space, and at a container in the same way. Any
 * other state is on no list.
 *
 * The rule "kept-lists" (`countKeptLists`) also counts the input list of a machine an inserter waiting for items puts
 * into, which wakes it in the game (agricultural science).
 */
export const WATCHED_END: Readonly<Record<string, WatchedEnd | undefined>> = {
    [FactorioInserterState.WAITING_FOR_SOURCE_ITEMS]: "source",
    [FactorioInserterState.WAITING_FOR_MORE_ITEMS]: "source",
    [FactorioInserterState.WAITING_FOR_SPACE_IN_DESTINATION]: "sink",
};


/** An inserter of a run, with the machines at its ends */
export interface WatchingInserter {
    inserter_id: string;
    /** The machine it takes from; null when it takes from a belt or a chest */
    source_machine_id: string | null;
    /** The machine it puts into; null when it puts onto a belt or into a chest */
    sink_machine_id: string | null;
    /**
     * The machines that place their results themselves into the chest it takes from (that chest is their result
     * target): the placings of each wake it while it waits there for items. Absent for any other source.
     */
    source_placer_ids?: readonly string[];
    /** The machines that place their results themselves into the container it puts into: read where each drop there wakes all */
    sink_placer_ids?: readonly string[];
    /**
     * The container it takes from and the one it puts into, where that can run empty or full (a chest, a vehicle, a wagon
     * or a silo, no infinity chest): the other inserters at a container wake it by their takes and drops there. Null or
     * absent for any other end.
     */
    source_container_id?: string | null;
    sink_container_id?: string | null;
    /** Whether each take and each drop there wakes all that wait (`wakesAllThatWait`). Absent: a drop wakes those that wait for items, a take those that wait for room */
    source_container_wakes_all?: boolean;
    sink_container_wakes_all?: boolean;
    /** The items that drills put so far into the container it takes from, after each tick. Absent where none does, or where it is not known */
    drill_drops?: readonly number[];
    /** The same of the container it puts into: read where each drop there wakes all */
    sink_drill_drops?: readonly number[];
    /**
     * After each tick, whether its hand is empty and the container it puts into has no room for anything it carries. It waits
     * there for room then, also where it is shown working on its way back or waiting for source items, as at a full car, wagon
     * or rocket silo (tests/game/mechanics/waiting-loaders/README.md). Absent where its state shows the wait, where it takes
     * from no container, and in a recording of the game: its state is read then
     */
    waits_for_room?: readonly boolean[];
    /** Its place in the order in which the inserters are wired to their deciders, 0 the first (see InserterHandSeries). Absent where it is not known */
    decider_build_order?: number;
    /** Its place among the members of the simulator's update list (see InserterHandSeries). Absent on a recording of the game */
    scheduler_place?: number;
    /** The state the game shows for it after each tick (`defines.entity_status`) */
    states: readonly string[];
    /**
 * Items in its hand after each tick, and the ticks its arm is away swinging back after a drop that empties the hand
 * (`returnTicksOf`): with both, it is not on a list in those ticks, whatever state the game shows (see `armAway`).
 * Without them every waiting state counts, as.
 */
    held?: readonly number[];
    return_ticks?: number;
    /**
     * The item in its hand after each tick, "" while empty, and the most its hand holds of an item: with `held` and the
     * outputs of the machine it takes from (`WatchedMachine.outputs`), what the rule "kept-lists" reads a sleep inside a
     * tick from (`countKeptLists`).
     */
    held_item?: readonly (ItemRef | null)[];
    handSizeOf?: (item_name: ItemRef) => number;
    /**
 * For an inserter that drops on a belt: per tick, whether the lane had room for a stack at its drop spot when it was
 * updated in the tick. A part hand goes to sleep only with room there, and stays on the update list without (Factorio
 * 80 of 80 such takes of a stack inserter with room, none of 50 without). Absent: room.
 */
    drop_room?: readonly boolean[];
    /**
     * For an inserter that takes from a belt: the belt lines it takes from, with the inserters whose takes move each
     * (`BeltLineTakers`). Under the rule "kept-lists" an inserter shown waiting for items there goes to sleep only while
     * every one of them is still, and the first step of either wakes it. Absent: on a list nothing wakes.
     */
    belt_lines?: readonly BeltLineTakers[];
}


/**
 * A belt line an inserter takes from, and the inserters whose takes move it. A take that empties a stack leaves a gap of
 * one stack (64 units of 1/256 tile) that the line closes at its speed: the line is moving from the take on, and stops in
 * the first tick after the gap is closed (simulation `BeltLineMotion`; 9,658 of 9,658 ticks of line movement on a
 * backed-up turbo belt in Factorio). Worked out from the takers' recorded hands: a rise of the hand empties its whole
 * stacks, and a part of a stack leaves the rest standing until a later take of that rest empties it.
 */
export interface BeltLineTakers {
    line_id: string;
    /** Units of 1/256 tile the line moves a tick: 8, 16, 24 or 32 */
    speed: number;
    /** Items in a stack on the line */
    stack_size: number;
    /** The item on the line: a take of another item is one from the other line of the belt. Null or absent: any take counts */
    item?: ItemRef | null;
    /** The inserters that take from this line */
    takers: readonly string[];
    /** Whether the line flows on without a stop: it is taken as moving in every tick, whatever is taken from it */
    flows?: boolean;
}


export interface WatchedMachine {
    machine_id: string;
    /** Crafts finished and productivity bars paid out so far, after each tick: what alarms the inserters that take from it */
    products_finished: readonly number[];
    /**
 * The machine truly started a craft in the tick (consumed its ingredients), per tick: what alarms the inserters that
 * put into it (docs/mechanics D7 a1: a payout wakes no input). From the simulator's own count, or worked out from a
 * recording. Absent when it cannot be known: the rises of `products_finished` then stand in,
 * and the machine is named in `true_starts_unknown`.
 */
    true_starts?: readonly boolean[];
    /**
     * Results placed so far where inserters take them, after each tick, for a machine that places its results itself
     * (rule 18): into its result target, else into its own output. What alarms the inserters that take them, in place of
     * `products_finished`: a craft that gives no result wakes none of them (recorded on a recycler on scrap). Absent for
     * any other machine.
     */
    results_placed?: readonly number[];
    /** Items of each result in its output after each tick: read by the rule "kept-lists" (see `countKeptLists`) */
    outputs?: readonly ItemStockSeries[];
    /**
     * Per tick, whether its burner took a fuel item from its fuel slot: alarms the inserters that put into it, under the
     * rule "kept-lists" (`countKeptLists`). Absent for a machine that burns no fuel, or where it is not known.
     */
    fuel_taken?: readonly boolean[];
    /**
     * Per tick, whether an inserter put fuel into its fuel slot: alarms the inserters that take from it, under the rule
     * "kept-lists". Absent where it is not known.
     */
    fuel_put_in?: readonly boolean[];
}


/**
 * Why a machine's alarm, in a tick the game shows the inserter waiting on its list, is not counted as a wake-up: the
 * arm is still swinging back from a drop that emptied its hand ("arm away"), so it is not asleep on the list
 */
export type UncountedWake = "arm away";


export interface InserterWakeUps {
    inserter_id: string;
    /** Times a machine, a container or a belt it slept at woke it, a minute: `input_wake_ups_per_minute` and `output_wake_ups_per_minute` */
    wake_ups_per_minute: number;
    /** The wake-ups from the list of the machine (it was woken as an input of that machine) or the container it puts into, a minute */
    input_wake_ups_per_minute: number;
    /** The wake-ups from the list of the machine, the container or the belt it takes from, a minute */
    output_wake_ups_per_minute: number;
    /** Alarms in ticks it showed a waiting state that are not counted as wake-ups, a minute, by why (see UncountedWake) */
    uncounted_per_minute: Record<UncountedWake, number>;
    /** Times the machines and containers at its ends woke their lists and the belt it takes from began to move, a minute: the most it could be woken */
    alarms_per_minute: number;
    /** Share of the ticks the game shows it as enabled */
    enabled_share: number;
    /** Share of the ticks it was enabled and asleep on a list */
    waiting_share: number;
}


export interface WakeUps {
    /** Ticks the count covers */
    ticks: number;
    /** Sum over the inserters, a minute */
    wake_ups_per_minute: number;
    /** Sum over the inserters of the alarms not counted, a minute, by why */
    uncounted_per_minute: Record<UncountedWake, number>;
    inserters: InserterWakeUps[];
    /** Machines without `true_starts`, whose finishes and payouts alarmed their sink lists instead */
    true_starts_unknown: string[];
}


export const TICKS_PER_MINUTE = 3600;


/**
 * The ticks, from the one in which a drop empties its hand, after which an inserter's arm is still away: the drop tick
 * and the turn back, `rotation_ticks` (the simulator's ticks a turn, inserter-spec.ts) and one, which is
 * ceil(0.5 / rotation speed) - 1 of the game data: 4 for the legendary stack inserter, which drops in tick d, turns
 * back in d + 1 to d + 3 and picks up again from d + 4. The game shows "waiting for space" on such an arm when the
 * machine it dropped into is full, and it is on no list (the circuit export build's takers in the game read W W W W F F F W).
 */
export function returnTicksOf(rotation_ticks: number): number {
    return rotation_ticks + 1;
}


/**
 * Whether the arm is away after `tick`: within `return_ticks` of the latest tick at or before it in which the hand fell
 * to empty. A hand that falls but stays above empty (a part hand dropped) waits where it is, and is not away.
 */
export function armAwayOf(held: readonly number[] | undefined, return_ticks: number | undefined): (tick: number) => boolean {
    if (held === undefined || held.length === 0 || return_ticks === undefined || return_ticks <= 0) {
        return () => false;
    }
    let emptied = -Infinity;
    let scanned = 0;
    // called with ticks in rising order
    return tick => {
        for (; scanned <= tick && scanned < held.length; scanned++) {
            if (scanned > 0 && held[scanned] === 0 && held[scanned - 1] > 0) {
                emptied = scanned;
            }
        }
        return tick - emptied < return_ticks;
    };
}


/** The lists an inserter sleeps on under the rule "kept-lists", as bits */
export const ON_SOURCE = 1;

export const ON_SINK = 2;

/** A list nothing here alarms: that of a container that never runs empty, or of a belt whose lines are not known (the inserter is asleep) */
export const ON_OTHER = 4;

/**
 * The lists of a container: of the one it takes from, which a drop there alarms, and of the one it puts into, which a take
 * alarms. At a car and at a tank each take and each drop alarms both (`source_container_wakes_all`)
 */
export const ON_SOURCE_CONTAINER = 8;

export const ON_SINK_CONTAINER = 16;

/** The lists of the lines of the belt it takes from, which the first step of either line alarms */
export const ON_BELT = 32;


/** What `WATCHED_END` names for a state, as a class: no list, the source's, the sink's, or another value it holds */
export const WATCHED_NONE = 0;

export const WATCHED_SOURCE = 1;

export const WATCHED_SINK = 2;

const WATCHED_OTHER = 3;


export function watchedClassOf(state: string): number {
    const end = WATCHED_END[state];
    return end === undefined ? WATCHED_NONE : end === "source" ? WATCHED_SOURCE : end === "sink" ? WATCHED_SINK : WATCHED_OTHER;
}


/**
 * What the rule "kept-lists" reads of one inserter tick by tick, worked out once a call (`preparedOf`) for both passes:
 * each tick from 0 to the end of the count
 */
export interface PreparedInserter {
    /** 1 where its state is the clock's switch-off */
    readonly off: Uint8Array;
    /** The class of its state (`watchedClassOf`) */
    readonly watched: Uint8Array;
    /** The end it waits at, as the rule reads it: `watched`, but the sink's class where it waits for room without showing it (`waits_for_room`) */
    readonly waits: Uint8Array;
    /** 1 where another inserter that takes from the machine it puts into took (that one's hand rose) */
    readonly taken_by: Uint8Array;
    /** 1 where another inserter took from the container it puts into, or put into it where that wakes all; null where it puts into none */
    readonly sink_changed: Uint8Array | null;
    /** 1 where another inserter put into the container it takes from, or took from it where that wakes all; null where it takes from none */
    readonly source_changed: Uint8Array | null;
    /** 1 where a drill put into the container it takes from; null where none does */
    readonly drill_dropped: Uint8Array | null;
    /** 1 where a drill put into the container it puts into, where that wakes all; null where none does */
    readonly sink_drill_dropped: Uint8Array | null;
    /**
     * Each tick of its hand: the latest tick at or before it in which the hand fell to empty, -1 where none (what
     * `armAwayOf` reads); null where its arm is never away (no hand or no turn back)
     */
    readonly emptied: Int32Array | null;
    /** 1 where a belt line it takes from is moving after the belt's part of the tick; null where it takes from none that is known */
    readonly belt_moving: Uint8Array | null;
    /** The most its hand holds of each item, as `hand_size_of` gave it */
    readonly hand_sizes: ItemMap<number>;
}


/** The hand of an inserter after each tick: how many items, and which; and the most it holds of an item */
export interface TakerHand {
    readonly held: readonly number[];
    readonly held_item?: readonly (ItemRef | null)[];
    readonly handSizeOf?: (item_name: ItemRef) => number;
}


/** What alarms each machine's two lists in a tick, under the rule "kept-lists" (`keptListsAlarms`) */
export interface KeptListsAlarms {
    /** The ticks the alarms below are worked out for: 0 to this one, less one */
    readonly to_tick: number;
    /** Alarms of the machine's input list in the machine's part of the tick, 1 a tick: a craft start, a fuel item taken */
    readonly input: ReadonlyMap<string, Uint8Array>;
    /** Alarms of the machine's input list by an inserter's take from its output, the inserter that took it apart */
    readonly taken: ReadonlyMap<string, readonly { inserter_id: string; held: readonly number[]; decider_build_order?: number; scheduler_place?: number }[]>;
    /** Alarms of the machine's output list in the machine's part of the tick, 1 a tick: a result placed (a finish or a payout) */
    readonly output: ReadonlyMap<string, Uint8Array>;
    /** Alarms of the machine's output list by an inserter putting fuel in */
    readonly fuel_put_in: ReadonlyMap<string, readonly boolean[]>;
    /** The inserters that put into each machine: a fall of a hand in a tick fuel was put in is the one that put it */
    readonly feeders: ReadonlyMap<string, readonly { inserter_id: string; held: readonly number[]; decider_build_order?: number; scheduler_place?: number }[]>;
    /** The inserters that take from each container, and those that put into it */
    readonly container_takers: ReadonlyMap<string, readonly { inserter_id: string; held: readonly number[]; held_item?: readonly (ItemRef | null)[] }[]>;
    readonly container_feeders: ReadonlyMap<string, readonly { inserter_id: string; held: readonly number[]; held_item?: readonly (ItemRef | null)[] }[]>;
    /** Items in each machine's output after each tick */
    readonly outputs: ReadonlyMap<string, readonly ItemStockSeries[]>;
    /**
     * Per inserter, the tick it last joined the update list, after each tick (a first pass of the rule): the game updates
     * the latest joined first, so a take by an inserter that joined before another is made after that one's update
     */
    joined?: ReadonlyMap<string, Int32Array>;
    /** The keys of `joined` for a switch-on in a tick that also switches on an inserter whose place in the order of the wires is not known: the simulator sorts none of them by the wires */
    unsorted?: ReadonlySet<number>;
    /** Every inserter's hand after each tick: the takes that move the belt lines (`BeltLineTakers`) */
    readonly hands: ReadonlyMap<string, TakerHand>;
    /**
     * Per belt line, worked out once: whether it is moving in each tick after the belt's part of it (`lineMovingOf`), and per
     * taker with a recorded hand the stacks it emptied in each tick (`stacksEmptied`)
     */
    readonly line_runs: Map<string, { readonly moving: Uint8Array; readonly emptied: ReadonlyMap<string, Uint8Array> }>;
    /** Per inserter, what the rule reads of it (`preparedOf`), worked out once */
    readonly prepared: Map<WatchingInserter, PreparedInserter>;
}
