import { ItemMap, sameItem, type ItemRef } from '../../data/item-ref';
import { FactorioInserterState } from '../../state/factorio-state-names';
import { stockSeriesOf, type StockRecording } from './machine-stock';
import { leavesUnsorted, switchedOnFirst, switchOnPlacesOf } from './switch-on-order';
import { ON_BELT, ON_OTHER, ON_SINK, ON_SINK_CONTAINER, ON_SOURCE, ON_SOURCE_CONTAINER, TICKS_PER_MINUTE, WATCHED_NONE, WATCHED_SINK, WATCHED_SOURCE, watchedClassOf } from './wake-ups-types';
import type { BeltLineTakers, KeptListsAlarms, PreparedInserter, TakerHand, WakeUps, WatchedEnd, WatchedMachine, WatchingInserter } from './wake-ups-types';

/** What the rule reads of an inserter tick by tick (`PreparedInserter`), worked out at its first count of the call */
function preparedOf(inserter: WatchingInserter, alarms: KeptListsAlarms): PreparedInserter {
    const kept = alarms.prepared.get(inserter);
    if (kept !== undefined) return kept;
    const OFF = FactorioInserterState.DISABLED_BY_CONTROL_BEHAVIOR;
    const { states } = inserter;
    const length = Math.max(1, alarms.to_tick);
    const off = new Uint8Array(length);
    const watched = new Uint8Array(length);
    // a state is looked up once a run of the same text (a stock holds runs of one text: a dozen ticks on the average)
    let run_state: string | undefined, run_off = 0, run_watched = WATCHED_NONE;
    for (let tick = 0; tick < length; tick++) {
        const state = states[tick];
        if (tick === 0 || state !== run_state) {
            run_state = state;
            run_off = state === OFF ? 1 : 0;
            run_watched = watchedClassOf(state);
        }
        off[tick] = run_off;
        watched[tick] = run_watched;
    }
    const { waits_for_room } = inserter;
    const waits = waits_for_room === undefined ? watched : watched.map((end, tick) => waits_for_room[tick] && off[tick] !== 1 ? WATCHED_SINK : end);
    /** The ticks in which the hand of another inserter of the list grew (1) or fell (-1) */
    const handsMoved = (hands: Hands | undefined, by: 1 | -1): Uint8Array => {
        const moved = new Uint8Array(length);
        for (const it of hands ?? []) {
            if (it.inserter_id === inserter.inserter_id) continue;
            const hand = it.held;
            for (let tick = 1; tick < alarms.to_tick; tick++) {
                if ((hand[tick] - hand[tick - 1]) * by > 0) moved[tick] = 1;
            }
        }
        return moved;
    };
    const { sink_machine_id: sink, source_container_id, sink_container_id, source_container_wakes_all, sink_container_wakes_all } = inserter;
    const taken_by = handsMoved(sink === null ? undefined : alarms.taken.get(sink), 1);
    const eitherOf = (one: Uint8Array, other: Uint8Array | null) => other === null ? one : one.map((moved, tick) => moved | other[tick]);
    const takesAt = (container: string) => handsMoved(alarms.container_takers.get(container), 1), dropsAt = (container: string) => handsMoved(alarms.container_feeders.get(container), -1);
    const sink_changed = sink_container_id ? eitherOf(takesAt(sink_container_id), sink_container_wakes_all ? dropsAt(sink_container_id) : null) : null;
    const source_changed = source_container_id ? eitherOf(dropsAt(source_container_id), source_container_wakes_all ? takesAt(source_container_id) : null) : null;
    const drillDropped = (drops: readonly number[] | undefined) => drops === undefined ? null
        : Uint8Array.from({ length }, (_, tick) => tick > 0 && drops[tick] > drops[tick - 1] ? 1 : 0);
    const drill_dropped = source_container_id ? drillDropped(inserter.drill_drops) : null;
    const sink_drill_dropped = sink_container_id && sink_container_wakes_all ? drillDropped(inserter.sink_drill_drops) : null;
    const { held, return_ticks } = inserter;
    let emptied: Int32Array | null = null;
    if (!(held === undefined || held.length === 0 || return_ticks === undefined || return_ticks <= 0)) {
        emptied = new Int32Array(held.length);
        let last = -1;
        for (let tick = 0; tick < held.length; tick++) {
            if (tick > 0 && held[tick] === 0 && held[tick - 1] > 0) last = tick;
            emptied[tick] = last;
        }
    }
    const lines = (inserter.belt_lines ?? []).map(line => {
        let run = alarms.line_runs.get(line.line_id);
        if (run === undefined) {
            const emptied = new Map(line.takers.flatMap(id => {
                const hand = alarms.hands.get(id);
                return hand === undefined ? [] : [[id, stacksEmptied(line, hand, alarms.to_tick)] as const];
            }));
            alarms.line_runs.set(line.line_id, run = { emptied, moving: lineMovingOf(line, [...emptied.values()], alarms.to_tick) });
        }
        return run.moving;
    });
    const belt_moving = lines.length === 0 ? null : lines.reduce(eitherOf);
    const prepared: PreparedInserter = { off, watched, waits, taken_by, sink_changed, source_changed, drill_dropped, sink_drill_dropped, emptied, belt_moving, hand_sizes: new ItemMap() };
    alarms.prepared.set(inserter, prepared);
    return prepared;
}


/**
 * The stacks of a belt line that a hand emptied, per tick. A take of less than a stack leaves the rest standing, and the take of
 * that rest empties the stack. A take that leaves room in the hand emptied its stack too, also a rest from before the recording.
 * Which stack another take is from the hand does not say: it is taken to be the rest of just that size which this inserter
 * left, else the last one it left that has more, else a whole stack. A take of another item is one from the other line
 */
