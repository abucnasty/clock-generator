import type { PlannerNode } from "../../data-types/planner-facts";
import { itemKey, mainResultOf, type BuildModel, type ModelInserter } from "./build-model";
import type { HandRecord, SupplyStop, WalkResult } from "./walk-state";

/** The first and the last tick of a window, both inside */
export type TickRange = [first: number, last: number];

export function gcd(a: number, b: number): number {
    return b ? gcd(b, a % b) : a;
}

/** The remainder that is never negative, for ticks around a window cycle */
export function mod(a: number, b: number): number {
    return ((a % b) + b) % b;
}

/** The ranges with those that overlap or touch made into one. It sorts the list that it is given. */
export function merged(ranges: TickRange[]): TickRange[] {
    ranges.sort((a, b) => a[0] - b[0]);
    const result: TickRange[] = [];
    for (const range of ranges) {
        const last = result[result.length - 1];
        if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
        else result.push([...range]);
    }
    return result;
}

/** A window of `length` ticks from `start` on, cut in two where it goes over the end of the window cycle */
export function wrap(start: number, length: number, cycle_ticks: number): TickRange[] {
    if (length >= cycle_ticks) return [[0, cycle_ticks - 1]];
    const first = mod(start, cycle_ticks), last = first + length - 1;
    return last < cycle_ticks ? [[first, last]] : [[first, cycle_ticks - 1], [0, last - cycle_ticks]];
}

/**
 * Whether the last of the ranges goes on over the end of the window cycle in the first one, so that both are one window. A window that
 * covers the whole window cycle goes on in itself.
 */
export function goesOverEnd(ranges: readonly TickRange[], cycle_ticks: number): boolean {
    return ranges.length > 0 && ranges[0][0] === 0 && ranges[ranges.length - 1][1] === cycle_ticks - 1;
}

/** The first tick on which windows open or close, and all of these changes with the ticks to the next one, over the shortest span that repeats */
function changesOf(windows: Readonly<Record<string, readonly TickRange[]>>, cycle_ticks: number): string {
    const changes = new Map<number, string>();
    const add = (tick: number, change: string) => changes.set(tick, (changes.get(tick) ?? "") + change);
    for (const id of Object.keys(windows).sort()) {
        const ranges = windows[id], goes_over = goesOverEnd(ranges, cycle_ticks);
        ranges.forEach(([first, last], index) => {
            if (!goes_over || index > 0) add(first, `+${id}`);
            if (!goes_over || index < ranges.length - 1) add(last + 1 === cycle_ticks ? 0 : last + 1, `-${id}`);
        });
    }
    const ticks = [...changes.keys()].sort((a, b) => a - b);
    const all = ticks.map((tick, index) => `|${changes.get(tick)} ${(ticks[index + 1] ?? ticks[0] + cycle_ticks) - tick}`).join("");
    return `${ticks[0]}${all.slice(0, (all + all).indexOf(all, 1))}`;
}

/**
 * Clocks of a build that each give other signals. Two are the same when every window opens and closes on the same ticks, on and
 * on, so a clock that repeats another over a longer window cycle is no other one. A clock whose windows are all moved by the same
 * ticks is: it meets the build in another state when it starts, and the simulator can find only one of the two stable.
 */
export class DistinctClocks {
    private readonly known = new Set<string>();

    /** Whether the clock is another one than all before it, which it then joins */
    add({ windows, window_cycle_ticks }: { readonly windows: Readonly<Record<string, readonly TickRange[]>>; readonly window_cycle_ticks: number }): boolean {
        const changes = changesOf(windows, window_cycle_ticks);
        if (this.known.has(changes)) return false;
        this.known.add(changes);
        return true;
    }
}

const isConstantSupply = (node: PlannerNode) => node.kind === "container" && node.storage?.constant_supply === true;

/**
 * The inserters whose hands are the target of the build: those that take the output out of it, or, where the build
 * destroys its target item, those that bring that item in from an endless supply. `hands` has the inserters that count. One that
 * puts the output on a belt or into a container is terminal also where others take something else from there.
 */
export function terminalsOf(model: BuildModel, hands: ReadonlyMap<string, number>): ModelInserter[] {
    const placeOf = (node: string, item: string) => `${node}/${item}`;
    const taken = new Set(model.inserters.flatMap(it => it.items.flatMap(item => [item.from, ...item.from_lanes].map(node => placeOf(node, item.key)))));
    const destroyed = model.facts.target.counts === "destroyed";
    return model.inserters.filter(it => hands.has(it.id) && (destroyed ? isConstantSupply(it.source)
        : it.sink.kind !== "machine" && (isConstantSupply(it.sink) || !it.items.some(item => taken.has(placeOf(item.to, item.key))))));
}

