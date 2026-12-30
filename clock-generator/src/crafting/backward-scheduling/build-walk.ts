import type { BuildModel } from "./build-model";
import {
    EPS, startState, stateKey,
    type AskedStart, type HandRecord, type LaneReach, type Output, type WalkInserter, type WalkItem, type WalkMachine, type WalkOptions, type WalkPlan, type WalkResult, type WalkState,
} from "./walk-state";
import type { WakeCount } from "./wake-count";

/** The walks that a caller has made and their ticks, to limit its work */
export interface WalkCount {
    walks: number;
    ticks: number;
}

/** What the productivity bar may be short of full by rounding, in energy or in bars */
const BAR_EPS = 1e-6;
/** What a count of crafts or a share of the hands may be off by rounding */
const SHARE_EPS = 1e-9;
/** Chosen: the most crafts that a machine finishes in one tick */
const MAX_CRAFTS_PER_TICK = 2000;
/** Chosen: how much a machine holds of a result that is not its main one, in stacks, and the stack where it is not known */
const MOST_STACKS_HELD = 4;
const UNKNOWN_STACK = 1000;
/** Chosen: the age of the request of an inserter that has its own first tick, higher than that of any slot */
const PACED_AGE = 1e6;

/** Whether a machine takes no more ingredients because of what it holds of its products */
function isOutputBlocked(machine: WalkMachine): boolean {
    for (const { placement, block, held, is_main } of machine.outputs) {
        if (!placement && block && held >= block.ingredients_blocked_at - EPS && (block.rule !== "overload" || is_main)) return true;
    }
    return false;
}

function hasIngredients(machine: WalkMachine): boolean {
    for (const slot of machine.slots) if (!(slot.amount >= slot.per_craft - EPS)) return false;
    return true;
}

/** Whether so much more of the main product fits its stack. A machine that places it has room always. */
function hasRoom({ main }: WalkMachine, amount: number): boolean {
    return main === null || main.placement !== null || main.held + amount <= main.block!.stack;
}

function hasRoomForCraft(machine: WalkMachine): boolean {
    return hasRoom(machine, machine.main?.amount ?? 0);
}

function isBarFull({ bonus_per_craft, bonus_bar, energy_required }: WalkMachine): boolean {
    return bonus_per_craft > 0 && bonus_bar * energy_required + BAR_EPS - energy_required >= 0;
}

/** Whether what is made already has no room, so that the machine stands still */
function isHeldUp(machine: WalkMachine): boolean {
    return machine.pending > 0 || (isBarFull(machine) && !hasRoomForCraft(machine));
}

/** Puts what is pending of the main product into its stack as far as it fits */
function settlePending(machine: WalkMachine): void {
    if (!(machine.pending > 0)) return;
    const main = machine.main!;
    const fits = Math.min(main.block!.stack - main.held, machine.pending);
    if (fits > 0) {
        main.held += fits;
        machine.pending -= fits;
    }
}

function store(output: Output, amount: number): void {
    if (amount <= 0) return;
    if (output.placement_slot) output.placement_slot.amount += amount;
    else if (output.placement_buffer) output.placement_buffer.amount += amount;
    else output.held = Math.min(output.held + amount, MOST_STACKS_HELD * (output.block?.stack ?? UNKNOWN_STACK));
}

/** Pays the results of a craft or of a full productivity bar */
function payResults(machine: WalkMachine, is_bonus: boolean): void {
    machine.has_paid = true;
    for (const output of machine.outputs) {
        let amount = is_bonus ? output.bonus_amount : output.amount;
        if (!output.is_whole) {
            output.fraction += output.average;
            amount = Math.floor(output.fraction + EPS);
            output.fraction -= amount;
        }
        if (output === machine.main && !output.placement) {
            machine.pending += amount;
            settlePending(machine);
        } else {
            store(output, amount);
        }
    }
}

function payFullBars(machine: WalkMachine): void {
    while (isBarFull(machine) && hasRoomForCraft(machine)) {
        machine.bonus_bar -= 1;
        if (machine.bonus_bar < 0 && machine.bonus_bar > -SHARE_EPS) machine.bonus_bar = 0;
        payResults(machine, true);
    }
    settlePending(machine);
}

