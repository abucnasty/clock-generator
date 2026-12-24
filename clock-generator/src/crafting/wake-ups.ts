import { ItemMap, type ItemRef } from '../data/item-ref';
import { FactorioInserterState } from '../state/factorio-state-names';
import { stockSeriesOf, type StockRecording } from './machine-stock';
import { ON_OTHER, ON_SINK, ON_SOURCE, TICKS_PER_MINUTE, WATCHED_NONE, WATCHED_SINK, WATCHED_SOURCE, watchedClassOf } from './wake-ups-types';
import type { BeltLineTakers, KeptListsAlarms, PreparedInserter, WakeUps, WatchedEnd, WatchedMachine, WatchingInserter } from './wake-ups-types';


/**
 * The ticks in which something the rule reads of an inserter changes: its state or its hand, an alarm of a list at its ends, its
 * arm coming home. Between two of them an inserter that is asleep, off or working stays as it is.
 */
function eventsOf(inserter: WatchingInserter, alarms: KeptListsAlarms, { off, watched, taken_by, emptied }: Pick<PreparedInserter, "off" | "watched" | "taken_by" | "emptied">): Uint8Array {
    const { to_tick } = alarms;
    const length = off.length;
    const events = new Uint8Array(length + 1);
    const { source_machine_id: source, sink_machine_id: sink, held } = inserter;
    const sink_alarm = sink === null ? undefined : alarms.input.get(sink);
    const placer = source ?? inserter.source_placer_id;
    const source_alarm = placer ? alarms.output.get(placer) : undefined;
    const source_fuel = source === null ? undefined : alarms.fuel_put_in.get(source);
    for (let tick = 1; tick < to_tick; tick++) {
        if (off[tick] !== off[tick - 1] || watched[tick] !== watched[tick - 1]) events[tick] = events[tick + 1] = 1;
        if (taken_by[tick] === 1) events[tick] = 1;
    }
    if (held !== undefined) for (let tick = 1; tick < to_tick; tick++) if (held[tick] !== held[tick - 1]) events[tick] = events[tick + 1] = 1;
    if (sink_alarm !== undefined) for (let tick = 1; tick < to_tick; tick++) if (sink_alarm[tick] === 1) events[tick] = 1;
    if (source_alarm !== undefined) for (let tick = 1; tick < to_tick; tick++) if (source_alarm[tick] === 1) events[tick] = 1;
    if (source_fuel !== undefined) for (let tick = 1; tick < to_tick; tick++) if (source_fuel[tick]) events[tick] = 1;
    if (emptied !== null && held !== undefined) {
        const home = inserter.return_ticks!;
        for (let tick = 1; tick < to_tick; tick++) {
            if (emptied[tick] !== tick) continue;
            const back = Math.ceil(tick + home);
            for (const at of [back - 1, back, back + 1]) if (at < length) events[at] = 1;
        }
    }
    return events;
}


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
    const sink = inserter.sink_machine_id;
    const taken_by = new Uint8Array(length);
    for (const it of sink === null ? [] : alarms.taken.get(sink) ?? []) {
        if (it.inserter_id === inserter.inserter_id) continue;
        const hand = it.held;
        for (let tick = 1; tick < alarms.to_tick; tick++) {
            if (hand[tick] > hand[tick - 1]) taken_by[tick] = 1;
        }
    }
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
    const prepared: PreparedInserter = { off, watched, taken_by, emptied, hand_sizes: new ItemMap(), events: eventsOf(inserter, alarms, { off, watched, taken_by, emptied }) };
    alarms.prepared.set(inserter, prepared);
    return prepared;
}


/**
 * Whether a belt line is moving in each tick after the belt's part of it, before the inserters: a moving line closes its
 * gap by its speed, and stops in the first tick no gap is left; the takes of a tick then add a stack of gap each
 */
