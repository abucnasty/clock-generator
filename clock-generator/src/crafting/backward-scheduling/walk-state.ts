import { mod } from "../../data-types/fraction";
import type { MachineNode, OutputBlockFacts } from "../../data-types/planner-facts";
import type { BeltLane } from "./belt-lane";
import { itemKey, type BuildModel, type InserterItem, type ModelInserter, type ModelPlacement } from "./build-model";
import { WakeCount } from "./wake-count";

/** The amounts are sums of fractions, so a comparison of amounts allows for this much rounding */
export const EPS = 1e-7;

/** Chosen: the items that a store holds at the start and is filled up to, where no windows are given */
const STORE_ITEMS = 64;
/** Chosen: how a machine that makes its own ingredients is filled at the start. A stack counts as 50 where it is not known. */
const LOOP_SEED = { unknown_stack: 50, extra: 64, most: 200 };

/** A time without supply, from `from` up to and without `to` */
export interface SupplyStop {
    readonly from: number;
    readonly to: number;
    /** The item that does not come from outside the build */
    readonly item?: string;
    /** The inserters that cannot put down what they hold */
    readonly inserters?: ReadonlySet<string>;
}

export interface WalkPlan {
    readonly cycle_ticks: number;
    /** The hands of each inserter in a window cycle */
    readonly hands: ReadonlyMap<string, number>;
    /** The first tick of the terminal inserters (`duesOf`) */
    readonly dues: ReadonlyMap<string, number>;
    /** The ticks by which an inserter without a window waits longer than it has to */
    readonly slack: number;
}

/** The part of a shared lane that an inserter reaches: from its downstream edge on, in parts of a tile (`PARTS_PER_TILE`) */
export interface LaneReach {
    readonly lane: BeltLane;
    readonly edge: number;
    readonly length: number;
}

/** The lanes that the copies of a build share, for one walk: it moves them */
export interface SharedLanes {
    readonly copies: number;
    /** Each lane with its item */
    readonly lanes: ReadonlyMap<BeltLane, string>;
    /** What an inserter reaches of the lanes with an item, by `reachKey`. It takes from the first one that has a stack there. */
    readonly reaches: ReadonlyMap<string, readonly LaneReach[]>;
}

export const reachKey = (inserter: string, item: string) => `${inserter}/${item}`;

/** From empty machines, with an entry for each tick of the window cycle that is 1 where the inserter may start */
interface WindowedWalk {
    readonly cold: true;
    readonly cycles: number;
    readonly windows: ReadonlyMap<string, Uint8Array>;
    /** The place of each inserter in the wiring order of the clock (`wiredPlacesOf`). Without it the order of the model decides a tie. */
    readonly wired_places?: ReadonlyMap<string, number>;
    readonly stop?: SupplyStop;
    readonly shared_lanes?: SharedLanes;
    /** Whether the wakeups are counted */
    readonly counts_wakeups?: boolean;
}

/** From empty machines, with the ticks on which each inserter is asked for a hand. It makes the hand as soon as it can. */
interface LatchedWalk {
    readonly cold: true;
    readonly cycles: number;
    readonly starts: ReadonlyMap<string, readonly number[]>;
    /** The starts that go on with the hand of the start before them, by their index. Each other start begins a hand. */
    readonly further?: ReadonlyMap<string, ReadonlySet<number>>;
}

/** Each inserter swings when its machine needs it, from empty (`cold`) or from full machines */
interface DemandWalk {
    readonly cold: boolean;
    readonly cycles: number;
}

export type WalkOptions = WindowedWalk | LatchedWalk | DemandWalk;

/** One hand of an inserter. The ticks count from the start of the window cycle in which the hand was full. */
export interface HandRecord {
    /** The tick of the first pickup, below 0 where that was in an earlier window cycle */
    readonly start: number;
    readonly end: number;
    readonly item: string;
    /** The pickups before the last one, for an inserter that filled its hand in several */
    readonly topped: number[] | undefined;
    /** Which of the latched starts the hand answers, and by how many ticks it came late */
    latched_start?: number;
    late?: number;
}

