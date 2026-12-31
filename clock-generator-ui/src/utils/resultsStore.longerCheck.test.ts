import type { ClockRanking } from 'clock-generator/browser';
import {
    estimatePrismClock,
    itemRef,
    ORDINARY_MODEL_VERSION,
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
    PRISM_RANKING_MODEL,
    RANKING_MODEL,
    rankFinishedList,
    withLongerRun,
    type PrismClockCounts,
    type PrismPartId,
    type PrismUnpricedItemId,
    type RatedClockLoss,
} from 'clock-generator/light';
import { describe, expect, it, vi } from 'vitest';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import {
    leanResults,
    RECORD_BYTES_CAP,
    type KeptResults,
    type MatchingResultUpdate,
} from '@/features/results/storage/keptResults';
import {
    displayedRecommendedIndexOf,
    rankOrderOf,
    recommendedIndexOf,
    type OrdinaryRow,
} from '@/features/results';
import { occurrenceOf, outputIdentity, pickOf, selectionAfterRun } from '@/features/results/selection';
import { createDefaultConfig } from './configForm/formData';
import { formDataToConfig } from './configForm/configMapping';
import { generatedForOf } from './resultsStaleness';
import { createMemoryResultsStore, openResultsStore } from './resultsStore';

function countsFor(
    priced_overrides: Partial<Record<PrismPartId, number>> = {},
    unpriced_overrides: Partial<Record<PrismUnpricedItemId, number>> = {},
): PrismClockCounts {
    const priced = Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>;
    const unpriced = Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>;
    return { priced, unpriced, borrowed: [], start_count: 1 };
}

function makeClock(id: string, opts: {
    wake_ups: number;
    counts: PrismClockCounts;
    rank: number;
    recommended: boolean;
    longer_check: ClockAlternativeView['longer_check'];
    entries?: number;
}): ClockAlternativeView {
    const estimate = estimatePrismClock(opts.counts)!;
    const transfers = Array.from({ length: opts.entries ?? 0 }, (_, i) => ({
        item_name: itemRef('iron-plate'), start_tick: i, end_tick: i + 1, amount: 1,
    }));
    const ranking: ClockRanking = {
        meets_target_rate: true,
        recovery_untried: false,
        rate_off_target: 0,
        holds_expected_output: true,
        wake_ups_per_minute: opts.wake_ups,
        signals_per_minute: 30,
        recovery_ticks: 10,
        window_cycle_ticks: 60,
        window_count: 2,
    };
    const occurrence = `occ:${id}`;
    const ordinary: OrdinaryRow = {
        occurrence,
        rank: opts.rank,
        recommended: opts.recommended,
        recommendation: opts.recommended,
        ranking_model: ORDINARY_MODEL_VERSION,
    };
    return {
        id,
        label: id,
        occurrence,
        ordinary,
        output_binding: `binding:${id}`,
        blueprintString: `bp:${id}`,
        transferHistory: { total_duration_ticks: 60, entities: [{ entity_id: 'inserter:1', entity_type: 'inserter', label: 'Inserter 1', transfers }] },
        stateTransitionHistory: { total_duration_ticks: 60, entities: [], reasons: [] },
        clockWindows: { 'inserter:1': [{ start: 0, end: 10 }] },
        fuelView: null,
        ranking,
        verdict: 'stable',
        qualification: { qualifies: true },
        assumptions: { kickStarts: [], outputDrops: [], overrides: { check_start_dependence: false }, machineFuel: [] },
        assessment: { holds: true, items_per_second: 10, wake_ups_per_minute: opts.wake_ups, signals_per_minute: 30, disturbance_trial: null, start_dependence: null },
        finished: {
            clock_windows: { 'inserter:1': [{ start: 0, end: 10 }] },
            window_cycle_ticks: 60,
            counter: { ticks: 60, scale: 1 },
            expected_output_items: 10,
            swings: {},
            wired_inserters: [1],
            planned: {},
        },
        prism_counts: opts.counts,
        prism_estimate: estimate,
        longer_check: opts.longer_check,
    } as unknown as ClockAlternativeView;
}