function lineMovingOf(line: BeltLineTakers, hands: ReadonlyMap<string, readonly number[]>, to_tick: number): Uint8Array {
    const moving = new Uint8Array(Math.max(1, to_tick));
    const held = line.takers.flatMap(id => { const hand = hands.get(id); return hand === undefined ? [] : [hand]; });
    let gap = 0, linked = false;
    for (let tick = 1; tick < to_tick; tick++) {
        if (linked) {
            if (gap > 0) gap = Math.max(0, gap - line.speed);
            else linked = false;
        }
        moving[tick] = linked ? 1 : 0;
        for (const hand of held) {
            const stacks = Math.floor((hand[tick] - hand[tick - 1]) / line.stack_size);
            if (stacks > 0) {
                gap += 64 * stacks;
                linked = true;
            }
        }
    }
    return moving;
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
    const taken = new Map<string, { inserter_id: string; held: readonly number[] }[]>();
    for (const inserter of inserters) {
        if (inserter.source_machine_id !== null && inserter.held !== undefined) {
            const list = taken.get(inserter.source_machine_id) ?? [];
            list.push({ inserter_id: inserter.inserter_id, held: inserter.held });
            taken.set(inserter.source_machine_id, list);
        }
    }
    const feeders = new Map<string, { inserter_id: string; held: readonly number[] }[]>();
    for (const inserter of inserters) {
        if (inserter.sink_machine_id !== null && inserter.held !== undefined) {
            const list = feeders.get(inserter.sink_machine_id) ?? [];
            list.push({ inserter_id: inserter.inserter_id, held: inserter.held });
            feeders.set(inserter.sink_machine_id, list);
        }
    }
    const outputs = new Map(machines.flatMap(machine => machine.outputs === undefined ? [] : [[machine.machine_id, machine.outputs] as const]));
    const hands = new Map(inserters.flatMap(inserter => inserter.held === undefined ? [] : [[inserter.inserter_id, inserter.held] as const]));
    return { to_tick, input, taken, output, fuel_put_in, feeders, outputs, hands, line_moving: new Map(), prepared: new Map() };
}


/** The part of a tick an inserter joins the update list in: by another inserter's alarm, a machine's, its clock's switch-on */
const JOIN_INSERTERS = 0;

const JOIN_MACHINES = 1;

const JOIN_SWITCH_ON = 2;

/** When an inserter joined the update list, ordered: a later key is updated earlier in the next ticks */
function joinKey(tick: number, part: number): number {
    return tick * 4 + part;
}


/** `keptListsAlarms` with the ticks each inserter joined the update list, from a first pass that has every take after */
function keptListsAlarmsInOrder(inserters: readonly WatchingInserter[], machines: readonly WatchedMachine[], to_tick: number): KeptListsAlarms {
    const first_pass = keptListsAlarms(inserters, machines, to_tick);
    const joined = new Map(inserters.map(inserter => {
        const joins = new Int32Array(Math.max(1, to_tick)).fill(-1);
        countKeptLists(inserter, first_pass, to_tick, to_tick, undefined, (tick, to, _lists, _awake, last_join) => { joins.fill(last_join, tick, to); });
        return [inserter.inserter_id, joins] as const;
    }));
    return { ...first_pass, joined };
}