function stacksEmptied(line: BeltLineTakers, { held, held_item, handSizeOf }: TakerHand, to_tick: number): Uint8Array {
    const emptied = new Uint8Array(Math.max(1, to_tick));
    const rests: number[] = [];
    for (let tick = 1; tick < to_tick; tick++) {
        const taken = held[tick] - held[tick - 1];
        if (!(taken > 0)) continue;
        const item = held_item?.[tick];
        if (line.item != null && item != null && !sameItem(line.item, item)) continue;
        emptied[tick] = Math.floor(taken / line.stack_size);
        const part = taken % line.stack_size;
        if (part === 0) continue;
        let at = rests.lastIndexOf(part);
        if (at < 0 && item != null && handSizeOf !== undefined && held[tick] < handSizeOf(item)) {
            // a rest not known here, so the ones known are not to be trusted
            rests.length = 0;
            emptied[tick]++;
            continue;
        }
        if (at < 0) {
            at = rests.length - 1;
            while (at >= 0 && rests[at] < part) at--;
        }
        if (at < 0) rests.push(line.stack_size - part);
        else if ((rests[at] -= part) === 0) {
            rests.splice(at, 1);
            emptied[tick]++;
        }
    }
    return emptied;
}


/**
 * Whether a belt line is moving in each tick after the belt's part of it, before the inserters: a moving line closes its
 * gap by its speed, and stops in the first tick no gap is left; the stacks `emptied` in a tick then add a stack of gap each, so
 * the first step comes in the tick after a stack is emptied. A line that flows moves in every tick
 */
function lineMovingOf(line: BeltLineTakers, emptied: readonly Uint8Array[], to_tick: number): Uint8Array {
    const moving = new Uint8Array(Math.max(1, to_tick));
    if (line.flows) return moving.fill(1);
    let gap = 0, linked = false;
    for (let tick = 1; tick < to_tick; tick++) {
        if (linked) {
            if (gap > 0) gap = Math.max(0, gap - line.speed);
            else linked = false;
        }
        moving[tick] = linked ? 1 : 0;
        for (const stacks of emptied) {
            if (stacks[tick] > 0) {
                gap += 64 * stacks[tick];
                linked = true;
            }
        }
    }
    return moving;
}

type Hands = readonly { inserter_id: string; held: readonly number[]; held_item?: readonly (ItemRef | null)[]; decider_build_order?: number; scheduler_place?: number }[];

/** The inserters with a recorded hand by what stands at one of their ends */
function handsAt(inserters: readonly WatchingInserter[], endOf: (inserter: WatchingInserter) => string | null | undefined): Map<string, Hands> {
    const hands = new Map<string, Hands[number][]>();
    for (const inserter of inserters) {
        const end = endOf(inserter);
        if (!end || inserter.held === undefined) continue;
        const list = hands.get(end) ?? [];
        list.push({ inserter_id: inserter.inserter_id, held: inserter.held, held_item: inserter.held_item, ...switchOnPlacesOf(inserter) });
        hands.set(end, list);
    }
    return hands;
}


function keptListsAlarms(inserters: readonly WatchingInserter[], machines: readonly WatchedMachine[], to_tick: number): KeptListsAlarms {
    const input = new Map<string, Uint8Array>();
    const output = new Map<string, Uint8Array>();
    const fuel_put_in = new Map<string, readonly boolean[]>();
    const length = Math.max(1, to_tick);
    for (const machine of machines) {
        const id = machine.machine_id;
        const starts = machine.true_starts;
        const fuel = machine.fuel_taken;
        // without true starts its finishes and payouts stand in
        const results = machine.products_finished;
        const placings = machine.results_placed ?? results;
        const input_alarms = new Uint8Array(length);
        const output_alarms = new Uint8Array(length);
        for (let tick = 1; tick < to_tick; tick++) {
            const start = starts !== undefined ? starts[tick] : results[tick] > results[tick - 1];
            input_alarms[tick] = (fuel === undefined ? start : start || fuel[tick]) ? 1 : 0;
            output_alarms[tick] = placings[tick] > placings[tick - 1] ? 1 : 0;
        }
        input.set(id, input_alarms);
        output.set(id, output_alarms);
        if (machine.fuel_put_in !== undefined) {
            fuel_put_in.set(id, machine.fuel_put_in);
        }
    }
    const taken = handsAt(inserters, it => it.source_machine_id), feeders = handsAt(inserters, it => it.sink_machine_id);
    const container_takers = handsAt(inserters, it => it.source_container_id), container_feeders = handsAt(inserters, it => it.sink_container_id);
    const outputs = new Map(machines.flatMap(machine => machine.outputs === undefined ? [] : [[machine.machine_id, machine.outputs] as const]));
    const hands = new Map(inserters.flatMap(inserter => inserter.held === undefined ? [] : [[inserter.inserter_id, { held: inserter.held, held_item: inserter.held_item, handSizeOf: inserter.handSizeOf }] as const]));
    return { to_tick, input, taken, output, fuel_put_in, feeders, container_takers, container_feeders, outputs, hands, line_runs: new Map(), prepared: new Map() };
}


/** Per tick, whether any of the machines that place into one container placed a result there; undefined where none is recorded */
function placingsOf(placer_ids: readonly string[] | undefined, alarms: KeptListsAlarms): Uint8Array | undefined {
    const placings = (placer_ids ?? []).map(id => alarms.output.get(id)).filter(it => it !== undefined);
    return placings.length < 2 ? placings[0] : placings[0].map((_, tick) => placings.some(it => it[tick] === 1) ? 1 : 0);
}


/**
 * The part of a tick an inserter joins the update list in: by the first step of its belt, which comes before the inserters,
 * by another inserter's alarm, by a machine's: what the machines took in (a craft start, a fuel item taken), then what they put out
 * (a result, in their output or in a container), by a drill's drop into a container, which comes after the machines of the tick,
 * by its clock's switch-on
 */
const JOIN_BELT = 0;

const JOIN_INSERTERS = 1;

const JOIN_MACHINE_INPUTS = 2;

const JOIN_MACHINE_OUTPUTS = 3;

const JOIN_DRILLS = 4;

const JOIN_SWITCH_ON = 5;

const JOIN_PARTS = 6;

/** When an inserter joined the update list, ordered: a later key is updated earlier in the next ticks */
function joinKey(tick: number, part: number): number {
    return tick * JOIN_PARTS + part;
}

