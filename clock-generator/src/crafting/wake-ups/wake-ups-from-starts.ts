import { Entity, ReadableEntityRegistry } from "../../entities";
import { loopInserters } from "../sequence/unplanned-inserter-clock";
import { divRationalInt, rateToRational, rationalToNumber, sumRationals, type Rational } from "../../common/exact-rational";
import { partHandWaitTicksOf, rememberPartHandWaitTicks, type InserterCount, type InserterCounters } from "./inserter-counters";

/**
 * Wake-ups from more than one start (GOALS.md, goal 2; docs/wake-ups.md, "Wake-ups from more than one start").
 *
 * A build on a fixed clock can settle into more than one steady state, and which one it settles into depends on how it
 * starts: where its clock stands when the build starts, and, for a loop, what the loop holds. Each start
 * settles for good, and the wake-ups of the steady states differ: on the iron bacteria sample with one window a window cycle
 * on its loop inserters 317 to 907 a minute by start, the same from each start over 180,000 ticks. The figure of the
 * judged start alone is then one of several, and a clock that is lowest from it need not be lowest from the others.
 *
 * On a build that holds a stock its clock does not set (a loop of machines, or a machine that makes its own
 * ingredient) a clock is ranked by the mean of its wake-ups over a fixed set of starts: the config's judged start with
 * the clock standing at START_PLACES evenly spaced places in its window cycle, the places the as-built check starts it from
 * (`startPlaces`), the judged start itself the first. The loop is seeded as the config says (`overrides.kick_start_items`)
 * from every start: the seed moves the mean (iron bacteria with one window a window cycle: 495 a minute over every place at a
 * seed of 200, 670 at 50), so it is part of the build the config describes, not a start to average over. Every other
 * build keeps the one figure of its judged start, for now (docs/wake-ups.md says why).
 */

/** How many places in its window cycle the clock is started from, the judged start included */
export const START_PLACES = 12;

/** The wake-ups of a clock from each start of the set, and their mean, which the clock is ranked by */
export interface WakeUpsFromStarts {
    /** Ticks into its window cycle the clock stands at for each start, the judged start (0) first */
    places: number[];
    /** Wake-ups a minute, summed over the inserters of one copy, from each start, in the order of `places` */
    wake_ups_per_minute: number[];
    /** Their mean */
    mean: number;
}

/**
 * The places in its window cycle a clock is started from: START_PLACES evenly spaced, in whole ticks of a whole window cycle, the
 * steps of the as-built check's start phases (`runAsBuiltCheck`); a short window cycle has fewer.
 */
export function startPlaces(window_cycle_ticks: number): number[] {
    const step = Math.max(1, Math.floor(window_cycle_ticks / START_PLACES));
    const places: number[] = [];
    for (let place = 0; place < window_cycle_ticks && places.length < START_PLACES; place += step) {
        places.push(place);
    }
    return places;
}

/**
 * Whether the build holds a stock its clock does not set: machines that feed each other in a loop, or a machine that
 * makes its own ingredient. What such a stock holds when the build has settled depends on what it held at the start,
 * so the wake-ups of every clock of the build are taken from all the starts.
 */
export function hasStockTheClockDoesNotSet(entity_registry: Pick<ReadableEntityRegistry, "getAll">): boolean {
    return loopInserters(entity_registry).length > 0
        || entity_registry.getAll().filter(Entity.isMachine).some(machine => machine.self_ingredients.size > 0);
}

/**
 * The wake-ups of a clock from every start of the set. `figureAt` gives the wake-ups a minute from the start at a place
 * (ticks into the window cycle), or null where it cannot (no long run): the clock then keeps its one figure, as it does where
 * its window cycle has fewer than two places.
 */
export function wakeUpsFromStarts(window_cycle_ticks: number, figureAt: (place: number) => number | null): WakeUpsFromStarts | null {
    const places = startPlaces(window_cycle_ticks);
    if (places.length < 2) {
        return null;
    }
    const wake_ups_per_minute: number[] = [];
    for (const place of places) {
        const figure = figureAt(place);
        if (figure === null) return null;
        wake_ups_per_minute.push(figure);
    }
    return { places, wake_ups_per_minute, mean: wake_ups_per_minute.reduce((sum, figure) => sum + figure, 0) / wake_ups_per_minute.length };
}

// Keep full per-start averaged counters outside WakeUpsFromStarts so assessment digests stay unchanged.
const start_counters = new WeakMap<WakeUpsFromStarts, InserterCounters>();

export function rememberStartCounters(from_starts: WakeUpsFromStarts, counters: InserterCounters): void {
    start_counters.set(from_starts, counters);
}

export function startCountersOf(from_starts: WakeUpsFromStarts): InserterCounters | undefined {
    return start_counters.get(from_starts);
}

export interface ExactInserterRates {
    readonly input_wake_ups: Rational;
    readonly output_wake_ups: Rational;
    readonly grabs: Rational;
    readonly extra_grabs: Rational;
    readonly waiting_for_items: Rational;
    readonly waiting_for_space: Rational;
    readonly switch_ons: Rational;
    readonly switch_offs: Rational;
    readonly switch_ons_at_rest: Rational;
    readonly part_hand_wait_ticks: Rational | null;
}

