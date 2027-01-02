import { ItemName } from "../../data";
import type { Config } from "../../config";
import { setpointsOf } from "../../config/setpoints-of";
import { takersOf } from "../../config/splitter-feeds";
import { Entity, EntityId, handSizeFor, type ReadableEntityRegistry } from "../../entities";
import { textWords } from "../names/entity-name";

/**
 * A product after the first of the build (`setpointsOf`) and what leaves of it on its output belts. Consumers outside the
 * build take it off their lanes (`consumption_per_second`). What they get is what the fillers drop onto these belts, less
 * what the takers take back off them for the build itself. No belt is held to a rate of its own: only the sum counts.
 */
export interface ExportedProduct {
    item: ItemName;
    /** The rate of one copy: the rates of its lanes on its output belts, summed */
    items_per_second: number;
    /** Its output belts, by number, in the order of the belts */
    belt_numbers: number[];
    /** The inserters that drop it onto one of its output belts, by id */
    filler_ids: string[];
    /** The fillers' numbers, for telling the user */
    filler_numbers: number[];
    /** The inserters that take it off one of its output belts, directly or through a splitter, by id */
    taker_ids: string[];
    taker_numbers: number[];
    /** Those of the fillers and takers that carry other items too: of what they move, this item alone counts */
    mixed_ids: ReadonlySet<string>;
    /** The largest hand of the item in the fillers and takers: either can fall on the edge of a bin */
    hand: number;
}

/**
 * A product that received less than its consumers take, over what a run was judged on. The clock holds the target
 * and is not stable: the line that takes the items off the belts runs dry.
 */
export interface ExportShortfall {
    /** The id in the config of the first output belt of the product */
    belt_id: number;
    /** All its output belts, only where there is more than one */
    belt_ids?: number[];
    item: ItemName;
    /** The game's name of the item, in lower case: "electronic circuit" */
    item_label: string;
    /** What the consumers take off its belts, over all its lanes */
    expected_per_second: number;
    /** What the belts received, less what the build took back */
    delivered_per_second: number;
    /** The inserters that fill the belts, by number */
    inserter_ids: number[];
    /** The inserters that take the product back off the belts, by number, only where there are some */
    taker_ids?: number[];
}

/**
 * The products after the first of the build (`setpointsOf`), each with its output belts, fillers and takers. An inserter that
 * takes the product off one of its output belts and drops it onto another counts on both sides, so it counts nothing.
 */
export function exportedProductsOf(config: Config, registry: ReadableEntityRegistry): ExportedProduct[] {
    const inserters = registry.getAll().filter(Entity.isInserter);
    const laneItems = (belt: number) => registry.getAll().filter(Entity.isBelt).find(it => it.entity_id.number === belt)?.lanes.map(lane => lane.ingredient_name) ?? [];
    return setpointsOf(config, registry).slice(1).map(({ item, per_copy, belts = [] }) => {
        const fillers = inserters.filter(it => EntityId.isBelt(it.sink.entity_id) && belts.includes(it.sink.entity_id.number) && it.filtered_items.has(item));
        const takers = takersOf(inserters, belts, item, fillers, laneItems);
        return {
            item,
            items_per_second: per_copy.toDecimal(),
            belt_numbers: [...belts],
            filler_ids: fillers.map(it => it.entity_id.id),
            filler_numbers: fillers.map(it => it.entity_id.number),
            taker_ids: takers.map(it => it.entity_id.id),
            taker_numbers: takers.map(it => it.entity_id.number),
            mixed_ids: new Set([...fillers, ...takers].filter(it => it.filtered_items.size > 1).map(it => it.entity_id.id)),
            hand: Math.max(1, ...[...fillers, ...takers].map(it => handSizeFor(it, item))),
        };
    });
}

function shortfallOf(exported: ExportedProduct, delivered_per_second: number): ExportShortfall {
    return {
        belt_id: exported.belt_numbers[0],
        ...(exported.belt_numbers.length > 1 && { belt_ids: exported.belt_numbers }),
        item: exported.item,
        item_label: textWords().item(exported.item),
        expected_per_second: exported.items_per_second,
        delivered_per_second,
        inserter_ids: exported.filler_numbers,
        ...(exported.taker_numbers.length > 0 && { taker_ids: exported.taker_numbers }),
    };
}

/** The items a product got too few over `ticks`, of a shortfall whose rates are over those ticks */
export const missingExportItems = ({ expected_per_second, delivered_per_second }: ExportShortfall, ticks: number): number =>
    (expected_per_second - delivered_per_second) * ticks / 60;

/** What a product's belts got of it, from what each inserter moved of it: the fillers' less the takers' */
export const deliveredOf = (exported: ExportedProduct, moved: (inserter_id: string) => number): number =>
    exported.filler_ids.reduce((sum, id) => sum + moved(id), 0) - exported.taker_ids.reduce((sum, id) => sum + moved(id), 0);

/**
 * The products that fell short in one window cycle, from the items the inserters moved in it (all of them, by inserter id and
 * item): what the fillers moved less what the takers moved. Short means more than `tolerance` items fewer than the consumers
 * take in the window cycle. More is not short: the belt backs up in the game and the inserter waits, and a clock that takes
 * what the build needs for itself from an export fails the target on its own.
 */