export interface WalkResult {
    /** For each window cycle the hands of each inserter */
    readonly record: ReadonlyMap<string, HandRecord[]>[];
    /** The window cycles that were walked */
    readonly cycles: number;
    /** The window cycles after which the state came back, 0 where it did not */
    readonly repeat: number;
    /** For each window cycle how often an inserter looked for a hand and found none */
    readonly misses: number[];
    /** For each window cycle the wakeups of the inserters, where they are asked for */
    readonly wakeups: number[];
}

/** An ingredient or the fuel in a machine */
interface Slot {
    readonly key: string;
    readonly limit: number;
    readonly per_craft: number;
    readonly is_fuel: boolean;
    amount: number;
    /** For how many ticks the machine has taken the item */
    open_ticks: number;
}

/** An item in a container or on a lane that the build both fills and empties */
interface Buffer {
    amount: number;
    readonly target: number;
}

/** A result of a machine that is an item */
export interface Output {
    readonly key: string;
    readonly is_main: boolean;
    /** What a craft and what a full productivity bar pay, where it is a whole number */
    readonly amount: number;
    readonly bonus_amount: number;
    readonly is_whole: boolean;
    /** The average that is paid instead where it is not, and the part of an item that is left over */
    readonly average: number;
    fraction: number;
    readonly expected_per_craft: number;
    readonly block: OutputBlockFacts["per_result"][number] | undefined;
    held: number;
    /** The largest hand that takes it, and for how many ticks that hand could have been filled */
    largest_hand: number;
    ready_ticks: number;
    /** Where the machine puts it by itself, null where inserters take it */
    readonly placement: ModelPlacement | null;
    placement_slot: Slot | null;
    placement_buffer: Buffer | null;
}

export interface WalkMachine {
    readonly key: string;
    readonly slots: readonly Slot[];
    readonly slot_by_item: ReadonlyMap<string, Slot>;
    readonly outputs: readonly Output[];
    readonly output_by_item: ReadonlyMap<string, Output>;
    readonly main: Output | null;
    readonly energy_required: number;
    readonly speed: number;
    /** What a craft adds to the productivity bar, which is full at 1 */
    readonly bonus_per_craft: number;
    /** The energy spent on the craft that runs, 0 where none runs */
    progress: number;
    bonus_bar: number;
    /** What was made of the main product and does not fit its stack */
    pending: number;
    /** Whether its output stopped its ingredients at the start of the tick */
    is_blocked: boolean;
    /** Whether a take on this tick ended the stop, by an inserter whose window opens on this tick too */
    is_just_opened: boolean;
    /** Whether it began a craft on the last tick */
    has_started: boolean;
    /** Whether it has made something on this tick */
    has_paid: boolean;
}

interface WalkDrill {
    readonly rate: number;
    /** The amount from which it places no more into the slot */
    readonly slot_stop: number;
    readonly slot: Slot | null;
    readonly buffer: Buffer | null;
    /** The node that it places into */
    readonly to: string;
}

export interface WalkItem extends InserterItem {
    readonly source_machine: WalkMachine | null;
    /** What it is taken from; null for both means that the supply is endless */
    readonly output: Output | null;
    readonly source_buffer: Buffer | null;
    /** The shared lanes that it is taken from, null where the copies share none with it */
    readonly reaches: readonly LaneReach[] | null;
    readonly sink_machine: WalkMachine | null;
    /** What it is put into; null for both means that the sink takes everything */
    readonly slot: Slot | null;
    readonly sink_buffer: Buffer | null;
}

export interface AskedStart {
    readonly index: number;
    readonly since: number;
}

