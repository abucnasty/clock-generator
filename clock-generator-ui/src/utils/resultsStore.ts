/**
 * Where generations are kept between visits: IndexedDB when the browser has it, else memory for this visit only. The
 * entries include the exact manual pick. Startup checks records one at a time and retains only the bounded entry list.
 * The generation itself is fetched again when shown.
 */

import { isItemRef, isRatePair } from 'clock-generator/light';
import {
    estimateKeptBytes,
    evictionOrder,
    leanResults,
    MAX_KEPT,
    ORDINARY_FORMAT,
    RECORD_BYTES_CAP,
    RESULTS_SCHEMA_VERSION,
    shouldReplace,
    TOTAL_BYTES_CAP,
    usableEntry,
    type KeptEntry,
    type KeptPick,
    type KeptResults,
} from './resultsCache';

import { configKeyOf } from './resultsStaleness';
import { ordinaryListing, type Listing } from './resultsView';

function ordinaryResults(results: KeptResults): boolean {
    const { config, key } = results.generatedFor;
    return (results.planner === undefined || results.planner === 'ordinary')
        && (config === undefined || configKeyOf(config) === key)
        && results.alternatives.every(clock => ordinaryListing(clock) && typeof clock.blueprintString === 'string');
}

// Match the store's two-byte string estimate. The pick owns a second copy of the output.
function pickBytes(pick: KeptPick): number {
    if (pick === null) return 0;
    if (!ordinaryListing(pick) || typeof pick.label !== 'string'
        || (pick.output !== undefined && typeof pick.output !== 'string')) return Infinity;
    return 2 * (pick.id.length + pick.label.length + (pick.occurrence?.length ?? 0) + (pick.output?.length ?? 0));
}

function recordBytes(results: KeptResults): number {
    return estimateKeptBytes(results) + results.alternatives.reduce((sum, clock: Listing) =>
        sum + 2 * ((clock.occurrence?.length ?? 0) + (clock.output_binding?.length ?? 0)), 0);
}

function evictions(entries: KeptEntry[], keep: string[]) {
    return evictionOrder(entries, { keep, max_kept: MAX_KEPT, total_bytes: TOTAL_BYTES_CAP });
}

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

/** What a store keeps its data in */
interface StoreBackend {
    persistent: boolean;
    getRecord(key: string): Promise<KeptResults | undefined>;
    /** Commit the entry, optional generation and all evictions together. */
    write(entry: KeptEntry, record: KeptResults | undefined, evicted: string[]): Promise<void>;
}

const isQuotaError = (error: unknown) => error instanceof DOMException && error.name === 'QuotaExceededError';

let warned = false;
function warnOnce(message: string, error?: unknown): void {
    if (!warned) {
        warned = true;
        console.warn(message, error);
    }
}

function createStore(backend: StoreBackend, initial: KeptEntry[], app_version: string): ResultsStore {
    const mirror = new Map(initial.map((entry) => [entry.key, entry]));
    // one write at a time, in the order they were asked for
    let queue: Promise<unknown> = Promise.resolve();
    const serial = (work: () => Promise<void>): Promise<void> => {
        const run = queue.then(work, work).catch((error) => warnOnce('Could not keep the clocks', error));
        queue = run;
        return run;
    };
    const commit = async (entry: KeptEntry, record?: KeptResults) => {
        if (!Number.isFinite(entry.bytes) || entry.bytes > RECORD_BYTES_CAP) return;
        const others = [...mirror.values()].filter(row => row.key !== entry.key);
        const evicted = evictions([...others, entry], [entry.key]);
        for (;;) {
            try {
                await backend.write(entry, record, evicted);
                break;
            } catch (error) {
                // Preserve generation quota retries. A pick alone never displaces extra rows on refusal.
                if (!record || !isQuotaError(error)) throw error;
                const remaining = others.filter(row => !evicted.includes(row.key));
                const [oldest] = evictionOrder(remaining, { keep: [], max_kept: remaining.length - 1, total_bytes: Infinity });
                if (oldest === undefined) throw error;
                evicted.push(oldest);
            }
        }
        evicted.forEach(key => mirror.delete(key));
        mirror.set(entry.key, entry);
    };
    const updateEntry = (key: string, change: Partial<KeptEntry>) => serial(async () => {
        const entry = mirror.get(key);
        if (!entry) return;
        const next = { ...entry, ...change };
        next.bytes = entry.bytes - pickBytes(entry.pick) + pickBytes(next.pick);
        await commit(next);
    });

    return {
        persistent: backend.persistent,
        entries: () => [...mirror.values()],
        has: (key) => mirror.has(key),
        get: async (key) => {
            if (!mirror.has(key)) return null;
            try {
                const results = await backend.getRecord(key);
                return results && ordinaryResults(results) ? results : null;
            } catch {
                return null;
            }
        },
        put: (results, pick, shown_at) => serial(async () => {
            if (!ordinaryResults(results)) return;
            const key = results.generatedFor.key;
            if (!shouldReplace(mirror.get(key), results)) return;
            const extra = pickBytes(pick);
            if (extra > RECORD_BYTES_CAP) return;
            let record = results;
            let bytes = recordBytes(record) + extra;
            if (bytes > RECORD_BYTES_CAP) {
                record = leanResults(record);
                bytes = recordBytes(record) + extra;
            }
            await commit({ key, format: ORDINARY_FORMAT, schema: RESULTS_SCHEMA_VERSION, appVersion: app_version,
                savedAt: Date.now(), shownAt: shown_at, bytes, stopped: record.stopped, pick }, record);
        }),
        setPick: (key, pick) => updateEntry(key, { pick }),
        touch: (key, shown_at) => updateEntry(key, { shownAt: shown_at }),
    };
}

