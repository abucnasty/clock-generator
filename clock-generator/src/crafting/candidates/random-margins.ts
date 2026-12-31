import { type ItemRef } from "../../data/item-ref";
import { amountVariance, EntityId, handSizeFor, Inserter, Machine, ReadableEntityRegistry, yieldOf } from "../../entities";
import type { ExcessLoss } from "../trial/disturbance-trial";
import type { Ingredient } from "../../data";
import { ItemMap } from "../../data/item-ref";
import { OpenRange } from "../../data-types";
import { fraction } from "../../data-types/fraction";
import { rotateRanges } from "../clock/clock";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { destroyedTargetCrafts, resultTakersOf } from "../sequence/cycle/swing-counts";
import { targetInsertersOf, targetMachinesOf } from "../sequence/cycle/target-ends";

/**
 * The share of window cycles whose amount the room of every window that carries a random amount covers: the simulator runs a
 * result that comes by chance at its expected amount, and the game's amount of a window cycle spreads around it as a binomial
 * of the window cycle's rolls (recorded on the recycler: returns a second from 43 to 80 around 60.2). The room is the
 * binomial's own quantile at this share less the mean, so that a window cycle comes out over it about once in 740 window cycles,
 * whatever the count, and the container the results wait in takes that up. It is the share 3 standard deviations cover
 * of a normal amount; for a small count the binomial's tail is the heavier one (recorded on a recycler on scrap: holmium
 * ore crossed the 3-sigma line about 4 times as often as 3 sigma says).
 */
export const RANDOM_MARGIN_LEVEL = 0.99865;

/** The standard deviations of room where an amount is no binomial (see excessAtLevel): the same share of a normal amount */
export const RANDOM_MARGIN_SIGMAS = 3;

/** Lanczos' approximation of ln Γ(x) (g = 7, 9 terms), to about 15 digits */
const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
function logGamma(x: number): number {
    if (x < 0.5) {
        return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
    }
    const z = x - 1;
    let sum = LANCZOS[0];
    for (let index = 1; index < LANCZOS.length; index++) {
        sum += LANCZOS[index] / (z + index);
    }
    const t = z + 7.5;
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(sum);
}

/**
 * The smallest count k with P(X <= k) >= `level`, for X a binomial of `trials` rolls at `chance`: summed from 12
 * standard deviations under the mean, below which the binomial has nothing a double holds
 */
export function binomialQuantile(trials: number, chance: number, level: number = RANDOM_MARGIN_LEVEL): number {
    if (trials <= 0 || chance <= 0) {
        return 0;
    }
    if (chance >= 1) {
        return trials;
    }
    const mean = trials * chance;
    const sd = Math.sqrt(mean * (1 - chance));
    const from = Math.max(0, Math.floor(mean - 12 * sd) - 1);
    const to = Math.min(trials, Math.ceil(mean + 12 * sd) + 1);
    const log_trials = logGamma(trials + 1);
    const log_p = Math.log(chance);
    const log_q = Math.log1p(-chance);
    let cumulative = 0;
    for (let count = from; count <= to; count++) {
        cumulative += Math.exp(log_trials - logGamma(count + 1) - logGamma(trials - count + 1) + count * log_p + (trials - count) * log_q);
        if (cumulative >= level) {
            return count;
        }
    }
    return to;
}

/**
 * The binomial's probabilities of `trials` rolls at `chance`, from 12 standard deviations under the mean to 12 over it
 * (outside that it has nothing a double holds): `probabilities[index]` is P(X = from + index)
 */
function binomialPmf(trials: number, chance: number): { from: number; probabilities: number[] } {
    if (trials <= 0 || chance <= 0) {
        return { from: 0, probabilities: [1] };
    }
    if (chance >= 1) {
        return { from: trials, probabilities: [1] };
    }
    const mean = trials * chance;
    const sd = Math.sqrt(mean * (1 - chance));
    const from = Math.max(0, Math.floor(mean - 12 * sd) - 1);
    const to = Math.min(trials, Math.ceil(mean + 12 * sd) + 1);
    const log_trials = logGamma(trials + 1);
    const log_p = Math.log(chance);
    const log_q = Math.log1p(-chance);
    const probabilities: number[] = [];
    for (let count = from; count <= to; count++) {
        probabilities.push(Math.exp(log_trials - logGamma(count + 1) - logGamma(trials - count + 1) + count * log_p + (trials - count) * log_q));
    }
    return { from, probabilities };
}