export interface WalkInserter {
    readonly id: string;
    /** Its place in the model */
    readonly index: number;
    /** Its place in the wiring order: of two inserters whose windows open together, or that have waited equally long, the one wired last goes first. -1 where it is not known. */
    readonly wired_place: number;
    readonly items: readonly WalkItem[];
    readonly rotation_ticks: number;
    readonly from_belt: boolean;
    readonly waits_for_full_hand: boolean;
    /** The hands that it is planned to make in a window cycle, and those that it has made in all */
    readonly planned: number;
    made: number;
    /** The planned hands of the window cycles that are over */
    wanted: number;
    readonly due: number | undefined;
    readonly windows: Uint8Array | null;
    /** The latched starts by their tick, and those that are asked for and not begun yet, the oldest first */
    readonly starts: ReadonlyMap<number, readonly number[]> | null;
    asked: AskedStart[];
    /** The starts that go on with the hand of the start before them */
    readonly further: ReadonlySet<number> | undefined;
    /** The latched start that the hand it is filling answers */
    serving: AskedStart | null;
    /** The tick on which it is back at its source */
    home_at: number;
    readonly drops: { readonly at: number; readonly item: WalkItem; readonly amount: number }[];
    held: number;
    held_item: WalkItem | null;
    /** The tick of the first pickup of the hand, and the pickups that did not fill it */
    first_pickup: number;
    partial_pickups: number[] | undefined;
    /** Whether it has looked for a hand and found none, so that it does not count again, and a take wakes it for the next tick */
    is_asleep: boolean;
    /** Those that do the same work from the same source to the same machine */
    siblings: readonly WalkInserter[];
    /** Those that take from the same machine to another place */
    rivals: readonly WalkInserter[];
    /** The hand that has to stay for the rival that keeps a loop of machines going, 0 where there is none */
    loop_hand: number;
    /** What brings the same item into the source machine */
    loop_feeder: WalkItem | undefined;
}

export interface WalkState {
    readonly cycle_ticks: number;
    readonly slack: number;
    readonly has_windows: boolean;
    readonly stop: SupplyStop | null;
    readonly machines: readonly WalkMachine[];
    readonly buffers: readonly Buffer[];
    readonly drills: readonly WalkDrill[];
    readonly shared_lanes: SharedLanes | null;
    readonly inserters: readonly WalkInserter[];
    /** Ticks since the start of the walk */
    now: number;
    /** The looks without a hand in this window cycle */
    misses: number;
    /** Null where the wakeups are not counted */
    readonly wakes: WakeCount | null;
}

function slotsOf(node: MachineNode, cold: boolean): Slot[] {
    const fuel = node.energy.fuel;
    const limits = new Map(node.input_limits.limits.map(limit => [itemKey(limit.item), limit]));
    return [...limits].map(([key, { limit, kind }]) => {
        const as_ingredient = node.production.inputs.find(input => itemKey(input.item) === key)?.per_craft ?? 0;
        return {
            key, limit, is_fuel: kind === "fuel",
            per_craft: as_ingredient + (fuel && key === itemKey(fuel.item) ? fuel.per_craft : 0),
            amount: cold ? 0 : limit, open_ticks: 0,
        };
    });
}

function outputsOf(node: MachineNode, placements: readonly ModelPlacement[]): Output[] {
    const placed = new Map(placements.filter(it => it.placer === node.entity).map(it => [it.item, it]));
    const { productivity } = node.production;
    return node.yield.results.filter(result => result.product_kind !== "fluid").map(result => {
        const key = itemKey(result.item);
        const is_whole = result.probability === 1 && !(result.extra_count_fraction > 0);
        return {
            key, is_main: result.main, amount: result.amount, is_whole,
            // a part of the amount can be left out of productivity, so the bonus is worked out from the average
            bonus_amount: productivity > 0 && is_whole
                ? Math.round((result.expected_per_craft - result.amount) / (productivity / 100)) : result.amount,
            average: result.probability * (result.amount + result.extra_count_fraction),
            fraction: 0,
            expected_per_craft: result.expected_per_craft,
            block: node.output_block.per_result.find(it => itemKey(it.item) === key),
            held: 0, largest_hand: 0, ready_ticks: 0,
            placement: placed.get(key) ?? null, placement_slot: null, placement_buffer: null,
        };
    });
}