function canStartCraft(machine: WalkMachine): boolean {
    if (!hasIngredients(machine) || !hasRoomForCraft(machine)) return false;
    for (const { placement, placement_slot } of machine.outputs) {
        if (placement && placement.stop !== null && (placement_slot?.amount ?? 0) >= placement.stop) return false;
    }
    return true;
}

/** One tick of a machine, which can finish several crafts in it */
function stepMachine(machine: WalkMachine): void {
    machine.has_paid = false;
    payFullBars(machine);
    const { energy_required, bonus_per_craft } = machine;
    let energy = machine.speed / 60, crafts = 0;
    machine.has_started = false;
    while (energy > 0 && crafts++ < MAX_CRAFTS_PER_TICK) {
        if (isHeldUp(machine)) break;
        if (machine.progress <= 0) {
            if (!canStartCraft(machine)) break;
            for (const slot of machine.slots) slot.amount -= slot.per_craft;
            machine.progress = 0;
            machine.has_started = true;
        }
        const rest = energy_required - machine.progress;
        if (rest > energy) {
            machine.progress += energy;
            machine.bonus_bar += energy / energy_required * bonus_per_craft;
            break;
        }
        machine.bonus_bar += rest / energy_required * bonus_per_craft;
        machine.progress = 0;
        payFullBars(machine);
        payResults(machine, false);
        energy -= rest;
    }
}

/** Whether the machine will take no more ingredients within so many ticks, by what it makes until then */
function blocksWithin(machine: WalkMachine, ticks: number): boolean {
    const { main, progress, energy_required } = machine;
    if (!main || main.placement || !main.block || progress <= 0 && !hasIngredients(machine)) return false;
    const crafts = ticks * machine.speed / 60 / energy_required;
    const made = Math.floor(progress / energy_required + crafts + SHARE_EPS) + Math.floor(machine.bonus_bar + crafts * machine.bonus_per_craft + BAR_EPS);
    return main.held + made * main.amount >= main.block.ingredients_blocked_at;
}

/**
 * Whether the sink of an item takes a hand now. A machine whose output stopped it at the start of the tick opens again
 * only on the next one, except for `same_tick`: an inserter that acts on this tick after the take (`actsAfterTake`).
 */
function isAccepted({ slot, sink_machine, sink_buffer }: WalkItem, same_tick: boolean): boolean {
    if (slot) {
        return slot.amount < slot.limit - EPS
            && (slot.is_fuel || (same_tick || !sink_machine!.is_blocked) && !isOutputBlocked(sink_machine!));
    }
    return sink_buffer ? sink_buffer.amount < sink_buffer.target : true;
}

/** Whether a machine takes none of its ingredients now, or a container is full. A belt takes everything. */
function takesNothing({ sink_machine, sink_buffer }: WalkItem): boolean {
    if (!sink_machine) return sink_buffer !== null;
    return sink_machine.is_blocked || isOutputBlocked(sink_machine) || sink_machine.slots.every(slot => slot.amount >= slot.limit - EPS);
}

/** The first item that its sink takes. A machine counts as open only on the tick after the one on which it opens. */
function firstAccepted(items: readonly WalkItem[]): WalkItem | null {
    return items.find(item => isAccepted(item, false)) ?? null;
}

/** The stack that an inserter takes from: on the first of its lanes that has one within its reach */
function stackInReach(reaches: readonly LaneReach[]): { lane: LaneReach["lane"]; stack: number } | null {
    for (const { lane, edge, length } of reaches) {
        const stack = lane.stackWithin(edge, length);
        if (stack !== null) return { lane, stack };
    }
    return null;
}

function amountAvailable({ stop, now }: WalkState, { key, reaches, output, source_buffer }: WalkItem): number {
    if (reaches) {
        const found = stackInReach(reaches);
        return found ? found.lane.amountOf(found.stack) : 0;
    }
    if (output) return output.held;
    if (source_buffer) return source_buffer.amount;
    return stop !== null && stop.item === key && now >= stop.from && now < stop.to ? 0 : Infinity;
}

