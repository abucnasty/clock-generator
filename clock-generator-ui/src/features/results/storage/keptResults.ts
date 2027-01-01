/**
 * What is kept of a generation, so that a reload, an Undo of a build replaced as a whole, or a Cancel can show it
 * again, and the rules of keeping it: which one replaces which, how big they may be, and which go first. Pure: the
 * app injects the storage itself (`@/utils/resultsStore`).
 */

import type { NotMadeClock } from 'clock-generator/browser';
import { isKnownRankingModel, PRISM_1_0_PRICES, PRISM_1_0_UNPRICED_ITEMS, PRISM_RANKING_MODEL, type PrismClockCounts, type PrismClockEstimate, type PrismPartId, type PrismUnpricedItemId } from 'clock-generator/light';
import type { ClockAlternativeView, GenerationAssumptions, LongerCheckOutcome } from '@/worker/resultTypes';
import type { RunStats } from '@/utils/nerdStats';
import { configKeyOf, type GeneratedFor } from '@/utils/resultsStaleness';
import type { PickRule } from '../recommendedClock';
import { occurrenceOf, ordinaryListing, ordinaryPlanner, outputIdentity, type Listing, type KeptPick } from '../selection';

/**
 * The shape of what is kept. Bump it for incompatible changes to `KeptResults` or `ClockAlternativeView`.
 * Kept results of another version are thrown away when the page opens.
 */
export const RESULTS_SCHEMA_VERSION = 10;
export const ORDINARY_FORMAT = 'ordinary/1';

/** The most generations kept, one per build */
export const MAX_KEPT = 10;

/** Above this (estimated), a generation is kept without its developer timelines; still above it, it is not kept */
export const RECORD_BYTES_CAP = 16 * 1024 * 1024;

/** The most kept in all (estimated); the least recently shown go first */
export const TOTAL_BYTES_CAP = 64 * 1024 * 1024;

/** One generation as it was shown: everything a run sets on the page except the log and the check */
export interface KeptResults {
    planner?: 'ordinary' | 'experimental';
    /** Ranking model identifier that ordered the clocks and chose the recommendation. */
    ranking_model: string;
    generatedFor: GeneratedFor;
    generationAssumptions: GenerationAssumptions | null;
    alternatives: ClockAlternativeView[];
    runStats?: RunStats;
    pickRule: PickRule | null;
    skippedSearches: string[];
    /** The alternatives that could not be made, with the generator's reasons; missing from results kept before they were */
    notMade?: NotMadeClock[];
    searchedDeeper: boolean;
    /** The player stopped the run before every clock was tried */
    stopped: boolean;
    /** Kept without the developer timelines, to fit `RECORD_BYTES_CAP` */
    lean: boolean;
}

export function ordinaryResults(results: KeptResults): boolean {
    return ordinaryPlanner(results.planner)
        && isKnownRankingModel(results.ranking_model)
        && results.alternatives.every(ordinaryListing);
}

/** The small row kept for each generation, read whole when the page opens */
export interface KeptEntry {
    format: typeof ORDINARY_FORMAT;
    /** The config key the clocks were made for, `generatedFor.key` */
    key: string;
    schema: number;
    appVersion: string;
    ranking_model: string;
    savedAt: number;
    /** When it was last on screen; the least recently shown go first */
    shownAt: number;
    /** Its estimated size */
    bytes: number;
    stopped: boolean;
    pick: KeptPick;
}

/** Atomic single-clock update payload for persisting a manual longer check or priced proof onto the matching saved generation. */
export interface MatchingResultUpdate {
    key: string;
    generatedAt: number;
    stopped: boolean;
    target: {
        id: string;
        occurrence?: string;
        output: string;
        /**
         * Optional cross-tab reconciliation mode when a concurrent proof or manual check updated only
         * the disjoint proof/longer-check fields of the exact same clock in IndexedDB.
         */
        match?: 'exact' | 'manual-check' | 'priced-proof';
    };
    /**
     * Applies the outcome to the latest stored generation and pick.
     * Pure and synchronous so an IndexedDB readwrite transaction can run it atomically.
     */
    apply: (existing: KeptResults, currentPick: KeptPick) => { results: KeptResults; pick: KeptPick } | null;
    shownAt: number;
}