/**
 * The inserters of `hands` whose hands show whether a clock keeps the target: the terminal ones. There are none where the output
 * is a fluid, or where every output inserter has windows of its own or is always enabled. The output then has all its
 * ingredients if each inserter of `hands` makes its hands, so all of them count. The walk knows no fluids, so it does not
 * see a fluid that is taken away too slowly.
 */
export function judgedOf(model: BuildModel, hands: ReadonlyMap<string, number>): string[] {
    const terminals = terminalsOf(model, hands);
    return terminals.length > 0 ? terminals.map(it => it.id) : [...hands.keys()];
}

/**
 * The tick on which each terminal inserter may start its first hand. Those that share a source or a belt lane take
 * turns: their first hands are spread evenly over the time between two hands.
 */
export function duesOf(terminals: readonly ModelInserter[], hands: ReadonlyMap<string, number>, cycle_ticks: number): Map<string, number> {
    const groups: { keys: Set<string>; inserters: ModelInserter[] }[] = [];
    for (const inserter of terminals) {
        const keys = [inserter.source.key, ...(inserter.sink.kind === "lane" ? inserter.items.map(item => item.to) : [])];
        const joined = { keys: new Set(keys), inserters: [inserter] };
        for (const group of groups.filter(it => keys.some(key => it.keys.has(key)))) {
            for (const key of group.keys) joined.keys.add(key);
            joined.inserters.unshift(...group.inserters);
            groups.splice(groups.indexOf(group), 1);
        }
        groups.push(joined);
    }
    const dues = new Map<string, number>();
    for (const { inserters } of groups) {
        inserters.forEach((it, turn) => dues.set(it.id, Math.floor(turn * cycle_ticks / hands.get(it.id)! / inserters.length)));
    }
    return dues;
}

/**
 * The latched start of each hand of an inserter, and by how many ticks the hand came late. One hand that is late from the empty
 * machines on makes every later one answer the start before its own. Where all of them are late enough for the next hand, they
 * answer that one, on the last of its starts that had come. `further` has the starts that go on with the hand before them.
 */
export function answersOf(ticks: readonly number[], hands: readonly Pick<HandRecord, "latched_start" | "late">[], period_ticks: number,
    further?: ReadonlySet<number>): { start: number; late: number }[] {
    let answers = hands.flatMap(({ latched_start, late = 0 }) => latched_start === undefined ? [] : [{ start: latched_start, late }]);
    const count = ticks.length, after = (start: number) => (start + 1) % count;
    const gaps = ticks.map((tick, start) => mod(ticks[after(start)] - tick, period_ticks));
    const inNextHand = ({ start, late }: { start: number; late: number }) => {
        do {
            late -= gaps[start];
            start = after(start);
        } while (further?.has(start));
        for (; further?.has(after(start)) && late >= gaps[start]; start = after(start)) late -= gaps[start];
        return { start, late };
    };
    for (let turn = 1; turn < count - (further?.size ?? 0); turn++) {
        const moved = answers.map(inNextHand);
        if (moved.some(it => it.late < 0)) break;
        answers = moved;
    }
    return answers;
}

/** The ticks on which an inserter needs its window, counted from the start of the window cycle */
export interface InserterStarts {
    /** One tick for each planned hand */
    hands: number[];
    /** The ticks on which it picked up a part of a hand before that */
    parts: number[];
}

/**
 * The latest start of each hand over the last `last_cycles` window cycles of a walk. A hand that was filled in several
 * pickups counts from the last one.
 */
export function envelope(run: Pick<WalkResult, "record">, model: Pick<BuildModel, "inserters">, hands: ReadonlyMap<string, number>,
    cycle_ticks: number, last_cycles: number): Map<string, InserterStarts> {
    const from = run.record.length - last_cycles;
    const starts = new Map<string, InserterStarts>();
    for (const { id } of model.inserters) {
        const planned = hands.get(id);
        if (planned === undefined) continue;
        const all: { tick: number; parts: number[] }[] = [];
        run.record.forEach((cycle, index) => {
            for (const hand of cycle.get(id) ?? []) {
                all.push({ tick: index * cycle_ticks + (hand.topped ? hand.end : hand.start), parts: (hand.topped ?? []).map(part => part - hand.end) });
            }
        });
        const seen = run.record.slice(from).reduce((sum, cycle) => sum + (cycle.get(id)?.length ?? 0), 0);
        const before = all.length - seen;

        const latest: number[] = [];
        for (let i = 0; i < Math.min(seen, planned * last_cycles); i++) {
            const hand = i % planned, cycle = Math.floor(i / planned);
            const tick = all[before + i].tick - (from + cycle) * cycle_ticks;
            latest[hand] = Math.max(latest[hand] ?? -Infinity, tick);
        }
        const parts: number[] = [];
        for (let hand = 0; hand < planned && before + hand < all.length; hand++) {
            for (const offset of all[all.length - planned + hand]?.parts ?? []) parts.push((latest[hand] ?? 0) + offset);
        }
        starts.set(id, { hands: latest, parts });
    }
    return starts;
}

