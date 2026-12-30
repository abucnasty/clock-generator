import type { MachineNode } from "../../data-types/planner-facts";
import { itemKey, ticksPerCraftOf, type BuildModel, type ModelInserter } from "./build-model";
import { merged, mod, wrap, type InserterStarts, type TickRange } from "./clock-parts";

/**
 * The spare enable windows of a clock: windows in which an inserter finds a hand only where it lost one before. A period has
 * whole hands, so without them a lost hand is never made up.
 */
export type SpareWindows =
    | { readonly kind: "none" }
    /** One for each inserter, in one of so many periods */
    | { readonly kind: "one_in"; readonly periods: number }
    /** One after each hand of the inserters that can lose one */
    | { readonly kind: "after_every_hand" };

type Windows = Record<string, TickRange[]>;

/** What the spare enable windows are made for: a period with its terminal inserters, and the windows that the config gives */
interface SparePlan {
    readonly model: Pick<BuildModel, "inserters">;
    readonly period_ticks: number;
    readonly own_windows: Readonly<Windows>;
    readonly terminals: readonly string[];
}

/**
 * Whether an inserter gets no spare enable window, since nothing would refuse a hand too many: one that takes the output from a
 * container, or that fills a container of several items, where one item could take the room of another.
 */
function takesTooMany({ model, terminals }: SparePlan, { id, source, sink }: ModelInserter): boolean {
    if (terminals.includes(id) && source.kind === "container") return true;
    if (sink.kind !== "container" || sink.storage?.constant_supply) return false;
    return new Set(model.inserters.flatMap(it => it.items.filter(item => item.to === sink.key).map(item => item.key))).size > 1;
}

/** The ticks from the end of each window to the start of the next one */
function gapsOf(ranges: readonly TickRange[], period_ticks: number): number[] {
    return ranges.map(([, last], index) => (index + 1 < ranges.length ? ranges[index + 1][0] : ranges[0][0] + period_ticks) - last);
}

/** A spare enable window half way through the gap after a window, so long that a hand can be picked up in it */
function spareWindow({ items: [{ cycle, pickup }] }: ModelInserter, start: number, gap: number, cycle_ticks: number): TickRange[] {
    return wrap(start + Math.max(cycle, gap >> 1), pickup + 1, cycle_ticks);
}

/** The windows over several periods, with a spare enable window for each inserter in its longest gap of the last one */
function withOneSpareWindow(plan: SparePlan, windows: Windows, periods: number): Windows {
    const { model, period_ticks, own_windows } = plan, cycle_ticks = periods * period_ticks;
    return Object.fromEntries(Object.entries(windows).map(([id, ranges]) => {
        const inserter = model.inserters.find(it => it.id === id);
        // a drill is always on
        if (!inserter) return [id, [[0, cycle_ticks - 1]]];
        const all = Array.from({ length: periods }, (_, period) =>
            ranges.map(([first, last]): TickRange => [first + period * period_ticks, last + period * period_ticks])).flat();
        const gaps = gapsOf(ranges, period_ticks), longest = Math.max(...gaps);
        if (!own_windows[id] && !takesTooMany(plan, inserter) && longest > 2 * inserter.items[0].cycle) {
            all.push(...spareWindow(inserter, (periods - 1) * period_ticks + ranges[gaps.indexOf(longest)][0], longest, cycle_ticks));
        }
        return [id, merged(all)];
    }));
}

/**
 * Whether an inserter can lose a hand: one with two items, or one at a machine that stops its ingredients before the
 * output has a whole hand and the product of one more craft.
 */
function canLoseHand({ source, items }: ModelInserter): boolean {
    if (items.length > 1) return true;
    if (source.kind !== "machine" || source.production.inputs.length === 0) return false;
    const [{ key, hand }] = items, result = source.yield.results.find(it => itemKey(it.item) === key);
    const blocked_at = source.output_block.per_result.find(it => itemKey(it.item) === key)?.ingredients_blocked_at;
    return result !== undefined && blocked_at !== undefined && blocked_at < hand + result.amount;
}

