/**
 * What is kept of a generation, so that a reload, an Undo of a build replaced as a whole, or a Cancel can show it
 * again, and the rules of keeping it: which one replaces which, how big they may be, and which go first. Pure: the
 * storage itself is `resultsStore.ts`.
 */

import type { NotMadeClock } from 'clock-generator/browser';
import type { ClockAlternativeView, GenerationAssumptions } from '../worker/types';
import { ordinaryListing, outputIdentity, type Listing } from './resultsView';
import type { RunStats } from './nerdStats';
import type { PickRule } from './recommendedClock';
import type { GeneratedFor } from './resultsStaleness';

/**
 * The shape of what is kept. Bump it for incompatible changes to `KeptResults` or `ClockAlternativeView`.
 * Kept results of another version are thrown away when the page opens.
 */
export const RESULTS_SCHEMA_VERSION = 8;
export const ORDINARY_FORMAT = 'ordinary/1';

/** The most generations kept, one per build */
export const MAX_KEPT = 10;

/** Above this (estimated), a generation is kept without its developer timelines; still above it, it is not kept */
export const RECORD_BYTES_CAP = 16 * 1024 * 1024;

/** The most kept in all (estimated); the least recently shown go first */
export const TOTAL_BYTES_CAP = 64 * 1024 * 1024;

/** Under Results after a run the player stopped */
export const STOPPED_NOTE = 'You stopped this run early, so not every clock was tried. Generate again to try them all.';

/** Under Results after a run that did not make the clock the player had picked */
export const pickGoneNote = (label: string) =>
    `${label}, the clock you picked, wasn't made this time, so the recommended clock is selected.`;

/** The clock the player chose, by id, with the name it had then; null when the selection follows the recommendation */
export type KeptPick = { id: string; label: string; occurrence?: string; output: string; planner?: 'ordinary' | 'experimental' } | null;

export function pickOf(clock: ClockAlternativeView & Listing, label: string): KeptPick {
    return ordinaryListing(clock) ? { id: clock.id, label, occurrence: clock.occurrence, output: outputIdentity(clock) } : null;
}

/** One generation as it was shown: everything a run sets on the page except the log and the check */
export interface KeptResults {
    planner?: 'ordinary' | 'experimental';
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

/** The small row kept for each generation, read whole when the page opens */
export interface KeptEntry {
    format: typeof ORDINARY_FORMAT;
    /** The config key the clocks were made for, `generatedFor.key` */
    key: string;
    schema: number;
    appVersion: string;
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
export function estimateKeptBytes(results: Pick<KeptResults, 'alternatives'>): number {
    return results.alternatives.reduce((sum, clock) => sum
        + BYTES_PER_CLOCK
        + clock.blueprintString.length * BYTES_PER_CHARACTER
        + BYTES_PER_HISTORY_ENTRY * (
            historyEntries(clock.transferHistory)
            + historyEntries(clock.stateTransitionHistory)
        ), 0);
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

/** Whether an entry can be shown: kept by this version of the page, in this shape */
export function usableEntry(entry: Pick<KeptEntry, 'schema' | 'appVersion'> & { format?: unknown; planner?: unknown }, app_version: string): boolean {
    return (entry.planner === undefined || entry.planner === 'ordinary')
        && entry.format === ORDINARY_FORMAT
        && entry.schema === RESULTS_SCHEMA_VERSION && entry.appVersion === app_version;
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

/**
 * Source of truth for keeping a pick across a list update or restore. A pick needs one matching
 * occurrence and output. Otherwise use the supplied default and report the lost pick to the caller.
 */
export function selectionAfterRun(
    alternatives: (ClockAlternativeView & Listing)[],
    pick: KeptPick,
    recommended_index: number | null,
): { index: number; pick_gone: boolean } {
    if (pick && ordinaryListing(pick)) {
        const matches = alternatives.flatMap((clock, index) =>
            clock.id === pick.id && clock.occurrence === pick.occurrence && ordinaryListing(clock)
                && outputIdentity(clock) === pick.output ? [index] : []);
        if (matches.length === 1) return { index: matches[0], pick_gone: false };
    }
    return { index: recommended_index ?? (alternatives.length === 0 ? 0 : -1), pick_gone: pick !== null };
}
