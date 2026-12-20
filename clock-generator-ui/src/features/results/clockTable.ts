import type { ClockAlternativeView } from '@/worker/resultTypes';
import { statusOf } from '@/utils/clockSummary';
import { publishedOccurrence, rankOrderOf, type Published } from './recommendedClock';

/*
 * The displayed clock table: its row keys, the rows it holds while a run adds clocks, and the stable and other groups.
 * The ranks are the listing's (./recommendedClock). A row's position never identifies its clock: key rows by occurrence.
 */

/** A row of the clock table: the clock, its index in the list, which selecting it goes by, and its rank (1 first) */
interface ClockRow<T> {
    alternative: T;
    index: number;
    rank: number;
}

// Standalone rows without an occurrence use indices local to the listing.
export function clockRowKey(clock: Published<{ id: string }>, index: number): string {
    return publishedOccurrence(clock) ?? JSON.stringify(['legacy', clock.id, index]);
}

// A standalone row without an occurrence is held by its id only while that id is unique in the listing.
function rowKey(row: Published<{ id: string }>, rows: { id: string }[]) {
    return publishedOccurrence(row) ?? (rows.filter(other => other.id === row.id).length === 1 ? row.id : undefined);
}

/**
 * The order of the clock table's rows while a run adds clocks, by occurrence: the order it held, of the clocks
 * still there, then the clocks that arrived since, by their ranks. A table that holds nothing yet holds the clocks there by
 * their ranks. The worker lists the clocks by their task, so a clock that arrives can move the index of every other one.
 */
export function heldOrderOf(held: readonly string[], alternatives: Pick<ClockAlternativeView, 'id' | 'ranking'>[]): string[] {
    const ranked = rankOrderOf(alternatives).flatMap(index => rowKey(alternatives[index], alternatives) ?? []);
    const there = new Set(ranked);
    const kept = held.filter(id => there.has(id));
    const kept_ids = new Set(kept);
    return [...kept, ...ranked.filter(id => !kept_ids.has(id))];
}

/**
 * The rows of the clock table in two groups, the stable clocks (`isStable`), then the others under a divider, each row
 * with its rank in the engine's order and each group sorted by it, so the ranks run straight through both groups. While
 * a run adds clocks, each group is in the `held` order (heldOrderOf) and each row shows its rank so far.
 */
export function partitionClockRows<T extends Pick<ClockAlternativeView, 'id' | 'ranking'>>(
    alternatives: T[],
    options: {
        /** The Status column says Stable */
        isStable: (alternative: T) => boolean;
        /** While a run adds clocks: the order of the rows, by occurrence; a clock it does not name comes after, by rank */
        held?: readonly string[];
    },
): { stable: ClockRow<T>[]; unstable: ClockRow<T>[] } {
    const ranked = rankOrderOf(alternatives).map((index, at) => ({ alternative: alternatives[index], index, rank: at + 1 }));
    const { held } = options;
    const placeOf = (order: readonly string[], id: string | undefined) => {
        const at = id === undefined ? -1 : order.indexOf(id);
        return at === -1 ? order.length : at;
    };
    // a stable sort: the clocks the order does not name keep their ranks' order
    const rows = held === undefined ? ranked : [...ranked].sort((a, b) => placeOf(held, rowKey(a.alternative, alternatives)) - placeOf(held, rowKey(b.alternative, alternatives)));
    return {
        stable: rows.filter(({ alternative }) => options.isStable(alternative)),
        unstable: rows.filter(({ alternative }) => !options.isStable(alternative)),
    };
}

/** The clock table of a listing: the clocks whose Status says Stable, then the others, held while a run adds clocks */
export const clockTableOf = (alternatives: ClockAlternativeView[], held?: readonly string[]) =>
    partitionClockRows(alternatives, { held, isStable: clock => statusOf(clock).kind === 'stable' });