/** Marks the ticks on which the window of an inserter is open */
function markWindows(marks: Uint8Array, { hands, parts }: InserterStarts, length: number, swing_ticks: number): void {
    const cycle_ticks = marks.length;
    // the signal of a tick reaches the inserter on the next one, so a window opens a tick before the hand
    const open = (tick: number, ticks: number) => {
        for (let i = 0; i < ticks; i++) marks[mod(tick - 1 + i, cycle_ticks)] = 1;
    };
    const sorted = [...hands].sort((a, b) => a - b);
    sorted.forEach((tick, index) => {
        const next = index + 1 < sorted.length ? sorted[index + 1] : sorted[0] + cycle_ticks;
        open(tick, Math.max(1, Math.min(length, next - tick - 2)));
        // the next hand follows without a pause, so the window stays open between them
        if (next - tick === swing_ticks) open(tick, swing_ticks);
    });
    for (const tick of parts) open(tick, 1);
}

/**
 * The windows that let each inserter start on its ticks. An inserter at a belt gets a window as long as its swing less 2
 * ticks, every other one a window of `length` ticks. A drill that fills a machine or a container is always on.
 */
export function windowsOf(starts: ReadonlyMap<string, InserterStarts>, model: Pick<BuildModel, "nodes" | "inserters" | "placements">,
    cycle_ticks: number, length: number): Record<string, TickRange[]> {
    const windows: Record<string, TickRange[]> = {};
    for (const { id, items, source } of model.inserters) {
        const own = starts.get(id);
        if (!own) continue;
        const swing_ticks = items[0].cycle, marks = new Uint8Array(cycle_ticks);
        markWindows(marks, own, source.kind === "lane" ? swing_ticks - 2 : length, swing_ticks);
        const ranges: TickRange[] = [];
        for (let tick = 0; tick < cycle_ticks; tick++) {
            if (!marks[tick]) continue;
            const last = ranges[ranges.length - 1];
            if (last && last[1] === tick - 1) last[1] = tick;
            else ranges.push([tick, tick]);
        }
        if (ranges.length) windows[id] = ranges;
    }
    for (const { placer, to } of model.placements) {
        if (placer.startsWith("drill") && model.nodes.get(to)?.kind !== "lane") windows[placer] = [[0, cycle_ticks - 1]];
    }
    return windows;
}

/** Chosen: the window cycles that run before a stop begins */
export const CYCLES_BEFORE_STOP = 3;
/** Chosen: the places in the window cycle at which a stop begins, spread evenly */
const STOP_PLACES = 2;

/**
 * The stops of `stop_ticks` ticks after which a clock has to recover. First those of the inserters at machines among the
 * `judged` ones, as when the output is full, and then one for each item that is not taken from a machine.
 */
export function lossesOf(model: Pick<BuildModel, "inserters">, judged: readonly string[], cycle_ticks: number, stop_ticks: number): SupplyStop[] {
    const items = new Set(model.inserters.flatMap(it => it.source.kind === "machine" ? [] : it.items.map(item => item.key)));
    const at_machines = model.inserters.filter(it => judged.includes(it.id) && it.source.kind === "machine").map(it => it.id);
    const kinds: Pick<SupplyStop, "item" | "inserters">[] = [
        ...(at_machines.length ? [{ inserters: new Set(at_machines) }] : []),
        ...[...items].map(item => ({ item })),
    ];
    return kinds.flatMap(kind => Array.from({ length: STOP_PLACES }, (_, place) => {
        const from = CYCLES_BEFORE_STOP * cycle_ticks + Math.floor(place * cycle_ticks / STOP_PLACES);
        return { ...kind, from, to: from + Math.ceil(stop_ticks) };
    }));
}

/**
 * A transfer group: the transfers of one ingredient, each a hand of an inserter, that a machine needs together, since it can stand still
 * when only a part of them arrives. What they make is whole hands of its product, and what a part of them makes is not.
 */
export interface TransferGroup {
    machine: string;
    item: string;
    /** The inserters that bring the item */
    feeders: string[];
    /** The hands of the item after which nothing is left over */
    hands: number;
}