/** Whether the machine that an item comes from makes no more until some of it is taken, so that waiting brings nothing */
function isSourceStuck({ source_machine }: WalkItem): boolean {
    if (!source_machine || !isOutputBlocked(source_machine) || source_machine.progress > 0) return false;
    return !hasIngredients(source_machine) || isHeldUp(source_machine) || !hasRoom(source_machine, source_machine.main!.amount);
}

/** Whether an inserter takes a part of its hand, since its source makes no more until then */
function isLastOfSource(item: WalkItem, available: number): boolean {
    return item.output !== null && available >= 1 && isSourceStuck(item);
}

/** Whether the window of an inserter opens on this tick */
function isOpening({ now, cycle_ticks }: WalkState, { windows }: WalkInserter): boolean {
    return windows !== null && windows[(now + cycle_ticks - 1) % cycle_ticks] === 0;
}

/** Whether the clock switches an inserter on for this tick. One that comes back to its source on this very tick is awake already. */
function isSwitchedOn(state: WalkState, inserter: WalkInserter): boolean {
    return isOpening(state, inserter) && inserter.home_at < state.now;
}

/**
 * Whether an inserter acts on this tick after the take that opened the machine. One that has found the machine full sleeps, and
 * the take wakes it for the next tick. It is awake on this tick where its window opens now, where it has just come back to its
 * source, or where a craft that began at the end of the last tick has woken it. The taker goes first if its window opens now. With
 * a part of its hand from a belt it is also awake where it has not looked in vain yet.
 */
function actsAfterTake(state: WalkState, inserter: WalkInserter, { sink_machine }: WalkItem): boolean {
    if (!sink_machine) return false;
    const is_opening = isOpening(state, inserter);
    if (inserter.from_belt && inserter.held > 0 && !is_opening && !inserter.is_asleep) return true;
    return sink_machine.is_just_opened && (is_opening || sink_machine.has_started || inserter.home_at === state.now);
}

/** The item for the next pickup: the rest of the hand, or the first that is there and is wanted, or the first that is wanted */
function itemToPick(state: WalkState, inserter: WalkInserter): WalkItem | null {
    const { held_item, items } = inserter;
    if (held_item) {
        const goes_on = isAccepted(held_item, actsAfterTake(state, inserter, held_item)) || !inserter.from_belt && firstAccepted(items) !== null;
        return goes_on ? held_item : null;
    }
    for (const item of items) if (isAccepted(item, actsAfterTake(state, inserter, item)) && amountAvailable(state, item) >= 1) return item;
    return firstAccepted(items);
}

/** Whether a sibling is so far behind its share of the hands that it goes first */
function isAheadOfSiblings({ siblings, made, planned }: WalkInserter): boolean {
    for (const it of siblings) if ((made + 1) / planned > (it.made + 1) / it.planned + 1 / it.planned + SHARE_EPS) return true;
    return false;
}

/** Whether a rival is ready for the product and further behind its share of the hands */
function isAheadOfRivals({ rivals, made, planned }: WalkInserter, now: number): boolean {
    for (const it of rivals) {
        if (now >= it.home_at && firstAccepted(it.items) !== null
            && (it.made + 1) / it.planned + 1 / planned < (made + 1) / planned - SHARE_EPS) return true;
    }
    return false;
}

/** Whether the hand would take what a loop of machines needs to go on, while nothing else can feed the loop */
function starvesLoop({ loop_hand, loop_feeder }: WalkInserter, item: WalkItem): boolean {
    if (!loop_hand) return false;
    const output = item.output!, returned = item.source_machine!.slot_by_item.get(item.key)?.amount ?? 0;
    if (!(output.held - item.hand + returned * output.expected_per_craft < loop_hand)) return false;
    return !(loop_feeder && loop_feeder.output && loop_feeder.output !== output && loop_feeder.output.held >= loop_feeder.hand);
}