/**
 * The distribution of what `rolls` rolls of a result give, as counts with their probabilities, for the three binomial
 * shapes of excessAtLevel; for any other shape a normal amount of the same mean and variance, in whole items
 */
export function countDistribution(result: Ingredient<string | ItemRef>, rolls: number): { counts: number[]; probabilities: number[] } {
    const { amount, chance, extra } = yieldOf(result);
    const trials = Math.ceil(rolls - 1e-9);
    const scaled = (pmf: { from: number; probabilities: number[] }, times: number, plus: number) =>
        ({ counts: pmf.probabilities.map((_, index) => (pmf.from + index) * times + plus), probabilities: pmf.probabilities });
    if (amount === 0) {
        return scaled(binomialPmf(trials, chance * extra), 1, 0);
    }
    if (chance >= 1) {
        return scaled(binomialPmf(trials, extra), 1, amount * trials);
    }
    if (extra === 0) {
        return scaled(binomialPmf(trials, chance), amount, 0);
    }
    const mean = trials * chance * (amount + extra);
    const sd = Math.sqrt(amountVariance(result) * trials);
    const counts: number[] = [];
    const weights: number[] = [];
    for (let count = Math.max(0, Math.floor(mean - 12 * sd)); count <= Math.ceil(mean + 12 * sd); count++) {
        counts.push(count);
        weights.push(Math.exp(-0.5 * ((count - mean) / sd) ** 2));
    }
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    return { counts, probabilities: weights.map(weight => weight / total) };
}

/**
 * What `rolls` rolls of a result give over their mean in all but the share 1 - `level` of the window cycles. Its amount a
 * roll is 0 or its amount with its chance, and one more at its extra count fraction when it comes; that sum is a
 * binomial whenever the amount is 0 (one item at chance x extra), the chance is 1 (the amount every roll, and a binomial
 * of extras) or there is no extra (the amount times a binomial of chances), and its quantile is the binomial's. Every
 * result of the game data is one of these; for any other the excess is RANDOM_MARGIN_SIGMAS standard deviations.
 */
export function excessAtLevel(result: Ingredient<string | ItemRef>, rolls: number, level: number = RANDOM_MARGIN_LEVEL): number {
    const { amount, chance, extra } = yieldOf(result);
    const trials = Math.ceil(rolls - 1e-9);
    const mean = trials * chance * (amount + extra);
    if (amount === 0) {
        return Math.max(0, binomialQuantile(trials, chance * extra, level) - mean);
    }
    if (chance >= 1) {
        return Math.max(0, amount * trials + binomialQuantile(trials, extra, level) - mean);
    }
    if (extra === 0) {
        return Math.max(0, amount * binomialQuantile(trials, chance, level) - mean);
    }
    return RANDOM_MARGIN_SIGMAS * Math.sqrt(amountVariance(result) * trials);
}

/** The room of the windows that take one result out of where a machine places it, against the spread of that result */
export interface RandomAmountMargin {
    machine_id: number;
    item: ItemRef;
    /** The inserters that take it out, by entity id */
    inserter_ids: string[];
    /** Crafts of the machine a window cycle of the clock */
    crafts: number;
    /** What a window cycle gives of it on average, the amount the plan moves */
    expected_items: number;
    /** The standard deviation of what a window cycle gives of it, from its own chance */
    sigma_items: number;
    /**
     * Items over `expected_items` that a window cycle gives at most in all but 1 in 740 window cycles (RANDOM_MARGIN_LEVEL): the
     * binomial's own quantile less the mean; the room the windows need
     */
    needed_items: number;
    /**
     * Items the windows can move beyond the expected in a window cycle, in the whole hands that fit in them, less the
     * whole hands that other results by chance need of the same inserters
     */
    room_items: number;
    /** `room_items` in standard deviations */
    sigmas: number;
    /**
     * Hands of room added to each of the inserters where the room was under `needed_items`, a swing longer on as many of
     * its windows, spread over the window cycle; 0 where it was not
     */
    added_hands: number;
}