/** A machine that makes its own ingredients cannot start from nothing: it is given some, as a player does by hand */
function seedLoop(node: MachineNode, slots: readonly Slot[], outputs: readonly Output[]): void {
    for (const item of [...(node.loop?.self_ingredients ?? []), ...(node.loop?.looping_ingredients ?? [])]) {
        const slot = slots.find(it => it.key === itemKey(item));
        if (!slot) continue;
        const stack = outputs.find(it => it.key === slot.key)?.block?.stack ?? LOOP_SEED.unknown_stack;
        slot.amount = Math.max(slot.amount, Math.min(LOOP_SEED.most, Math.max(stack, slot.limit) + LOOP_SEED.extra));
    }
}

function machineOf(node: MachineNode, placements: readonly ModelPlacement[], cold: boolean): WalkMachine {
    const slots = slotsOf(node, cold), outputs = outputsOf(node, placements);
    seedLoop(node, slots, outputs);
    // a machine without ingredients has filled its output before the clock starts
    if (!cold || slots.length === 0) {
        for (const output of outputs) {
            if (!output.placement && output.is_main) output.held = Math.min(output.block!.ingredients_blocked_at, output.block!.stack);
        }
    }
    return {
        key: node.key, slots, slot_by_item: new Map(slots.map(it => [it.key, it])),
        outputs, output_by_item: new Map(outputs.map(it => [it.key, it])), main: outputs.find(it => it.is_main) ?? null,
        energy_required: node.production.energy_required, speed: node.production.speed, bonus_per_craft: node.production.productivity / 100,
        progress: 0, bonus_bar: 0, pending: 0, is_blocked: false, is_just_opened: false, has_started: false, has_paid: false,
    };
}

/**
 * The items of the containers and lanes that something in the build puts in and something takes out, by node and item.
 * All others are endless. With windows a buffer starts empty and takes what fits; without, it starts full.
 */
function buffersOf(model: BuildModel, has_windows: boolean): Map<string, Map<string, Buffer>> {
    const filled = new Set<string>(), taken = new Set<string>();
    const placeOf = (node: string, item: string) => `${node}/${item}`;
    for (const { items } of model.inserters) {
        for (const item of items) {
            filled.add(placeOf(item.to, item.key));
            for (const from of item.from_lanes.length ? item.from_lanes : [item.from]) taken.add(placeOf(from, item.key));
        }
    }
    for (const placement of model.placements) {
        filled.add(placeOf(placement.to, placement.item));
        // what a drill fills is a buffer too where no inserter empties it
        if (model.nodes.get(placement.placer)?.kind === "drill") taken.add(placeOf(placement.to, placement.item));
    }

    const buffers = new Map<string, Map<string, Buffer>>();
    for (const node of model.nodes.values()) {
        if (node.kind !== "container" && node.kind !== "lane") continue;
        const own = new Map<string, Buffer>(), prefix = placeOf(node.key, "");
        const storage = node.kind === "container" ? node.storage : undefined;
        for (const place of filled) {
            if (!place.startsWith(prefix) || !taken.has(place) || storage?.constant_supply) continue;
            const key = place.slice(prefix.length);
            const capacity = storage?.capacity_by_item?.find(it => itemKey(it.item) === key)?.capacity;
            own.set(key, has_windows ? { amount: 0, target: capacity ?? Infinity } : { amount: STORE_ITEMS, target: STORE_ITEMS });
        }
        buffers.set(node.key, own);
    }
    return buffers;
}

type MachinesByKey = ReadonlyMap<string, WalkMachine>;
type BuffersByKey = ReadonlyMap<string, ReadonlyMap<string, Buffer>>;

