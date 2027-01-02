import type { ClockRanking } from 'clock-generator/browser';
import {
    estimatePrismClock,
    itemRef,
    ORDINARY_MODEL_VERSION,
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
    rankFinishedList,
    type PrismClockCounts,
    type PrismPartId,
    type PrismUnpricedItemId,
} from 'clock-generator/light';
import { describe, expect, it, vi } from 'vitest';
import type { ClockAlternativeView } from '../worker/resultTypes';
import { MAX_KEPT, ORDINARY_FORMAT, RECORD_BYTES_CAP, RESULTS_SCHEMA_VERSION, TOTAL_BYTES_CAP, type KeptResults } from '@/features/results/storage/keptResults';
import { generatedForOf } from './resultsStaleness';
import { outputIdentity, pickOf, selectionAfterRun, type KeptPick } from '@/features/results/selection';
import { createDefaultConfig } from './configForm/formData';
import { formDataToConfig } from './configForm/configMapping';
import type { KeptBuildPicture } from './layoutBuildPicture';
import { createMemoryResultsStore, openResultsStore } from './resultsStore';

/** A clock whose histories hold `entries` transfers and as many transitions */
function clock(id: string, entries = 0): ClockAlternativeView {
    const transfers = Array.from({ length: entries }, (_, i) => ({ item_name: itemRef('iron-plate'), start_tick: i, end_tick: i + 1, amount: 1 }));
    return {
        id,
        label: id,
        blueprintString: 'bp',
        transferHistory: { total_duration_ticks: 60, entities: [{ entity_id: 'inserter:1', entity_type: 'inserter', label: 'Inserter 1', transfers }] },
        stateTransitionHistory: { total_duration_ticks: 60, entities: [], reasons: [] },
        clockWindows: {},
        fuelView: null,
        assumptions: { kickStarts: [{ machineId: 'machine:1', item: itemRef('pentapod-egg'), items: 37 }], outputDrops: [],
            overrides: { kick_start_items: 37, check_start_dependence: false }, machineFuel: [] },
        assessment: { holds: true, items_per_second: 1, wake_ups_per_minute: 1,
            disturbance_trial: null, start_dependence: null },
    } as unknown as ClockAlternativeView;
}

function results(key: string, { stopped = false, clocks = [clock('a')] } = {}): KeptResults {
    return {
        ranking_model: ORDINARY_MODEL_VERSION,
        generatedFor: { key, item: itemRef('r'), itemsPerSecond: 1, generatedAt: 0 },
        generationAssumptions: { startDependenceRequested: false, complete: !stopped },
        alternatives: clocks,
        pickRule: null,
        skippedSearches: [],
        searchedDeeper: false,
        stopped,
        lean: false,
    };
}

