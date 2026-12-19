import { combineClockAlternativeRuns, canRecommendClock } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/types';
import type { TargetCounts } from './targetCounts';

/** What the selection rule is given by the config a generation ran with */
export interface PickRule {
    /** "Search for fewer wake-ups": the slower searches ran whether they were needed or not */
    searchedForFewerWakeUps: boolean;
}

/** The fields of a clock the recommendation is worked out from, so the tests need not build a whole view */
type PickableClock = Pick<ClockAlternativeView, 'id' | 'verdict' | 'ranking' | 'beltLabel' | 'deadlockRisk' | 'inserterWindowCount'> & Partial<Pick<ClockAlternativeView, 'checkedLanes' | 'outputSwingQualified'>> & {
    assessment: Pick<ClockAlternativeView['assessment'], 'items_per_second'> & Partial<Pick<ClockAlternativeView['assessment'], 'start_dependence' | 'disturbance_trial' | 'shared_lane_losses'>>;
    /** What the rate counts, which the sentences say in their words: none is the item made */
    counts?: TargetCounts;
};

/** A row of the clock table: the clock, its index in the list, which selecting it goes by, and its rank (1 first) */
interface ClockRow<T> {
    alternative: T;
    index: number;
    rank: number;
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

type Published<T> = T & { ordinary?: OrdinaryRow; occurrence?: string };
type PickInput = Published<Pick<PickableClock, 'ranking' | 'outputSwingQualified'> & { id?: string }>;

export function occurrenceOf(clock: { id: string; occurrence?: string }): string | undefined {
    return clock.occurrence;
}

// Transitional A4 helpers. A5 owns the identical binding and selector.
export function outputIdentity(clock: Published<ClockAlternativeView> & { output_binding?: string }): string {
    return JSON.stringify([
        clock.id, clock.occurrence, clock.output_binding, clock.strategy, clock.judged_output_wait, clock.cycleTicks,
        clock.simulationDurationTicks, clock.roundedWindowCycleTicks, clock.clockWindows, clock.inserterClocks,
        clock.install, clock.alwaysOnReasons, clock.proofIdentity, clock.outputWitness, clock.assessment,
        clock.qualification, clock.verdict, clock.install?.book ? 'book' : 'plain', clock.blueprintString,
    ]);
}

export function pickOf(clock: ClockAlternativeView, label: string) {
    return { id: clock.id, label, occurrence: occurrenceOf(clock), output: outputIdentity(clock) };
}

// Schema 8 and standalone unannotated tables lack the engine publication.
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

function rowKey(row: Published<{ id: string }>, rows: { id: string }[]) {
    return row.occurrence ?? row.ordinary?.occurrence ?? (rows.filter(other => other.id === row.id).length === 1 ? row.id : undefined);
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