function makeBuildConfig(copies = 1) {
    const form = createDefaultConfig();
    form.setpoint.item = itemRef('iron-plate');
    form.setpoint.items_per_second = 10;
    form.setpoint.copies = copies;
    return formDataToConfig(form);
}

function createCloningIndexedDb() {
    const stores: Record<string, Map<string, unknown>> = { entries: new Map(), records: new Map() };
    const factory = {
        open() {
            const req = { result: undefined as unknown, onupgradeneeded: null as (() => void) | null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
            const db = {
                objectStoreNames: { contains: () => true },
                close: vi.fn(),
                transaction() {
                    let pending = 0;
                    let completed = false;
                    let aborted = false;
                    const scheduleComplete = () => {
                        queueMicrotask(() => {
                            if (pending === 0 && !completed && !aborted) {
                                completed = true;
                                tx.oncomplete?.();
                            }
                        });
                    };
                    const tx = {
                        oncomplete: null as (() => void) | null,
                        onabort: null as (() => void) | null,
                        abort() {
                            if (aborted || completed) return;
                            aborted = true;
                            queueMicrotask(() => tx.onabort?.());
                        },
                        objectStore(name: string) {
                            const map = stores[name];
                            return {
                                get(key: string) {
                                    pending++;
                                    const value = map.has(key) ? structuredClone(map.get(key)) : undefined;
                                    const r = { result: value, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                                    queueMicrotask(() => {
                                        if (!aborted) r.onsuccess?.();
                                        pending--;
                                        if (pending === 0) scheduleComplete();
                                    });
                                    return r;
                                },
                                delete(key: string) { map.delete(key); },
                                put(value: { key: string }) { map.set(value.key, structuredClone(value)); },
                                openCursor() {
                                    pending++;
                                    const items = [...map.values()].map(item => structuredClone(item));
                                    let idx = 0;
                                    const r = { result: null as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                                    const step = () => {
                                        if (aborted) return;
                                        if (idx < items.length) {
                                            const value = items[idx++];
                                            r.result = { value, continue: () => queueMicrotask(step) };
                                            r.onsuccess?.();
                                        } else {
                                            r.result = null;
                                            r.onsuccess?.();
                                            pending--;
                                            if (pending === 0) scheduleComplete();
                                        }
                                    };
                                    queueMicrotask(step);
                                    return r;
                                },
                            };
                        },
                    };
                    scheduleComplete();
                    return tx;
                },
            };
            req.result = db;
            queueMicrotask(() => req.onsuccess?.());
            return req;
        },
    } as unknown as IDBFactory;
    return { factory, stores };
}

describe('persisting manual longer-check outcomes to the matching saved result', () => {
    const loss: RatedClockLoss = {
        start: 'full',
        clock_tick: 6,
        output_items_per_window_cycle: 8,
        expected_output_items: 10,
        items_per_second: 8,
        rate_off_target: -2,
    };

    function twoClockResults(generated_at = 1000, copies = 1, entries = 0): KeptResults {
        const config = makeBuildConfig(copies);
        const generated_for = generatedForOf(config, generated_at);
        const axiom_first = makeClock('axiom-first', {
            wake_ups: 60,
            counts: countsFor({ input_wake_ups: 360, switches: 3600, deciders: 6, counters: 1 }),
            rank: 1,
            recommended: true,
            longer_check: { answer: 'holds' },
            entries,
        });
        const prism_first = makeClock('prism-first', {
            wake_ups: 120,
            counts: countsFor({ input_wake_ups: 360, switches: 600, deciders: 1, counters: 1 }),
            rank: 2,
            recommended: false,
            longer_check: { answer: 'unchecked' },
            entries,
        });
        return {
            planner: 'ordinary',
            ranking_model: ORDINARY_MODEL_VERSION,
            generatedFor: generated_for,
            generationAssumptions: { startDependenceRequested: false, complete: true },
            alternatives: [axiom_first, prism_first],
            pickRule: null,
            skippedSearches: [],
            searchedDeeper: false,
            stopped: false,
            lean: false,
        };
    }

    function applyCheckToSaved(
        saved: KeptResults,
        index: number,
        outcome: { answer: 'holds' } | { answer: 'falls_short'; loss: RatedClockLoss },
        current_pick: ReturnType<typeof pickOf>,
    ) {
        const before = saved.alternatives[index];
        const updated_clock: ClockAlternativeView = outcome.answer === 'holds'
            ? { ...before, longer_check: { answer: 'holds' } }
            : { ...withLongerRun(before, outcome), longer_check: outcome };
        const raw = saved.alternatives.map((clock, idx) => (idx === index ? updated_clock : clock));
        const alternatives = outcome.answer === 'falls_short'
            ? (() => {
                const axiom_order = rankFinishedList(raw, RANKING_MODEL.short_name).order;
                return raw.map((clock, idx) => ({
                    ...clock,
                    ordinary: {
                        ...(clock as ClockAlternativeView & { ordinary: OrdinaryRow }).ordinary,
                        rank: axiom_order.indexOf(idx) + 1,
                        recommended: idx === axiom_order[0],
                        recommendation: idx === axiom_order[0],
                    },
                }));
            })()
            : raw;
        const pick = current_pick && current_pick.id === before.id && current_pick.occurrence === occurrenceOf(before) && current_pick.output === outputIdentity(before)
            ? pickOf(alternatives[index], current_pick.label)
            : current_pick;
        return { results: { ...saved, alternatives }, pick };
    }

    it('persists passed and unstable manual outcomes through a fresh IndexedDB reload and preserves both orders', async () => {
        const { factory } = createCloningIndexedDb();
        const store = await openResultsStore({ indexedDB: factory }, '1.0.0');
        const initial = twoClockResults(1000);
        const key = initial.generatedFor.key;
        const target_before = initial.alternatives[1];
        const initial_pick = pickOf(target_before, 'Prism First');

        await store.put(initial, initial_pick, 10);

        const update: MatchingResultUpdate = {
            key,
            generatedAt: initial.generatedFor.generatedAt,
            stopped: initial.stopped,
            target: { id: target_before.id, occurrence: occurrenceOf(target_before), output: outputIdentity(target_before) },
            apply: (existing, current_pick) => applyCheckToSaved(existing, 1, { answer: 'falls_short', loss }, current_pick),
            shownAt: 20,
        };
        expect(await store.updateMatching!(update)).toBe(true);

        // Fresh store open simulates a full browser reload with structured clones.
        const reloaded_store = await openResultsStore({ indexedDB: factory }, '1.0.0');
        const reopened = await reloaded_store.get(key);
        expect(reopened).not.toBeNull();
        expect(reopened!.alternatives[1].longer_check).toEqual({ answer: 'falls_short', loss });
        expect(reopened!.alternatives[1].verdict).toBe('unstable');
        // Both Axiom and Prism now rank the stable clock ahead of the failed clock.
        expect(rankOrderOf(reopened!.alternatives, RANKING_MODEL.short_name)).toEqual([0, 1]);
        expect(rankOrderOf(reopened!.alternatives, PRISM_RANKING_MODEL.short_name)).toEqual([0, 1]);
        expect(recommendedIndexOf(reopened!.alternatives)).toBe(0);
        expect(displayedRecommendedIndexOf(reopened!.alternatives, PRISM_RANKING_MODEL.short_name, { is_running: false })).toBe(0);
        // The refreshed explicit pick survives reload and still selects the chosen clock.
        const entry = reloaded_store.entries().find(item => item.key === key)!;
        expect(selectionAfterRun(reopened!.alternatives, entry.pick, 0)).toEqual({ index: 1, pick_gone: false });
    });

    it('merges separate clock checks from two open tabs on the same saved generation without losing either outcome or order', async () => {
        const { factory } = createCloningIndexedDb();
        const seed_store = await openResultsStore({ indexedDB: factory }, '1.0.0');
        const config = makeBuildConfig(1);
        const generated_for = generatedForOf(config, 3000);
        const clock_a = makeClock('clock-a', {
            wake_ups: 60,
            counts: countsFor({ input_wake_ups: 360, switches: 600, deciders: 1, counters: 1 }),
            rank: 1,
            recommended: true,
            longer_check: { answer: 'unchecked' },
        });
        const clock_b = makeClock('clock-b', {
            wake_ups: 120,
            counts: countsFor({ input_wake_ups: 360, switches: 1200, deciders: 2, counters: 1 }),
            rank: 2,
            recommended: false,
            longer_check: { answer: 'unchecked' },
        });
        const initial: KeptResults = {
            planner: 'ordinary',
            ranking_model: ORDINARY_MODEL_VERSION,
            generatedFor: generated_for,
            generationAssumptions: { startDependenceRequested: false, complete: true },
            alternatives: [clock_a, clock_b],
            pickRule: null,
            skippedSearches: [],
            searchedDeeper: false,
            stopped: false,
            lean: false,
        };
        await seed_store.put(initial, null, 10);

        // Two tabs open the same saved generation concurrently.
        const tab1 = await openResultsStore({ indexedDB: factory }, '1.0.0');
        const tab2 = await openResultsStore({ indexedDB: factory }, '1.0.0');
        const snap1 = (await tab1.get(generated_for.key))!;
        const snap2 = (await tab2.get(generated_for.key))!;

        // Tab 1 marks clock A unstable.
        expect(await tab1.updateMatching!({
            key: generated_for.key,
            generatedAt: generated_for.generatedAt,
            stopped: false,
            target: { id: snap1.alternatives[0].id, occurrence: occurrenceOf(snap1.alternatives[0]), output: outputIdentity(snap1.alternatives[0]) },
            apply: (existing, current_pick) => applyCheckToSaved(existing, 0, { answer: 'falls_short', loss }, current_pick),
            shownAt: 20,
        })).toBe(true);

        // Tab 2 (still holding its stale pre-update snapshot) passes clock B.
        expect(await tab2.updateMatching!({
            key: generated_for.key,
            generatedAt: generated_for.generatedAt,
            stopped: false,
            target: { id: snap2.alternatives[1].id, occurrence: occurrenceOf(snap2.alternatives[1]), output: outputIdentity(snap2.alternatives[1]) },
            apply: (existing, current_pick) => applyCheckToSaved(existing, 1, { answer: 'holds' }, current_pick),
            shownAt: 30,
        })).toBe(true);

        // Reopen in a fresh store: both outcomes and both Axiom/Prism orders are preserved!
        const reopened_store = await openResultsStore({ indexedDB: factory }, '1.0.0');
        const reopened = (await reopened_store.get(generated_for.key))!;
        expect(reopened.alternatives[0].longer_check).toEqual({ answer: 'falls_short', loss });
        expect(reopened.alternatives[0].verdict).toBe('unstable');
        expect(reopened.alternatives[1].longer_check).toEqual({ answer: 'holds' });
        expect(reopened.alternatives[1].verdict).toBe('stable');
        expect(rankOrderOf(reopened.alternatives, RANKING_MODEL.short_name)).toEqual([1, 0]);
        expect(rankOrderOf(reopened.alternatives, PRISM_RANKING_MODEL.short_name)).toEqual([1, 0]);
        expect(recommendedIndexOf(reopened.alternatives)).toBe(1);
        expect(displayedRecommendedIndexOf(reopened.alternatives, PRISM_RANKING_MODEL.short_name, { is_running: false })).toBe(1);
    });

    it('persists manual check outcome on a reduced (lean) saved result without losing ranking data, and returns false when over cap', async () => {
        const { factory } = createCloningIndexedDb();
        const store = await openResultsStore({ indexedDB: factory }, '1.0.0');
        // Exceed RECORD_BYTES_CAP so initial put saves lean results.
        const huge = twoClockResults(2000, 1, Math.ceil(RECORD_BYTES_CAP / 100));
        const key = huge.generatedFor.key;
        await store.put(huge, null, 10);
        const before_reload = await store.get(key);
        expect(before_reload?.lean).toBe(true);

        const target = huge.alternatives[1];
        expect(await store.updateMatching!({
            key,
            generatedAt: huge.generatedFor.generatedAt,
            stopped: huge.stopped,
            target: { id: target.id, occurrence: occurrenceOf(target), output: outputIdentity(target) },
            apply: (existing, current_pick) => applyCheckToSaved(existing, 1, { answer: 'holds' }, current_pick),
            shownAt: 30,
        })).toBe(true);

        const reloaded = await (await openResultsStore({ indexedDB: factory }, '1.0.0')).get(key);
        expect(reloaded?.lean).toBe(true);
        expect(reloaded?.alternatives[1].longer_check).toEqual({ answer: 'holds' });
        expect(rankOrderOf(reloaded!.alternatives, PRISM_RANKING_MODEL.short_name)).toEqual([1, 0]);
        expect(displayedRecommendedIndexOf(reloaded!.alternatives, PRISM_RANKING_MODEL.short_name, { is_running: false })).toBe(1);

        // If even the lean updated record exceeds RECORD_BYTES_CAP, updateMatching skips writing and returns false.
        const mem_store = createMemoryResultsStore('1.0.0');
        const small = twoClockResults(4000, 1);
        await mem_store.put(small, null, 10);
        const t = small.alternatives[1];
        const over_cap_bp = 'x'.repeat(Math.ceil(RECORD_BYTES_CAP / 2) + 1024);
        expect(await mem_store.updateMatching!({
            key: small.generatedFor.key,
            generatedAt: small.generatedFor.generatedAt,
            stopped: small.stopped,
            target: { id: t.id, occurrence: occurrenceOf(t), output: outputIdentity(t) },
            apply: (existing, current_pick) => ({
                results: {
                    ...leanResults(existing),
                    alternatives: [
                        existing.alternatives[0],
                        { ...existing.alternatives[1], blueprintString: over_cap_bp, longer_check: { answer: 'holds' } },
                    ],
                },
                pick: current_pick,
            }),
            shownAt: 40,
        })).toBe(false);
        expect((await mem_store.get(small.generatedFor.key))!.alternatives[1].longer_check).toEqual({ answer: 'unchecked' });
    });

    it('refuses to persist when the saved result is missing, for another build, from a newer generation, or has a different clock identity', async () => {
        const store = createMemoryResultsStore('1.0.0');
        const old_run = twoClockResults(1000, 1);
        const newer_run = twoClockResults(2000, 1);
        const other_build = twoClockResults(1000, 2);
        const target = old_run.alternatives[1];

        // Missing key: never creates an orphan save.
        expect(await store.updateMatching!({
            key: old_run.generatedFor.key,
            generatedAt: old_run.generatedFor.generatedAt,
            stopped: old_run.stopped,
            target: { id: target.id, occurrence: occurrenceOf(target), output: outputIdentity(target) },
            apply: (existing, current_pick) => applyCheckToSaved(existing, 1, { answer: 'falls_short', loss }, current_pick),
            shownAt: 10,
        })).toBe(false);
        expect(store.has(old_run.generatedFor.key)).toBe(false);

        // Save newer generation for the same build key and another build key.
        await store.put(newer_run, null, 20);
        await store.put(other_build, null, 25);

        // Stale generatedAt must not overwrite the newer generation.
        expect(await store.updateMatching!({
            key: old_run.generatedFor.key,
            generatedAt: old_run.generatedFor.generatedAt,
            stopped: old_run.stopped,
            target: { id: target.id, occurrence: occurrenceOf(target), output: outputIdentity(target) },
            apply: (existing, current_pick) => applyCheckToSaved(existing, 1, { answer: 'falls_short', loss }, current_pick),
            shownAt: 30,
        })).toBe(false);
        expect((await store.get(newer_run.generatedFor.key))!.alternatives[1].longer_check).toEqual({ answer: 'unchecked' });

        // Wrong target outputIdentity must not overwrite the matching generatedAt.
        expect(await store.updateMatching!({
            key: newer_run.generatedFor.key,
            generatedAt: newer_run.generatedFor.generatedAt,
            stopped: newer_run.stopped,
            target: { id: target.id, occurrence: occurrenceOf(target), output: 'wrong-output-identity' },
            apply: (existing, current_pick) => applyCheckToSaved(existing, 1, { answer: 'falls_short', loss }, current_pick),
            shownAt: 40,
        })).toBe(false);
        expect((await store.get(newer_run.generatedFor.key))!.alternatives[1].longer_check).toEqual({ answer: 'unchecked' });

        // Other build remains untouched.
        expect((await store.get(other_build.generatedFor.key))!.alternatives[1].longer_check).toEqual({ answer: 'unchecked' });
    });
});