describe('the memory store', () => {
    it('rejects malformed optional identity fields and non-null falsy picks', async () => {
        const store = createMemoryResultsStore();
        const original = results('kept');
        const pick = pickOf(clock('a'), 'A');
        await store.put(original, pick, 1);
        for (const field of ['occurrence', 'output_binding']) {
            const row = { ...clock('a'), [field]: 123 };
            await store.put(results(field, { clocks: [row] }), null, 2);
            expect(store.has(field)).toBe(false);
        }
        for (const invalid of [undefined, '', false, { id: 'a', label: 'A' }]) {
            await store.setPick('kept', invalid as never);
            expect(store.entries()[0].pick).toEqual(pick);
        }
    });

    it('gives back what was put', async () => {
        const store = createMemoryResultsStore('1.0.0');
        const kept = results('k');
        await store.put(kept, pickOf(clock('a'), 'A'), 5);
        expect(await store.get('k')).toEqual(kept);
        expect(store.entries()).toMatchObject([{ key: 'k', shownAt: 5, pick: { id: 'a', label: 'A' }, stopped: false, appVersion: '1.0.0' }]);
        expect(await store.get('other')).toBeNull();
    });

    it('answers whether a build has kept clocks without waiting', async () => {
        const store = createMemoryResultsStore();
        await store.put(results('k'), null, 1);
        expect(store.has('k')).toBe(true);
        expect(store.has('other')).toBe(false);
    });

    it('changes only the entry on setPick and touch', async () => {
        const store = createMemoryResultsStore();
        const kept = results('k');
        await store.put(kept, null, 1);
        await store.setPick('k', pickOf(clock('b'), 'B'));
        await store.touch('k', 9);
        expect(store.entries()[0]).toMatchObject({ pick: { id: 'b', label: 'B' }, shownAt: 9 });
        expect(await store.get('k')).toEqual(kept);
    });

    it('keeps a complete generation over a stopped one, and a stopped one over a stopped one', async () => {
        const store = createMemoryResultsStore();
        const complete = results('k', { clocks: [clock('a'), clock('b')] });
        await store.put(complete, null, 1);
        await store.put(results('k', { stopped: true }), null, 2);
        expect(await store.get('k')).toEqual(complete);
        expect(store.entries()[0].stopped).toBe(false);

        const other = createMemoryResultsStore();
        await other.put(results('k', { stopped: true }), null, 1);
        const later = results('k', { stopped: true, clocks: [clock('c')] });
        await other.put(later, null, 2);
        expect(await other.get('k')).toEqual(later);
    });

    it('lets the least recently shown go when one more than the most is put', async () => {
        const store = createMemoryResultsStore();
        for (let i = 0; i < MAX_KEPT; i++) {
            await store.put(results(`k${i}`), null, 100 + i);
        }
        // k0 was shown last, so k1 is the least recently shown
        await store.touch('k0', 500);
        await store.put(results('new'), null, 600);
        expect(store.entries()).toHaveLength(MAX_KEPT);
        expect(store.has('k1')).toBe(false);
        expect(store.has('k0')).toBe(true);
        expect(store.has('new')).toBe(true);
        expect(await store.get('k1')).toBeNull();
    });

    it('keeps a generation over the size cap without its developer timelines', async () => {
        const store = createMemoryResultsStore();
        // 90 000 transfers, 100 bytes each: about 9 MB per clock
        await store.put(results('big', { clocks: [clock('a', 90_000), clock('b', 90_000)] }), null, 1);
        const kept = await store.get('big');
        expect(kept?.lean).toBe(true);
        expect(kept?.alternatives[0]).not.toHaveProperty('transferHistory');
        expect(kept?.alternatives[0]).not.toHaveProperty('stateTransitionHistory');
        expect(kept?.alternatives[0].blueprintString).toBe('bp');
    });

    it('does not outlive the page', () => {
        expect(createMemoryResultsStore().persistent).toBe(false);
    });
});