const OUTPUT_TUPLE_LENGTH = 19;
const ASSESSMENT_INDEX = 14;
const QUALIFICATION_INDEX = 15;
const VERDICT_INDEX = 16;

function normalizedOutputIdentity(output: string, mode: 'manual-check' | 'priced-proof'): string | null {
    try {
        const parsed: unknown = JSON.parse(output);
        if (!Array.isArray(parsed) || parsed.length !== OUTPUT_TUPLE_LENGTH) return null;
        const tuple = [...parsed];
        const assessment = tuple[ASSESSMENT_INDEX];
        if (!assessment || typeof assessment !== 'object' || Array.isArray(assessment)) return null;
        const copy = { ...(assessment as Record<string, unknown>) };
        if (mode === 'manual-check') {
            delete copy.proof_ledger;
            delete copy.priced_proof;
        } else {
            delete copy.longer_run;
            tuple[QUALIFICATION_INDEX] = null;
            tuple[VERDICT_INDEX] = null;
        }
        tuple[ASSESSMENT_INDEX] = copy;
        return JSON.stringify(tuple);
    } catch {
        return null;
    }
}

/** Unique index of a clock matching `target` by id, occurrence and output identity, or -1 if absent or ambiguous. */
export function matchingTargetIndex(
    alternatives: readonly ClockAlternativeView[],
    target: MatchingResultUpdate['target'],
): number {
    const exact = alternatives.flatMap((clock, index) => (
        clock.id === target.id && occurrenceOf(clock) === target.occurrence && outputIdentity(clock) === target.output
            ? [index] : []
    ));
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return -1;
    const mode = target.match;
    if (mode !== 'manual-check' && mode !== 'priced-proof') return -1;
    const expected = normalizedOutputIdentity(target.output, mode);
    if (expected === null) return -1;
    const matches = alternatives.flatMap((clock, index) => {
        if (clock.id !== target.id || occurrenceOf(clock) !== target.occurrence || clock.proofIdentity === undefined) {
            return [];
        }
        return normalizedOutputIdentity(outputIdentity(clock), mode) === expected ? [index] : [];
    });
    return matches.length === 1 ? matches[0] : -1;
}

/** The results on the page, with the player's pick */
export interface ResultsStore {
    /** Whether what is kept outlives the page */
    readonly persistent: boolean;
    /** Every kept generation's entry */
    entries(): KeptEntry[];
    has(key: string): boolean;
    /** The generation kept for a build; null when none is, or it cannot be read */
    get(key: string): Promise<KeptResults | null>;
    /**
     * Keeps a generation for the build it was made for, unless a complete one is kept there and this one was stopped.
     * Over the size cap it is kept without its developer timelines, or not at all; the least recently shown others go
     * to make room. Never rejects.
     */
    put(results: KeptResults, pick: KeptPick, shownAt: number): Promise<void>;
    /**
     * Replaces a stored generation only when the store holds the exact matching save (same key, generatedAt, stopped
     * flag and unique target clock identity). Returns whether the update was persisted.
     */
    updateMatching?(update: MatchingResultUpdate): Promise<boolean>;
    /** The player's pick for a kept generation */
    setPick(key: string, pick: KeptPick): Promise<void>;
    /** A kept generation is on screen again */
    touch(key: string, shownAt: number): Promise<void>;
}

export interface ResultsStorage {
    open(): Promise<ResultsStore>;
    readShownMarker(): string | null;
    writeShownMarker(key: string | null): void;
}

export interface ShownResults {
    results: KeptResults;
    pick: KeptPick;
}

/** A Cancel, and what it left on screen; `id` tells two of the same apart */
export interface RunStop {
    id: number;
    kept: 'previous' | 'partial' | 'none' | 'check';
}