/** The room of a machine's crafting against the spread of what comes back into it: spare crafts a window cycle */
export interface CraftingMargin {
    machine_id: number;
    /** Crafts a window cycle at the target */
    crafts: number;
    /** The most it can craft in a window cycle */
    capacity: number;
    /** The standard deviation of the crafts a window cycle needs: what comes back into it spreads */
    sigma_crafts: number;
    /** `capacity - crafts` in standard deviations, a window cycle */
    sigmas: number;
    /**
     * Ticks over which its spare crafts cover what comes back over its expected amount in all but 1 in 740 such spans
     * (RANDOM_MARGIN_LEVEL; the spare grows with the ticks, the excess about with their square root): within them the
     * container it places into takes up the rest. Null where it has no spare crafts, or needs more than MAX_COVER_TICKS.
     */
    ticks_to_cover: number | null;
    /**
     * What waits of what comes back, by item, in all but 1 in 740 window cycles (RANDOM_MARGIN_LEVEL): the backlog the
     * container it places into takes up while the spare crafts work it off (backlogAtLevel), shared out by the items'
     * expected amounts. Empty where nothing comes back by chance, or where it has no spare crafts to work it off.
     * The excess trial of the clock places it at once (excessLossOf).
     */
    backlog: { item: ItemRef; items: number }[];
}

/**
 * What waits of what comes back into a machine in all but the share 1 - `level` of the window cycles. While some waits, the
 * machine crafts at its capacity, and each window cycle the backlog moves by what comes back over the mean less the spare
 * crafts it has, of which what they give back comes again: a random walk that drifts down by `spare_crafts` x (1 -
 * `back_per_craft`) a window cycle and spreads by `sigma_crafts` a window cycle, held at 0 from below. Such a walk is over `a` in a
 * share exp(-2 x drift x a / sigma^2) of the window cycles (the Brownian approximation of a queue in heavy traffic), so the
 * backlog at `level` is sigma^2 x ln(1 / (1 - level)) / (2 x drift), in whole items. Recorded on the recycler that
 * voids iron ore at exact speed (16 spare crafts, a quarter given back, sigma 15.5): 67 ore, where the game lost a hand
 * of its input in 5 of 1,900 window cycles on a clock whose input it pushes over its insertion limit from 56 ore up. Null
 * where the machine has no spare crafts, or gives back all of them.
 */
export function backlogAtLevel(sigma_crafts: number, spare_crafts: number, back_per_craft: number, level: number = RANDOM_MARGIN_LEVEL): number | null {
    const drift = spare_crafts * (1 - back_per_craft);
    if (drift <= 0) {
        return null;
    }
    return Math.ceil(sigma_crafts ** 2 * Math.log(1 / (1 - level)) / (2 * drift) - 1e-9);
}

/**
 * The excess trial of a clock (an ExcessLoss of disturbance-trial.ts): every machine's backlog of what comes back, placed
 * at once; null where no machine has one
 */
export function excessLossOf(crafting: readonly Pick<CraftingMargin, "machine_id" | "backlog">[]): ExcessLoss | null {
    const at = crafting.flatMap(margin => margin.backlog.filter(it => it.items > 0)
        .map(it => ({ machine_id: EntityId.forMachine(margin.machine_id).id, item: it.item, count: it.items })));
    return at.length === 0 ? null : { kind: "excess", at };
}

/** The longest span ticks_to_cover is looked for over: an hour */
const MAX_COVER_TICKS = 216_000;

/** The rolls of results a craft makes: one, and one more for each productivity bar paid out */
export function rollsPerCraft(machine: Machine): number {
    return 1 + machine.bonus_productivity_rate.bonus_per_craft;
}

/**
 * The fewest ticks over which `spare_per_tick` spare crafts cover the excess of what comes back at `level`, at
 * `rolls_per_tick` rolls of each result that comes back; null where none up to MAX_COVER_TICKS does
 */
function ticksToCover(back: Ingredient<ItemRef>[], rolls_per_tick: number, spare_per_tick: number, level: number): number | null {
    if (spare_per_tick <= 0) {
        return null;
    }
    const covers = (ticks: number) => spare_per_tick * ticks
        >= back.reduce((sum, result) => sum + excessAtLevel(result, rolls_per_tick * ticks, level), 0);
    let high = 1;
    while (!covers(high)) {
        if (high >= MAX_COVER_TICKS) {
            return null;
        }
        high = Math.min(MAX_COVER_TICKS, high * 2);
    }
    // the excess is not monotone in whole items: the first span from which on every longer one covers is not looked for
    let low = Math.floor(high / 2);
    while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (covers(middle)) {
            high = middle;
        } else {
            low = middle;
        }
    }
    return high;
}