function drillsOf(model: BuildModel, machines: MachinesByKey, buffers: BuffersByKey): WalkDrill[] {
    return model.placements.flatMap(({ placer, item, to, stop }) => {
        const drill = model.nodes.get(placer);
        if (drill?.kind !== "drill") return [];
        return [{
            rate: drill.production.crafts_per_tick * drill.yield.results[0].expected_per_craft,
            slot_stop: stop ?? 0,
            slot: machines.get(to)?.slot_by_item.get(item) ?? null,
            buffer: buffers.get(to)?.get(item) ?? null, to,
        }];
    });
}

/** An item with what it is taken from and put into; a machine that has no slot for the item is left out later */
function walkItemOf(item: InserterItem, machines: MachinesByKey, buffers: BuffersByKey, reaches: readonly LaneReach[] | null): WalkItem {
    const source_machine = machines.get(item.from) ?? null, sink_machine = machines.get(item.to) ?? null;
    return {
        ...item, source_machine, sink_machine, reaches,
        output: source_machine?.output_by_item.get(item.key) ?? null,
        source_buffer: source_machine ? null : buffers.get(item.from)?.get(item.key) ?? null,
        slot: sink_machine?.slot_by_item.get(item.key) ?? null,
        sink_buffer: sink_machine ? null : buffers.get(item.to)?.get(item.key) ?? null,
    };
}

/** The indexes of the latched starts by their tick. Several can have the same one, and each asks for a hand. */
function startsByTick(starts: readonly number[], cycle_ticks: number): Map<number, number[]> {
    const by_tick = new Map<number, number[]>();
    starts.forEach((start, index) => {
        const tick = mod(start, cycle_ticks), same = by_tick.get(tick);
        if (same) same.push(index);
        else by_tick.set(tick, [index]);
    });
    return by_tick;
}

function inserterOf(inserter: ModelInserter, index: number, items: WalkItem[], plan: WalkPlan, options: WalkOptions): WalkInserter {
    const starts = "starts" in options ? options.starts.get(inserter.id) : undefined;
    return {
        id: inserter.id, index, items, wired_place: "windows" in options ? options.wired_places?.get(inserter.id) ?? -1 : -1,
        rotation_ticks: inserter.rotation_ticks, from_belt: inserter.source.kind === "lane", waits_for_full_hand: inserter.wait_for_full_hand,
        planned: plan.hands.get(inserter.id) ?? 0, made: 0, wanted: 0, due: plan.dues.get(inserter.id),
        windows: "windows" in options ? options.windows.get(inserter.id) ?? null : null,
        starts: starts ? startsByTick(starts, plan.cycle_ticks) : null, asked: [], serving: null,
        further: "starts" in options ? options.further?.get(inserter.id) : undefined,
        home_at: 0, drops: [], held: 0, held_item: null, first_pickup: 0, partial_pickups: undefined, is_asleep: false,
        siblings: [], rivals: [], loop_hand: 0, loop_feeder: undefined,
    };
}

/** Where no inserter with hands in the plan brings an ingredient, the machine starts with it, in whole hands */
function fillUnplannedSlots(inserters: readonly WalkInserter[]): void {
    for (const inserter of inserters) {
        if (inserter.planned) continue;
        for (const { slot, hand } of inserter.items) {
            if (!slot || inserters.some(it => it.planned > 0 && it.items.some(item => item.slot === slot))) continue;
            slot.amount = Math.max(slot.amount, Math.ceil(slot.limit / hand) * hand);
        }
    }
}