const BYTES_PER_CHARACTER = 2;
const BYTES_PER_HISTORY_ENTRY = 100;
const BYTES_PER_CLOCK = 2048;
/** An entity of the picture of a build on its layout */
const BYTES_PER_PICTURED_ENTITY = 512;

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const PRISM_PART_IDS = new Set<string>(PRISM_1_0_PRICES.map(rule => rule.id));
const PRISM_UNPRICED_IDS = new Set<string>(PRISM_1_0_UNPRICED_ITEMS.map(rule => rule.id));
const BORROWED_PART_IDS = new Set<string>(['output_wake_ups_assembling_machine', 'output_wake_ups_other_machine']);

function isNonNegativeNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && !Object.is(value, -0);
}

function isRationalTuple(value: unknown): value is readonly [string, string] {
    return Array.isArray(value) && value.length === 2
        && typeof value[0] === 'string' && typeof value[1] === 'string'
        && /^(0|[1-9]\d*)$/.test(value[0]) && /^[1-9]\d*$/.test(value[1]);
}

function rationalTupleToNumber([num_str, den_str]: readonly [string, string]): number {
    const num = BigInt(num_str);
    const den = BigInt(den_str);
    if (num === 0n) return 0;
    if (num <= MAX_SAFE_BIG && den <= MAX_SAFE_BIG) return Number(num) / Number(den);
    const shift = 60 + den.toString(2).length - num.toString(2).length;
    const scaled = shift >= 0 ? (num << BigInt(shift)) / den : num / (den << BigInt(-shift));
    return Number(scaled) * Math.pow(2, -shift);
}

function sameRationalTuple(a: readonly [string, string], b: readonly [string, string]): boolean {
    return BigInt(a[0]) * BigInt(b[1]) === BigInt(b[0]) * BigInt(a[1]);
}

function isRatedLoss(value: unknown): value is Extract<LongerCheckOutcome, { answer: 'falls_short' }>['loss'] {
    if (!value || typeof value !== 'object') return false;
    const loss = value as Record<string, unknown>;
    return (loss.start === 'judged' || loss.start === 'full')
        && typeof loss.clock_tick === 'number' && Number.isFinite(loss.clock_tick)
        && typeof loss.output_items_per_window_cycle === 'number' && Number.isFinite(loss.output_items_per_window_cycle)
        && typeof loss.expected_output_items === 'number' && Number.isFinite(loss.expected_output_items)
        && typeof loss.items_per_second === 'number' && Number.isFinite(loss.items_per_second)
        && typeof loss.rate_off_target === 'number' && Number.isFinite(loss.rate_off_target);
}

function sameRatedLoss(a: Extract<LongerCheckOutcome, { answer: 'falls_short' }>['loss'], b: unknown): boolean {
    if (!isRatedLoss(b)) return false;
    return a.start === b.start && a.clock_tick === b.clock_tick
        && a.output_items_per_window_cycle === b.output_items_per_window_cycle
        && a.expected_output_items === b.expected_output_items
        && a.items_per_second === b.items_per_second
        && a.rate_off_target === b.rate_off_target;
}

function isValidLongerCheck(clock: ClockAlternativeView): boolean {
    const check = clock.longer_check;
    if (check === undefined) return true;
    if (!check || typeof check !== 'object') return false;
    const recorded = clock.assessment?.longer_run;
    switch (check.answer) {
        case 'unchecked':
        case 'holds':
            return recorded === undefined;
        case 'none':
            return recorded === undefined || recorded.answer === 'none';
        case 'falls_short':
            return isRatedLoss(check.loss) && (recorded === undefined || (recorded.answer === 'falls_short' && sameRatedLoss(check.loss, recorded.loss)));
        default:
            return false;
    }
}

function isValidBorrowedEntry(entry: unknown): entry is { part: string; prototype: string; count_per_minute: number } {
    if (!entry || typeof entry !== 'object') return false;
    const row = entry as Record<string, unknown>;
    return typeof row.part === 'string' && BORROWED_PART_IDS.has(row.part)
        && typeof row.prototype === 'string' && isNonNegativeNumber(row.count_per_minute);
}