/** Whether an inserter without a window waits: until a whole hand is there and wanted, and it is its turn */
function waitsOnDemand({ slack, now }: WalkState, inserter: WalkInserter, item: WalkItem, available: number, needed: number): boolean {
    const { slot, output } = item;
    const has_hand = available >= needed - EPS;
    if (inserter.held > 0) return !inserter.from_belt && !has_hand && !isLastOfSource(item, available);
    if (slot && (slot.open_ticks < 1 + slack || !slot.is_fuel && blocksWithin(item.sink_machine!, item.pickup - 1 + slack))) return true;
    if (has_hand ? output !== null && output.ready_ticks < slack && !isSourceStuck(item) : !isLastOfSource(item, available)) return true;
    if (isAheadOfSiblings(inserter)) return true;
    return !inserter.starts && (isAheadOfRivals(inserter, now) || starvesLoop(inserter, item));
}

/** Takes the items out of the source. Returns whether the inserter swings, and does not wait for the rest of its hand. */
function pickUp(state: WalkState, inserter: WalkInserter, item: WalkItem, amount: number): boolean {
    const { stop, now } = state;
    if (item.reaches) {
        const { lane, stack } = stackInReach(item.reaches)!;
        lane.take(stack, amount);
    } else if (item.output) {
        const machine = item.source_machine!, was_blocked = isOutputBlocked(machine);
        item.output.held -= amount;
        if (was_blocked && !isOutputBlocked(machine) && isOpening(state, inserter)) machine.is_just_opened = true;
    } else if (item.source_buffer) item.source_buffer.amount -= amount;
    state.wakes?.onTake(inserter, item, amount, now);
    inserter.held += amount;
    inserter.held_item = item;
    if (inserter.held < item.hand - EPS && inserter.waits_for_full_hand) return false;

    // from a belt the items come one after the other, and the swing begins with the last one
    const pickup_end = now + (inserter.from_belt && !inserter.waits_for_full_hand ? item.pickup - 1 : 0);
    inserter.drops.push({ at: pickup_end + 1 + inserter.rotation_ticks, item, amount: inserter.held });
    inserter.held = 0;
    inserter.held_item = null;
    inserter.home_at = pickup_end + item.cycle - item.pickup + 1;
    inserter.made++;
    if (stop?.inserters?.has(inserter.id) && now >= stop.from && now < stop.to) {
        inserter.home_at = stop.to + item.cycle - item.pickup - inserter.rotation_ticks;
    }
    return true;
}

function dropArrived({ now, wakes }: WalkState, inserter: WalkInserter): void {
    const { drops } = inserter;
    while (drops.length && drops[0].at <= now) {
        const { item, amount } = drops.shift()!;
        if (item.slot) item.slot.amount += amount;
        else if (item.sink_buffer) item.sink_buffer.amount += amount;
        wakes?.onDrop(inserter, item, now);
    }
}

function countMiss(state: WalkState, inserter: WalkInserter): void {
    if (!inserter.is_asleep) state.misses++;
    inserter.is_asleep = true;
}

/** Notes the hand that is full now, with the latched start that it answers */
function recordOf(inserter: WalkInserter, item: WalkItem, now: number, tick: number): HandRecord {
    const { first_pickup, serving } = inserter;
    const topped = !inserter.from_belt && first_pickup !== now ? inserter.partial_pickups : undefined;
    const record: HandRecord = { start: first_pickup - (now - tick), end: tick, item: item.key, topped };
    if (serving) {
        record.latched_start = serving.index;
        record.late = Math.max((topped ? now : first_pickup) - serving.since, 0);
    }
    return record;
}

/** Takes the oldest hand that is asked for off the list. Gives the last of its starts that have come, null where none waits. */
function nextAsked({ asked, further }: WalkInserter): AskedStart | null {
    let start = asked.shift() ?? null;
    while (start && asked.length && further?.has(asked[0].index)) start = asked.shift()!;
    return start;
}

/** Notes a latched start on its tick. One that goes on with a hand is lost where that hand has left already. */
function askFor(inserter: WalkInserter, start: AskedStart): void {
    if (inserter.further?.has(start.index) && inserter.asked.length === 0) {
        if (inserter.serving) inserter.serving = start;
        return;
    }
    // a hand that still waits when its tick comes again is lost
    if (inserter.asked[0]?.index === start.index) nextAsked(inserter);
    inserter.asked.push(start);
}