/**
 * Hands an inserter starts in a window: it acts in every tick of the window, so a window of W ticks starts
 * floor((W - 1) / swing) + 1 hands where its source has them (inserters.md section 9 of the mechanics docs; see time-division-windows.ts)
 */
function handsThatFit(window: OpenRange, swing_ticks: number): number {
    return Math.floor((window.end_inclusive - window.start_inclusive) / swing_ticks) + 1;
}

/** Crafts a window cycle of a machine that destroys the target item: what its plan brings in, over what a craft keeps of it */
function craftsPerWindowCycle(plan: OutputCyclePlan, machine: Machine, registry: Pick<ReadableEntityRegistry, "getAll">, cycles: number): number {
    const target = { item: plan.production_rate.machine_production_rate.item, counts: plan.production_rate.counts };
    const brought = targetInsertersOf(machine, target, registry)
        .map(inserter => plan.entity_transfer_map.get(inserter.entity_id))
        .reduce((sum, planned) => planned === undefined ? sum : sum.add(planned.total_transfer_count.multiply(planned.items_per_count)), fraction(0))
        .multiply(cycles);
    return destroyedTargetCrafts(machine, registry, target.item, brought).toDecimal();
}

/**
 * The margins of a plan whose target counts an item destroyed (the only plan with results that come by chance in it):
 * for every result each machine places into its result target, the room the windows of the inserters that take it out
 * have over its expected amount a window cycle, against what a window cycle gives over it at `level` (excessAtLevel); where it is
 * under that, every window of each of them is lengthened by whole swings until it is not. And the room of each machine's
 * crafting against the spread of what comes back into it, which no window of an inserter holds.
 */
export function randomAmountMargins(
    plan: OutputCyclePlan,
    registry: Pick<ReadableEntityRegistry, "getAll">,
    windows: ReadonlyMap<string, OpenRange[]>,
    window_cycle_ticks: number,
    cycles: number,
    level: number = RANDOM_MARGIN_LEVEL,
): { margins: RandomAmountMargin[]; crafting: CraftingMargin[]; windows: Map<string, OpenRange[]> } {
    const margins: RandomAmountMargin[] = [];
    const crafting: CraftingMargin[] = [];
    const lengthened = new Map(windows);
    if (plan.production_rate.counts !== "destroyed") {
        return { margins, crafting, windows: lengthened };
    }
    // each inserter gets the most hands any result it takes is short of, so the rooms are read once all are known
    const added_hands = new Map<string, number>();
    const results: { margin: Omit<RandomAmountMargin, "room_items" | "sigmas" | "added_hands">; takers: Inserter[]; for_others: number }[] = [];
    const target = { item: plan.production_rate.machine_production_rate.item, counts: plan.production_rate.counts };
    for (const machine of targetMachinesOf(target, registry)) {
        const crafts = craftsPerWindowCycle(plan, machine, registry, cycles);
        const rolls = crafts * rollsPerCraft(machine);
        let variance_back = 0;
        const back: Ingredient<ItemRef>[] = [];
        // what comes back a craft on average, by item
        const back_per_craft = new ItemMap<number>();
        for (const output of machine.outputs) {
            const variance = amountVariance(output.ingredient) * rolls;
            const takers = resultTakersOf(machine, output.item_name, registry);
            if (variance <= 0 || takers.length === 0) {
                continue;
            }
            const expected = output.amount_per_craft.toDecimal() * crafts;
            if (takers.some(taker => taker.sink.entity_id.id === machine.entity_id.id)) {
                variance_back += variance;
                back.push(output.ingredient);
                back_per_craft.set(output.item_name, (back_per_craft.get(output.item_name) ?? 0) + output.amount_per_craft.toDecimal());
            }
            const sigma = Math.sqrt(variance);
            const needed = excessAtLevel(output.ingredient, rolls, level);
            // an inserter that takes other results that come by chance too needs whole hands of its room for their excess: a hand
            // of another result takes the place of one hand of this one. Counted with the hands that leave the least room, where the takers' differ
            const for_others = machine.outputs
                .filter(other => other !== output)
                .reduce((sum, other) => {
                    const sharing = takers.filter(taker => taker.filtered_items.has(other.item_name));
                    if (sharing.length === 0) {
                        return sum;
                    }
                    const hands = Math.ceil(excessAtLevel(other.ingredient, rolls, level) / Math.min(...sharing.map(taker => handSizeFor(taker, other.item_name))));
                    return sum + hands * Math.max(...sharing.map(taker => handSizeFor(taker, output.item_name)));
                }, 0);
            const before = roomOf(takers, output.item_name, windows, plan, cycles) - for_others;
            // the room that is missing, shared by the takers: a swing more on that many of each one's windows gives a hand of each
            const hands_of_all = takers.reduce((sum, taker) => sum + handSizeFor(taker, output.item_name), 0);
            const added = before < needed ? Math.ceil((needed - before) / hands_of_all) : 0;
            for (const taker of takers) {
                added_hands.set(taker.entity_id.id, Math.max(added, added_hands.get(taker.entity_id.id) ?? 0));
            }
            results.push({ takers, for_others, margin: {
                machine_id: machine.entity_id.number, item: output.item_name, inserter_ids: takers.map(it => it.entity_id.id),
                crafts, expected_items: expected, sigma_items: sigma, needed_items: needed,
            } });
        }
        const capacity = machine.crafting_rate.crafts_per_tick * window_cycle_ticks;
        const sigma_crafts = Math.sqrt(variance_back);
        const spare_per_tick = (capacity - crafts) / window_cycle_ticks;
        const back_total = [...back_per_craft.values()].reduce((sum, it) => sum + it, 0);
        const waiting = sigma_crafts > 0 ? backlogAtLevel(sigma_crafts, capacity - crafts, back_total, level) : null;
        crafting.push({
            machine_id: machine.entity_id.number, crafts, capacity, sigma_crafts,
            sigmas: sigma_crafts > 0 ? (capacity - crafts) / sigma_crafts : Infinity,
            ticks_to_cover: ticksToCover(back, rolls / window_cycle_ticks, spare_per_tick, level),
            backlog: waiting === null ? [] : [...back_per_craft].map(([item, per_craft]) => ({ item, items: Math.ceil(waiting * per_craft / back_total - 1e-9) })),
        });
    }
    for (const taker of new Set(results.flatMap(it => it.takers))) {
        const added = added_hands.get(taker.entity_id.id)!;
        const ranges = windows.get(taker.entity_id.id);
        if (added > 0 && ranges !== undefined) {
            lengthened.set(taker.entity_id.id, lengthenedWindows(ranges, added, taker.animation.total.ticks, window_cycle_ticks));
        }
    }
    for (const { margin, takers, for_others } of results) {
        const room = roomOf(takers, margin.item, lengthened, plan, cycles) - for_others;
        margins.push({ ...margin, room_items: room, sigmas: room / margin.sigma_items,
            added_hands: Math.max(...margin.inserter_ids.map(id => added_hands.get(id)!)) });
    }
    return { margins, crafting, windows: lengthened };
}