function isValidPrismCounts(value: unknown): value is PrismClockCounts {
    if (!value || typeof value !== 'object') return false;
    const counts = value as Partial<PrismClockCounts>;
    if (!Number.isInteger(counts.start_count) || (counts.start_count ?? 0) < 1) return false;
    if (!counts.priced || typeof counts.priced !== 'object' || !counts.unpriced || typeof counts.unpriced !== 'object') return false;
    if (!Array.isArray(counts.borrowed) || !counts.borrowed.every(isValidBorrowedEntry)) return false;
    for (const rule of PRISM_1_0_PRICES) {
        if (!isNonNegativeNumber(counts.priced[rule.id])) return false;
    }
    for (const rule of PRISM_1_0_UNPRICED_ITEMS) {
        if (!isNonNegativeNumber(counts.unpriced[rule.id])) return false;
    }
    if (counts.exact_priced !== undefined) {
        if (!counts.exact_priced || typeof counts.exact_priced !== 'object') return false;
        for (const [id, tuple] of Object.entries(counts.exact_priced)) {
            if (tuple === undefined) continue;
            if (!PRISM_PART_IDS.has(id) || !isRationalTuple(tuple)) return false;
            if (!Object.is(rationalTupleToNumber(tuple), counts.priced[id as PrismPartId])) return false;
        }
    }
    return true;
}

function isValidPrismEstimate(value: unknown): value is PrismClockEstimate {
    if (!value || typeof value !== 'object') return false;
    const estimate = value as Partial<PrismClockEstimate>;
    if (estimate.model !== PRISM_RANKING_MODEL.short_name || typeof estimate.version !== 'string') return false;
    if (!isNonNegativeNumber(estimate.ns_per_tick)) return false;
    if (!Array.isArray(estimate.parts) || !Array.isArray(estimate.borrowed) || !Array.isArray(estimate.unpriced)) return false;
    const seen_parts = new Set<string>();
    for (const part of estimate.parts) {
        if (!part || typeof part !== 'object' || typeof part.id !== 'string' || !PRISM_PART_IDS.has(part.id) || seen_parts.has(part.id)) return false;
        seen_parts.add(part.id);
        if (!isNonNegativeNumber(part.count)) return false;
        if (part.exact_count !== undefined) {
            if (!isRationalTuple(part.exact_count) || !Object.is(rationalTupleToNumber(part.exact_count), part.count)) return false;
        }
    }
    if (seen_parts.size !== PRISM_1_0_PRICES.length) return false;
    const seen_unpriced = new Set<string>();
    for (const item of estimate.unpriced) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !PRISM_UNPRICED_IDS.has(item.id) || seen_unpriced.has(item.id)) return false;
        seen_unpriced.add(item.id);
        if (!isNonNegativeNumber(item.count)) return false;
    }
    if (seen_unpriced.size !== PRISM_1_0_UNPRICED_ITEMS.length) return false;
    return estimate.borrowed.every(isValidBorrowedEntry);
}

function hasValidRankingData(clock: ClockAlternativeView): boolean {
    if (!isValidLongerCheck(clock)) return false;
    const { prism_counts: counts, prism_estimate: estimate } = clock;
    if (counts === undefined && estimate === undefined) return true;
    if (counts === null && estimate === null) return true;
    if (!isValidPrismCounts(counts) || !isValidPrismEstimate(estimate)) return false;
    const parts = new Map(estimate.parts.map(part => [part.id, part]));
    for (const rule of PRISM_1_0_PRICES) {
        const part = parts.get(rule.id)!;
        if (!Object.is(counts.priced[rule.id], part.count)) return false;
        const exact = counts.exact_priced?.[rule.id];
        if (exact !== undefined && (part.exact_count === undefined || !sameRationalTuple(exact, part.exact_count))) return false;
    }
    const unpriced = new Map(estimate.unpriced.map(item => [item.id, item]));
    for (const rule of PRISM_1_0_UNPRICED_ITEMS) {
        if (!Object.is(counts.unpriced[rule.id], unpriced.get(rule.id as PrismUnpricedItemId)!.count)) return false;
    }
    const expected_borrowed = counts.borrowed.filter(entry => entry.count_per_minute !== 0);
    if (expected_borrowed.length !== estimate.borrowed.length) return false;
    return expected_borrowed.every((entry, i) => {
        const actual = estimate.borrowed[i];
        return entry.part === actual.part && entry.prototype === actual.prototype && Object.is(entry.count_per_minute, actual.count_per_minute);
    });
}