/** `keptListsAlarms` with the ticks each inserter joined the update list, from a first pass that has every take after */
function keptListsAlarmsInOrder(inserters: readonly WatchingInserter[], machines: readonly WatchedMachine[], to_tick: number): KeptListsAlarms {
    const first_pass = keptListsAlarms(inserters, machines, to_tick);
    const joined = new Map(inserters.map(inserter => {
        const joins = new Int32Array(Math.max(1, to_tick)).fill(-1);
        countKeptLists(inserter, first_pass, to_tick, to_tick, undefined, (tick, _lists, _awake, last_join) => { joins[tick] = last_join; });
        return [inserter.inserter_id, joins] as const;
    }));
    // without a place for each inserter switched on in a tick the simulator sorts none of them by their deciders: needs the full list of inserters, also those without a known place
    const unsorted = new Set(inserters.filter(leavesUnsorted)
        .flatMap(it => Array.from(joined.get(it.inserter_id)!).filter((join, tick) => join === joinKey(tick, JOIN_SWITCH_ON))));
    return { ...first_pass, joined, unsorted };
}

/**
 * The rule "kept-lists" for one inserter: the lists it is on, worked out tick by tick from the start of the run, from
 * what was read in the running game (three builds:
 * a stack inserter taking from an electromagnetic plant onto a belt, the sample electromagnetic science build, the
 * sample agricultural science build; it gives the game's wake-ups by a machine tick for tick on the first two, and on
 * the third all of them and 5 more in ten window cycles, `wake-ups.test.ts`):
 * - **A sleep.** An inserter on the update list goes to sleep in its own update when it finds nothing to do: waiting
 * for room in a machine or a container, on its input list; waiting for items, on the list of what it takes from,
 * and, into a machine, also on the input list of that one when its hand took part of a hand in that update from a
 * machine or a container, or, from a machine, is empty while there were items to take (the machine it puts into
 * refused them). What it waits for is read off the state
 * it shows after the tick before, where that was a wait and its hand has not changed, else after the tick (that is
 * read after the machines' part of the tick). An empty hand from a container that finds a car, a wagon or a rocket silo
 * full waits there for room, though it is shown waiting for items (`waits_for_room`). A taker that shows working is read
 * off its hand (on the update list when the tick began, its arm at home, its hand not fallen and not full, room at a belt it
 * drops on: `drop_room`). An
 * arm still away from a drop stays on the update list. An inserter that waits for items at a belt, with an empty hand or a
 * part of one, goes to sleep only while both lines there stand still, on their lists and on its machine's input list (read
 * where the machine refuses the item, and taken so for any part of a hand); while either moves it stays on the update list. A hand waiting for room on a belt is taken as on it too. In the
 * game a full hand over a packed lane that stands still sleeps, and a take from that lane wakes it (the waiting-inserters
 * recordings). That sleep and its wakeup are not counted here.
 * - **What wakes a list.** A machine's input list: a craft start, its burner taking a fuel item, another inserter
 * taking from its output. Its output list: a result (a finish or a payout; a placing for a machine that places its
 * results itself), an inserter putting fuel in. At a container (read in the waiting-loaders recordings of the game): a
 * take by another inserter wakes every one that waits there for room, a drop by another inserter or a drill every one
 * that waits there for items, also those that then find none left. At a car and a tank each take and each
 * drop, also of a machine that places its results there, wakes all that wait. At a belt (the waiting-inserters and waiting-hands
 * recordings): the first step of either line, before the inserters of the tick, wakes every one that sleeps there, once for a
 * run of the belt. What the crafts of a rocket silo take there is not
 * known here and wakes nobody. The first alarm on any of its lists wakes it, also later in the tick
 * it went to sleep in: always by a machine or a drill, and by another inserter's take or fuel when that one is updated after it.
 * The game updates first the inserter that joined the update list last (`joinKey`). In a tick they join by an inserter's
 * alarm, then by a machine's craft start or fuel, then by a machine's result (also one asleep on a list of each, both alarmed), then by a
 * drill's drop, then by their clock's switch-on; of two switched on in one tick, at a machine or a container the one wired last to its decider
 * first, for which the count takes the simulator's order of the wires (`switchedOnFirst`), else the other first; of two woken in one part of a tick this one first (the 5 above are of this kind: the results of two machines, whose order a recording does not hold).
 * - **A switch-off sends no alarm.** An inserter switched off while asleep keeps its lists, input or output side,
 * until an alarm wakes it; the update that brings finds it disabled and leaves it on no list, once a full hand is
 * dropped and its arm is back. At a belt this is read with an empty hand, and taken the same with a part of one.
 * A clock's switch-on wakes an inserter too, and is left out here by design (the clock is there to make it).
 *
 * Run from the first tick of the run, so that a list kept from before `first` counts; counted from `first`.
 */
