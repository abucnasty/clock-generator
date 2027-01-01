/**
 * Where generations are kept between visits: IndexedDB when the browser has it, else memory for this visit only. The
 * entries include the exact manual pick. Startup checks records one at a time and retains only the bounded entry list.
 * The generation itself is fetched again when shown.
 */

import { isItemRef, isKnownRankingModel, isRatePair } from 'clock-generator/light';
import {
    estimateKeptBytes,
    evictionOrder,
    leanResults,
    matchingTargetIndex,
    MAX_KEPT,
    ORDINARY_FORMAT,
    pickBytes,
    storableResults,
    RECORD_BYTES_CAP,
    RESULTS_SCHEMA_VERSION,
    shouldReplace,
    TOTAL_BYTES_CAP,
    usableEntry,
    withoutPicture,
    type ResultsStore,
    type KeptEntry,
    type KeptResults,
    type MatchingResultUpdate,
} from '@/features/results/storage/keptResults';

function evictions(entries: KeptEntry[], keep: string[]) {
    return evictionOrder(entries, { keep, max_kept: MAX_KEPT, total_bytes: TOTAL_BYTES_CAP });
}

function prepareMatchingWrite(
    entry: KeptEntry,
    existing: KeptResults,
    update: MatchingResultUpdate,
    app_version: string,
): { entry: KeptEntry; record: KeptResults } | null {
    if (!usableEntry(entry, app_version)) return null;
    if (existing.generatedFor.key !== update.key
        || existing.generatedFor.generatedAt !== update.generatedAt
        || existing.stopped !== update.stopped) return null;
    if (matchingTargetIndex(existing.alternatives, update.target) === -1) return null;
    const applied = update.apply(existing, entry.pick);
    if (!applied || !storableResults(applied.results)) return null;
    if (applied.results.generatedFor.key !== update.key
        || applied.results.generatedFor.generatedAt !== update.generatedAt
        || applied.results.stopped !== update.stopped) return null;
    const extra = pickBytes(applied.pick);
    if (!Number.isFinite(extra) || extra > RECORD_BYTES_CAP) return null;
    let record = applied.results;
    let bytes = estimateKeptBytes(record) + extra;
    if (bytes > RECORD_BYTES_CAP) {
        record = leanResults(record);
        bytes = estimateKeptBytes(record) + extra;
    }
    if (!Number.isFinite(bytes) || bytes > RECORD_BYTES_CAP) return null;
    return {
        entry: {
            ...entry,
            ranking_model: record.ranking_model,
            savedAt: Date.now(),
            shownAt: update.shownAt,
            bytes,
            stopped: record.stopped,
            pick: applied.pick,
        },
        record,
    };
}

/** What a store keeps its data in */
interface StoreBackend {
    persistent: boolean;
    getRecord(key: string): Promise<KeptResults | undefined>;
    /** Commit the entry, optional generation and all evictions together. */
    write(entry: KeptEntry, record: KeptResults | undefined, evicted: string[]): Promise<void>;
    /** Read, transform and commit a matching generation update in one atomic lock/transaction. */
    updateMatching(
        update: MatchingResultUpdate,
        others: KeptEntry[],
        app_version: string,
    ): Promise<{ entry: KeptEntry; evicted: string[] } | null>;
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
        /** The entry with the size that it has without the picture of its build, which goes before any clock */
        const bareEntry = (kept: KeptResults) => ({ ...entry, bytes: entry.bytes - estimateKeptBytes(kept) + estimateKeptBytes(withoutPicture(kept)) });
        let evicted = evictions([...others, entry], [entry.key]);
        if (record?.generatedFor.picture !== undefined && evicted.length > 0) {
            const next = bareEntry(record), fewer = evictions([...others, next], [next.key]);
            if (fewer.length < evicted.length) { entry = next; record = withoutPicture(record); evicted = fewer; }
        }
        for (;;) {
            try {
                await backend.write(entry, record, evicted);
                break;
            } catch (error) {
                // Preserve generation quota retries. A pick alone never displaces extra rows on refusal.
                if (!record || !isQuotaError(error)) throw error;
                if (record.generatedFor.picture !== undefined) {
                    entry = bareEntry(record);
                    record = withoutPicture(record);
                    continue;
                }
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
                return results && storableResults(results) ? results : null;
            } catch {
                return null;
            }
        },
        put: (results, pick, shown_at) => serial(async () => {
            if (!storableResults(results)) return;
            const key = results.generatedFor.key;
            if (!shouldReplace(mirror.get(key), results)) return;
            const extra = pickBytes(pick);
            if (extra > RECORD_BYTES_CAP) return;
            // over the cap the picture of the build goes first, then the timelines
            const bytesOf = (kept: KeptResults) => estimateKeptBytes(kept) + extra;
            const fits = (kept: KeptResults) => bytesOf(kept) <= RECORD_BYTES_CAP;
            let record = fits(results) ? results : withoutPicture(results);
            if (!fits(record)) {
                const lean = leanResults(results);
                record = fits(lean) ? lean : withoutPicture(lean);
            }
            const bytes = bytesOf(record);
            await commit({ key, format: ORDINARY_FORMAT, schema: RESULTS_SCHEMA_VERSION, appVersion: app_version,
                ranking_model: record.ranking_model, savedAt: Date.now(), shownAt: shown_at, bytes, stopped: record.stopped, pick }, record);
        }),
        updateMatching: (update) => new Promise<boolean>((resolve) => {
            let written = false;
            void serial(async () => {
                const others = [...mirror.values()].filter(row => row.key !== update.key);
                const done = await backend.updateMatching(update, others, app_version);
                if (!done) return;
                done.evicted.forEach(key => mirror.delete(key));
                mirror.set(done.entry.key, done.entry);
                written = true;
            }).finally(() => resolve(written));
        }),
        setPick: (key, pick) => updateEntry(key, { pick }),
        touch: (key, shown_at) => updateEntry(key, { shownAt: shown_at }),
    };
}