describe('openResultsStore', () => {
    it('keeps results available for the visit when IndexedDB refuses to open', async () => {
        const blocked: IDBFactory = {
            open() { throw new DOMException('Storage disabled', 'SecurityError'); },
            cmp: vi.fn(), databases: vi.fn(), deleteDatabase: vi.fn(),
        };
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const store = await openResultsStore({ indexedDB: blocked });
            expect(store.persistent).toBe(false);
            await store.put(results('k'), null, 1);
            expect(await store.get('k')).toEqual(results('k'));
        } finally {
            warning.mockRestore();
        }
    });

    it('keeps the clocks in memory when the browser has no IndexedDB', async () => {
        const store = await openResultsStore({}, '1.0.0');
        expect(store.persistent).toBe(false);
        await store.put(results('k'), null, 1);
        expect(store.has('k')).toBe(true);
    });

    it('drops prior-schema and unknown-model IndexedDB rows on open without attributing them to the current model', async () => {
        const app_version = '0.35.0';
        const legacy_results = results('legacy');
        const { ranking_model: _omitted, ...master_results } = legacy_results;
        void _omitted;
        const entry_base = { format: ORDINARY_FORMAT, appVersion: app_version, savedAt: 1, shownAt: 1, bytes: 512, stopped: false, pick: null };
        const entries = new Map<string, unknown>([
            ['legacy', { key: 'legacy', schema: RESULTS_SCHEMA_VERSION - 1, ...entry_base }],
            ['old-model', { key: 'old-model', schema: RESULTS_SCHEMA_VERSION, ranking_model: 'ordinary-v1', ...entry_base }],
            ['double-version', { key: 'double-version', schema: RESULTS_SCHEMA_VERSION, ranking_model: 'axiom-1-0@1.0.0', ...entry_base }],
            ['current', { key: 'current', schema: RESULTS_SCHEMA_VERSION, ranking_model: ORDINARY_MODEL_VERSION, ...entry_base }],
        ]);
        const records = new Map<string, unknown>([
            ['legacy', { key: 'legacy', schema: RESULTS_SCHEMA_VERSION - 1, format: ORDINARY_FORMAT, results: master_results }],
            ['old-model', { key: 'old-model', schema: RESULTS_SCHEMA_VERSION, format: ORDINARY_FORMAT, results: { ...results('old-model'), ranking_model: 'ordinary-v1' } }],
            ['double-version', { key: 'double-version', schema: RESULTS_SCHEMA_VERSION, format: ORDINARY_FORMAT, results: { ...results('double-version'), ranking_model: 'axiom-1-0@1.0.0' } }],
            ['current', { key: 'current', schema: RESULTS_SCHEMA_VERSION, format: ORDINARY_FORMAT, results: results('current') }],
        ]);
        const stores: Record<string, Map<string, unknown>> = { entries, records };
        const indexed_db = {
            open() {
                const req = { result: undefined as unknown, onupgradeneeded: null as (() => void) | null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                const db = {
                    objectStoreNames: { contains: () => true },
                    close: vi.fn(),
                    transaction() {
                        const tx = {
                            oncomplete: null as (() => void) | null,
                            onabort: null as (() => void) | null,
                            objectStore(name: string) {
                                const map = stores[name];
                                return {
                                    get(key: string) {
                                        const r = { result: map.get(key), onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                                        queueMicrotask(() => r.onsuccess?.());
                                        return r;
                                    },
                                    delete(key: string) { map.delete(key); },
                                    put(value: { key: string }) { map.set(value.key, value); },
                                    openCursor() {
                                        const items = [...map.values()];
                                        let idx = 0;
                                        const r = { result: null as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                                        const step = () => {
                                            if (idx < items.length) {
                                                const value = items[idx++];
                                                r.result = { value, continue: () => queueMicrotask(step) };
                                                r.onsuccess?.();
                                            } else {
                                                r.result = null;
                                                r.onsuccess?.();
                                                queueMicrotask(() => tx.oncomplete?.());
                                            }
                                        };
                                        queueMicrotask(step);
                                        return r;
                                    },
                                };
                            },
                        };
                        return tx;
                    },
                };
                req.result = db;
                queueMicrotask(() => req.onsuccess?.());
                return req;
            },
        } as unknown as IDBFactory;

        const store = await openResultsStore({ indexedDB: indexed_db }, app_version);
        expect(store.persistent).toBe(true);
        expect(store.entries().map(entry => entry.key)).toEqual(['current']);
        for (const dropped of ['legacy', 'old-model', 'double-version']) {
            expect(store.has(dropped)).toBe(false);
            expect(await store.get(dropped)).toBeNull();
            expect(entries.has(dropped)).toBe(false);
            expect(records.has(dropped)).toBe(false);
        }
        expect((await store.get('current'))?.ranking_model).toBe(ORDINARY_MODEL_VERSION);
    });
});

/** A database that holds one table of entries and one of records, and refuses a record that is longer than `room` characters */
function smallDatabase(room: number) {
    const tables: Record<string, Map<string, unknown>> = { entries: new Map(), records: new Map() };
    const refused: string[] = [];
    const request = <T,>(result: T) => {
        const asked = { result, onsuccess: null as null | (() => void) };
        setTimeout(() => asked.onsuccess?.());
        return asked;
    };
    const transaction = () => {
        const steps: (() => void)[] = [];
        const tx = { error: null as DOMException | null, oncomplete: null as null | (() => void), onabort: null as null | (() => void), objectStore: (name: string) => ({
            get: (key: string) => request(tables[name].get(key)),
            openCursor: () => request(null),
            delete: (key: string) => { steps.push(() => tables[name].delete(key)); },
            put: (row: { key: string }) => {
                if (JSON.stringify(row).length > room) { tx.error = new DOMException('full', 'QuotaExceededError'); refused.push(row.key); }
                steps.push(() => tables[name].set(row.key, structuredClone(row)));
            },
        }) };
        setTimeout(() => {
            if (tx.error !== null) { tx.onabort?.(); return; }
            for (const step of steps) step();
            tx.oncomplete?.();
        }, 5);
        return tx;
    };
    return { refused, factory: { open: () => request({ transaction, close() {} }) } as unknown as IDBFactory };
}

describe('the picture of a build on its layout', () => {
    /** Kept results whose picture has so many entities */
    const pictured = (key: string, entities: number, clocks = [clock('a')]): KeptResults => {
        const kept = results(key, { clocks });
        const picture = { shape: 1, items: Array.from({ length: entities }, (_, id) => ({ key: `entity:${id}` })), lines: [], rows: {} } as unknown as KeptBuildPicture;
        return { ...kept, generatedFor: { ...kept.generatedFor, picture } };
    };

    it('comes back with the clocks, and leaves them there where it is damaged', async () => {
        const store = createMemoryResultsStore();
        await store.put(pictured('whole', 3), null, 1);
        expect(await store.get('whole')).toEqual(pictured('whole', 3));
        const damaged = { ...results('damaged').generatedFor, picture: 'half' as never };
        await store.put({ ...results('damaged'), generatedFor: damaged }, null, 2);
        expect((await store.get('damaged'))?.alternatives.map(({ id }) => id)).toEqual(['a']);
    });

    it('goes before the timelines of the clocks where both are over the size cap', async () => {
        const store = createMemoryResultsStore();
        const clocks = [clock('a', Math.floor(RECORD_BYTES_CAP / 100) - 100)];
        await store.put(pictured('k', 200, clocks), null, 1);
        expect(await store.get('k')).toEqual(results('k', { clocks }));
    });

    it('goes before an older clock where all results together are over their cap', async () => {
        const store = createMemoryResultsStore();
        // five that each fit their own cap, and together fit only without the picture of the last
        const clocks = (id: string) => [clock(id, Math.floor(TOTAL_BYTES_CAP / 5 / 100) - 200)];
        const older = ['1', '2', '3', '4'];
        for (const key of older) await store.put(results(key, { clocks: clocks(key) }), null, Number(key));
        await store.put(pictured('5', 400, clocks('5')), null, 5);
        expect(store.entries().map(({ key }) => key).sort()).toEqual([...older, '5']);
        expect(await store.get('5')).toEqual(results('5', { clocks: clocks('5') }));
    });

    it('goes before any clock where the storage is full', async () => {
        const { factory, refused } = smallDatabase(3000);
        const store = await openResultsStore({ indexedDB: factory });
        expect(store.persistent).toBe(true);
        await store.put(results('other'), null, 1);
        await store.put(pictured('k', 200), null, 2);
        expect(refused).toEqual(['k']);
        expect(await store.get('k')).toEqual(results('k'));
        expect(await store.get('other')).toEqual(results('other'));
    });
});

describe('saved clock identity', () => {
    const first = { ...clock('same'), occurrence: 'run/first', output_binding: 'schedule+routes' };
    const second = { ...first, occurrence: 'run/second' };
    const chosen = pickOf(second, 'Same')!;

    it('serializes overlapping writes without losing the latest valid selection', async () => {
        const store = createMemoryResultsStore();
        const value = results('k', { clocks: [first, second] });
        await Promise.all([
            store.put(value, pickOf(first, 'First'), 1),
            store.setPick('k', chosen),
            store.setPick('k', { ...chosen, planner: 'experimental' }),
            store.touch('k', 2),
        ]);
        expect(store.entries()[0]).toMatchObject({ pick: chosen, shownAt: 2 });
        expect(await store.get('k')).toEqual(value);
    });

    it('rejects missing output evidence and ambiguous exact matches', () => {
        const incomplete = { id: 'same', label: 'Same' } as KeptPick;
        expect(selectionAfterRun([first], incomplete, null).pick_gone).toBe(true);
        expect(selectionAfterRun([second, second], chosen, null)).toEqual({ index: -1, pick_gone: true });
    });

    it('keeps the exact occurrence across reorder and drops a changed attachment', async () => {
        const store = createMemoryResultsStore();
        await store.put(results('k', { clocks: [first, second] }), chosen, 1);
        const pick = store.entries()[0].pick;
        const list = (await store.get('k'))!.alternatives;
        expect(selectionAfterRun(list, pick, 0).index).toBe(1);
        expect(selectionAfterRun([...list].reverse(), pick, 1).index).toBe(0);
        for (const changed of [
            { ...second, cycleTicks: 12 },
            { ...second, output_binding: 'other schedule' },
            { ...second, proofIdentity: { id: 'same', clock_sha256: 'other' } },
            { ...second, assessment: { ...second.assessment, proof_ledger: [] } },
            { ...second, blueprintString: 'changed' },
            { ...second, install: { book: true, wiring: [], drills: [], lines: {} } },
        ]) {
            expect(selectionAfterRun([first, changed], pick, null)).toEqual({ index: -1, pick_gone: true });
        }
    });

    it('accepts the actual config key and rejects an experimental pick on an ordinary write', async () => {
        const store = createMemoryResultsStore();
        const target = generatedForOf(formDataToConfig(createDefaultConfig()), 123);
        const ordinary = { ...results(target.key), generatedFor: target };
        await store.put(ordinary, null, 1);
        expect(await store.get(target.key)).toEqual(ordinary);
        const pick = { ...chosen, planner: 'experimental' as const };
        await store.put({ ...ordinary, searchedDeeper: true }, pick, 2);
        expect(store.entries()[0]).toMatchObject({ shownAt: 1, pick: null });
        expect(await store.get(target.key)).toEqual(ordinary);
    });

    it('keeps a genuinely edited input separate from a stored config', async () => {
        const store = createMemoryResultsStore();
        const config = formDataToConfig(createDefaultConfig());
        const original = generatedForOf(config, 1);
        const edited = generatedForOf({ ...config, setpoint: { ...config.setpoint, items_per_second: 12345 } }, 2);
        expect(edited.key).not.toBe(original.key);
        await store.put({ ...results(original.key), generatedFor: original }, null, 1);
        expect(await store.get(edited.key)).toBeNull();
        await store.put({ ...results(edited.key), generatedFor: edited }, null, 2);
        expect((await store.get(original.key))?.generatedFor).toEqual(original);
        expect((await store.get(edited.key))?.generatedFor).toEqual(edited);
    });

    function large(size: number) {
        const row = { ...second, blueprintString: '0' + 'a'.repeat(size) };
        const pick = pickOf(row, 'Same');
        return { row, pick };
    }

    it('charges the complete output once across replacements, changes and clearing', async () => {
        const store = createMemoryResultsStore();
        const { row, pick } = large(512_000);
        const value = results('k', { clocks: [row] });
        await store.put(value, null, 1);
        const bytes = () => store.entries()[0].bytes;
        const plain = bytes();
        await store.setPick('k', pick);
        const full = bytes();
        expect(full - plain).toBeGreaterThanOrEqual(2 * row.blueprintString.length);
        await store.setPick('k', pick);
        expect(bytes()).toBe(full);
        await store.setPick('k', null);
        expect(bytes()).toBeLessThan(full);
        await store.put(value, pick, 2);
        expect(bytes()).toBe(full);
        await store.setPick('k', null);
        expect(bytes()).toBe(plain);
    });

    it('refuses an oversized combined entry on either write and retains the prior choice', async () => {
        const store = createMemoryResultsStore();
        const { row, pick } = large(4_300_000);
        const value = results('k', { clocks: [row] });
        await store.put(value, null, 1);
        const previous = store.entries()[0];
        expect(previous.bytes).toBeLessThan(RECORD_BYTES_CAP);
        await store.put(value, pick, 2);
        expect(store.entries()).toEqual([previous]);
        await store.setPick('k', pick);
        expect(store.entries()).toEqual([previous]);
    });

    it.each(['put', 'setPick'])('evicts the least recently shown entry on %s growth', async mode => {
        const store = createMemoryResultsStore();
        const { row, pick } = large(2_820_000);
        const value = (key: string) => results(key, { clocks: [row] });
        for (let i = 0; i < 5; i++) await store.put(value(String(i)), pick, i);
        await store.put(value('last'), null, 9);
        expect(store.entries()).toHaveLength(6);
        if (mode === 'put') await store.put(value('last'), pick, 10);
        else await store.setPick('last', pick);
        expect(store.has('0')).toBe(false);
        expect(store.entries()).toHaveLength(5);
        expect(store.entries().find(entry => entry.key === 'last')?.pick).toEqual(pick);
        expect(store.entries().reduce((sum, entry) => sum + entry.bytes, 0)).toBeLessThanOrEqual(TOTAL_BYTES_CAP);
    });

    it('keeps the prior record when a different config claims its key', async () => {
        const store = createMemoryResultsStore();
        await store.put(results('k'), null, 1);
        const forged = results('k');
        forged.generatedFor.config = formDataToConfig(createDefaultConfig());
        await store.put(forged, null, 2);
        expect(store.entries()[0].shownAt).toBe(1);
        expect(await store.get('k')).toEqual(results('k'));
    });

    it('refuses experimental records and picks even for a matching build', async () => {
        const store = createMemoryResultsStore();
        const ordinary = results('k');
        await store.put(ordinary, pickOf(clock('a'), 'A'), 1);
        const stale = { ...results('k'), planner: 'experimental' as const };
        const stale_pick = { ...chosen, planner: stale.planner };
        expect(selectionAfterRun([first], stale_pick, null).pick_gone).toBe(true);
        await store.put(stale, null, 2);
        await store.put(results('k', { clocks: [clock('kepler_chest_v1')] }), null, 3);
        await store.setPick('k', { ...chosen, id: 'kepler_chest_v1' });
        expect(store.entries()[0]).toMatchObject({ shownAt: 1, pick: { id: 'a' } });
        expect(await store.get('k')).toEqual(ordinary);
    });

    it('drops kept results without a known ranking model version', async () => {
        const store = createMemoryResultsStore();
        for (const bad of [undefined, '', 'ordinary-v1', 'axiom-1-0@1.0.0', 'other-2-0']) {
            await store.put({ ...results('k'), ranking_model: bad as string }, null, 1);
            expect(store.has('k')).toBe(false);
            expect(await store.get('k')).toBeNull();
        }
        await store.put(results('k'), null, 2);
        expect(store.entries()[0].ranking_model).toBe(ORDINARY_MODEL_VERSION);
        expect((await store.get('k'))?.ranking_model).toBe(ORDINARY_MODEL_VERSION);
    });

    function baseRanking(overrides: Partial<ClockRanking> = {}): ClockRanking {
        return {
            meets_target_rate: true,
            recovery_untried: false,
            holds_expected_output: true,
            rate_off_target: 0,
            wake_ups_per_minute: 0,
            signals_per_minute: 0,
            recovery_window_cycles: 0,
            window_cycle_ticks: 60,
            window_count: 1,
            ...overrides,
        };
    }

    function prismCountsOf(
        priced_overrides: Partial<Record<PrismPartId, number>> = {},
        unpriced_overrides: Partial<Record<PrismUnpricedItemId, number>> = {},
        borrowed: PrismClockCounts['borrowed'] = [],
        exact_priced?: PrismClockCounts['exact_priced'],
    ): PrismClockCounts {
        const priced = Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>;
        const unpriced = Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>;
        return { priced, unpriced, borrowed, start_count: 2, ...(exact_priced !== undefined && { exact_priced }) };
    }

    it.each(['normal', 'lean'] as const)(
        'reopens %s saves with matching Axiom/Prism orders, exact ties, both uncertainty reasons, build config, finished inputs and explicit longer_check',
        async mode => {
            const store = createMemoryResultsStore();
            const config = formDataToConfig(createDefaultConfig());
            const generated_for = generatedForOf(config, 123);
            const entries = mode === 'lean' ? 90_000 : 0;
            const finished = {
                clock_windows: { 'inserter:1': [] },
                window_cycle_ticks: 60,
                counter: { ticks: 60, scale: 1 },
                expected_output_items: 10,
                swings: {},
                wired_inserters: [1],
                planned: {},
            };
            const loss = { start: 'full' as const, clock_tick: 3, output_items_per_window_cycle: 9, expected_output_items: 10, items_per_second: 0.9, rate_off_target: -0.1 };

            // Exact 31 ns tie case (stays certain through copy/clone/save) + tiny sub-ULP difference case + both uncertainty reasons.
            const tie_a_counts = prismCountsOf(
                { switches: 240, switch_ons_at_rest: 120, wired_inserters: 2, deciders: 3, counters: 1 },
                { belt_wake_ups: 13.64, belt_wait_ticks: 21, part_hand_wait_ticks: 5 },
                [{ part: 'output_wake_ups_other_machine', prototype: 'chemical-plant', count_per_minute: 12 }],
            );
            const tie_b_counts = prismCountsOf(
                { input_wake_ups: 244, output_wake_ups_assembling_machine: 295, switches: 240, switch_ons_at_rest: 120, wired_inserters: 2, deciders: 2, counters: 1 },
            );
            const tiny_a_counts = prismCountsOf(
                { counters: 1, input_wake_ups: 1e-14 },
                { belt_wake_ups: 4, belt_wait_ticks: 0, part_hand_wait_ticks: 9 },
                [],
                { input_wake_ups: ['1', '100000000000000'] },
            );
            const both_a_counts = prismCountsOf(
                { switches: 360, switch_ons_at_rest: 180, wired_inserters: 2, deciders: 3, counters: 1 },
                { belt_wake_ups: 13.64, belt_wait_ticks: 55, part_hand_wait_ticks: 7 },
            );
            const both_b_counts = prismCountsOf(
                { input_wake_ups: 84, output_wake_ups_assembling_machine: 75, switches: 360, switch_ons_at_rest: 180, wired_inserters: 2, deciders: 2, counters: 1 },
            );

            const makeClock = (
                id: string,
                ranking: ClockRanking,
                counts: PrismClockCounts | null,
                longer_check: ClockAlternativeView['longer_check'],
                longer_run?: ClockAlternativeView['assessment']['longer_run'],
                with_finished = true,
            ): ClockAlternativeView & { occurrence?: string } => ({
                ...clock(id, entries),
                occurrence: `run/${id}`,
                output_binding: `binding/${id}`,
                ranking,
                ...(with_finished && { finished }),
                prism_counts: counts,
                prism_estimate: estimatePrismClock(counts),
                longer_check,
                assessment: {
                    holds: longer_run?.answer !== 'falls_short',
                    items_per_second: 1,
                    wake_ups_per_minute: ranking.wake_ups_per_minute,
                    disturbance_trial: null,
                    start_dependence: null,
                    ...(longer_run !== undefined && { longer_run }),
                },
            });

            const passed = makeClock('passed', baseRanking({ wake_ups_per_minute: 0 }), tie_a_counts, { answer: 'holds' });
            const unchecked = makeClock('unchecked', baseRanking({ wake_ups_per_minute: 539 }), tie_b_counts, { answer: 'unchecked' });
            const tiny = makeClock('tiny', baseRanking({ wake_ups_per_minute: 1, signals_per_minute: 10 }), tiny_a_counts, { answer: 'none' }, { answer: 'none' });
            const fell_short = makeClock('fell-short', baseRanking({ meets_target_rate: false, rate_off_target: -0.1, wake_ups_per_minute: 2 }), both_b_counts, { answer: 'falls_short', loss }, { answer: 'falls_short', loss }, false);
            const both_a = makeClock('both-a', baseRanking({ wake_ups_per_minute: 0 }), both_a_counts, { answer: 'unchecked' });
            const both_b = makeClock('both-b', baseRanking({ wake_ups_per_minute: 159 }), both_b_counts, { answer: 'unchecked' });

            // Selection identity must be unaffected by prism data and longer_check.
            const stripped: ClockAlternativeView = { ...passed };
            delete stripped.prism_counts;
            delete stripped.prism_estimate;
            delete stripped.longer_check;
            expect(outputIdentity(passed)).toBe(outputIdentity(stripped));

            const tie_list = [passed, unchecked];
            const both_list = [both_a, both_b];
            const tiny_list = [tiny, makeClock('tiny-zero', baseRanking({ wake_ups_per_minute: 1, signals_per_minute: 20 }), prismCountsOf({ counters: 1 }), { answer: 'unchecked' })];
            const full_list = [passed, unchecked, tiny, fell_short, both_a, both_b];
            const expected_prism_data = structuredClone(full_list.map(clock_row => ({
                id: clock_row.id,
                prism_counts: clock_row.prism_counts,
                prism_estimate: clock_row.prism_estimate,
            })));

            const saved: KeptResults = {
                ...results(generated_for.key, { clocks: full_list }),
                generatedFor: generated_for,
            };
            const pick = pickOf(passed, 'Passed');
            await store.put(saved, pick, 42);

            const reopened = (await store.get(generated_for.key))!;
            expect(reopened.lean).toBe(mode === 'lean');
            expect(reopened.ranking_model).toBe(ORDINARY_MODEL_VERSION);
            expect(reopened.generatedFor.config).toEqual(config);
            expect(store.entries()[0].pick).toEqual(pick);
            expect(selectionAfterRun(reopened.alternatives, store.entries()[0].pick, null)).toEqual({ index: 0, pick_gone: false });

            // Compare complete counts and estimates (totals, parts, price readings, borrowed, unpriced, exact fractions) against the pre-save snapshot.
            expect(reopened.alternatives.map(clock_row => ({
                id: clock_row.id,
                prism_counts: clock_row.prism_counts,
                prism_estimate: clock_row.prism_estimate,
            }))).toEqual(expected_prism_data);

            // Explicit longer_check outcomes survive and keep passed distinct from unchecked even though assessment.longer_run is undefined on both.
            expect(reopened.alternatives.map(it => it.longer_check)).toEqual([
                { answer: 'holds' },
                { answer: 'unchecked' },
                { answer: 'none' },
                { answer: 'falls_short', loss },
                { answer: 'unchecked' },
                { answer: 'unchecked' },
            ]);
            expect(reopened.alternatives[0].assessment.longer_run).toBeUndefined();
            expect(reopened.alternatives[1].assessment.longer_run).toBeUndefined();
            expect(reopened.alternatives[0].finished).toEqual(finished);
            expect(reopened.alternatives[3].finished).toBeUndefined();

            // Exact unpriced counts remain separate.
            expect(reopened.alternatives[0].prism_counts?.unpriced).toMatchObject({
                belt_wake_ups: 13.64,
                belt_wait_ticks: 21,
                part_hand_wait_ticks: 5,
            });
            expect(reopened.alternatives[0].prism_counts?.borrowed).toEqual([
                { part: 'output_wake_ups_other_machine', prototype: 'chemical-plant', count_per_minute: 12 },
            ]);

            // Both Axiom and Prism orders, estimates, reasons and uncertainty match before and after reopen.
            for (const model of ['axiom-1-0', 'prism-1-0'] as const) {
                expect(rankFinishedList(reopened.alternatives.slice(0, 2), model)).toEqual(rankFinishedList(tie_list, model));
                expect(rankFinishedList(reopened.alternatives.slice(4, 6), model)).toEqual(rankFinishedList(both_list, model));
                expect(rankFinishedList([reopened.alternatives[2], makeClock('tiny-zero', baseRanking({ wake_ups_per_minute: 1, signals_per_minute: 20 }), prismCountsOf({ counters: 1 }), { answer: 'unchecked' })], model))
                    .toEqual(rankFinishedList(tiny_list, model));
            }
            const reopened_tie_prism = rankFinishedList(reopened.alternatives.slice(0, 2), 'prism-1-0');
            expect(reopened_tie_prism.order).toEqual([0, 1]);
            expect(reopened_tie_prism.reasons).toEqual(['estimate']);
            expect(reopened_tie_prism.uncertainty?.price_uncertain).toBe(false);
            expect(reopened_tie_prism.uncertainty?.disputed_prices).toEqual([]);
            expect(reopened_tie_prism.uncertainty?.unpriced_differences.map(it => it.id)).toEqual(['belt_wake_ups', 'belt_wait_ticks', 'part_hand_wait_ticks']);
            expect(reopened_tie_prism.uncertainty?.uncertain).toBe(true);

            // Pure 31 ns tie with matching unpriced counts stays completely certain across save and reopen.
            const pure_tie_pair = [
                makeClock('pure-tie-a', baseRanking({ wake_ups_per_minute: 0 }), prismCountsOf({ switches: 240, switch_ons_at_rest: 120, wired_inserters: 2, deciders: 3, counters: 1 }), { answer: 'holds' }),
                makeClock('pure-tie-b', baseRanking({ wake_ups_per_minute: 539 }), tie_b_counts, { answer: 'unchecked' }),
            ];
            const pure_key = generatedForOf({ ...config, setpoint: { ...config.setpoint, items_per_second: 77 } }, 125);
            await store.put({ ...results(pure_key.key, { clocks: pure_tie_pair }), generatedFor: pure_key }, null, 45);
            const reopened_pure = (await store.get(pure_key.key))!;
            const reopened_pure_prism = rankFinishedList(reopened_pure.alternatives, 'prism-1-0');
            expect(reopened_pure_prism).toEqual(rankFinishedList(pure_tie_pair, 'prism-1-0'));
            expect(reopened_pure_prism.uncertainty?.price_uncertain).toBe(false);
            expect(reopened_pure_prism.uncertainty?.uncertain).toBe(false);

            const reopened_both_prism = rankFinishedList(reopened.alternatives.slice(4, 6), 'prism-1-0');
            expect(reopened_both_prism.uncertainty?.price_uncertain).toBe(true);
            expect(reopened_both_prism.uncertainty?.disputed_prices).toEqual(['deciders']);
            expect(reopened_both_prism.uncertainty?.unpriced_differences.map(it => it.id)).toEqual(['belt_wake_ups', 'belt_wait_ticks', 'part_hand_wait_ticks']);

            // Reject edited numeric count without updating exact fraction.
            const tampered = {
                ...passed,
                prism_counts: {
                    ...tiny_a_counts,
                    priced: { ...tiny_a_counts.priced, input_wake_ups: 2e-14 },
                },
                prism_estimate: estimatePrismClock(tiny_a_counts)!,
            };
            const count_before = store.entries().length;
            await store.put({ ...saved, generatedFor: generatedForOf({ ...config, setpoint: { ...config.setpoint, items_per_second: 99 } }, 124), alternatives: [tampered] }, null, 50);
            expect(store.entries()).toHaveLength(count_before);
        },
    );
});