/**
 * An inserter's windows with `hands` more hands of room: a swing longer at the end of that many of them, spread evenly
 * over its windows (every window, and then more, where it has fewer windows than hands), as far as the window cycle lets them
 */
function lengthenedWindows(ranges: OpenRange[], hands: number, swing_ticks: number, window_cycle_ticks: number): OpenRange[] {
    const sorted = [...ranges].sort((a, b) => a.start_inclusive - b.start_inclusive);
    const extra = sorted.map(() => 0);
    for (let index = 0; index < hands; index++) {
        extra[Math.floor(index * sorted.length / hands) % sorted.length] += swing_ticks;
    }
    return OpenRange.reduceRanges(sorted.flatMap((range, index) => {
        const length = Math.min(range.end_inclusive - range.start_inclusive + extra[index], window_cycle_ticks - 1);
        return rotateRanges([OpenRange.from(0, length)], range.start_inclusive, window_cycle_ticks);
    }));
}

/** Items the takers' windows can move a window cycle beyond their planned hands, in whole hands */
function roomOf(takers: Inserter[], item: ItemRef, windows: ReadonlyMap<string, OpenRange[]>, plan: OutputCyclePlan, cycles: number): number {
    let room = 0;
    for (const taker of takers) {
        const planned = plan.entity_transfer_map.get(taker.entity_id);
        const planned_hands = planned === undefined ? 0 : planned.total_transfer_count.toDecimal() * cycles;
        const ranges = windows.get(taker.entity_id.id);
        // a taker without windows is always enabled: it takes whatever comes
        const fit = ranges === undefined ? Infinity : ranges.reduce((sum, range) => sum + handsThatFit(range, taker.animation.total.ticks), 0);
        room += (fit - planned_hands) * handSizeFor(taker, item);
    }
    return room;
}