function countKeptLists(inserter: WatchingInserter, alarms: KeptListsAlarms, first: number, to_tick: number, onWake?: WakeListener,
    trace?: (tick: number, lists: number, awake: boolean, last_join: number) => void):
    Omit<WokenInserter, "inserter_id"> {
    const { source_machine_id: source, sink_machine_id: sink } = inserter;
    const from_container = Boolean(inserter.source_container_id);
    const from_placers = Boolean(inserter.source_placer_ids?.length);
    // its states as classes, the other takers' takes from its sink, its hand's emptyings: worked out once for both passes
    const { off, watched, waits, taken_by, sink_changed, source_changed, drill_dropped, sink_drill_dropped, emptied, belt_moving, hand_sizes } = preparedOf(inserter, alarms);
    const held = inserter.held ?? [];
    const held_item = inserter.held_item;
    const handSize = inserter.handSizeOf;
    const handSizeOf = (item: ItemRef): number => {
        let size = hand_sizes.get(item);
        if (size === undefined) hand_sizes.set(item, size = handSize!(item));
        return size;
    };
    // as `armAwayOf`, whose closure remembers the furthest tick it scanned: asked for the tick before after this tick,
    // it sees an emptying in this tick (the count of alarms with the arm away reads it so)
    const return_ticks = inserter.return_ticks!;
    let scanned = -1;
    const armAway = (tick: number): boolean => {
        if (emptied === null) return false;
        const to = Math.min(tick, emptied.length - 1);
        if (to > scanned) scanned = to;
        const last = scanned < 0 ? -1 : emptied[scanned];
        return tick - (last < 0 ? -Infinity : last) < return_ticks;
    };
    const source_output = source === null ? undefined : alarms.outputs.get(source);
    const source_items = source_output?.map(entry => entry.series) ?? [];
    // what alarms its two lists in a tick, in the machines' part of the tick and by another inserter
    const sink_alarm = sink === null ? undefined : alarms.input.get(sink);
    const sink_takers = sink === null ? [] : (alarms.taken.get(sink) ?? []).filter(it => it.inserter_id !== inserter.inserter_id);
    const source_alarm = source === null
        ? placingsOf(inserter.source_placer_ids, alarms)
        : alarms.output.get(source);
    const source_fuel = source === null ? undefined : alarms.fuel_put_in.get(source);
    // at a car or a tank what a machine places there wakes those that wait for room too
    const sink_placings = inserter.sink_container_id && inserter.sink_container_wakes_all ? placingsOf(inserter.sink_placer_ids, alarms) : undefined;
    const sinkAlarmed = (tick: number) => sink_alarm !== undefined && (sink_alarm[tick] === 1 || taken_by[tick] === 1)
        || sink_changed?.[tick] === 1 || sink_drill_dropped?.[tick] === 1 || sink_placings?.[tick] === 1;
    const beltStarts = (tick: number) => belt_moving !== null && belt_moving[tick] === 1 && belt_moving[tick - 1] === 0;
    const sourceAlarmed = (tick: number) => beltStarts(tick) || source_alarm !== undefined && (source_alarm[tick] === 1 || source_fuel?.[tick] === true)
        || source_changed?.[tick] === 1 || drill_dropped?.[tick] === 1;
    // after its own update in the tick: the machines' part of the tick, and a take by an inserter updated after it: the
    // game updates the inserter that joined the update list last first (`joinKey`); of two switched on in one tick, the
    // other first at a belt, and by their wires at a machine or a container (below), of two woken in one part of a tick, this one first (5 of 5)
    // A limit: which of two that joined in one part of a tick, or never joined, comes first is not recorded. Each of them asks
    // for itself and gets the same answer, so a wakeup can be counted that is none, or one can be missed
    const joined = alarms.joined;
    const handsOfOthers = (hands: ReadonlyMap<string, Hands>, end: string | null | undefined, by: 1 | -1) => (end ? hands.get(end) ?? [] : [])
        .filter(it => it.inserter_id !== inserter.inserter_id).map(it => ({ held: it.held, held_item: it.held_item, by, join: joined?.get(it.inserter_id), ...switchOnPlacesOf(it) }));
    const taker_joins = sink_takers.map(it => joined?.get(it.inserter_id));
    let last_join = -1;
    const updatedAfter = (join: number) => join < last_join || join === last_join && last_join % JOIN_PARTS !== JOIN_SWITCH_ON;
    const updatedAfterByWires = (join: number, other: Parameters<typeof switchedOnFirst>[1]) => updatedAfter(join)
        || join === last_join && switchedOnFirst(inserter, other, alarms.unsorted?.has(join) ?? false);
    const takenAfter = (tick: number) => sink_takers.some((it, index) => it.held[tick] > it.held[tick - 1]
        && (taker_joins[index] === undefined || updatedAfterByWires(taker_joins[index]![tick - 1], it)));
    const source_feeders = source === null ? [] : (alarms.feeders.get(source) ?? []).filter(it => it.inserter_id !== inserter.inserter_id);
    const feeder_joins = source_feeders.map(it => joined?.get(it.inserter_id));
    const fuelPutInAfter = (tick: number) => source_fuel?.[tick] === true && source_feeders.some((it, index) => it.held[tick] < it.held[tick - 1]
        && (feeder_joins[index] === undefined || updatedAfterByWires(feeder_joins[index]![tick - 1], it)));
    // at a container: the takes (by 1) and the drops (by -1) that alarm its list there, by an inserter updated after it
    const { source_container_id, sink_container_id } = inserter;
    const room_makers = handsOfOthers(alarms.container_takers, sink_container_id, 1);
    const item_bringers = handsOfOthers(alarms.container_feeders, source_container_id, -1);
    const fellow_feeders = handsOfOthers(alarms.container_feeders, inserter.sink_container_wakes_all ? sink_container_id : null, -1);
    const fellow_takers = handsOfOthers(alarms.container_takers, inserter.source_container_wakes_all ? source_container_id : null, 1);
    const movedAfter = (hands: typeof room_makers, tick: number, counts: (hand: typeof room_makers[number]) => boolean = () => true) =>
        hands.some(hand => (hand.held[tick] - hand.held[tick - 1]) * hand.by > 0 && (hand.join === undefined || updatedAfterByWires(hand.join[tick - 1], hand)) && counts(hand));
    /**
     * Whether another that moves items the same way moved another item than this hand waits with. One that moved the same item in
     * the tick this hand goes to sleep was updated before it: coming after, it would have left that item, or that room, to
     * this hand. An empty hand does not say what it waits for, and is taken to wait for the same item:
     * a wakeup by another item is missed there
     */
    const anotherItem = (tick: number) => ({ held_item: items, by }: typeof room_makers[number]) => {
        const own = held_item?.[tick], moved = items?.[by > 0 ? tick : tick - 1];
        return own != null && moved != null && !sameItem(own, moved);
    };
    const sinkChangedAfter = (tick: number) => sink_changed?.[tick] === 1 && (movedAfter(room_makers, tick) || movedAfter(fellow_feeders, tick, anotherItem(tick)));
    const sourceChangedAfter = (tick: number) => source_changed?.[tick] === 1 && (movedAfter(item_bringers, tick) || movedAfter(fellow_takers, tick, anotherItem(tick)));
    /** A take of the tick, from the machine or the container it puts into, by an inserter updated before it: its own update finds room */
    const roomCameBefore = (tick: number) => sink_takers.some((it, index) => it.held[tick] > it.held[tick - 1] && taker_joins[index] !== undefined && !updatedAfterByWires(taker_joins[index]![tick - 1], it))
        || room_makers.some(it => it.held[tick] > it.held[tick - 1] && it.join !== undefined && !updatedAfterByWires(it.join[tick - 1], it));
    // the other takers of its source, and what those updated before it took in the tick
    const source_takers = source === null ? [] : (alarms.taken.get(source) ?? []).filter(it => it.inserter_id !== inserter.inserter_id);
    const source_taker_joins = source_takers.map(it => joined?.get(it.inserter_id));
    const takenBefore = (tick: number) => {
        let items = 0;
        for (let index = 0; index < source_takers.length; index++) {
            const it = source_takers[index], join = source_taker_joins[index];
            if (it.held[tick] > it.held[tick - 1] && join !== undefined && !updatedAfterByWires(join[tick - 1], it)) items += it.held[tick] - it.held[tick - 1];
        }
        return items;
    };
    const placedAfter = (tick: number) => {
        // what a machine places into the container it takes from comes after the updates of the tick, and any item wakes it
        if (source === null) return true;
        const item = held_item?.[tick];
        return item == null ? source_items.some(series => series[tick] > 0) : (stockSeriesOf(source_output, item)?.[tick] ?? 0) > 0;
    };
    // when it was updated: what the tick before left, less what the takers updated before it took
    const sourceHadItems = (tick: number) => source_items.reduce((sum, series) => sum + series[tick - 1], 0) > takenBefore(tick);
    const full = (tick: number) => {
        const item = held_item?.[tick];
        return item != null && handSize !== undefined && held[tick] >= handSizeOf(item);
    };

    // the other takers of the belt lines it takes from
    const line_takers = (inserter.belt_lines ?? []).flatMap(line => [...alarms.line_runs.get(line.line_id)!.emptied]
        .flatMap(([id, emptied]) => id === inserter.inserter_id ? [] : [{ emptied, join: joined?.get(id) }]));
    /** Whether a belt line it takes from is moving when it is updated in the tick: after the belt's part, or set moving by a take before it */
    const lineMovingAt = (tick: number): boolean => belt_moving?.[tick] === 1 || line_takers.some(({ emptied, join }) =>
        emptied[tick] > 0 && join !== undefined && !updatedAfter(join[tick - 1]));

    /** The lists of a sleep in its own update in the tick, waiting for items at its source (bits) */
    const waitingForItems = (tick: number): number => {
        // from a belt: asleep on its lines' lists, and into a machine, which may refuse the item, on that one's input list too,
        // only while every line is still; else it stays on the update list
        if (belt_moving !== null) {
            return lineMovingAt(tick) ? 0 : ON_BELT | (sink !== null ? ON_SINK : 0);
        }
        const picked = held[tick] > held[tick - 1];
        let lists = source !== null || from_placers ? ON_SOURCE : 0;
        if (from_container) lists |= ON_SOURCE_CONTAINER;
        // read with a machine at both ends (agricultural science), and with a part hand from a container (the ore voider);
        // from a belt or a container the rule cannot tell what is there for an empty hand
        const at_both = source === null ? from_container && picked : held[tick] === 0 ? sourceHadItems(tick) : picked;
        if (sink !== null && at_both) {
            lists |= ON_SINK;
        }
        return lists === 0 ? ON_OTHER : lists;
    };
    /** The lists it went to sleep on in its own update in the tick, 0 when it stays on the update list */
    const sleepOf = (tick: number): number => {
        if (armAway(tick)) {
            return 0;
        }
        // what it waits for when it is updated: its state after the tick before where that was a wait and its hand has not
        // changed since (the state after this tick is read after the machines', whose results change what it shows)
        let end = off[tick] === 1 || waits[tick - 1] !== WATCHED_NONE && held[tick] === held[tick - 1]
            ? waits[tick - 1] : waits[tick];
        // it takes from a container and no longer waits for room. Where another inserter took before its update, or nothing after
        // that made the room, it had room then: it found no items and waits at the container, whatever the machine starts later
        if (end === WATCHED_SINK && from_container && waits[tick] === WATCHED_SOURCE
            && (roomCameBefore(tick) || (sink !== null ? alarmedAfter(ON_SINK, tick) === null : !movedAfter(room_makers, tick)))) {
            end = WATCHED_SOURCE;
        }
        if (end === WATCHED_SINK) {
            // waiting for room on a belt it is taken as on the update list: a hand that drops there goes on dropping as the
            // belt makes room (front-exit build). Over a packed lane that stands still it sleeps in the game: not counted
            return sink !== null ? ON_SINK : inserter.sink_container_id ? ON_SINK_CONTAINER : 0;
        }
        if (end === WATCHED_SOURCE) {
            // a hand that fell or is full is on its way to the drop
            return held[tick] < held[tick - 1] || full(tick) ? 0 : waitingForItems(tick);
        }
        return 0;
    };
    /** The lists of a sleep in its own update read off its hand, for an inserter that takes from a machine or a container (or 0) */
    const takerSleep = (tick: number): number =>
        source === null && !from_placers && !from_container || inserter.held === undefined || held_item === undefined || handSize === undefined || held[tick] < held[tick - 1] || full(tick) || inserter.drop_room?.[tick] === false || armAway(tick) ? 0 : waitingForItems(tick);
    /** The list, of those it is on, that a drill's drop of the tick alarms */
    const droppedByDrill = (on: number, tick: number): WatchedEnd | null => {
        const end = (on & ON_SOURCE_CONTAINER) !== 0 && drill_dropped?.[tick] === 1 ? "source" : (on & ON_SINK_CONTAINER) !== 0 && sink_drill_dropped?.[tick] === 1 ? "sink" : null;
        if (end !== null) woke_in = JOIN_DRILLS;
        return end;
    };
    /**
     * The part of the machines' alarms that wakes it, of the lists it is on: a result where one alarms any of them. A result of
     * any item does, also of one its hand does not wait for (`placedAfter`)
     */
    const machinePart = (on: number, tick: number): number => (on & ON_SOURCE) !== 0 && source_alarm?.[tick] === 1
        || (on & ON_SINK_CONTAINER) !== 0 && sink_placings?.[tick] === 1 ? JOIN_MACHINE_OUTPUTS : JOIN_MACHINE_INPUTS;
    /**
     * The end that an alarm of the machines at its sink is booked to. An inserter on the lists of two machines, both alarmed
     * in the tick, is woken with the results, so by the machine it takes from
     */
    const endOfSinkAlarm = (on: number): WatchedEnd => (on & ON_SINK) !== 0 && woke_in === JOIN_MACHINE_OUTPUTS ? "source" : "sink";
    /** The list alarmed after its own update in the tick, of those it went to sleep on in it, and the part of the tick */
    let woke_in = JOIN_MACHINE_INPUTS;
    const alarmedAfter = (slept: number, tick: number): WatchedEnd | null => {
        if ((slept & ON_SINK) !== 0 && takenAfter(tick) || (slept & ON_SINK_CONTAINER) !== 0 && sinkChangedAfter(tick)) {
            woke_in = JOIN_INSERTERS;
            return "sink";
        }
        if ((slept & ON_SOURCE) !== 0 && fuelPutInAfter(tick) || (slept & ON_SOURCE_CONTAINER) !== 0 && sourceChangedAfter(tick)) {
            woke_in = JOIN_INSERTERS;
            return "source";
        }
        woke_in = machinePart(slept, tick);
        if ((slept & ON_SOURCE) !== 0 && source_alarm !== undefined && source_alarm[tick] === 1 && placedAfter(tick)) {
            return "source";
        }
        if ((slept & ON_SINK) !== 0 && sink_alarm !== undefined && sink_alarm[tick] === 1 || (slept & ON_SINK_CONTAINER) !== 0 && sink_placings?.[tick] === 1) {
            return endOfSinkAlarm(slept);
        }
        return droppedByDrill(slept, tick);
    };

    let lists = 0;
    let awake = off[0] !== 1;
    // over a full container with the part that its last drop left: it waits there for room, switched off too
    let left_part = false;
    let woken_at_sink = 0, woken_at_source = 0, away = 0, alarm_count = 0, enabled = 0, waiting = 0;
    for (let tick = 1; tick < to_tick; tick++) {
        const counting = tick >= first;
        const updated_off = off[tick - 1] === 1;
        if (held[tick] !== held[tick - 1]) {
            left_part = Boolean(inserter.sink_container_id) && held[tick] > 0 && held[tick] < held[tick - 1];
        }
        let woke: WatchedEnd | null = null;
        if (lists !== 0 && from_container && held[tick] > held[tick - 1]) {
            // it takes in this tick's update, so a drop that is not known here woke it in an earlier tick (a drill's, in a
            // recording of the game): an empty hand is shown waiting until then. This update can end in a sleep of its own
            lists = 0;
            awake = true;
        }
        if (lists !== 0) {
            // asleep when the tick began: the first alarm on one of its lists wakes it, its belt's before an inserter's before a
            // machine's before a drill's
            woke_in = JOIN_INSERTERS;
            if ((lists & ON_BELT) !== 0 && beltStarts(tick)) {
                woke = "source";
                woke_in = JOIN_BELT;
            } else if ((lists & ON_SINK) !== 0 && taken_by[tick] === 1 || (lists & ON_SINK_CONTAINER) !== 0 && sink_changed?.[tick] === 1) {
                woke = "sink";
            } else if ((lists & ON_SOURCE) !== 0 && source_fuel?.[tick] === true || (lists & ON_SOURCE_CONTAINER) !== 0 && source_changed?.[tick] === 1) {
                woke = "source";
            } else {
                woke_in = machinePart(lists, tick);
                if ((lists & ON_SINK) !== 0 && sink_alarm !== undefined && sink_alarm[tick] === 1 || (lists & ON_SINK_CONTAINER) !== 0 && sink_placings?.[tick] === 1) {
                    woke = endOfSinkAlarm(lists);
                } else if ((lists & ON_SOURCE) !== 0 && source_alarm !== undefined && source_alarm[tick] === 1) {
                    woke = "source";
                } else {
                    woke = droppedByDrill(lists, tick);
                }
            }
            const woken_by_drop = from_container && held[tick] > 0 && off[tick] !== 1 && waits[tick] === WATCHED_NONE;
            if (woke !== null || held[tick] !== held[tick - 1] || woken_by_drop) {
                // woken, or its hand moved: on the update list again (a list nothing here reads woke it), or
                // shown working with a part hand: a drop into the container it takes from woke it that is not known here
                lists = 0;
                awake = true;
            }
        } else if (awake) {
            if (left_part && (updated_off || off[tick] === 1)) {
                woke = alarmedAfter(ON_SINK_CONTAINER, tick);
                if (woke === null) {
                    lists = ON_SINK_CONTAINER;
                    awake = false;
                }
            } else if (updated_off) {
                // an update that finds it disabled leaves it on no list, once a full hand is dropped and the arm is back
                awake = armAway(tick) || full(tick);
            } else if (waits[tick] !== WATCHED_NONE) {
                // shown waiting after its update: asleep, unless its arm is still away, and woken again by an alarm later in
                // the tick
                const slept = sleepOf(tick);
                if (slept !== 0) {
                    woke = alarmedAfter(slept, tick);
                    if (woke === null) {
                        lists = slept;
                        awake = false;
                    }
                }
            } else {
                // shown working, or switched off at the end of the tick: a sleep in its own update is read off the state
                // before (switched off) or its hand (a taker); a machine's alarm later in the tick wakes it again
                let slept = off[tick] === 1 ? sleepOf(tick) : 0;
                if (slept === 0) {
                    slept = takerSleep(tick);
                }
                if (slept !== 0) {
                    woke = alarmedAfter(slept, tick);
                    if (woke === null && off[tick] === 1) {
                        // switched off asleep: a switch-off alarms nobody, so it keeps its lists
                        lists = slept;
                        awake = false;
                    }
                }
            }
        }
        if (updated_off && off[tick] !== 1) {
            // switched on: the switch-on wakes it, and is left out (the clock's doing)
            lists = 0;
            awake = true;
            last_join = joinKey(tick, JOIN_SWITCH_ON);
        } else if (woke !== null) {
            last_join = joinKey(tick, woke_in);
        }
        trace?.(tick, lists, awake, last_join);
        if (counting) {
            // an alarm in a tick it showed a wait with its arm away after the tick before: not on a list, kept apart
            const shown_end = watched[tick - 1];
            if (shown_end !== WATCHED_NONE && armAway(tick - 1) && (shown_end === WATCHED_SINK ? sinkAlarmed(tick) : sourceAlarmed(tick))) away++;
            if (woke === "sink") woken_at_sink++;
            if (woke === "source") woken_at_source++;
            if (woke !== null) onWake?.(inserter.inserter_id, tick, woke, woke_in === JOIN_BELT ? "belt" : woke_in === JOIN_INSERTERS ? "inserter" : "machine");
            alarm_count += (sourceAlarmed(tick) ? 1 : 0) + (sinkAlarmed(tick) ? 1 : 0);
            if (off[tick] !== 1) {
                enabled++;
                if (watched[tick] !== WATCHED_NONE) waiting++;
            }
        }
    }
    return { woken_at_sink, woken_at_source, away, alarms: alarm_count, enabled, waiting };
}


