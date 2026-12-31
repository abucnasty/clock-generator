import {
    combineClockAlternativeRuns,
    PRISM_RANKING_MODEL,
    qualifiesAtOutputWait,
    RANKING_MODEL,
    rankFinishedList,
    type PrismPickUncertainty,
    type RankedFinishedList,
    type RankingModelId,
} from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import type { ClockAlternativeView } from '@/worker/resultTypes';

/*
 * Reads what a published listing decided: each clock's rank, the recommendation and its occurrence.
 * Search decides Axiom ranks. Prism finished-list sorting and uncertainty call the engine's rankFinishedList.
 * The viewed clock is in ./selection, and the displayed table is in ./table/clockTable.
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
    ranking_model?: string;
}

export type Published<T> = T & { ordinary?: OrdinaryRow; occurrence?: string };

/** The fields of a clock its rank and the recommendation are read or adapted from, so the tests need not build a whole view */
type PickInput = Published<
    Pick<ClockAlternativeView, 'ranking'>
    & Partial<Pick<ClockAlternativeView, 'verdict' | 'judged_output_wait' | 'outputSwingQualified' | 'prism_estimate' | 'longer_check'>>
    & { id?: string }
>;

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
    const value = { order, preferred: order.find(i => rows[i].outputSwingQualified) ?? order[0] ?? null };
    legacy.set(rows, value);
    return value;
}

// Cache engine finished-list sorts per immutable listing and model so table, header and selection agree without re-sorting.
const ranked_cache = new WeakMap<PickInput[], Partial<Record<RankingModelId, RankedFinishedList>>>();
// In-progress output-swing pass wait associated with an immutable listing before the pass report sets outputSwingQualified.
const active_wait_by_listing = new WeakMap<PickInput[], number>();

/** Attach an active output-swing pass wait to a live listing so Prism prefers qualifying clocks without mutating stored rows. */
export function setListingOutputWait(rows: PickInput[], wait: number | null | undefined): void {
    if (typeof wait === 'number') {
        active_wait_by_listing.set(rows, wait);
        ranked_cache.delete(rows);
    }
}

function preferredPredicate(rows: PickInput[]): ((row: PickInput) => boolean) | undefined {
    if (rows.some(row => row.outputSwingQualified !== undefined)) {
        return row => row.outputSwingQualified === true;
    }
    const active_wait = active_wait_by_listing.get(rows);
    if (typeof active_wait === 'number') {
        return row => qualifiesAtOutputWait(row, active_wait);
    }
    return undefined;
}

/** Rank a listing through the engine for the given model without mutating rows or starting worker work. */
function rankedListOf(rows: PickInput[], model: RankingModelId = RANKING_MODEL.short_name): RankedFinishedList {
    let by_model = ranked_cache.get(rows);
    if (!by_model) {
        by_model = {};
        ranked_cache.set(rows, by_model);
    }
    const cached = by_model[model];
    if (cached) return cached;
    const ranked = rankFinishedList(rows, model, preferredPredicate(rows));
    by_model[model] = ranked;
    return ranked;
}

export function prismUncertaintyOf(rows: PickInput[], model: RankingModelId): PrismPickUncertainty | null {
    if (model !== PRISM_RANKING_MODEL.short_name || rows.length === 0) return null;
    return rankedListOf(rows, model).uncertainty;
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

/**
 * Source of truth for which clock carries the Recommended badge under the displayed model.
 * Under Axiom this stays Axiom's published recommendation. Under Prism, no clock is recommended
 * during generation, and after generation only Prism's first clock qualifies if it passed the longer check.
 */
export function displayedRecommendedIndexOf(
    rows: PickInput[],
    model: RankingModelId,
    options: { is_running: boolean },
): number | null {
    if (model === RANKING_MODEL.short_name) return recommendedIndexOf(rows);
    if (options.is_running || rows.length === 0) return null;
    const first = rankedListOf(rows, model).first_index;
    if (first === null) return null;
    return rows[first]?.longer_check?.answer === 'holds' ? first : null;
}

/** The clock shown when the user has not made a deliberate choice: Axiom's default, or Prism's first clock. */
export function defaultSelectionIndexOf(
    rows: PickInput[],
    model: RankingModelId,
    axiom_default: number | null = recommendedIndexOf(rows),
): number | null {
    if (model === RANKING_MODEL.short_name) return axiom_default;
    return rows.length === 0 ? null : rankedListOf(rows, model).first_index;
}

/** The indices of the rows by displayed rank, first rank first; list order when published Axiom ranks are not a permutation */
export function rankOrderOf(rows: PickInput[], model: RankingModelId = RANKING_MODEL.short_name): number[] {
    if (model === PRISM_RANKING_MODEL.short_name) {
        return rows.length ? [...rankedListOf(rows, model).order] : [];
    }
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