export function storableResults(results: KeptResults): boolean {
    const { config, key } = results.generatedFor;
    return ordinaryResults(results)
        && (config === undefined || configKeyOf(config) === key)
        && results.alternatives.every(clock => typeof clock.blueprintString === 'string' && hasValidRankingData(clock));
}

// Match the store's two-byte string estimate. The pick owns a second copy of the output.
export function pickBytes(pick: KeptPick): number {
    if (pick === null) return 0;
    if (!ordinaryListing(pick) || typeof pick.label !== 'string'
        || typeof pick.output !== 'string') return Infinity;
    return BYTES_PER_CHARACTER * (pick.id.length + pick.label.length + (pick.occurrence?.length ?? 0) + pick.output.length);
}

type History = { entities: { transfers?: unknown[]; columns?: { tick: ArrayLike<number>; state_tick: ArrayLike<number> } }[] } | null;

/** The transfers of a history, or its transitions and Factorio states (counted as before they went into columns) */
function historyEntries(history: History): number {
    return history?.entities.reduce((sum, entity) =>
        sum + (entity.transfers?.length ?? 0) + (entity.columns?.tick.length ?? 0) + (entity.columns?.state_tick.length ?? 0), 0) ?? 0;
}

function rankingDataBytes(clock: ClockAlternativeView): number {
    let bytes = 0;
    if (clock.prism_counts != null) bytes += JSON.stringify(clock.prism_counts).length * BYTES_PER_CHARACTER;
    if (clock.prism_estimate != null) bytes += JSON.stringify(clock.prism_estimate).length * BYTES_PER_CHARACTER;
    if (clock.longer_check !== undefined) bytes += JSON.stringify(clock.longer_check).length * BYTES_PER_CHARACTER;
    return bytes;
}

/**
 * The size of a kept generation, estimated from what makes it big: the blueprints and the developer timelines. Cheap
 * enough to run at every save.
 */
export function estimateKeptBytes(results: Pick<KeptResults, 'alternatives'> & Partial<Pick<KeptResults, 'generatedFor'>>): number {
    // what an earlier visit kept can be damaged, and the clocks are shown all the same
    const pictured: unknown = results.generatedFor?.picture?.items;
    return (Array.isArray(pictured) ? pictured.length * BYTES_PER_PICTURED_ENTITY : 0) + results.alternatives.reduce((sum, clock: ClockAlternativeView & Listing) => sum
        + BYTES_PER_CLOCK
        + (clock.blueprintString.length + (clock.occurrence?.length ?? 0) + (clock.output_binding?.length ?? 0)) * BYTES_PER_CHARACTER
        + rankingDataBytes(clock)
        + BYTES_PER_HISTORY_ENTRY * (
            historyEntries(clock.transferHistory)
            + historyEntries(clock.stateTransitionHistory)
        ), 0);
}

/** The generation without the picture of its build, which goes before anything of the clocks; the same one where it has none */
export function withoutPicture(results: KeptResults): KeptResults {
    if (results.generatedFor.picture === undefined) return results;
    const generated_for = { ...results.generatedFor };
    delete generated_for.picture;
    return { ...results, generatedFor: generated_for };
}

/** The generation without its developer timelines; the blueprints, wake windows and fuel stay */
export function leanResults(results: KeptResults): KeptResults {
    return {
        ...results,
        lean: true,
        alternatives: results.alternatives.map((clock) => ({
            ...clock,
            transferHistory: { total_duration_ticks: clock.transferHistory.total_duration_ticks, entities: [] },
            stateTransitionHistory: { total_duration_ticks: clock.stateTransitionHistory.total_duration_ticks, entities: [], reasons: [] },
        })),
    };
}