/** Finds the inserters that share work or a source, by the first item of each */
function linkInserters(inserters: readonly WalkInserter[]): void {
    for (const inserter of inserters) {
        const own = inserter.items[0];
        const others = inserters.filter(it => it !== inserter && inserter.planned > 0 && it.planned > 0 && it.items[0].from === own.from);
        if (own.slot) inserter.siblings = others.filter(it => it.items[0].to === own.to);
        if (!own.output) continue;
        inserter.rivals = others.filter(it => it.items[0].to !== own.to);

        // a sink that makes the item itself gives it back, so the inserter that feeds it closes the loop
        const closesLoop = ({ items: [item] }: WalkInserter) => item.sink_machine?.output_by_item.has(item.key) === true;
        const closer = inserter.rivals.find(closesLoop);
        if (closer && !closesLoop(inserter)) {
            inserter.loop_hand = closer.items[0].hand;
            inserter.loop_feeder = inserters.flatMap(it => it.items).find(it => it.sink_machine === own.source_machine && it.key === own.key);
        }
    }
}

/** A build before its first tick. The model is only read. */
export function startState(model: BuildModel, plan: WalkPlan, options: WalkOptions): WalkState {
    const has_windows = "windows" in options;
    const machines = new Map<string, WalkMachine>();
    for (const node of model.nodes.values()) {
        if (node.kind === "machine") machines.set(node.key, machineOf(node, model.placements, options.cold));
    }
    const buffers = buffersOf(model, has_windows);
    for (const { outputs } of machines.values()) {
        for (const output of outputs) {
            if (!output.placement) continue;
            output.placement_slot = machines.get(output.placement.to)?.slot_by_item.get(output.key) ?? null;
            output.placement_buffer = buffers.get(output.placement.to)?.get(output.key) ?? null;
        }
    }

    const shared_lanes = has_windows ? options.shared_lanes ?? null : null;
    const inserters = model.inserters.map((inserter, index) => {
        const items = inserter.items.map(item => walkItemOf(item, machines, buffers, shared_lanes?.reaches.get(reachKey(inserter.id, item.key)) ?? null)).filter(item => !item.sink_machine || item.slot);
        return inserterOf(inserter, index, items, plan, options);
    }).filter(it => it.items.length > 0);
    fillUnplannedSlots(options.cold ? inserters : []);
    linkInserters(inserters);
    for (const { items } of inserters) {
        for (const { output, hand } of items) if (output) output.largest_hand = Math.max(output.largest_hand, hand);
    }

    return {
        cycle_ticks: plan.cycle_ticks, slack: plan.slack, has_windows, stop: has_windows ? options.stop ?? null : null,
        machines: [...machines.values()], buffers: [...buffers.values()].flatMap(it => [...it.values()]),
        drills: drillsOf(model, machines, buffers), shared_lanes, inserters, now: 0, misses: 0,
        wakes: has_windows && options.counts_wakeups ? new WakeCount(model, inserters) : null,
    };
}

/** All that decides how the build goes on, as a text, to see whether a state comes back. It is asked for at the start of a window cycle. */
export function stateKey({ machines, buffers, shared_lanes, inserters, now }: WalkState): string {
    const parts: (number | string)[] = [];
    for (const machine of machines) {
        for (const slot of machine.slots) parts.push(Math.round(slot.amount * 100));
        for (const output of machine.outputs) parts.push(output.held, Math.round(output.fraction * 1000));
        parts.push(machine.progress > 0 ? Math.round(machine.progress * 1e5) : -1, Math.round(machine.bonus_bar * 1e4), machine.pending, +machine.has_started);
    }
    for (const buffer of buffers) parts.push(buffer.amount);
    for (const lane of shared_lanes?.lanes.keys() ?? []) parts.push(lane.stateKey());
    for (const it of inserters) {
        const turn = it.starts ? it.asked.map(start => start.index).join("/") : it.due !== undefined ? it.made - it.wanted : 0;
        // where its window is open now it matters whether it comes back on this very tick or was back before (`isSwitchedOn`, `itemToPick`)
        const is_open = it.windows !== null && it.windows[0] > 0;
        parts.push(it.held, +(it.held > 0 && it.is_asleep), Math.max(it.home_at - now, is_open ? -1 : 0), turn, it.drops.map(drop => drop.at - now).join("/"));
    }
    return parts.join(",");
}