/**
 * What alarmed the list of a wake-up: the machine (a craft start or a fuel item taken on its input list, a result on its
 * output list), also a drill that drops into the container, or another inserter (a take from the machine's output on its
 * input list, fuel put in on its output list, a take or a drop at the container), or the first step of the belt it takes from
 */
export type WakeCause = "machine" | "inserter" | "belt";


/** Called once for each wake-up counted, with the tick it happens in, the end whose machine, container or belt woke the inserter, and what alarmed that list */
export type WakeListener = (inserter_id: string, tick: number, end: WatchedEnd, by: WakeCause) => void;


/**
 * Wake-ups of every inserter over the ticks `from_tick` (inclusive) to `to_tick` (exclusive) of a run.
 *
 * A machine wakes the inserters that were asleep on its list when the tick began, so the state of an inserter after
 * the tick before decides whether it is woken, and once in that tick at most. What wakes which list (factorio-benchmarks
 * docs/mechanics, machines.md D7): the inserters that take from a machine are woken when it finishes a craft or pays
 * out a productivity bar (D7 b, part hands); the inserters that put into a machine are woken when it starts a craft,
 * consuming its ingredients, and not by a payout (D7 a1, confirmed on two designs of one machine type, the advanced
 * circuit electromagnetic plant; other machine types untested). both lists were woken by finishes and
 * payouts. A machine that places its results itself wakes the inserters that take them when it places one, into its own
 * output or into its result target (a chest), and not when a craft gives none (rule 18; recorded on a recycler on scrap,
 * a stack inserter waiting with a part hand showed working in each of 1,708 ticks a result of another item came,
 * and in none of 1,198 in which a craft gave nothing). At a container the takes and
 * drops of the other inserters and the drops of drills wake those that wait there (`countKeptLists`), and the first step of a belt those that wait there for items.
 * An inserter whose arm is away, swinging back from a drop that emptied its hand, is on no list whatever state it shows
 * (where the hand and the turn are given): those alarms are kept apart (`uncounted_per_minute`).
 * The rule "kept-lists" (`countKeptLists`) works out the lists each inserter is on.
 */