/** A store in memory: for a browser without IndexedDB, and for the tests. Nothing outlives the page */
export function createMemoryResultsStore(app_version: string = APP_VERSION): ResultsStore {
    const records = new Map<string, KeptResults>();
    return createStore({
        persistent: false,
        getRecord: async (key) => records.get(key),
        write: async (entry, record, evicted) => {
            evicted.forEach(key => records.delete(key));
            if (record) records.set(entry.key, record);
        },
    }, [], app_version);
}

/** Per tab, kept over a reload: the key of the results on screen, so a reload shows them and nothing else */
const SHOWN_MARKER = 'clock-generator-results-shown';

export function readShownMarker(): string | null {
    try {
        return sessionStorage.getItem(SHOWN_MARKER);
    } catch {
        return null;
    }
}

export function writeShownMarker(key: string | null): void {
    try {
        if (key === null) {
            sessionStorage.removeItem(SHOWN_MARKER);
        } else {
            sessionStorage.setItem(SHOWN_MARKER, key);
        }
    } catch {
        // a page without storage opens with nothing on screen
    }
}

const DATABASE = 'clock-generator-results';
const DATABASE_VERSION = 1;
const ENTRIES = 'entries';
const RECORDS = 'records';
/** How long the database may stay blocked (another tab holds an older version open) before memory is used */
const OPEN_TIMEOUT_MS = 3000;

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        // a failed request (a put over the quota) aborts the transaction, which then holds its error
        transaction.onabort = () => reject(transaction.error ?? new DOMException('The write was aborted', 'AbortError'));
    });
}

function openDatabase(factory: IDBFactory, onClose: () => void): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            settled = true;
            reject(new Error('The results database stayed blocked'));
        }, OPEN_TIMEOUT_MS);
        const request = factory.open(DATABASE, DATABASE_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(ENTRIES)) db.createObjectStore(ENTRIES, { keyPath: 'key' });
            if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: 'key' });
        };
        request.onsuccess = () => {
            clearTimeout(timer);
            if (settled) {
                // too late: memory is in use already
                request.result.close();
                return;
            }
            settled = true;
            const db = request.result;
            db.onversionchange = () => {
                onClose();
                db.close();
            };
            db.onclose = onClose;
            resolve(db);
        };
        request.onerror = () => {
            clearTimeout(timer);
            if (!settled) {
                settled = true;
                reject(request.error);
            }
        };
    });
}

function isResultsRecord(row: unknown, key: string): row is { results: KeptResults } {
    if (!row || typeof row !== 'object' || !('schema' in row) || row.schema !== RESULTS_SCHEMA_VERSION
        || ('format' in row && row.format !== undefined && row.format !== ORDINARY_FORMAT)
        || !('key' in row) || row.key !== key || !('results' in row)) return false;
    const result = row.results;
    if (!result || typeof result !== 'object' || !('generatedFor' in result) || !('alternatives' in result)
        || !Array.isArray(result.alternatives)) return false;
    const target = result.generatedFor;
    return !!target && typeof target === 'object' && 'key' in target && target.key === key
        && 'item' in target && isItemRef(target.item)
        && 'itemsPerSecond' in target && (typeof target.itemsPerSecond === 'number' || isRatePair(target.itemsPerSecond))
        && 'generatedAt' in target && typeof target.generatedAt === 'number';
}