/** Chosen: the most hands of an ingredient that are tried until one comes out whole, and the number that counts where none does */
const MAX_TRANSFER_GROUP_HANDS = 64;
/** Chosen: the part of an item that counts as nothing left over */
const WHOLE_HAND_TOLERANCE = 1e-3;

/**
 * Counts hand by hand what one ingredient makes of the product, less the whole hands that leave, until nothing is left over.
 * Gives the hands until then where the rest reached the output block before that, else null: the machine then takes no more
 * ingredients, and the inserter behind it still waits for a full hand.
 */
function transferGroupHands(product_per_hand: number, product_hand: number, blocked_at: number): number | null {
    let blocks = false;
    for (let hands = 1; hands <= MAX_TRANSFER_GROUP_HANDS; hands++) {
        const left = +(hands * product_per_hand % product_hand).toFixed(4);
        if (left < WHOLE_HAND_TOLERANCE || product_hand - left < WHOLE_HAND_TOLERANCE) return blocks ? hands : null;
        if (left >= blocked_at) blocks = true;
    }
    return blocks ? MAX_TRANSFER_GROUP_HANDS : null;
}

/** The transfer groups of a build: for each ingredient with which a machine can stand still between two hands of its product */
export function transferGroupsOf({ model, hands }: { model: Pick<BuildModel, "nodes" | "inserters">; hands: ReadonlyMap<string, number> }): TransferGroup[] {
    const transfer_groups: TransferGroup[] = [];
    const inserters = model.inserters.filter(it => hands.has(it.id));
    for (const machine of model.nodes.values()) {
        if (machine.kind !== "machine" || !machine.production.inputs.length) continue;
        const main = mainResultOf(machine), main_key = itemKey(main.item);
        const blocked_at = machine.output_block.per_result.find(it => itemKey(it.item) === main_key)?.ingredients_blocked_at;
        const product_hand = Math.max(0, ...inserters.flatMap(it =>
            it.items.filter(item => item.from === machine.key && item.key === main_key).map(item => item.hand)));
        if (blocked_at === undefined || !product_hand || blocked_at >= product_hand) continue;
        for (const input of machine.production.inputs) {
            const key = itemKey(input.item);
            const bringsIt = (item: ModelInserter["items"][number]) => item.to === machine.key && item.key === key;
            const feeders = inserters.filter(it => it.items.some(bringsIt));
            if (!feeders.length) continue;
            const product_per_hand = feeders[0].items.find(bringsIt)!.hand * main.expected_per_craft / input.per_craft;
            const group_hands = transferGroupHands(product_per_hand, product_hand, blocked_at);
            if (group_hands !== null) transfer_groups.push({ machine: machine.key, item: key, feeders: feeders.map(it => it.id), hands: group_hands });
        }
    }
    return transfer_groups;
}

/** A tick of the window cycle at which a hand of a transfer group has just become too late */
interface TransferMoment {
    readonly item: string;
    readonly tick: number;
}

/**
 * The ticks just after each hand of a transfer group, for the hands of two groups in a row: a start there, or a stop that ends there,
 * leaves the machine with a part of the group. Two groups, since the lock comes back after two hands of the product. A window that is longer
 * than a swing holds several hands, a swing apart from its end. Gives at most `most` ticks, from each group in turn.
 */
export function transferMoments({ inserters }: Pick<BuildModel, "inserters">, transfer_groups: readonly TransferGroup[], windows: Readonly<Record<string, readonly TickRange[]>>,
    cycle_ticks: number, most: number): TransferMoment[] {
    const ticks_by_group = transfer_groups.map(({ feeders, hands }) => {
        const ticks = new Set<number>();
        for (const id of feeders) {
            const swing_ticks = inserters.find(it => it.id === id)!.items[0].cycle;
            for (const [first, last] of windows[id] ?? []) {
                // the signal of a tick reaches the inserter on the next one, and the tick after that is too late
                for (let tick = last; tick >= first; tick -= swing_ticks) ticks.add((tick + 2) % cycle_ticks);
            }
        }
        return [...ticks].sort((a, b) => a - b).slice(0, 2 * hands);
    });
    // machines that run alike have the same ticks
    const moments = new Map<string, TransferMoment>();
    for (let index = 0; index < Math.max(0, ...ticks_by_group.map(it => it.length)); index++) {
        for (const [group, ticks] of ticks_by_group.entries()) {
            const { item } = transfer_groups[group];
            if (index < ticks.length && moments.size < most) moments.set(`${item} ${ticks[index]}`, { item, tick: ticks[index] });
        }
    }
    return [...moments.values()];
}