export function wakeUps(
    inserters: readonly WatchingInserter[],
    machines: readonly WatchedMachine[],
    from_tick: number,
    to_tick: number,
    onWake?: WakeListener,
): WakeUps {
    const first = Math.max(1, from_tick);
    const ticks = Math.max(0, to_tick - first);
    const true_starts_unknown = machines.filter(machine => machine.true_starts === undefined).map(machine => machine.machine_id);
    const kept_alarms = keptListsAlarmsInOrder(inserters, machines, to_tick);
    const counted = inserters.map(inserter =>
        ({ inserter_id: inserter.inserter_id, ...countKeptLists(inserter, kept_alarms, first, to_tick, onWake) }));
    return wakeUpsOfCounts(ticks, counted, true_starts_unknown);
}


/** What the rule "kept-lists" counts of one inserter (`countKeptLists`) */
export interface WokenInserter {
    inserter_id: string;
    woken_at_sink: number;
    woken_at_source: number;
    away: number;
    alarms: number;
    enabled: number;
    waiting: number;
}


/** The wake-ups a minute of inserters counted over `ticks` ticks */
export function wakeUpsOfCounts(ticks: number, counted: readonly WokenInserter[], true_starts_unknown: string[]): WakeUps {
    const perMinute = (count: number) => ticks === 0 ? 0 : count * TICKS_PER_MINUTE / ticks;
    const share = (count: number) => ticks === 0 ? 0 : count / ticks;
    return {
        ticks,
        wake_ups_per_minute: perMinute(counted.reduce((sum, it) => sum + it.woken_at_sink + it.woken_at_source, 0)),
        uncounted_per_minute: { "arm away": perMinute(counted.reduce((sum, it) => sum + it.away, 0)) },
        inserters: counted.map(it => ({
            inserter_id: it.inserter_id,
            wake_ups_per_minute: perMinute(it.woken_at_sink + it.woken_at_source),
            input_wake_ups_per_minute: perMinute(it.woken_at_sink),
            output_wake_ups_per_minute: perMinute(it.woken_at_source),
            uncounted_per_minute: { "arm away": perMinute(it.away) },
            alarms_per_minute: perMinute(it.alarms),
            enabled_share: share(it.enabled),
            waiting_share: share(it.waiting),
        })),
        true_starts_unknown,
    };
}


