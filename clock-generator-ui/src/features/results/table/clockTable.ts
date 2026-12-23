import type { ClockAlternativeView } from '@/worker/resultTypes';
import { statusOf, type ClockStatus } from '@/utils/clockSummary';
import { CHIP_SEPARATOR, distinctionsOf, strategyNameOf } from '@/utils/strategyNames';
import { publishedOccurrence, rankOrderOf, type Published } from '../recommendedClock';

/*
 * The displayed clock table: its row keys, the rows it holds while a run adds clocks, and its displayed groups.
 * The ranks are the listing's (../recommendedClock). A row's position never identifies its clock: key rows by occurrence.
 */

/** A row of the clock table: the clock, its index in the list, which selecting it goes by, and its rank (1 first) */
interface ClockRow<T> {
    alternative: T;
    index: number;
    rank: number;
}

/** A prepared row of the displayed clock table, with its stable row key, computed status and name in this list */
export interface ClockTableRow extends ClockRow<ClockAlternativeView> {
    key: string;
    status: ClockStatus;
    /** What sets it apart from the other clocks of its name in the list (distinctionsOf); null when nothing has to */
    distinction: string | null;
    /** Its name and distinction in one line of text */
    listed_name: string;
}

interface ClockTableGroup {
    label: string;
    clocks: ClockTableRow[];
}

/** The visible groups and comparison rows, stable first then all other rows in held or ranked order */
export interface ClockTable {
    groups: ClockTableGroup[];
    rows: ClockTableRow[];
}

// A standalone row without an occurrence is held by its id only while that id is unique in the listing.
function heldKeyOf(rows: readonly { id: string }[]) {
    let counts: Map<string, number> | undefined;
    return (row: Published<{ id: string }>) => {
        const occurrence = publishedOccurrence(row);
        if (occurrence !== undefined) return occurrence;
        if (!counts) {
            counts = new Map();
            for (const { id } of rows) counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        return counts.get(row.id) === 1 ? row.id : undefined;
    };
}

/**
 * The order of the clock table's rows while a run adds clocks, by occurrence: the order it held, of the clocks
 * still there, then the clocks that arrived since, by their ranks. A table that holds nothing yet holds the clocks there by
 * their ranks. The worker lists the clocks by their task, so a clock that arrives can move the index of every other one.
 */
export function heldOrderOf(held: readonly string[], alternatives: Pick<ClockAlternativeView, 'id' | 'ranking'>[]): string[] {
    const keyOf = heldKeyOf(alternatives);
    const ranked = rankOrderOf(alternatives).flatMap(index => keyOf(alternatives[index]) ?? []);
    if (!held.length) return ranked;
    const there = new Set(ranked);
    const kept = held.filter(id => there.has(id));
    const kept_ids = new Set(kept);
    return [...kept, ...ranked.filter(id => !kept_ids.has(id))];
}

function orderedRowsOf<T extends Pick<ClockAlternativeView, 'id' | 'ranking'>>(alternatives: T[], held?: readonly string[]): ClockRow<T>[] {
    const rows = rankOrderOf(alternatives).map((index, at) => ({ alternative: alternatives[index], index, rank: at + 1 }));
    if (!held?.length) return rows;
    const keyOf = heldKeyOf(alternatives);
    const place = new Map<string | undefined, number>();
    for (let i = held.length - 1; i >= 0; i--) place.set(held[i], i);
    const end = held.length;
    // a stable sort: the clocks the order does not name keep their ranks' order
    return rows.sort((a, b) => (place.get(keyOf(a.alternative)) ?? end) - (place.get(keyOf(b.alternative)) ?? end));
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
    const stable: ClockRow<T>[] = [];
    const unstable: ClockRow<T>[] = [];
    for (const row of orderedRowsOf(alternatives, options.held)) (options.isStable(row.alternative) ? stable : unstable).push(row);
    return { stable, unstable };
}

/**
 * The displayed clock table of a listing: Stable clocks, clocks that hold the rate with caveats, and clocks that do not
 * hold the rate, omitting empty groups. Held while a run adds clocks.
 */
export function clockTableOf(alternatives: ClockAlternativeView[], held?: readonly string[]): ClockTable {
    const stable: ClockTableRow[] = [];
    const unstable: ClockTableRow[] = [];
    const holds: ClockTableRow[] = [];
    const off: ClockTableRow[] = [];
    let recovery_only = true;
    const distinctions = distinctionsOf(rankOrderOf(alternatives).map(index => alternatives[index]));
    for (const row of orderedRowsOf(alternatives, held)) {
        const status = statusOf(row.alternative);
        // Standalone rows without an occurrence use indices local to the listing.
        const key = publishedOccurrence(row.alternative) ?? JSON.stringify(['legacy', row.alternative.id, row.index]);
        const distinction = distinctions[row.rank - 1];
        const listed_name = [strategyNameOf(row.alternative), distinction].filter(Boolean).join(CHIP_SEPARATOR);
        const entry: ClockTableRow = { ...row, key, status, distinction, listed_name };
        if (status.kind === 'stable') {
            stable.push(entry);
            continue;
        }
        unstable.push(entry);
        if (status.kind === 'no-recovery' || status.kind === 'start-dependent' || status.kind === 'no-lane-check') {
            holds.push(entry);
            if (status.kind !== 'no-recovery') recovery_only = false;
        } else {
            off.push(entry);
        }
    }
    const groups: ClockTableGroup[] = [
        { label: 'Stable', clocks: stable },
        { label: recovery_only ? 'Holds rate · no recovery' : 'Holds rate · caveats', clocks: holds },
        { label: 'Does not hold rate', clocks: off },
    ].filter(group => group.clocks.length > 0);
    return { groups, rows: [...stable, ...unstable] };
}
