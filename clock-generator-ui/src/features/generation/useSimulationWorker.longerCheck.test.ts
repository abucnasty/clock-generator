// @vitest-environment happy-dom
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClockAlternativeContext } from 'clock-generator/browser';
import {
    estimatePrismClock,
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
    PRISM_RANKING_MODEL,
    RANKING_MODEL,
    type PrismClockCounts,
    type PrismPartId,
    type PrismUnpricedItemId,
    type RatedClockLoss,
    type SelectedClockCheck,
} from 'clock-generator/light';
import {
    answerPlan,
    config,
    finishTask,
    flush,
    generate,
    initialize,
    latest,
    rendered,
    selectionClock,
    storage,
    workers,
    type WorkerTransport,
} from '@/test/simulationWorkerHarness';
import { createMemoryResultsStore } from '@/utils/resultsStore';
import { configKeyOf } from '@/utils/resultsStaleness';
import { rankOrderOf } from '@/features/results';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { ResultsStore } from '@/features/results/storage/keptResults';

function countsFor(
    priced_overrides: Partial<Record<PrismPartId, number>> = {},
    unpriced_overrides: Partial<Record<PrismUnpricedItemId, number>> = {},
): PrismClockCounts {
    const priced = Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>;
    const unpriced = Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>;
    return { priced, unpriced, borrowed: [], start_count: 1 };
}

function pricedClock(id: string, wake_ups: number, counts: PrismClockCounts, extra: Partial<ClockAlternativeView> = {}): ClockAlternativeView {
    const base = selectionClock(id, wake_ups);
    return {
        ...base,
        label: id,
        insights: [],
        blueprintString: `bp:${id}`,
        finished: {
            clock_windows: { 'inserter:1': [{ start: 0, end: 10 }] },
            window_cycle_ticks: 60,
            counter: { ticks: 60, scale: 1 },
            expected_output_items: 10,
            swings: {},
            wired_inserters: [1],
            planned: { terminal_swing_count: wake_ups },
        },
        prism_counts: counts,
        prism_estimate: estimatePrismClock(counts),
        ...extra,
    };
}

let store: ResultsStore;
let marker: string | null;

beforeEach(() => {
    store = createMemoryResultsStore('longer-check-test');
    marker = null;
    vi.spyOn(storage, 'open').mockResolvedValue(store);
    vi.spyOn(storage, 'readShownMarker').mockImplementation(() => marker);
    vi.spyOn(storage, 'writeShownMarker').mockImplementation(key => { marker = key; });
});

function longerCheckRequests() {
    return workers.flatMap(worker => worker.requests('longer-check').map(request => ({ worker, request })));
}

function finishGeneration(
    clocks: ClockAlternativeView[],
    build = config,
    auto_check: SelectedClockCheck<RatedClockLoss> = { answer: 'holds' },
    context?: ClockAlternativeContext,
) {
    generate(build);
    const planner = workers.filter(worker => worker.requests('plan').length > 0).at(-1)!;
    const run_id = answerPlan([], { signature: 'primary', alternatives: clocks }, { planner, ...(context && { context }) });
    const check_worker = workers.find(worker => worker.requests('check-selected').some(request => request.runId === run_id));
    if (check_worker) {
        const req = check_worker.requests('check-selected').filter(request => request.runId === run_id).at(-1)!;
        check_worker.send({ type: 'task-completed', runId: run_id, taskId: 'check-selected', run: null, check: auto_check, ticket: req.ticket });
    }
    return run_id;
}