/** Per tick, whether a running total rose in it (a place the totals leave empty, none: read as no rise) */
function rises(totals: readonly number[]): boolean[] {
    const rose = new Array<boolean>(totals.length);
    if (totals.length > 0) rose[0] = false;
    for (let tick = 1; tick < totals.length; tick++) rose[tick] = totals[tick] > totals[tick - 1];
    return rose;
}


/** The machine ids at the ends of an inserter, as the stock of a run names its machines */
export interface InserterEnds {
    inserter_id: string;
    source_machine_id: string | null;
    sink_machine_id: string | null;
    /** The machines whose result target the inserter takes from (see WatchingInserter) */
    source_placer_ids?: readonly string[];
    /** The machines whose result target the inserter puts into (see WatchingInserter) */
    sink_placer_ids?: readonly string[];
    /** The containers it takes from and puts into, where they can run empty or full (see WatchingInserter) */
    source_container_id?: string | null;
    sink_container_id?: string | null;
    /** Whether each take and each drop there wakes all that wait, as at a car and a tank (see WatchingInserter) */
    source_container_wakes_all?: boolean;
    sink_container_wakes_all?: boolean;
    /** The ticks its arm is away after a drop that empties its hand (see WatchingInserter, returnTicksOf) */
    return_ticks?: number;
    /** The most its hand holds of an item (see WatchingInserter) */
    handSizeOf?: (item_name: ItemRef) => number;
    /** The belt lines it takes from (see WatchingInserter) */
    belt_lines?: readonly BeltLineTakers[];
}