/** A store in memory: for a browser without IndexedDB, and for the tests. Nothing outlives the page */
export function createMemoryResultsStore(app_version: string = APP_VERSION): ResultsStore {
    const entries = new Map<string, KeptEntry>();
    const records = new Map<string, KeptResults>();
    return createStore({
        persistent: false,
        getRecord: async (key) => records.get(key),
        write: async (entry, record, evicted) => {
            evicted.forEach(key => { entries.delete(key); records.delete(key); });
            entries.set(entry.key, entry);
            if (record) records.set(entry.key, record);
        },
        updateMatching: async (update, others, version) => {
            const entry = entries.get(update.key);
            const existing = records.get(update.key);
            if (!entry || !existing) return null;
            const prepared = prepareMatchingWrite(entry, existing, update, version);
            if (!prepared) return null;
            const evicted = evictions([...others, prepared.entry], [prepared.entry.key]);
            evicted.forEach(key => { entries.delete(key); records.delete(key); });
            entries.set(prepared.entry.key, prepared.entry);
            records.set(prepared.entry.key, prepared.record);
            return { entry: prepared.entry, evicted };
        },
    }, [], app_version);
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
        || !('format' in row) || row.format !== ORDINARY_FORMAT
        || !('key' in row) || row.key !== key || !('results' in row)) return false;
    const result = row.results;
    if (!result || typeof result !== 'object' || !('ranking_model' in result) || !isKnownRankingModel(result.ranking_model)
        || !('generatedFor' in result) || !('alternatives' in result)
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
        updateMatching: async (update, others, app_version) => {
            const run = (extra_evicted: string[]): Promise<{ entry: KeptEntry; evicted: string[] } | null> => {
                const tx = db.transaction([ENTRIES, RECORDS], 'readwrite');
                const rows = tx.objectStore(ENTRIES);
                const records = tx.objectStore(RECORDS);
                let result: { entry: KeptEntry; evicted: string[] } | null = null;
                let sync_error: unknown;
                let has_sync_error = false;
                const entry_req = rows.get(update.key);
                const record_req = records.get(update.key);
                let entry_done = false;
                let record_done = false;
                let entry_val: unknown;
                let record_val: unknown;
                const finish = () => {
                    if (!entry_done || !record_done) return;
                    if (!entry_val || !isResultsRecord(record_val, update.key)) return;
                    const prepared = prepareMatchingWrite(entry_val as KeptEntry, record_val.results, update, app_version);
                    if (!prepared) return;
                    const evicted = [...new Set([
                        ...evictions([...others, prepared.entry], [prepared.entry.key]),
                        ...extra_evicted,
                    ])];
                    try {
                        for (const key of evicted) {
                            rows.delete(key);
                            records.delete(key);
                        }
                        records.put({ key: prepared.entry.key, schema: prepared.entry.schema, format: ORDINARY_FORMAT, results: prepared.record });
                        rows.put(prepared.entry);
                        result = { entry: prepared.entry, evicted };
                    } catch (error) {
                        sync_error = error;
                        has_sync_error = true;
                        try { tx.abort(); } catch { /* inactive */ }
                    }
                };
                entry_req.onsuccess = () => { entry_val = entry_req.result; entry_done = true; finish(); };
                record_req.onsuccess = () => { record_val = record_req.result; record_done = true; finish(); };
                return transactionDone(tx).then(() => result, (error) => { throw has_sync_error ? sync_error : error; });
            };
            const extra_evicted: string[] = [];
            for (;;) {
                try {
                    return await run(extra_evicted);
                } catch (error) {
                    if (!isQuotaError(error)) throw error;
                    const remaining = others.filter(row => !extra_evicted.includes(row.key));
                    const [oldest] = evictionOrder(remaining, { keep: [], max_kept: remaining.length - 1, total_bytes: Infinity });
                    if (oldest === undefined) throw error;
                    extra_evicted.push(oldest);
                }
            }
        },
    };
}

function checkedEntry(entry: KeptEntry, row: unknown, app_version: string): KeptEntry | null {
    try {
        if (!usableEntry(entry, app_version) || !isResultsRecord(row, entry.key)
            || entry.ranking_model !== row.results.ranking_model || !storableResults(row.results)) return null;
        const bytes = estimateKeptBytes(row.results) + pickBytes(entry.pick);
        return bytes <= RECORD_BYTES_CAP ? { ...entry, bytes } : null;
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