function indexedDbBackend(db: IDBDatabase): StoreBackend {
    return {
        persistent: true,
        getRecord: async (key) => {
            const row: unknown = await requestResult(db.transaction(RECORDS).objectStore(RECORDS).get(key));
            return isResultsRecord(row, key) ? row.results : undefined;
        },
        write: (entry, record, evicted) => {
            const tx = db.transaction([ENTRIES, RECORDS], 'readwrite');
            const rows = tx.objectStore(ENTRIES);
            const records = tx.objectStore(RECORDS);
            try {
                for (const key of evicted) {
                    rows.delete(key);
                    records.delete(key);
                }
                if (record) records.put({ key: entry.key, schema: entry.schema, format: ORDINARY_FORMAT, results: record });
                rows.put(entry);
            } catch (error) {
                // A synchronous clone or quota error must also roll back already queued requests.
                try {
                    tx.abort();
                } catch {
                    // The transaction may already be inactive. Keep the original error for quota handling.
                }
                throw error;
            }
            return transactionDone(tx);
        },
    };
}

function checkedEntry(entry: KeptEntry, row: unknown, app_version: string): KeptEntry | null {
    try {
        if (!usableEntry(entry, app_version) || !isResultsRecord(row, entry.key) || !ordinaryResults(row.results)) return null;
        // A legacy writer can replace a pick without updating bytes. Rebuild the estimate from the record.
        const bytes = recordBytes(row.results);
        if (!Number.isFinite(bytes) || bytes > RECORD_BYTES_CAP) return null;
        const pick = entry.pick;
        const extra = pickBytes(pick);
        if (bytes + extra > RECORD_BYTES_CAP) {
            return { ...entry, bytes, pick: null };
        }
        return { ...entry, bytes: bytes + extra };
    } catch {
        return null;
    }
}

// Validate one record at a time. Repair reads the live pair under a write lock, never a stale snapshot.
async function readEntries(db: IDBDatabase, app_version: string, repair: boolean) {
    const tx = db.transaction([ENTRIES, RECORDS], repair ? 'readwrite' : 'readonly');
    const rows = tx.objectStore(ENTRIES);
    const records = tx.objectStore(RECORDS);
    const kept = new Map<string, KeptEntry>();
    let dirty = false;
    const discard = (key: string) => {
        dirty = true;
        kept.delete(key);
        if (repair) {
            rows.delete(key);
            records.delete(key);
        }
    };
    const scan = rows.openCursor();
    scan.onsuccess = () => {
        const cursor = scan.result;
        if (!cursor) return;
        const entry = cursor.value as KeptEntry;
        const read = records.get(entry.key);
        read.onsuccess = () => {
            const valid = checkedEntry(entry, read.result, app_version);
            if (!valid) {
                discard(entry.key);
            } else {
                if (valid.pick !== entry.pick) {
                    dirty = true;
                    if (repair) rows.put(valid);
                }
                kept.set(valid.key, valid);
                evictions([...kept.values()], []).forEach(discard);
            }
            cursor.continue();
        };
    };
    await transactionDone(tx);
    return { entries: [...kept.values()], dirty };
}

/**
 * Opens the kept generations: in IndexedDB, throwing away the ones another version of the page kept; in memory when
 * the browser has no IndexedDB, it fails, or it stays blocked for 3 s. Never rejects.
 */
export async function openResultsStore(
    env: { indexedDB?: IDBFactory } = globalThis,
    app_version: string = APP_VERSION,
): Promise<ResultsStore> {
    const factory = env.indexedDB;
    if (!factory) {
        return createMemoryResultsStore(app_version);
    }
    let db: IDBDatabase | undefined;
    try {
        let closed = false;
        db = await openDatabase(factory, () => { closed = true; });
        let snapshot = await readEntries(db, app_version, false);
        if (!closed && snapshot.dirty) {
            try {
                snapshot = await readEntries(db, app_version, true);
            } catch (error) {
                // An aborted cleanup can leave a readable database, but a closed connection cannot serve this visit.
                if (closed) throw error;
                const probe = db.transaction(ENTRIES);
                await transactionDone(probe);
                warnOnce('Could not clean up saved clocks', error);
            }
        }
        // close() allows an already running scan or repair to commit.
        if (closed) return createMemoryResultsStore(app_version);
        return createStore(indexedDbBackend(db), snapshot.entries, app_version);
    } catch (error) {
        db?.close();
        warnOnce('Clocks are kept for this visit only', error);
        return createMemoryResultsStore(app_version);
    }
}