/**
 * Wake-ups of a simulated run, from the tick `from_tick` to its end. The rule "kept-lists" reads the items in the hands
 * and in the machines' outputs where the stock recorded them (`StockRecorder`, "wake-ups").
 */
export function wakeUpsOfStock(stock: StockRecording, ends: readonly InserterEnds[], from_tick: number, onWake?: WakeListener): WakeUps {
    const { inserters, machines } = watchedOfStock(stock, ends);
    return wakeUps(inserters, machines, from_tick, stock.ticks, onWake);
}


/** The inserters and machines of a simulated run as the rule "kept-lists" reads them */
function watchedOfStock(stock: StockRecording, ends: readonly InserterEnds[]): { inserters: WatchingInserter[]; machines: WatchedMachine[] } {
    const recorded = new Map(stock.inserters.map(series => [series.inserter_id, series]));
    const inserters = ends.flatMap(end => {
        const series = recorded.get(end.inserter_id);
        return series === undefined ? [] : [{
            ...end, states: series.factorio_state, held: series.held,
            ...(series.held_item.length > 0 && { held_item: series.held_item }),
            ...(series.drop_room !== undefined && { drop_room: series.drop_room }),
            ...(series.drill_drops !== undefined && { drill_drops: series.drill_drops }),
            ...(series.sink_drill_drops !== undefined && { sink_drill_drops: series.sink_drill_drops }),
            ...(series.waits_for_room !== undefined && { waits_for_room: series.waits_for_room }),
            ...switchOnPlacesOf(series),
        }];
    });
    const machines: WatchedMachine[] = stock.machines.map(machine => ({
        machine_id: machine.machine_id,
        products_finished: machine.products_finished,
        true_starts: rises(machine.crafts_started),
        ...(machine.results_placed !== undefined && { results_placed: machine.results_placed }),
        ...(machine.outputs.length > 0 && { outputs: machine.outputs }),
        ...(machine.fuel_taken !== undefined && { fuel_taken: rises(machine.fuel_taken) }),
        ...(machine.fuel_put_in !== undefined && { fuel_put_in: rises(machine.fuel_put_in) }),
    }));
    return { inserters, machines };
}


/**
 * A ghost wakeup of a run: an alarm that woke an inserter the clock had switched off while it was asleep on a machine's,
 * a container's or a belt's list (a switch-off sends no alarm, so it kept the list; see `countKeptLists`). The update the alarm brings
 * finds the inserter disabled and does nothing else, but for one over a container with the part its drop left: it drops again where
 * there is room. That one can fall asleep after the switch-off too.
 */
export interface GhostWakeUp {
    inserter_id: string;
    /** The tick of the wakeup */
    tick: number;
    /** The end whose machine, container or belt woke it */
    end: WatchedEnd;
    /** Whether it slept at its belt, waiting for items; absent where it did not, also for one with a belt that waited for room */
    at_belt?: true;
    /** The first tick the inserter showed disabled, of the switch-off before the wakeup: its update in that tick was its last enabled one */
    switched_off: number;
    /** The tick it went to sleep on the list, in its own update: before the switch-off, but for a part left over a container */
    asleep_from: number;
}


/**
 * The ghost wakeups of a simulated run, from the tick `from_tick` to its end (`ghostWakeUps`)
 */
export function ghostWakeUpsOfStock(stock: StockRecording, ends: readonly InserterEnds[], from_tick: number): GhostWakeUp[] {
    const { inserters, machines } = watchedOfStock(stock, ends);
    return ghostWakeUps(inserters, machines, from_tick, stock.ticks);
}


/**
 * The ghost wakeups of a run over the ticks `from_tick` (inclusive) to `to_tick` (exclusive): the wake-ups of the rule
 * "kept-lists" (`wakeUps`) whose inserter showed disabled after the tick before
 */
export function ghostWakeUps(inserters: readonly WatchingInserter[], machines: readonly WatchedMachine[], from_tick: number, to_tick: number): GhostWakeUp[] {
    const OFF = FactorioInserterState.DISABLED_BY_CONTROL_BEHAVIOR;
    const first = Math.max(1, from_tick);
    const kept_alarms = keptListsAlarmsInOrder(inserters, machines, to_tick);
    return inserters.flatMap(inserter => {
        const { states } = inserter;
        const ghosts: GhostWakeUp[] = [];
        let asleep_from = -1, lists_before = 0, at_belt = false;
        countKeptLists(inserter, kept_alarms, first, to_tick, (inserter_id, tick, end) => {
            if (states[tick - 1] !== OFF) return;
            let switched_off = tick - 1;
            while (switched_off > 0 && states[switched_off - 1] === OFF) switched_off--;
            ghosts.push({ inserter_id, tick, end, ...(at_belt && { at_belt: true as const }), switched_off, asleep_from });
        }, (tick, lists) => {
            if (lists !== 0) at_belt = (lists & ON_BELT) !== 0;
            if (lists !== 0 && lists_before === 0) asleep_from = tick;
            lists_before = lists;
        });
        return ghosts;
    });
}