/** Whether a new generation for a build replaces the one kept for it: a stopped run never replaces a complete one */
export function shouldReplace(existing: Pick<KeptEntry, 'stopped'> | null | undefined, incoming: Pick<KeptResults, 'stopped'>): boolean {
    return !incoming.stopped || !existing || existing.stopped;
}

/**
 * The keys to remove so that at most `maxKept` are kept and their sizes fit `totalBytes`: the least recently shown
 * first, never one of `keep`. Nothing when both already hold.
 */
export function evictionOrder(
    entries: Pick<KeptEntry, 'key' | 'shownAt' | 'bytes'>[],
    { keep, max_kept, total_bytes }: { keep: string[]; max_kept: number; total_bytes: number },
): string[] {
    let count = entries.length;
    let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    const evicted: string[] = [];
    const oldest_first = [...entries].sort((a, b) => a.shownAt - b.shownAt).filter((entry) => !keep.includes(entry.key));
    for (const entry of oldest_first) {
        if (count <= max_kept && bytes <= total_bytes) {
            break;
        }
        evicted.push(entry.key);
        count--;
        bytes -= entry.bytes;
    }
    return evicted;
}

/** Whether an entry can be shown: kept by this version of the page, in this shape, with a known ranking model */
export function usableEntry(entry: Pick<KeptEntry, 'schema' | 'appVersion'> & { format?: unknown; planner?: unknown; ranking_model?: unknown }, app_version: string): boolean {
    return ordinaryPlanner(entry.planner)
        && entry.format === ORDINARY_FORMAT
        && entry.schema === RESULTS_SCHEMA_VERSION && entry.appVersion === app_version
        && isKnownRankingModel(entry.ranking_model);
}

/** The results set aside when the build was replaced as a whole (Import, Paste, Reset), for an Undo to bring back */
export interface DroppedResults {
    /** The key of the form that was replaced */
    form_key: string;
    shown: ShownResults;
}

/**
 * Which results to show on an empty Results page for the build with `currentKey`, first match wins: the ones kept for
 * this build; the ones set aside by the last Import, Paste or Reset of this build (its Undo); on load only, the ones
 * that were on screen when the page was left (`shownKey`), as they were (stale when the build changed since). Null
 * when none: a page left with nothing on screen opens with nothing.
 */
export function keyToShow({ current_key, mode, entries, dropped, shown_key = null }: {
    current_key: string;
    mode: 'load' | 'replace';
    entries: Pick<KeptEntry, 'key' | 'shownAt'>[];
    dropped: Pick<DroppedResults, 'form_key'> | null;
    /** The key of the results on screen when the page was left; null when nothing was */
    shown_key?: string | null;
}): { from: 'kept'; key: string } | { from: 'dropped' } | null {
    if (entries.some((entry) => entry.key === current_key)) {
        return { from: 'kept', key: current_key };
    }
    if (dropped !== null && dropped.form_key === current_key) {
        return { from: 'dropped' };
    }
    if (mode === 'load' && shown_key !== null && entries.some((entry) => entry.key === shown_key)) {
        return { from: 'kept', key: shown_key };
    }
    return null;
}

/**
 * What a Cancel of a generation for `runKey` leaves on screen, first match wins: the results shown before it when
 * they were complete and for the same build (a cancelled regenerate or Search deeper loses nothing); the clocks made so
 * far; the results shown before it, whatever they were; nothing.
 */
export function afterCancel({ run_key, clocks_made, previous }: {
    run_key: string;
    clocks_made: number;
    previous: ShownResults | null;
}): { kind: 'previous'; shown: ShownResults } | { kind: 'partial' } | { kind: 'none' } {
    if (previous && previous.results.generatedFor.key === run_key && !previous.results.stopped) {
        return { kind: 'previous', shown: previous };
    }
    if (clocks_made > 0) {
        return { kind: 'partial' };
    }
    if (previous) {
        return { kind: 'previous', shown: previous };
    }
    return { kind: 'none' };
}