/**
 * The rule "kept-lists" for one inserter: the lists it is on, worked out tick by tick from the start of the run, from
 * what was read in the running game (three builds:
 * a stack inserter taking from an electromagnetic plant onto a belt, the sample electromagnetic science build, the
 * sample agricultural science build; it gives the game's wake-ups by a machine tick for tick on the first two, and on
 * the third all of them and 7 more in ten window cycles, `wake-ups.test.ts`):
 * - **A sleep.** An inserter on the update list goes to sleep in its own update when it finds nothing to do: waiting
 * for room in a machine, on that machine's input list; waiting for items, on the list of the machine it takes from,
 * and, from a machine into a machine, also on the input list of the one it puts into when its hand took part of a
 * hand in that update, or is empty while there were items to take (the machine it puts into refused them). What it waits for is read off the state
 * it shows after the tick before, where that was a wait and its hand has not changed, else after the tick (that is
 * read after the machines' part of the tick). A taker that shows working read off its hand (on the update list when
 * the tick began, its arm at home, its hand not fallen and not full, room at a belt it drops on: `drop_room`). An
 * arm still away from a drop, or a hand waiting for room on a belt or in a chest, stays on the update list.
 * - **What wakes a list.** A machine's input list: a craft start, its burner taking a fuel item, another inserter
 * taking from its output. Its output list: a result (a finish or a payout; a placing for a machine that places its
 * results itself), an inserter putting fuel in. The first alarm on any of its lists wakes it, also later in the tick
 * it went to sleep in: always by a machine, and by another inserter's take or fuel when that one is updated after it.
 * The game updates first the inserter that joined the update list last (`joinKey`): by an inserter's alarm, then by
 * a machine's, then by its clock's switch-on; of two switched on in one tick the other first, of two woken in one
 * part of a tick this one first (the 7 above are of this kind: the game updates its machines in an order a
 * recording does not hold).
 * - **A switch-off sends no alarm.** An inserter switched off while asleep keeps its lists, input or output side,
 * until an alarm wakes it; the update that brings finds it disabled and leaves it on no list, once a full hand is
 * dropped and its arm is back.
 * A clock's switch-on wakes an inserter too, and is left out here by design (the clock is there to make it).
 *
 * Run from the first tick of the run, so that a list kept from before `first` counts; counted from `first`.
 */