/** Lets an inserter at its source look for a hand and pick up what it can */
function act(state: WalkState, inserter: WalkInserter, tick: number, hands: HandRecord[]): void {
    const { now, has_windows } = state;
    const is_topping = inserter.held > 0;
    if (!has_windows && !inserter.starts && !is_topping && inserter.due !== undefined
        && now < inserter.due + inserter.made * state.cycle_ticks / inserter.planned) return;
    const item = itemToPick(state, inserter);
    if (!item) {
        if (state.wakes?.canSleep(inserter, now)) {
            const is_refused = inserter.items.some(it => it.output !== null && it.output.held >= 1);
            state.wakes.sleep(inserter, takesNothing(inserter.items[0]) ? "room" : "items", is_refused, now);
        }
        return countMiss(state, inserter);
    }
    if (inserter.starts && !is_topping && !inserter.asked.length) return;

    const needed = item.hand - inserter.held, available = amountAvailable(state, item);
    if (!has_windows && waitsOnDemand(state, inserter, item, available, needed)) return;
    // at a belt, an inserter that waits for a full hand takes it in even parts over the ticks of its pickup
    const most = inserter.from_belt && inserter.waits_for_full_hand ? Math.ceil(item.hand / item.pickup) : item.hand;
    const amount = Math.min(needed, most, Math.floor(available + EPS));
    if (amount <= 0) {
        if (state.wakes?.canSleep(inserter, now)) state.wakes.sleep(inserter, "items", false, now);
        if (has_windows) countMiss(state, inserter);
        return;
    }

    inserter.is_asleep = false;
    if (!is_topping) inserter.first_pickup = now;
    const swings = pickUp(state, inserter, item, amount);
    // a start that comes while the hand fills waits for a hand of its own
    if (!is_topping) inserter.serving = nextAsked(inserter);
    if (swings) {
        hands.push(recordOf(inserter, item, now, tick));
        inserter.partial_pickups = undefined;
        inserter.serving = null;
    } else if (!inserter.from_belt) {
        (inserter.partial_pickups ??= []).push(tick);
        if (state.wakes?.canSleep(inserter, now)) state.wakes.sleep(inserter, "items", true, now);
        if (has_windows) {
            state.misses++;
            inserter.is_asleep = true;
        }
    }
}

/** For how many ticks a machine has waited for what an inserter brings; the longest wait goes first */
function requestAge({ items, due }: WalkInserter): number {
    let oldest = -1;
    for (const { slot } of items) oldest = Math.max(oldest, slot ? slot.open_ticks : due !== undefined ? PACED_AGE : 0);
    return oldest;
}

/**
 * Puts the inserters of a tick in the order in which they act. As in the simulator (docs/simulator.md, "The update list"), those
 * that are switched on now go before all that are awake, and of them the one wired last goes first. The others go by the age of
 * their request. For inserters that a machine or a take has woken this is not always the order of the simulator.
 */
function sortByTurn(state: WalkState, acting: WalkInserter[]): void {
    const switched_on = new Set(acting.filter(it => isSwitchedOn(state, it)));
    acting.sort((a, b) => Number(switched_on.has(b)) - Number(switched_on.has(a))
        || (switched_on.has(a) ? 0 : requestAge(b) - requestAge(a)) || b.wired_place - a.wired_place || a.index - b.index);
}

function fillFromDrills({ drills, wakes, now }: WalkState): void {
    for (const { slot, buffer, slot_stop, rate, to } of drills) {
        if (buffer && buffer.amount < buffer.target && Math.floor(buffer.amount + rate) > Math.floor(buffer.amount)) wakes?.onResult(to, now);
        if (slot && slot.amount < slot_stop) slot.amount = Math.min(slot_stop, slot.amount + rate);
        if (buffer && buffer.amount < buffer.target) buffer.amount = Math.min(buffer.target, buffer.amount + rate);
    }
}

/** Moves the shared lanes on. Nothing comes onto them while the supply of their item is stopped. */
function moveLanes({ shared_lanes, stop, now }: WalkState): void {
    for (const [lane, item] of shared_lanes?.lanes ?? []) {
        lane.is_stopped = stop !== null && stop.item === item && now >= stop.from && now < stop.to;
        // the lanes stand as they are given on the first tick
        if (now > 0) lane.step();
    }
}