/** The windows with a spare enable window after every hand of the inserters that can lose one, where the gap to the next one is long enough */
function withSpareWindowsAfterHands(plan: SparePlan, windows: Windows): Windows {
    const { model, period_ticks, own_windows } = plan;
    return Object.fromEntries(Object.entries(windows).map(([id, ranges]) => {
        const inserter = model.inserters.find(it => it.id === id);
        if (!inserter || own_windows[id] || takesTooMany(plan, inserter) || !canLoseHand(inserter)) return [id, ranges];
        const spare = gapsOf(ranges, period_ticks).flatMap((gap, index) =>
            gap > 2 * inserter.items[0].cycle ? spareWindow(inserter, ranges[index][0], gap, period_ticks) : []);
        return [id, merged([...ranges, ...spare])];
    }));
}

/** The windows of a period with spare enable windows, and the window cycle that they cover */
export function withSpareWindows(plan: SparePlan, windows: Windows, spare: SpareWindows): { windows: Windows; window_cycle_ticks: number } {
    switch (spare.kind) {
        case "none": return { windows, window_cycle_ticks: plan.period_ticks };
        case "one_in": return { windows: withOneSpareWindow(plan, windows, spare.periods), window_cycle_ticks: spare.periods * plan.period_ticks };
        case "after_every_hand": return { windows: withSpareWindowsAfterHands(plan, windows), window_cycle_ticks: plan.period_ticks };
    }
}

/**
 * Moves the hands of an inserter together: each follows the one before after one swing, where no hand leaves the machine in
 * between and the machine has room for it by then. `leaving` has the ticks of the hands that leave, `sharers` counts the
 * inserters that bring the same load.
 */
function movedTogether(hands: readonly number[], { items: [{ key, hand, cycle }] }: ModelInserter, machine: MachineNode, leaving: readonly number[],
    sharers: number, period_ticks: number): number[] {
    const limit = machine.input_limits.limits.find(it => itemKey(it.item) === key)?.limit ?? 0;
    const per_craft = machine.production.inputs.find(it => itemKey(it.item) === key)?.per_craft ?? 0, ticks_per_craft = ticksPerCraftOf(machine);
    // the first hand of the row is the one after the longest gap
    const gaps = hands.map((tick, index) => tick - (index ? hands[index - 1] : hands[hands.length - 1] - period_ticks));
    const from = gaps.indexOf(Math.max(...gaps));
    const in_row = [...hands.slice(from), ...hands.slice(0, from).map(tick => tick + period_ticks)];

    const moved: number[] = [];
    let row_start = in_row[0], row_hands = 0;
    for (const tick of in_row) {
        const next = moved[moved.length - 1] + cycle;
        const too_much = (row_hands + 1) * sharers * hand - hand - (limit - 1);
        const follows = moved.length > 0 && next <= tick && !leaving.some(it => mod(it - next, period_ticks) < tick - next)
            && (too_much <= 0 || per_craft > 0 && ticks_per_craft.multiply(Math.ceil(too_much / per_craft)).compare(next - row_start - 2) <= 0);
        if (follows) {
            moved.push(next);
            row_hands++;
        } else {
            moved.push(tick);
            row_start = tick;
            row_hands = 1;
        }
    }
    return moved.map(tick => mod(tick, period_ticks)).sort((a, b) => a - b);
}

/** The same hands in fewer windows: inserters that share a load start together, and hands that follow each other without a pause share a window */
export function joinedHands({ model, period_ticks }: Pick<SparePlan, "model" | "period_ticks">, starts: ReadonlyMap<string, InserterStarts>): Map<string, InserterStarts> {
    const inserters = model.inserters.filter(it => starts.get(it.id)?.hands.length);
    const ticksOf = (id: string) => starts.get(id)!.hands.map(tick => mod(tick, period_ticks));
    const first_by_load = new Map<string, string>(), joined = new Map<string, InserterStarts>();
    for (const inserter of inserters) {
        const { id, items, sink } = inserter, own = starts.get(id)!, [{ from, to }] = items;
        const load = JSON.stringify([from, to, items.length, own.hands.length]);
        if (!first_by_load.has(load)) first_by_load.set(load, id);
        const hands = ticksOf(first_by_load.get(load)!).sort((a, b) => a - b);
        if (own.parts.length) {
            joined.set(id, own);
        } else if (sink.kind !== "machine" || items.length > 1 || hands.length < 2) {
            joined.set(id, { hands, parts: [] });
        } else {
            const leaving = inserters.filter(it => it.source.key === sink.key).flatMap(it => ticksOf(it.id));
            const sharers = inserters.filter(it => it.items[0].from === from && it.items[0].to === to).length;
            joined.set(id, { hands: movedTogether(hands, inserter, sink, leaving, sharers, period_ticks), parts: [] });
        }
    }
    return joined;
}