export function exportShortfallsOfWindowCycle(
    exported: readonly ExportedProduct[],
    moved: (inserter_id: string, item: ItemName) => number,
    window_cycle_ticks: number,
    tolerance: number,
): ExportShortfall[] {
    const short: ExportShortfall[] = [];
    for (const it of exported) {
        const delivered = deliveredOf(it, id => moved(id, it.item));
        const expected = it.items_per_second * window_cycle_ticks / 60;
        if (expected - delivered > tolerance) {
            short.push(shortfallOf(it, delivered * 60 / window_cycle_ticks));
        }
    }
    return short;
}

/** The tolerance of a proven cycle, in items: what floating point sums can be off. An item short in it is lost again in every repeat. */
export const PROVEN_CYCLE_TOLERANCE = 1e-6;

/**
 * Whether a product fell short over bins, given what its belts got in each: short if any bin is more than a hand
 * (the largest of the fillers and takers) under what the consumers take in a bin, or the bins as a whole are more than a hand under,
 * or, when they are a cycle proven to repeat for ever (a shortfall there never ends), under by more than rounding. Only a
 * shortfall counts. Null when it did not fall short.
 */
export function exportShortfallOfBins(exported: ExportedProduct, delivered: readonly number[], bin_ticks: number, proven: boolean): ExportShortfall | null {
    const expected_per_bin = exported.items_per_second * bin_ticks / 60;
    const total = delivered.reduce((sum, items) => sum + items, 0);
    const bin_short = delivered.some(items => expected_per_bin - items > exported.hand);
    const total_short = expected_per_bin * delivered.length - total > (proven ? PROVEN_CYCLE_TOLERANCE : exported.hand);
    return bin_short || total_short ? shortfallOf(exported, total * 60 / (bin_ticks * delivered.length)) : null;
}

/** Where the judged part of a long run lies: the bins its drops are counted in */
export interface JudgedBins {
    /** Tick of the run the first bin starts at */
    first_tick: number;
    /** Ticks in a bin; null when the judged part is compared as one span */
    bin_ticks: number | null;
    /** Ticks of the run; the last bin ends there */
    ticks: number;
    /** Bins judged (1 for a single span) */
    count: number;
    /**
     * The bins are a repeating cycle the run was proven to settle into (see judgeProvenCycle): a shortfall there never
     * ends, so the whole of it is let off nothing but rounding, not a hand
     */
    proven: boolean;
}

/**
 * The products that fell short over the judged part of a long run, from what each inserter held of the item after each tick: a
 * fall from one tick to the next is a drop, a rise a pickup. The belts get the fillers' drops less the takers' pickups.
 * Judged as the output is, in the same bins (see exportShortfallOfBins): a drop or a pickup on the edge of a bin falls on
 * either side of it from one window cycle to the next, so a bin may be a hand short.
 */
export function exportShortfallsOfRun(
    exported: readonly ExportedProduct[],
    held_by_inserter: ReadonlyMap<string, readonly number[]>,
    bins: JudgedBins,
): ExportShortfall[] {
    const bin_ticks = bins.bin_ticks ?? bins.ticks - bins.first_tick;
    return exported.flatMap(it => exportShortfallOfBins(it, deliveredInBins(it, held_by_inserter, bins), bin_ticks, bins.proven) ?? []);
}

/** What a product's belts got a second over the bins, of one copy: the fillers' drops less the takers' pickups */
export function deliveredPerSecondOfRun(exported: ExportedProduct, held_by_inserter: ReadonlyMap<string, readonly number[]>, bins: JudgedBins): number {
    const bin_ticks = bins.bin_ticks ?? bins.ticks - bins.first_tick;
    return deliveredInBins(exported, held_by_inserter, bins).reduce((sum, items) => sum + items, 0) * 60 / (bin_ticks * bins.count);
}

/**
 * What a product that leaves on belts measured over the judged part of a long run, of one copy, by item. On an as-built check
 * that had a long run, for the rates a listed clock shows of its products; no assessment or digest reads it.
 */
export const product_rates = Symbol("productRates");
export type ProductRatesOfRun = readonly { item: ItemName; delivered_per_second: number }[];

function deliveredInBins(it: ExportedProduct, held_by_inserter: ReadonlyMap<string, readonly number[]>, bins: JudgedBins): number[] {
    const bin_ticks = bins.bin_ticks ?? bins.ticks - bins.first_tick;
    const delivered = new Array<number>(bins.count).fill(0);
    const count = (id: string, sign: 1 | -1) => {
        const series = held_by_inserter.get(id);
        if (series === undefined) {
            return;
        }
        for (let t = Math.max(1, bins.first_tick); t < bins.ticks; t++) {
            // a drop for a filler, a pickup for a taker
            const moved = sign === 1 ? series[t - 1] - series[t] : series[t] - series[t - 1];
            const index = Math.floor((t - bins.first_tick) / bin_ticks);
            if (moved > 0 && index < delivered.length) {
                delivered[index] += sign * moved;
            }
        }
    };
    it.filler_ids.forEach(id => count(id, 1));
    it.taker_ids.forEach(id => count(id, -1));
    return delivered;
}