function countKeptLists(inserter: WatchingInserter, alarms: KeptListsAlarms, first: number, to_tick: number, onWake?: WakeListener,
    /** Told what holds from a tick up to another, exclusive */
    trace?: (tick: number, to: number, lists: number, awake: boolean, last_join: number) => void):
    Omit<WokenInserter, "inserter_id"> {
    const { source_machine_id: source, sink_machine_id: sink } = inserter;
    // its states as classes, the other takers' takes from its sink, its hand's emptyings: worked out once for both passes
    const { off, watched, taken_by, emptied, hand_sizes, events } = preparedOf(inserter, alarms);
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
        ? (inserter.source_placer_id ? alarms.output.get(inserter.source_placer_id) : undefined)
        : alarms.output.get(source);
    const source_fuel = source === null ? undefined : alarms.fuel_put_in.get(source);
    const sinkAlarmed = (tick: number) => sink_alarm !== undefined && (sink_alarm[tick] === 1 || taken_by[tick] === 1);
    const sourceAlarmed = (tick: number) => source_alarm !== undefined && (source_alarm[tick] === 1 || source_fuel?.[tick] === true);
    // after its own update in the tick: the machines' part of the tick, and a take by an inserter updated after it: the
    // game updates the inserter that joined the update list last first (`joinKey`); of two switched on in one tick, the
    // other first (agricultural science: 81 of 81), of two woken in one part of a tick, this one first (5 of 5)
    const joined = alarms.joined;
    const taker_joins = sink_takers.map(it => joined?.get(it.inserter_id));
    let last_join = -1;
    const updatedAfter = (join: number) => join < last_join || join === last_join && last_join % 4 !== JOIN_SWITCH_ON;
    const takenAfter = (tick: number) => sink_takers.some((it, index) => it.held[tick] > it.held[tick - 1]
        && (taker_joins[index] === undefined || updatedAfter(taker_joins[index]![tick - 1])));
    const source_feeders = source === null ? [] : (alarms.feeders.get(source) ?? []).filter(it => it.inserter_id !== inserter.inserter_id);
    const feeder_joins = source_feeders.map(it => joined?.get(it.inserter_id));
    const fuelPutInAfter = (tick: number) => source_fuel?.[tick] === true && source_feeders.some((it, index) => it.held[tick] < it.held[tick - 1]
        && (feeder_joins[index] === undefined || updatedAfter(feeder_joins[index]![tick - 1])));
    // the other takers of its source, and what those updated before it took in the tick
    const source_takers = source === null ? [] : (alarms.taken.get(source) ?? []).filter(it => it.inserter_id !== inserter.inserter_id);
    const source_taker_joins = source_takers.map(it => joined?.get(it.inserter_id));
    const takenBefore = (tick: number) => {
        let items = 0;
        for (let index = 0; index < source_takers.length; index++) {
            const it = source_takers[index], join = source_taker_joins[index];
            if (it.held[tick] > it.held[tick - 1] && join !== undefined && !updatedAfter(join[tick - 1])) items += it.held[tick] - it.held[tick - 1];
        }
        return items;
    };
    const placedAfter = (tick: number) => {
        const item = held_item?.[tick];
        return item == null ? source_items.some(series => series[tick] > 0) : (stockSeriesOf(source_output, item)?.[tick] ?? 0) > 0;
    };
    // when it was updated: what the tick before left, less what the takers updated before it took
    const sourceHadItems = (tick: number) => source_items.reduce((sum, series) => sum + series[tick - 1], 0) > takenBefore(tick);
    const full = (tick: number) => {
        const item = held_item?.[tick];
        return item != null && handSize !== undefined && held[tick] >= handSizeOf(item);
    };

    // the belt lines it takes from, each moving after the belt's part of a tick, and their takers updated before it
    const belt_lines = (inserter.belt_lines ?? []).map(line => {
        let moving = alarms.line_moving.get(line.line_id);
        if (moving === undefined) alarms.line_moving.set(line.line_id, moving = lineMovingOf(line, alarms.hands, to_tick));
        const takers = line.takers.filter(id => id !== inserter.inserter_id).flatMap(id => {
            const hand = alarms.hands.get(id);
            return hand === undefined ? [] : [{ hand, join: joined?.get(id) }];
        });
        return { moving, takers, stack_size: line.stack_size };
    });
    /** Whether a belt line it takes from is moving when it is updated in the tick: after the belt's part, or set moving by a take before it */
    const lineMovingAt = (tick: number): boolean => belt_lines.some(line => line.moving[tick] === 1 || line.takers.some(({ hand, join }) =>
        hand[tick] - hand[tick - 1] >= line.stack_size && join !== undefined && !updatedAfter(join[tick - 1])));

    /** The lists of a sleep in its own update in the tick, waiting for items at its source (bits) */
    const waitingForItems = (tick: number): number => {
        // an empty hand from a belt into a machine that refuses what it would take: asleep on the machine's input list (and
        // the belt lines', which nothing here wakes) only while every line is still; else it stays on the update list
        if (belt_lines.length > 0 && source === null && sink !== null && held[tick] === 0) {
            return lineMovingAt(tick) ? 0 : ON_SINK | ON_OTHER;
        }
        const picked = held[tick] > held[tick - 1];
        let lists = source !== null || inserter.source_placer_id ? ON_SOURCE : 0;
        // with a machine at both ends (agricultural science); from a belt or a chest the rule cannot tell what is there
        if (sink !== null && source !== null && (held[tick] === 0 ? sourceHadItems(tick) : picked)) {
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
        const end = off[tick] === 1 || watched[tick - 1] !== WATCHED_NONE && held[tick] === held[tick - 1]
            ? watched[tick - 1] : watched[tick];
        if (end === WATCHED_SINK) {
            // waiting for room on a belt or in a chest: it stays on the update list (a hand that drops on a belt goes on
            // dropping as the belt makes room; front-exit build)
            return sink !== null ? ON_SINK : 0;
        }
        if (end === WATCHED_SOURCE) {
            // a hand that fell or is full is on its way to the drop
            return held[tick] < held[tick - 1] || full(tick) ? 0 : waitingForItems(tick);
        }
        return 0;
    };
    /** The lists of a sleep in its own update read off its hand, for an inserter that takes from a machine (or 0) */
    const takerSleep = (tick: number): number =>
        source === null || inserter.held === undefined || held_item === undefined || handSize === undefined || held[tick] < held[tick - 1] || full(tick) || inserter.drop_room?.[tick] === false || armAway(tick) ? 0 : waitingForItems(tick);
    /** The list alarmed after its own update in the tick, of those it went to sleep on in it, and the part of the tick */
    let woke_in = JOIN_MACHINES;
    const alarmedAfter = (slept: number, tick: number): WatchedEnd | null => {
        if ((slept & ON_SINK) !== 0 && takenAfter(tick)) {
            woke_in = JOIN_INSERTERS;
            return "sink";
        }
        if ((slept & ON_SOURCE) !== 0 && fuelPutInAfter(tick)) {
            woke_in = JOIN_INSERTERS;
            return "source";
        }
        woke_in = JOIN_MACHINES;
        if ((slept & ON_SOURCE) !== 0 && source_alarm !== undefined && source_alarm[tick] === 1 && placedAfter(tick)) {
            return "source";
        }
        if ((slept & ON_SINK) !== 0 && sink_alarm !== undefined && sink_alarm[tick] === 1) {
            return "sink";
        }
        return null;
    };

    let lists = 0;
    let awake = off[0] !== 1;
    let woken_at_sink = 0, woken_at_source = 0, away = 0, alarm_count = 0, enabled = 0, waiting = 0;
    for (let tick = 1; tick < to_tick; tick++) {
        const counting = tick >= first;
        const updated_off = off[tick - 1] === 1;
        let woke: WatchedEnd | null = null;
        if (lists !== 0) {
            // asleep when the tick began: the first alarm on one of its lists wakes it, an inserter's before a machine's
            woke_in = JOIN_INSERTERS;
            if ((lists & ON_SINK) !== 0 && taken_by[tick] === 1) {
                woke = "sink";
            } else if ((lists & ON_SOURCE) !== 0 && source_fuel?.[tick] === true) {
                woke = "source";
            } else {
                woke_in = JOIN_MACHINES;
                if ((lists & ON_SINK) !== 0 && sink_alarm !== undefined && sink_alarm[tick] === 1) {
                    woke = "sink";
                } else if ((lists & ON_SOURCE) !== 0 && source_alarm !== undefined && source_alarm[tick] === 1) {
                    woke = "source";
                }
            }
            if (woke !== null || held[tick] !== held[tick - 1]) {
                // woken, or its hand moved: on the update list again (a list nothing here reads, a belt's, woke it)
                lists = 0;
                awake = true;
            }
        } else if (awake) {
            if (updated_off) {
                // an update that finds it disabled leaves it on no list, once a full hand is dropped and the arm is back
                awake = armAway(tick) || full(tick);
            } else if (watched[tick] !== WATCHED_NONE) {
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
        // what is asleep, off or working stays so up to the next event
        let next = tick + 1;
        if (next < to_tick && events[next] !== 1 && (lists !== 0 || !awake || off[tick] !== 1 && watched[tick] === WATCHED_NONE)) {
            next = events.indexOf(1, next);
            if (next < 0 || next > to_tick) next = to_tick;
        }
        trace?.(tick, next, lists, awake, last_join);
        if (counting) {
            // an alarm in a tick it showed a wait with its arm away after the tick before: not on a list, kept apart
            const shown_end = watched[tick - 1];
            if (shown_end !== WATCHED_NONE && armAway(tick - 1) && (shown_end === WATCHED_SINK ? sinkAlarmed(tick) : sourceAlarmed(tick))) away++;
            if (woke === "sink") woken_at_sink++;
            if (woke === "source") woken_at_source++;
            if (woke !== null) onWake?.(inserter.inserter_id, tick, woke, woke_in === JOIN_INSERTERS ? "inserter" : "machine");
            alarm_count += (sourceAlarmed(tick) ? 1 : 0) + (sinkAlarmed(tick) ? 1 : 0);
            if (off[tick] !== 1) {
                enabled++;
                if (watched[tick] !== WATCHED_NONE) waiting++;
            }
        }
        const passed = next - Math.max(tick + 1, first);
        if (passed > 0 && off[tick] !== 1) {
            enabled += passed;
            if (watched[tick] !== WATCHED_NONE) waiting += passed;
        }
        tick = next - 1;
    }
    return { woken_at_sink, woken_at_source, away, alarms: alarm_count, enabled, waiting };
}


/**
 * What alarmed the list of a wake-up: the machine (a craft start or a fuel item taken on its input list, a result on its
 * output list), or another inserter (a take from the machine's output on its input list, fuel put in on its output list)
 */
export type WakeCause = "machine" | "inserter";


/** Called once for each wake-up counted, with the tick it happens in, the end whose machine woke the inserter, and what alarmed that list */
export type WakeListener = (inserter_id: string, tick: number, end: WatchedEnd, by: WakeCause) => void;


/** Called for the ticks from `tick` up to `to`, exclusive, of the whole run after which the inserter is asleep on a list */
export type SleepListener = (inserter_id: string, tick: number, to: number) => void;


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
 * and in none of 1,198 in which a craft gave nothing). Any other belt and chest finishes no crafts and wakes no one here.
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
    onAsleep?: SleepListener,
): WakeUps {
    const first = Math.max(1, from_tick);
    const ticks = Math.max(0, to_tick - first);
    const true_starts_unknown = machines.filter(machine => machine.true_starts === undefined).map(machine => machine.machine_id);
    const kept_alarms = keptListsAlarmsInOrder(inserters, machines, to_tick);
    const counted = inserters.map(inserter =>
        ({ inserter_id: inserter.inserter_id, ...countKeptLists(inserter, kept_alarms, first, to_tick, onWake, onAsleep && ((tick, to, lists) => {
            if (lists !== 0) onAsleep(inserter.inserter_id, tick, to);
        })) }));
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
    /** The machine whose result target the inserter takes from (see WatchingInserter) */
    source_placer_id?: string | null;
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
export function wakeUpsOfStock(stock: StockRecording, ends: readonly InserterEnds[], from_tick: number, onWake?: WakeListener, onAsleep?: SleepListener): WakeUps {
    const { inserters, machines } = watchedOfStock(stock, ends);
    return wakeUps(inserters, machines, from_tick, stock.ticks, onWake, onAsleep);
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
 * A ghost wakeup of a run: an alarm that woke an inserter the clock had switched off while it was asleep on a machine's
 * list (a switch-off sends no alarm, so it kept the list; see `countKeptLists`). The update the alarm brings finds the
 * inserter disabled and does nothing else.
 */
export interface GhostWakeUp {
    inserter_id: string;
    /** The tick of the wakeup */
    tick: number;
    /** The end whose machine woke it */
    end: WatchedEnd;
    /** The first tick the inserter showed disabled, of the switch-off before the wakeup: its update in that tick was its last enabled one */
    switched_off: number;
    /** The tick it went to sleep on the list, in its own update, before the switch-off */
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
        let asleep_from = -1, lists_before = 0;
        countKeptLists(inserter, kept_alarms, first, to_tick, (inserter_id, tick, end) => {
            if (states[tick - 1] !== OFF) return;
            let switched_off = tick - 1;
            while (switched_off > 0 && states[switched_off - 1] === OFF) switched_off--;
            ghosts.push({ inserter_id, tick, end, switched_off, asleep_from });
        }, (tick, _to, lists) => {
            if (lists !== 0 && lists_before === 0) asleep_from = tick;
            lists_before = lists;
        });
        return ghosts;
    });
}