/** Sees at the start of a tick which ingredients each machine takes */
function openSlots({ machines }: WalkState): void {
    for (const machine of machines) {
        const is_blocked = isOutputBlocked(machine);
        machine.is_blocked = is_blocked;
        machine.is_just_opened = false;
        for (const slot of machine.slots) {
            slot.open_ticks = slot.amount < slot.limit - EPS && (slot.is_fuel || !is_blocked) ? slot.open_ticks + 1 : 0;
        }
    }
}

/** Puts down what has arrived, asks for the latched starts of this tick, and returns the inserters that may act on it, in the order in which they do */
function insertersThatMayAct(state: WalkState, tick: number): WalkInserter[] {
    const { inserters, now } = state;
    const acting: WalkInserter[] = [];
    for (const inserter of inserters) {
        // asked here, since most ticks have nothing that arrives
        if (inserter.drops.length && inserter.drops[0].at <= now) dropArrived(state, inserter);
        for (const index of inserter.starts?.get(tick) ?? []) askFor(inserter, { index, since: now });
        if (now < inserter.home_at) continue;
        // on the first tick of all no window is open yet
        if (inserter.windows && (!inserter.windows[tick] || now === 0)) continue;
        if (state.wakes && isSwitchedOn(state, inserter)) state.wakes.onSwitchOn(inserter, now);
        acting.push(inserter);
    }
    if (acting.length > 1) sortByTurn(state, acting);
    return acting;
}

/** What the machines have done on a tick wakes the inserters at them: first all that began a craft, then all that made something */
function wakeByMachines(wakes: WakeCount, machines: readonly WalkMachine[], now: number): void {
    for (const { has_started, key } of machines) if (has_started) wakes.onStart(key, now);
    for (const { has_paid, key, outputs } of machines) {
        if (!has_paid) continue;
        wakes.onResult(key, now);
        for (const { placement } of outputs) if (placement) wakes.onResult(placement.to, now);
    }
}

function stepMachines({ machines, wakes, now }: WalkState): void {
    for (const machine of machines) stepMachine(machine);
    if (wakes) wakeByMachines(wakes, machines, now);
    for (const { outputs } of machines) {
        for (const output of outputs) output.ready_ticks = output.largest_hand && output.held >= output.largest_hand ? output.ready_ticks + 1 : 0;
    }
}

/**
 * Walks through the build tick by tick, for `options.cycles` window cycles or until its state comes back. It
 * counts items and ticks only: a belt from outside never runs out unless the copies share it, and an inserter is away for the ticks of its swing.
 * The walk adds itself and its ticks to `count`, those of a walk of all copies once for each copy.
 */
export function walk(model: BuildModel, plan: WalkPlan, options: WalkOptions, count: WalkCount): WalkResult {
    const state = startState(model, plan, options);
    const { cycle_ticks, inserters, stop } = state;
    const record: Map<string, HandRecord[]>[] = [], misses: number[] = [], wakeups: number[] = [];
    const seen = new Map<string, number>();
    let cycle = 0, repeat = 0;
    for (; cycle < options.cycles; cycle++) {
        const key = stateKey(state);
        if (!stop || state.now >= stop.to) {
            const before = seen.get(key);
            if (before !== undefined) {
                repeat = cycle - before;
                break;
            }
            seen.set(key, cycle);
        }
        const hands = new Map<string, HandRecord[]>(inserters.map(it => [it.id, []]));
        record.push(hands);
        state.misses = 0;
        const woken = state.wakes?.total ?? 0;
        for (let tick = 0; tick < cycle_ticks; tick++, state.now++) {
            moveLanes(state);
            state.wakes?.onTick(state.now);
            fillFromDrills(state);
            openSlots(state);
            for (const inserter of insertersThatMayAct(state, tick)) act(state, inserter, tick, hands.get(inserter.id)!);
            stepMachines(state);
        }
        for (const inserter of inserters) if (inserter.due !== undefined) inserter.wanted += inserter.planned;
        misses.push(state.misses);
        if (state.wakes) wakeups.push(state.wakes.total - woken);
    }
    count.walks++;
    count.ticks += cycle * cycle_ticks * (state.shared_lanes?.copies ?? 1);
    return { record, cycles: cycle, repeat, misses, wakeups };
}
