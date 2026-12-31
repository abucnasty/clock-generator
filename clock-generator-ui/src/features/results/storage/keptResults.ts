/**
 * What is kept of a generation, so that a reload, an Undo of a build replaced as a whole, or a Cancel can show it
 * again, and the rules of keeping it: which one replaces which, how big they may be, and which go first. Pure: the
 * app injects the storage itself (`@/utils/resultsStore`).
 */

import type { NotMadeClock } from 'clock-generator/browser';
import { isKnownRankingModel } from 'clock-generator/light';
import type { ClockAlternativeView, GenerationAssumptions } from '@/worker/resultTypes';
import type { RunStats } from '@/utils/nerdStats';
import { configKeyOf, type GeneratedFor } from '@/utils/resultsStaleness';
import type { PickRule } from '../recommendedClock';
import { ordinaryListing, ordinaryPlanner, type Listing, type KeptPick } from '../selection';

/**
 * The shape of what is kept. Bump it for incompatible changes to `KeptResults` or `ClockAlternativeView`.
 * Kept results of another version are thrown away when the page opens.
 */
export const RESULTS_SCHEMA_VERSION = 9;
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

export function storableResults(results: KeptResults): boolean {
    const { config, key } = results.generatedFor;
    return ordinaryResults(results)
        && (config === undefined || configKeyOf(config) === key)
        && results.alternatives.every(clock => typeof clock.blueprintString === 'string');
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