const exact_start_rates = new WeakMap<InserterCounters, ReadonlyMap<string, ExactInserterRates>>();

export function exactInserterRatesOf(counters: InserterCounters): ReadonlyMap<string, ExactInserterRates> | undefined {
    return exact_start_rates.get(counters);
}

/** Average all per-minute inserter counters across starts. Returns null when empty or when inserter sets do not match. */
export function meanInserterCounters(runs: readonly InserterCounters[]): InserterCounters | null {
    if (runs.length === 0) return null;
    const first = runs[0];
    const by_run = runs.map(run => new Map(run.inserters.map(it => [it.inserter_id, it])));
    if (by_run.some(map => map.size !== first.inserters.length)) return null;
    const n = runs.length;
    const inserters: InserterCount[] = [];
    const part_hand_maps = runs.map(partHandWaitTicksOf);
    const has_all_part_hand = part_hand_maps.every(map => map !== undefined);
    const mean_part_hand = new Map<string, number>();
    const exact_rates = new Map<string, ExactInserterRates>();
    for (const template of first.inserters) {
        const samples: { readonly count: InserterCount; readonly ticks: number }[] = [];
        for (let i = 0; i < runs.length; i++) {
            const sample = by_run[i].get(template.inserter_id);
            if (sample === undefined || sample.pickup_kind !== template.pickup_kind || sample.drop_kind !== template.drop_kind) {
                return null;
            }
            samples.push({ count: sample, ticks: runs[i].ticks });
        }
        const meanRational = (read: (it: InserterCount) => number): Rational =>
            divRationalInt(sumRationals(samples.map(({ count, ticks }) => rateToRational(read(count), ticks))), n);
        const input_wake_ups = meanRational(it => it.input_wake_ups_per_minute);
        const output_wake_ups = meanRational(it => it.output_wake_ups_per_minute);
        const working = meanRational(it => it.working_ticks_per_minute);
        const waiting_for_items = meanRational(it => it.waiting_for_items.ticks_per_minute);
        const waiting_for_space = meanRational(it => it.waiting_for_space.ticks_per_minute);
        const grabs = meanRational(it => it.grabs_per_minute);
        const swings = meanRational(it => it.swings_per_minute);
        const part_hand_swings = meanRational(it => it.part_hand_swings_per_minute);
        const extra_grabs = meanRational(it => it.extra_grabs_per_minute);
        const switch_ons = meanRational(it => it.switch_ons_per_minute);
        const switch_offs = meanRational(it => it.switch_offs_per_minute);
        const switch_ons_at_rest = meanRational(it => it.switch_ons_at_rest_per_minute);
        const switch_ons_moving = meanRational(it => it.switch_ons_moving_per_minute);
        const has_merged = samples.every(({ count }) => count.merged_crafts_per_minute !== undefined);
        let part_hand_r: Rational | null = null;
        if (has_all_part_hand) {
            const wait_samples = part_hand_maps.map(map => map!.get(template.inserter_id));
            if (wait_samples.every((value): value is number => typeof value === "number" && Number.isFinite(value))) {
                part_hand_r = divRationalInt(
                    sumRationals(wait_samples.map((value, i) => rateToRational(value, runs[i].ticks))),
                    n,
                );
                mean_part_hand.set(template.inserter_id, rationalToNumber(part_hand_r));
            } else {
                mean_part_hand.set(template.inserter_id, Number.NaN);
            }
        }
        exact_rates.set(template.inserter_id, {
            input_wake_ups,
            output_wake_ups,
            grabs,
            extra_grabs,
            waiting_for_items,
            waiting_for_space,
            switch_ons,
            switch_offs,
            switch_ons_at_rest,
            part_hand_wait_ticks: part_hand_r,
        });
        inserters.push({
            ...template,
            input_wake_ups_per_minute: rationalToNumber(input_wake_ups),
            output_wake_ups_per_minute: rationalToNumber(output_wake_ups),
            working_ticks_per_minute: rationalToNumber(working),
            waiting_for_items: { ...template.waiting_for_items, ticks_per_minute: rationalToNumber(waiting_for_items) },
            waiting_for_space: { ...template.waiting_for_space, ticks_per_minute: rationalToNumber(waiting_for_space) },
            grabs_per_minute: rationalToNumber(grabs),
            swings_per_minute: rationalToNumber(swings),
            part_hand_swings_per_minute: rationalToNumber(part_hand_swings),
            extra_grabs_per_minute: rationalToNumber(extra_grabs),
            switch_ons_per_minute: rationalToNumber(switch_ons),
            switch_offs_per_minute: rationalToNumber(switch_offs),
            switch_ons_at_rest_per_minute: rationalToNumber(switch_ons_at_rest),
            switch_ons_moving_per_minute: rationalToNumber(switch_ons_moving),
            ...(has_merged && { merged_crafts_per_minute: rationalToNumber(meanRational(it => it.merged_crafts_per_minute!)) }),
        });
    }
    const result: InserterCounters = {
        ...first,
        ticks: Math.round(runs.reduce((sum, run) => sum + run.ticks, 0) / n),
        inserters,
    };
    if (has_all_part_hand) rememberPartHandWaitTicks(result, mean_part_hand);
    exact_start_rates.set(result, exact_rates);
    return result;
}