describe('manual longer stability check in useSimulationWorker', () => {
    const axiom_counts = countsFor({ input_wake_ups: 360, switches: 3600, deciders: 6, counters: 1 });
    const prism_counts = countsFor({ input_wake_ups: 360, switches: 600, deciders: 1, counters: 1 });
    const third_counts = countsFor({ input_wake_ups: 360, switches: 1800, deciders: 3, counters: 1 });

    it('sends one independent request for the intended clock, enforces one check at a time, and starts no follow-up or new generation', async () => {
        await initialize();
        const clocks = [
            pricedClock('axiom-best', 50, axiom_counts),
            pricedClock('prism-best', 120, prism_counts),
            pricedClock('third', 180, third_counts),
        ];
        finishGeneration(clocks);
        expect(latest().is_running).toBe(false);
        expect(latest().alternatives[0].longer_check).toEqual({ answer: 'holds' });
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'unchecked' });
        expect(latest().alternatives[2].longer_check).toEqual({ answer: 'unchecked' });

        // Switch to Prism: first clock is prism-best (unchecked -> not Recommended yet).
        act(() => latest().selectDisplayRankingModel(PRISM_RANKING_MODEL.short_name));
        expect(latest().recommended_index).toBeNull();
        expect(latest().selected_alternative_index).toBe(1);

        const plans_before = workers.reduce((sum, w) => sum + w.requests('plan').length, 0);
        const auto_checks_before = workers.reduce((sum, w) => sum + w.requests('check-selected').length, 0);

        // Start manual longer check for prism-best.
        act(() => latest().runLongerCheck(1));
        expect(latest().longer_check_run).toMatchObject({ status: 'running', clock_id: 'prism-best' });
        expect(latest().is_running).toBe(false);
        const sent = longerCheckRequests();
        expect(sent).toHaveLength(1);
        expect(sent[0].request.clock).toEqual(clocks[1].finished);
        expect(sent[0].request.config).toEqual(config);

        // Starting another check while one is running must be ignored (one check at a time).
        act(() => latest().runLongerCheck(2));
        expect(longerCheckRequests()).toHaveLength(1);

        // Deliver passing outcome.
        act(() => {
            sent[0].worker.send({
                type: 'longer-check-completed',
                requestId: sent[0].request.requestId,
                check: { answer: 'holds' },
            });
        });
        expect(latest().longer_check_run).toBeNull();
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'holds' });
        expect(latest().alternatives[1].assessment.longer_run).toBeUndefined();
        expect(latest().alternatives[2].longer_check).toEqual({ answer: 'unchecked' });
        // Prism's first clock now qualifies as Recommended.
        expect(latest().recommended_index).toBe(1);
        // Zero new generations or automatic follow-up checks.
        expect(workers.reduce((sum, w) => sum + w.requests('plan').length, 0)).toBe(plans_before);
        expect(workers.reduce((sum, w) => sum + w.requests('check-selected').length, 0)).toBe(auto_checks_before);
        expect(longerCheckRequests()).toHaveLength(1);
    });

    it('leaves the clock unchecked on Stop, changing builds, or generating again, and ignores late and unrelated answers', async () => {
        await initialize();
        const clocks = [
            pricedClock('axiom-best', 50, axiom_counts),
            pricedClock('prism-best', 120, prism_counts),
        ];
        finishGeneration(clocks);
        await flush();

        // 1. Stop cancels and leaves unchecked; late reply from old worker is ignored.
        act(() => latest().runLongerCheck(1));
        const first_sent = longerCheckRequests()[0];
        const stopped_worker = first_sent.worker;
        act(() => latest().stopLongerCheck());
        expect(latest().longer_check_run).toBeNull();
        expect(stopped_worker.terminate).toHaveBeenCalledTimes(1);
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'unchecked' });
        act(() => {
            stopped_worker.send({ type: 'longer-check-completed', requestId: first_sent.request.requestId, check: { answer: 'holds' } });
        });
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'unchecked' });

        // 2. Unrelated requestId or wrong worker while a check runs is ignored.
        act(() => latest().runLongerCheck(1));
        const second_sent = longerCheckRequests().at(-1)!;
        const other_worker = workers.find(w => w !== second_sent.worker && !w.terminate.mock.calls.length) as WorkerTransport | undefined;
        act(() => {
            second_sent.worker.send({ type: 'longer-check-completed', requestId: second_sent.request.requestId + 99, check: { answer: 'holds' } });
            other_worker?.send({ type: 'longer-check-completed', requestId: second_sent.request.requestId, check: { answer: 'holds' } });
        });
        expect(latest().longer_check_run?.status).toBe('running');
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'unchecked' });

        // 3. Changing builds (clearResults) stops the running check and leaves saved clock unchecked.
        act(() => latest().clearResults());
        expect(latest().longer_check_run).toBeNull();
        expect(second_sent.worker.terminate).toHaveBeenCalledTimes(1);
        act(() => {
            second_sent.worker.send({ type: 'longer-check-completed', requestId: second_sent.request.requestId, check: { answer: 'holds' } });
        });
        const saved = await store.get(configKeyOf(config));
        expect(saved!.alternatives[1].longer_check).toEqual({ answer: 'unchecked' });

        // 4. Reopen and start check, then validate (preflight of Generate after reload) -> retires check immediately, ignores late reply, and Cancel does not leave Checking stuck.
        await act(() => latest().restoreResultsFor(configKeyOf(config), 'replace'));
        act(() => latest().runLongerCheck(1));
        const preflight_sent = longerCheckRequests().at(-1)!;
        let validation_promise!: Promise<unknown>;
        act(() => { validation_promise = latest().validate(config); });
        expect(preflight_sent.worker.terminate).toHaveBeenCalledTimes(1);
        expect(latest().longer_check_run).toBeNull();
        // A late reply from the retired check worker is ignored while validation is still held.
        act(() => {
            preflight_sent.worker.send({ type: 'longer-check-completed', requestId: preflight_sent.request.requestId, check: { answer: 'holds' } });
        });
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'unchecked' });
        // Starting another manual check while validation is running is refused.
        act(() => latest().runLongerCheck(1));
        expect(latest().longer_check_run).toBeNull();
        // Cancelling validation leaves the clock unchecked and Checking not stuck.
        act(() => latest().cancel());
        await validation_promise;
        expect(latest().longer_check_run).toBeNull();
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'unchecked' });
        expect((await store.get(configKeyOf(config)))!.alternatives[1].longer_check).toEqual({ answer: 'unchecked' });

        // 5. Start check, then Generate directly -> stops check and ignores late reply.
        act(() => latest().runLongerCheck(1));
        const third_sent = longerCheckRequests().at(-1)!;
        finishGeneration(clocks);
        expect(third_sent.worker.terminate).toHaveBeenCalledTimes(1);
        expect(latest().longer_check_run).toBeNull();
        act(() => {
            third_sent.worker.send({ type: 'longer-check-completed', requestId: third_sent.request.requestId, check: { answer: 'holds' } });
        });
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'unchecked' });
    });

    it('keeps no-answer distinct from passed, preserves Axiom table order on none/falls_short, and moves a fallen-short clock down under both models without losing the chosen clock', async () => {
        await initialize();
        // late-stable has fewer wake-ups (100) than prism-best (120) and prism-second (140),
        // but exceeds the output-wait limit (400 > 300). Axiom table_order places late-stable ahead
        // of prism-best and prism-second while preferring output-wait-qualified clocks for recommendation.
        const clocks = [
            pricedClock('axiom-best', 50, axiom_counts, { judged_output_wait: 100 }),
            pricedClock('prism-best', 120, prism_counts, { judged_output_wait: 200 }),
            pricedClock('prism-second', 140, third_counts, { judged_output_wait: 250 }),
            pricedClock('late-stable', 100, third_counts, { judged_output_wait: 400 }),
        ];
        finishGeneration(clocks, config, { answer: 'holds' }, {
            swings: 1,
            window_cycle_ticks: 60,
            output_swing_pass: {
                wait: 300,
                limit: { through_count: 4, wait: 900, swing_ticks: 1200, placement: { belt: 1, tiles: 1, sender: 'a', receiver: 'b', copy: 1, upstream_copy: 1 } },
            },
        } as unknown as ClockAlternativeContext);
        await flush();
        const byId = (id: string) => latest().alternatives.findIndex(clock => clock.id === id);
        const axiomOrderIds = () => rankOrderOf(latest().alternatives, RANKING_MODEL.short_name).map(i => latest().alternatives[i].id);
        const prismOrderIds = () => rankOrderOf(latest().alternatives, PRISM_RANKING_MODEL.short_name).map(i => latest().alternatives[i].id);

        expect(latest().alternatives[byId('prism-best')].outputSwingQualified).toBe(true);
        expect(latest().alternatives[byId('prism-second')].outputSwingQualified).toBe(true);
        expect(latest().alternatives[byId('late-stable')].outputSwingQualified).toBe(false);
        const initial_axiom_order = axiomOrderIds();
        expect(initial_axiom_order.indexOf('late-stable')).toBeLessThan(initial_axiom_order.indexOf('prism-best'));
        expect(initial_axiom_order.indexOf('prism-best')).toBeLessThan(initial_axiom_order.indexOf('prism-second'));

        // Check prism-second -> no answer: kept distinct, never passed, and does NOT reorder stable Axiom rows!
        act(() => latest().runLongerCheck(byId('prism-second')));
        const no_answer_req = longerCheckRequests().at(-1)!;
        act(() => {
            no_answer_req.worker.send({ type: 'longer-check-completed', requestId: no_answer_req.request.requestId, check: { answer: 'none' } });
        });
        expect(latest().alternatives[byId('prism-second')].longer_check).toEqual({ answer: 'none' });
        expect(latest().alternatives[byId('prism-second')].assessment.longer_run).toEqual({ answer: 'none' });
        expect(latest().alternatives[byId('prism-second')].verdict).toBe('stable');
        expect(axiomOrderIds()).toEqual(initial_axiom_order);

        // Explicitly select prism-best under Prism, run longer check -> falls_short.
        const prism_best_idx = byId('prism-best');
        act(() => latest().selectDisplayRankingModel(PRISM_RANKING_MODEL.short_name));
        act(() => latest().selectAlternative(prism_best_idx));
        expect(latest().selected_alternative_index).toBe(prism_best_idx);

        const loss: RatedClockLoss = {
            start: 'full',
            clock_tick: 12,
            output_items_per_window_cycle: 8,
            expected_output_items: 10,
            items_per_second: 8,
            rate_off_target: -2,
        };
        act(() => latest().runLongerCheck(prism_best_idx));
        const fail_req = longerCheckRequests().at(-1)!;
        act(() => {
            fail_req.worker.send({ type: 'longer-check-completed', requestId: fail_req.request.requestId, check: { answer: 'falls_short', loss } });
        });

        // Remains listed as unstable, moves down under both models, chosen clock stays selected,
        // and late-stable stays ahead of prism-second in Axiom table order!
        expect(latest().alternatives[prism_best_idx].verdict).toBe('unstable');
        expect(latest().alternatives[prism_best_idx].longer_check).toEqual({ answer: 'falls_short', loss });
        expect(latest().alternatives[prism_best_idx].outputSwingQualified).toBe(false);
        expect(latest().selected_alternative_index).toBe(prism_best_idx);
        expect(axiomOrderIds().at(-1)).toBe('prism-best');
        expect(axiomOrderIds().indexOf('late-stable')).toBeLessThan(axiomOrderIds().indexOf('prism-second'));
        expect(prismOrderIds().at(-1)).toBe('prism-best');
        // Under Prism, the new first clock has 'none' (not passed), so no Prism recommendation.
        expect(latest().recommended_index).toBeNull();

        // Reload from store: both orders, unstable status, no-answer status, and chosen clock survive!
        rendered.unmount();
        await initialize();
        expect(await act(() => latest().restoreResultsFor(configKeyOf(config), 'load'))).toBe(true);
        expect(latest().alternatives[latest().selected_alternative_index].id).toBe('prism-best');
        expect(latest().alternatives[byId('prism-best')].verdict).toBe('unstable');
        expect(latest().alternatives[byId('prism-best')].longer_check).toEqual({ answer: 'falls_short', loss });
        expect(latest().alternatives[byId('prism-second')].longer_check).toEqual({ answer: 'none' });
        expect(axiomOrderIds().at(-1)).toBe('prism-best');
        expect(axiomOrderIds().indexOf('late-stable')).toBeLessThan(axiomOrderIds().indexOf('prism-second'));
        expect(prismOrderIds().at(-1)).toBe('prism-best');
    });

    it('runs the longer check independently after reload with no active generation state and allows retry after worker failure', async () => {
        await initialize();
        const clocks = [
            pricedClock('axiom-best', 50, axiom_counts),
            pricedClock('prism-best', 120, prism_counts),
        ];
        finishGeneration(clocks);

        // Full unmount and fresh initialize (no active generation or dispatch state).
        rendered.unmount();
        await initialize();
        expect(await act(() => latest().restoreResultsFor(configKeyOf(config), 'load'))).toBe(true);
        act(() => latest().selectDisplayRankingModel(PRISM_RANKING_MODEL.short_name));
        expect(latest().recommended_index).toBeNull();

        // First attempt crashes the worker -> clock stays unchecked and user can retry on a fresh worker.
        act(() => latest().runLongerCheck(1));
        const crashed_req = longerCheckRequests().at(-1)!;
        crashed_req.worker.crash();
        expect(latest().longer_check_run).toMatchObject({ status: 'failed', clock_id: 'prism-best' });
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'unchecked' });

        // Second attempt fails via longer-check-failed -> clock stays unchecked and user can retry.
        act(() => latest().runLongerCheck(1));
        const failed_req = longerCheckRequests().at(-1)!;
        act(() => {
            failed_req.worker.send({ type: 'longer-check-failed', requestId: failed_req.request.requestId, message: 'Simulator error' });
        });
        expect(latest().longer_check_run).toMatchObject({ status: 'failed', clock_id: 'prism-best' });
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'unchecked' });

        // Retry succeeds -> persisted and qualifies Prism Recommended.
        act(() => latest().runLongerCheck(1));
        const retry_req = longerCheckRequests().at(-1)!;
        expect(retry_req.request.requestId).not.toBe(failed_req.request.requestId);
        act(() => {
            retry_req.worker.send({ type: 'longer-check-completed', requestId: retry_req.request.requestId, check: { answer: 'holds' } });
        });
        expect(latest().longer_check_run).toBeNull();
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'holds' });
        expect(latest().recommended_index).toBe(1);

        // Persisted across another reload.
        rendered.unmount();
        await initialize();
        expect(await act(() => latest().restoreResultsFor(configKeyOf(config), 'load'))).toBe(true);
        expect(latest().alternatives[1].longer_check).toEqual({ answer: 'holds' });
    });

    it('preserves concurrent priced-proof and manual longer-check updates in either order and handles single-worker Stop cleanly', async () => {
        const proof_ledger = [
            { part: 'long_run', status: 'sampled', window_cycles: 4 },
            { part: 'recovery', loss: 'none', plan_index: 0, status: 'sampled', window_cycles: 40 },
        ] as const;
        const proved = {
            proof_ledger: [] as const,
            priced_proof: { pilot: 'proved' as const, rerun_ticks: 10, fork_ticks: 20 },
        };
        const loss: RatedClockLoss = {
            start: 'full',
            clock_tick: 12,
            output_items_per_window_cycle: 8,
            expected_output_items: 10,
            items_per_second: 8,
            rate_off_target: -2,
        };
        const makeProofClock = (id: string, wake_ups: number, counts: PrismClockCounts) => {
            const base_clock = pricedClock(id, wake_ups, counts);
            return {
                ...base_clock,
                proofIdentity: { id, clock_sha256: `${id}-sha` },
                assessment: { ...base_clock.assessment, proof_ledger: [...proof_ledger] },
            };
        };

        // Reachable path: Search deeper with a last-step task (`backward-scheduling`). `check-selected`
        // checks Axiom #1 (`axiom-best`), the user selects the unchecked proof-eligible clock
        // (`unchecked-proof`) during the last step so `pick_in_last_step` targets it, and when
        // generation ends `finishRun` posts `priced-proof` for that unchecked clock.
        const finishWithPendingProofOnUnchecked = (clocks: ClockAlternativeView[]) => {
            const liveWorkers = () => workers.filter(worker => worker.terminate.mock.calls.length === 0);
            const last_task = { id: 'backward-scheduling', label: 'Backward Scheduling', only_when_needed: false, runs_last: true as const };
            generate(config, true);
            const planner = liveWorkers().filter(worker => worker.requests('plan').length > 0).at(-1)!;
            const run_id = answerPlan(
                [last_task],
                { signature: 'primary', alternatives: clocks },
                { planner },
            );
            const check_worker = liveWorkers().find(worker => worker.requests('check-selected').some(request => request.runId === run_id));
            if (check_worker) {
                const req = check_worker.requests('check-selected').filter(request => request.runId === run_id).at(-1)!;
                check_worker.send({ type: 'task-completed', runId: run_id, taskId: 'check-selected', run: null, check: { answer: 'holds' }, ticket: req.ticket });
            }
            const unchecked_idx = latest().alternatives.findIndex(c => c.id === 'unchecked-proof');
            act(() => latest().selectAlternative(unchecked_idx));
            finishTask(run_id, last_task.id, null);
            const proof_worker = liveWorkers().find(w => w.requests('priced-proof').some(r => r.runId === run_id))!;
            const proof_req = proof_worker.requests('priced-proof').find(r => r.runId === run_id)!;
            return { run_id, proof_worker, proof_req, unchecked_idx: latest().alternatives.findIndex(c => c.id === 'unchecked-proof') };
        };

        // Case A: priced-proof-completed arrives FIRST while manual longer-check is running on the same unchecked clock.
        await initialize();
        const clocks_a = [
            pricedClock('axiom-best', 50, axiom_counts),
            makeProofClock('unchecked-proof', 80, prism_counts),
        ];
        const case_a = finishWithPendingProofOnUnchecked(clocks_a);
        expect(latest().is_running).toBe(false);
        expect(latest().alternatives[case_a.unchecked_idx].longer_check).toEqual({ answer: 'unchecked' });

        const nextManualRequest = (trigger: () => void) => {
            const seen = new Set(longerCheckRequests().map(item => item.request));
            trigger();
            return longerCheckRequests().find(item => !seen.has(item.request))!;
        };

        // Start manual longer check on the unchecked proof clock (runs on a separate worker).
        const manual_a = nextManualRequest(() => act(() => latest().runLongerCheck(case_a.unchecked_idx)));
        expect(manual_a.worker).not.toBe(case_a.proof_worker);

        // Priced proof completes first, updating assessment & outputIdentity & pick.
        act(() => {
            case_a.proof_worker.send({ type: 'priced-proof-completed', runId: case_a.run_id, identity: case_a.proof_req.identity, proof: proved });
        });
        expect(latest().alternatives[case_a.unchecked_idx].assessment.priced_proof).toEqual(proved.priced_proof);
        expect(latest().longer_check_run?.status).toBe('running');

        // Manual check completes next -> must NOT be discarded!
        act(() => {
            manual_a.worker.send({ type: 'longer-check-completed', requestId: manual_a.request.requestId, check: { answer: 'holds' } });
        });
        expect(latest().longer_check_run).toBeNull();
        expect(latest().alternatives[case_a.unchecked_idx].longer_check).toEqual({ answer: 'holds' });
        expect(latest().alternatives[case_a.unchecked_idx].assessment.priced_proof).toEqual(proved.priced_proof);

        // Reload preserves both proof and manual check outcome.
        await flush();
        rendered.unmount();
        await initialize();
        expect(await act(() => latest().restoreResultsFor(configKeyOf(config), 'load'))).toBe(true);
        const reloaded_a = latest().alternatives.find(c => c.id === 'unchecked-proof')!;
        expect(reloaded_a.longer_check).toEqual({ answer: 'holds' });
        expect(reloaded_a.assessment.priced_proof).toEqual(proved.priced_proof);

        // Case B: opposite order — manual longer-check (falls_short, changing outputIdentity) arrives BEFORE priced-proof-completed.
        const case_b = finishWithPendingProofOnUnchecked(clocks_a);
        const manual_b = nextManualRequest(() => act(() => latest().runLongerCheck(case_b.unchecked_idx)));
        act(() => {
            manual_b.worker.send({ type: 'longer-check-completed', requestId: manual_b.request.requestId, check: { answer: 'falls_short', loss } });
        });
        expect(latest().alternatives[case_b.unchecked_idx].longer_check).toEqual({ answer: 'falls_short', loss });
        expect(latest().alternatives[case_b.unchecked_idx].verdict).toBe('unstable');

        act(() => {
            case_b.proof_worker.send({ type: 'priced-proof-completed', runId: case_b.run_id, identity: case_b.proof_req.identity, proof: proved });
        });
        expect(latest().alternatives[case_b.unchecked_idx].longer_check).toEqual({ answer: 'falls_short', loss });
        expect(latest().alternatives[case_b.unchecked_idx].verdict).toBe('unstable');
        expect(latest().alternatives[case_b.unchecked_idx].assessment.priced_proof).toEqual(proved.priced_proof);

        await flush();
        rendered.unmount();
        await initialize();
        expect(await act(() => latest().restoreResultsFor(configKeyOf(config), 'load'))).toBe(true);
        const reloaded_b = latest().alternatives.find(c => c.id === 'unchecked-proof')!;
        expect(reloaded_b.longer_check).toEqual({ answer: 'falls_short', loss });
        expect(reloaded_b.assessment.priced_proof).toEqual(proved.priced_proof);

        // Case C: single-worker pool — priced-proof and manual check share the one worker, and Stop clears both cleanly.
        const saved_concurrency = navigator.hardwareConcurrency;
        Object.defineProperty(navigator, 'hardwareConcurrency', { value: 1, configurable: true });
        try {
            rendered.unmount();
            await initialize();
            const live_workers = workers.filter(worker => worker.terminate.mock.calls.length === 0);
            expect(live_workers).toHaveLength(1);
            const case_c = finishWithPendingProofOnUnchecked(clocks_a);
            const shared_worker = live_workers[0];
            expect(case_c.proof_worker).toBe(shared_worker);

            const manual_c = nextManualRequest(() => act(() => latest().runLongerCheck(case_c.unchecked_idx)));
            expect(manual_c.worker).toBe(shared_worker);

            act(() => latest().stopLongerCheck());
            expect(shared_worker.terminate).toHaveBeenCalledTimes(1);
            expect(latest().longer_check_run).toBeNull();
            // Late replies from the stopped worker are ignored.
            act(() => {
                shared_worker.send({ type: 'priced-proof-completed', runId: case_c.run_id, identity: case_c.proof_req.identity, proof: proved });
                shared_worker.send({ type: 'longer-check-completed', requestId: manual_c.request.requestId, check: { answer: 'holds' } });
            });
            expect(latest().alternatives[case_c.unchecked_idx].longer_check).toEqual({ answer: 'unchecked' });
            expect(latest().alternatives[case_c.unchecked_idx].assessment.priced_proof).toBeUndefined();

            // Retry on the fresh replacement worker succeeds.
            const retry_c = nextManualRequest(() => act(() => latest().runLongerCheck(case_c.unchecked_idx)));
            expect(retry_c.worker).not.toBe(shared_worker);
            act(() => {
                retry_c.worker.send({ type: 'longer-check-completed', requestId: retry_c.request.requestId, check: { answer: 'holds' } });
            });
            expect(latest().alternatives[case_c.unchecked_idx].longer_check).toEqual({ answer: 'holds' });
        } finally {
            Object.defineProperty(navigator, 'hardwareConcurrency', { value: saved_concurrency, configurable: true });
        }
    });

    it('keeps an implicitly selected clock visible when it falls short while following the model default on later model switch or reload', async () => {
        await initialize();
        const clocks = [
            pricedClock('axiom-best', 50, axiom_counts),
            pricedClock('prism-best', 120, prism_counts),
        ];
        finishGeneration(clocks);
        await flush();

        // Switch to Prism without clicking a clock: prism-best is implicitly selected.
        act(() => latest().selectDisplayRankingModel(PRISM_RANKING_MODEL.short_name));
        expect(latest().selected_alternative_index).toBe(1);

        const loss: RatedClockLoss = {
            start: 'full',
            clock_tick: 12,
            output_items_per_window_cycle: 8,
            expected_output_items: 10,
            items_per_second: 8,
            rate_off_target: -2,
        };
        act(() => latest().runLongerCheck(1));
        const req = longerCheckRequests().at(-1)!;
        act(() => {
            req.worker.send({ type: 'longer-check-completed', requestId: req.request.requestId, check: { answer: 'falls_short', loss } });
        });

        // Stays on the checked clock right after the check so the user sees its unstable outcome.
        expect(latest().selected_alternative_index).toBe(1);
        expect(latest().alternatives[1].verdict).toBe('unstable');

        // Because selection was implicit, switching back to Axiom follows Axiom's top stable clock (axiom-best).
        act(() => latest().selectDisplayRankingModel(RANKING_MODEL.short_name));
        expect(latest().selected_alternative_index).toBe(0);

        // Reload also opens Axiom's top stable clock (axiom-best), with prism-best still unstable and ranked last under both models.
        await flush();
        rendered.unmount();
        await initialize();
        expect(await act(() => latest().restoreResultsFor(configKeyOf(config), 'load'))).toBe(true);
        expect(latest().selected_alternative_index).toBe(0);
        expect(latest().alternatives[1].verdict).toBe('unstable');
        expect(rankOrderOf(latest().alternatives, RANKING_MODEL.short_name)).toEqual([0, 1]);
        expect(rankOrderOf(latest().alternatives, PRISM_RANKING_MODEL.short_name)).toEqual([0, 1]);
    });
});
