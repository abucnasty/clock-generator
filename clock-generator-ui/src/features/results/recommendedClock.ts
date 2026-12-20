import { combineClockAlternativeRuns, canRecommendClock } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import type { ClockAlternativeView } from '@/worker/resultTypes';

/*
 * Reads what a published listing decided: each clock's rank, the recommendation and its occurrence.
 * Search decides these. Results only reads them, and adapts a standalone listing that predates the publication.
 * The viewed clock is in ./selection, and the order of the displayed table is in ./clockTable.
 */

/** What the selection rule is given by the config a generation ran with */
export interface PickRule {
    /** "Search for fewer wake-ups": the slower searches ran whether they were needed or not */
    searchedForFewerWakeUps: boolean;
}

export function pickRuleOf(config: Config): PickRule {
    return {
        searchedForFewerWakeUps: config.overrides?.search_for_fewer_wake_ups === true,
    };
}

// Travels with the row through proof updates, cancellation and structured clone.
export interface OrdinaryRow {
    occurrence: string;
    rank: number;
    recommended: boolean;
    recommendation: boolean;
}

export type Published<T> = T & { ordinary?: OrdinaryRow; occurrence?: string };

/** The fields of a clock its rank and the recommendation are read or adapted from, so the tests need not build a whole view */
type PickInput = Published<Pick<ClockAlternativeView, 'ranking'> & Partial<Pick<ClockAlternativeView, 'outputSwingQualified'>> & { id?: string }>;

/** The occurrence the listing published for a row; undefined for a standalone row without one */
export function publishedOccurrence(row: Published<object>): string | undefined {
    return row.occurrence ?? row.ordinary?.occurrence;
}

// Standalone tables can lack the engine publication.
// Adapt each immutable list once, never a mixture containing an annotated row.
const legacy = new WeakMap<PickInput[], { order: number[]; preferred: number | null }>();
function adapt(rows: PickInput[]) {
    const cached = legacy.get(rows);
    if (cached) return cached;
    const { order } = combineClockAlternativeRuns([{ signature: 'legacy', alternatives: rows }], row => row.ranking);
    const eligible = order.filter(i => canRecommendClock(rows[i].id));
    const value = { order, preferred: eligible.find(i => rows[i].outputSwingQualified) ?? eligible[0] ?? null };
    legacy.set(rows, value);
    return value;
}

export function restoredRecommendation(rows: PickInput[]): number | null | undefined {
    if (!rows.some(row => row.ordinary)) return undefined;
    const index = rows.findIndex(row => row.ordinary?.recommendation);
    return index === -1 ? null : index;
}

export function recommendedIndexOf(rows: PickInput[]): number | null {
    if (!rows.some(row => row.ordinary)) return rows.length ? adapt(rows).preferred : null;
    const index = rows.findIndex(row => row.ordinary?.recommended);
    return index === -1 ? null : index;
}

/** The indices of the rows by published rank, first rank first; list order when the ranks are not a permutation */
export function rankOrderOf(rows: PickInput[]): number[] {
    if (!rows.some(row => row.ordinary)) return rows.length ? [...adapt(rows).order] : [];
    const order: number[] = [];
    for (const [index, row] of rows.entries()) {
        const rank = row.ordinary?.rank ?? 0;
        if (!Number.isInteger(rank) || rank < 1 || rank > rows.length || order[rank - 1] !== undefined)
            return rows.map((_, i) => i);
        order[rank - 1] = index;
    }
    return order;
}
