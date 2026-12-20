import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ClockAlternativeTask, Config, FindPreviewEntry, LogMessage } from 'clock-generator/browser';
import { ordinaryDispatchInput, advanceOrdinary, canRecommendClock, coordinatedSourcesInputOf, fillsAreObserved, isListedOrdinaryClock, outputSwingListingOf, proofRequested, replaceAlternativeInRuns, reportFill, SHORT_PERIOD_CLOCK_ID, TAKT_WITNESS_MAKER, TIGHTEN_SELECTED_MAKER } from 'clock-generator/light';
import type { ProofIdentity, RepeatedUnitsRecovery, WorkerRequest, WorkerResponse } from '../worker/types';
import { addCoreCounts, totalTicks } from '../worker/coreTally';
import { withRequestStats, withTriedTightening } from '../utils/nerdStats';
import type { PendingChecks } from '../utils/checkThenGenerate';
import { outputIdentity, pickOf, occurrenceOf, recommendedIndexOf } from '../utils/recommendedClock';
import { ordinaryListing } from '../utils/resultsView';
import { proofClocksOf } from "../worker/types";
import { pendingClockName } from '../utils/strategyNames';
import { selectionAfterRun, type KeptPick, type KeptResults, type ShownResults } from '../utils/resultsCache';
import { reuseTask, pendingTicket, recordCrash, settleSlot, acceptPlan, acceptPrimary, acceptTask, endCore, finishFindPreview, generationRequest, queueOf, rankedGeneration, regionInputOf, reusePlan, sameProofIdentity, setProofOwners, skippedSearchesOf, takeCounts, takeFindConfirmation, visibleFindPreviews, withStrategies, withdrawFindPreviews } from './simulationWorkerState';
import type { DeeperSearchSource, Generation, GenerationProgressStore, ResultsView, ValidationState } from './simulationWorkerState';

interface DispatchDeps {
    endRunWithError: (message: string, except?: Worker, recovery?: RepeatedUnitsRecovery) => void;
    results_view_ref: MutableRefObject<ResultsView>;
    generation_ref: MutableRefObject<Generation | null>;
    deeper_source_ref: MutableRefObject<DeeperSearchSource | undefined>;
    user_selection_ref: MutableRefObject<KeptPick>;
    proof_owners_ref: MutableRefObject<WeakMap<ProofIdentity, Worker>>;
    workers_ref: MutableRefObject<Worker[]>;
    finished_proof_ref: MutableRefObject<{ worker: Worker; run_id: number; identity: ProofIdentity; occurrence: string; output: string } | null>;
    progress_store: GenerationProgressStore;
    reportProgress: (generation: Generation, reused?: ClockAlternativeTask) => void;
    publishAlternatives: (generation: Generation, use_merged_windows?: boolean) => void;
    setFindPreviews: Dispatch<SetStateAction<FindPreviewEntry[]>>;
    setIsRunning: Dispatch<SetStateAction<boolean>>;
    updateResults: (patch: Partial<ResultsView>) => void;
    keepShown: (shown: ShownResults) => void;
    keptResultsOf: (generation: Generation, stopped: boolean) => KeptResults;
}

export function dispatchGenerationTasks(deps: DispatchDeps, generation: Generation): void {
    const {
        results_view_ref, generation_ref, deeper_source_ref, user_selection_ref, proof_owners_ref,
        workers_ref, finished_proof_ref, progress_store, reportProgress, publishAlternatives,
        setFindPreviews, setIsRunning, updateResults, keepShown, keptResultsOf,
    } = deps;
    if (generation_ref.current !== generation) return;
    const dispatch = (next_generation: Generation) => dispatchGenerationTasks(deps, next_generation);
    if (!generation.primary_pending && generation.running.size === 0) generation.detail = undefined;
    const startShortPeriod = () => {
        if (generation.short_period_started) return;
        const task = { id: SHORT_PERIOD_CLOCK_ID, label: 'Short-period clock', only_when_needed: false };
        const kept = fillsAreObserved() ? undefined : generation.resume?.short_period;
        if (!generation.idle.length) return;
        if (kept && reuseTask(generation, task, kept)) {
            reportProgress(generation, task);
            publishAlternatives(generation);
            return;
        }
        const worker = generation.idle.pop();
        if (worker === undefined) return;
        generation.short_period_started = true;
        generation.running.set(worker, task);
        worker.postMessage({ type: 'short-period', ...generationRequest(generation, worker, true) } satisfies WorkerRequest);
    };
    const search = generation.search;
    if (!search || !generation.context) return;
    const pass = generation.context.output_swing_pass;
    const issued = (id: string) => search.pending.some(ticket => ticket.id === id);
    const busy = (id: string) => [...generation.running.values()].some(task => task.id === id);

    // A region request must be resolved against the actual recommendation and worker input.
    for (const task of generation.region_last) {
        const ticket = search.pending.find(item => item.id === task.id);
        if (ticket?.kind === 'region-input') advanceOrdinary(search, { kind: 'region', ticket, applicable: regionInputOf(generation) !== null });
    }
    const previous = generation.skipped.length;
    const waiting = generation.waiting.length;
    const queued = new Set(search.queue.map(ticket => ticket.id));
    const omitted = new Set(search.omissions.map(item => item.id));
    generation.skipped = search.omissions.flatMap(item => {
        const task = generation.tasks.find(candidate => candidate.id === item.id);
        return task && item.id !== TIGHTEN_SELECTED_MAKER ? [task] : [];
    });
    generation.region_deferred = search.omissions.some(item => item.status === 'deferred'
        && generation.region_last.some(task => task.id === item.id));
    generation.waiting = generation.waiting.filter(task => !issued(task.id) && !queued.has(task.id) && !omitted.has(task.id));
    if (generation.finding && search.found && !generation.find_note) {
        const found = search.found;
        generation.find_winner = found.winner;
        const smaller = generation.smaller_time_study_slot;
        const compact = found.slot > smaller && !generation.runs[smaller] && !generation.composition_parts[smaller];
        generation.find_note = { slot: { id: found.id, index: found.slot - Number(compact) },
            clock: found.clock, pass: pass?.wait ?? null, labels: found.labels };
    }

    if (issued(TAKT_WITNESS_MAKER) && !generation.tasks.some(task => task.id === TAKT_WITNESS_MAKER)) {
        generation.tasks.push(search.request.witness!);
        generation.runs.push(null);
        generation.not_made.push([]);
    }
    generation.queue = queueOf(generation, generation.tasks.filter(task =>
        task.id !== TIGHTEN_SELECTED_MAKER && issued(task.id) && !busy(task.id)));
    if (previous !== generation.skipped.length || waiting !== generation.waiting.length || issued(TAKT_WITNESS_MAKER)) publishAlternatives(generation);
    if (issued(SHORT_PERIOD_CLOCK_ID)) {
        startShortPeriod();
        if (!issued(SHORT_PERIOD_CLOCK_ID) && generation.short_period_started) {
            dispatch(generation);
            return;
        }
    }
    // A pending worker may release capacity. With no owner left the run cannot progress.
    if (!generation.idle.length && !generation.tickets.size && search.status !== 'complete') {
        deps.endRunWithError('No simulation worker available');
        return;
    }
    if (search.output) {
        generation.output_swing_waits = new Set(search.output.seen);
        if (search.output.report) generation.output_swing_report = search.output.report;
        if (search.status === 'next-pass') {
            const next = search.output.next;
            const worker = generation.idle.pop();
            if (!worker) return;
            const listing = pass!.listing ?? outputSwingListingOf(generation.context);
            generation.primary_pending = true;
            generation.context = null;
            generation.completed = 0;
            generation.done.clear();
            generation.composition_parts = [];
            generation.skipped = [];
            generation.region_deferred = false;
            withdrawFindPreviews(generation, 'replaced');
            setFindPreviews(visibleFindPreviews(generation));
            generation.find_pass++;
            generation.find_note = undefined;
            generation.find_winner = undefined;
            user_selection_ref.current = null;
            generation.task_assessments.clear();
            generation.reused_pass = undefined;
            generation.plan_wait = next;
            generation.plan_listing = listing;
            if (reusePlan(generation, reportProgress)) {
                generation.idle.push(worker);
                publishAlternatives(generation);
                dispatch(generation);
                return;
            }
            generation.planner = worker;
            worker.postMessage({ type: 'plan', ...generationRequest(generation, worker, true),
                outputSwingWait: next, outputSwingListing: listing,
                findPreviewPass: generation.find_pass } satisfies WorkerRequest);
            reportProgress(generation);
            return;
        }
    }
    if (issued(TIGHTEN_SELECTED_MAKER) && !busy(TIGHTEN_SELECTED_MAKER)) {
        const ticket = pendingTicket(generation, TIGHTEN_SELECTED_MAKER);
        const combined = rankedGeneration(generation);
        generation.tightening_target = combined.alternatives[combined.selected_index];
        const task = { id: ticket.id, label: 'Tighten enable windows', only_when_needed: false };
        const worker = generation.idle.pop();
        if (!worker) return;
        generation.tasks.push(task);
        generation.running.set(worker, task);
        worker.postMessage({ type: 'tighten-selected', ...generationRequest(generation, worker),
            input: ticket.input! } satisfies WorkerRequest);
    }
    while (generation.idle.length > 0 && generation.queue.length > 0) {
        const task = generation.queue[0]!;
        const input = ordinaryDispatchInput(search, pendingTicket(generation, task.id));
        const { listed_ids, find_context, confirmation_cut: cut } = input;
        const assessment = {
            assessedSignatures: input.assessed_signatures,
            ...(listed_ids && { listedIds: listed_ids }),
            ...(cut && { confirmationCut: { incumbent: cut.incumbent, stableSignatures: cut.stable_signatures } }),
            ...(input.smaller_time_study_allowance && { smallerTimeStudyAllowance: input.smaller_time_study_allowance }),
        };
        const assessed_signatures = assessment.assessedSignatures;
        if (task.id === TAKT_WITNESS_MAKER) {
            generation.queue.shift();
            const worker = generation.idle.pop()!;
            generation.running.set(worker, task);
            worker.postMessage({ type: 'takt-witness', ...generationRequest(generation, worker),
                ...(generation.find_confirmed.size === 0 && { findPreviewPass: generation.find_pass }),
                assessedSignatures: assessed_signatures } satisfies WorkerRequest);
            continue;
        }
        const kept = generation.reused_pass?.tasks.get(task.id);
        if (!fillsAreObserved() && !task.fallback && !task.coordinated_sources && !task.region_layer && kept
            && reuseTask(generation, task, kept.response, assessment, kept.assessment, kept.find_confirmation)) {
            generation.queue.shift();
            reportProgress(generation, task);
            generation.done.add(task.id);
            generation.completed++;
            publishAlternatives(generation);
            dispatch(generation);
            return;
        }
        generation.queue.shift();
        if (generation.capture !== undefined) generation.task_assessments.set(task.id, assessment);
        const worker = generation.idle.pop()!;
        generation.running.set(worker, task);
        worker.postMessage({
            type: 'task',
            ...generationRequest(generation, worker, !task.fallback && !task.coordinated_sources && !task.region_layer),
            context: generation.context!,
            taskId: task.id,
            ...(generation.finding && { finding: true }),
            ...(generation.find_confirmed.size === 0 && { findPreviewPass: generation.find_pass }),
            ...assessment,
            ...(find_context && { findContext: find_context }),
            ...(task.coordinated_sources === true && { coordinatedSources: coordinatedSourcesInputOf(generation.runs.map(withStrategies),
                (({ alternatives, order }) => order.map(index => alternatives[index].id))(rankedGeneration(generation)), generation.composition_parts) }),
            ...(task.region_layer === true && { regionLayer: regionInputOf(generation)! }),
        } satisfies WorkerRequest);
    }
    if (search.status !== 'complete' || generation.tickets.size > 0 || generation.running.size > 0 || generation.queue.length > 0 || generation.primary_pending) {
        reportProgress(generation);
        return;
    }
    if (!search.result || !generation.attempt?.finish(search.result)) {
        deps.endRunWithError('Inconsistent generation result');
        return;
    }
    generation_ref.current = null;
    const deferred = generation.finding ? search.omissions
        .filter(item => item.status === 'deferred' && item.id !== TIGHTEN_SELECTED_MAKER).map(item => item.id) : [];
    if (generation.finding) updateResults({ find_note: generation.find_note ?? null, deferred_find: deferred });
    deeper_source_ref.current = deferred.length > 0 || skippedSearchesOf(generation).length > 0 ? generation.capture : undefined;
    progress_store.set(null);
    setIsRunning(false);
    if (generation.assumptions) {
        generation.assumptions = { ...generation.assumptions, complete: true };
        updateResults({ generation_assumptions: generation.assumptions });
    }
    // A completed generation always opens its new recommendation, including after inspecting a clock mid-run.
    publishAlternatives(generation, true);
    withdrawFindPreviews(generation, 'dropped');
    setFindPreviews([]);
    const made = results_view_ref.current.alternatives;
    user_selection_ref.current = null;
    const recommended = pass === undefined ? recommendedIndexOf(made) : search.result!.display ?? recommendedIndexOf(made);
    const picked = selectionAfterRun(made, null, recommended).index;
    updateResults({ pick_gone: null, selected_alternative_index: picked });
    keepShown({ results: keptResultsOf(generation, false), pick: null });
    const selected = made[picked];
    const identity = selected?.id !== SHORT_PERIOD_CLOCK_ID && proofRequested(generation.config, {}) ? selected?.proofIdentity : undefined;
    const owner = identity === undefined ? undefined : proof_owners_ref.current.get(identity);
    const recipes = identity === undefined ? undefined : generation.reused_proofs.get(identity);
    const ledger = selected?.assessment.proof_ledger;
    const replay = recipes !== undefined && ledger !== undefined ? { ledger, recipes } : undefined;
    const proof_worker = owner ?? (replay === undefined ? undefined : workers_ref.current[0]);
    endCore(generation, workers_ref.current, 'done', owner);
    if (identity !== undefined && proof_worker !== undefined) {
        finished_proof_ref.current = { worker: proof_worker, run_id: generation.run_id, identity, occurrence: occurrenceOf(selected)!, output: outputIdentity(selected) };
        proof_worker.postMessage({ type: 'priced-proof', runId: generation.run_id, identity, ...(replay !== undefined && { replay }) } satisfies WorkerRequest);
    }
    // publishAlternatives just recorded recommendationOf the final merged listing, even on resume.
    if (generation.onQualifiedCompletion && picked === results_view_ref.current.recommendation
        && selected?.qualification?.qualifies && selected.qualification.failed_clause === undefined
        && selected.verdict === 'stable' && canRecommendClock(selected.id) && isListedOrdinaryClock(selected)
        && selected.outputSwingQualified !== false && (pass === undefined || selected.outputSwingQualified === true)) {
        generation.onQualifiedCompletion(selected);
    }
}

interface ResponseDeps extends DispatchDeps {
    run_id_ref: MutableRefObject<number>;
    shown_ref: MutableRefObject<ShownResults | null>;
    validation_ref: MutableRefObject<{ request_id: number; config: Config } | null>;
    check_running_ref: MutableRefObject<boolean>;
    pending_checks: PendingChecks;
    setValidation: Dispatch<SetStateAction<ValidationState>>;
    setError: Dispatch<SetStateAction<string | null>>;
    setErrorRecovery: Dispatch<SetStateAction<RepeatedUnitsRecovery | null>>;
    setLogs: Dispatch<SetStateAction<LogMessage[]>>;
    dispatchTasks: (generation: Generation) => void;
}

// Even an error or a progress message must belong to the current dispatch.
// Plan and primary are two ordered replies to the same request.
function ownsReply(fail: (message: string) => void, generation: Generation, worker: Worker, response: WorkerResponse & { ticket?: import('../worker/types').DispatchTicket }): boolean {
    const active = generation.tickets.get(worker);
    const got = response.ticket;
    if (!active || !got) return false;
    const expected = active.ticket;
    const dispatch = expected.dispatch;
    if (dispatch === undefined || got.dispatch !== dispatch) return false;
    if (got.run !== expected.run || got.stage !== expected.stage || got.attempt !== expected.attempt
        || got.pass !== expected.pass || got.slot !== expected.slot || got.try !== expected.try || got.id !== expected.id || got.kind !== expected.kind) return false;
    if ((expected.id !== 'primary' || active.planned) && (!generation.search
        || !advanceOrdinary(generation.search, { kind: 'preview', ticket: got }))) return false;
    switch (response.type) {
        case 'planned':
            if (worker !== generation.planner || active.planned) return false;
            active.planned = true;
            return true;
        case 'primary-completed':
            if (worker !== generation.planner || !active.planned) return false;
            break;
        case 'short-period-completed':
            if (expected.id !== SHORT_PERIOD_CLOCK_ID) return false;
            break;
        case 'task-completed':
            if (response.taskId !== expected.id || expected.id === SHORT_PERIOD_CLOCK_ID || worker === generation.planner) return false;
            break;
        case 'core-counts': {
            if (generation.counted.has(worker)) return false;
            if (!generation.attempt?.count(dispatch, response.work)) return false;
            const ticks = response.counts.ticks;
            if (ticks && (![ticks.prepare, ticks.warm_up, ticks.judged].every(n => Number.isSafeInteger(n) && n >= 0)
                || !Number.isSafeInteger(totalTicks(ticks) + totalTicks(generation.core.ticks)))) {
                generation.attempt.inconsistent = true;
                return false;
            }
            if (response.inconsistent) generation.attempt.inconsistent = true;
            return true;
        }
        case 'error':
            recordCrash(generation, worker, response.message);
            break;
        default:
            return true;
    }
    if (response.type !== 'error') {
        const counts = generation.counted.get(worker);
        const run = response.type === 'primary-completed' ? response.primary : response.run;
        const task = response.type === 'task-completed' ? response : undefined;
        if (run !== undefined && ![run, task?.smallerTimeStudy?.run ?? null].flatMap(proofClocksOf).every(ordinaryListing)) {
            fail('Unexpected clock in an ordinary search');
            return false;
        }
        if (run === undefined || !generation.search || !settleSlot(generation.search, expected.id, run, counts, task?.smallerTimeStudy, false,
            task?.smallerTimeStudyAllowance)) return false;
    }
    generation.tickets.delete(worker);
    return true;
}

export function handleWorkerResponse(deps: ResponseDeps, worker: Worker, response: WorkerResponse): void {
    const {
        finished_proof_ref, run_id_ref, results_view_ref, updateResults, shown_ref, keepShown,
        validation_ref, check_running_ref, setValidation, pending_checks, generation_ref,
        setError, setErrorRecovery, setFindPreviews, setLogs, reportProgress, workers_ref,
        dispatchTasks, publishAlternatives, proof_owners_ref, endRunWithError,
    } = deps;
    if (response.type === 'priced-proof-completed') {
        const finished = finished_proof_ref.current;
        if (finished?.worker !== worker || finished.run_id !== response.runId || run_id_ref.current !== response.runId
            || !sameProofIdentity(finished.identity, response.identity)) return;
        finished_proof_ref.current = null;
        const view = results_view_ref.current;
        const index = view.selected_alternative_index;
        const clock = view.alternatives[index];
        if (response.proof === undefined || !sameProofIdentity(clock?.proofIdentity, finished.identity)
            || occurrenceOf(clock) !== finished.occurrence || outputIdentity(clock) !== finished.output) return;
        const alternatives = [...view.alternatives];
        alternatives[index] = { ...clock, assessment: { ...clock.assessment, ...response.proof } };
        updateResults({ alternatives });
        const shown = shown_ref.current;
        if (shown?.results.alternatives === view.alternatives) {
            const prior = shown.pick as ReturnType<typeof pickOf> | null;
            const pick = prior && prior.occurrence === finished.occurrence && prior.output === finished.output
                ? pickOf(alternatives[index], prior.label) : null;
            deps.user_selection_ref.current = pick;
            keepShown({ pick, results: { ...shown.results, alternatives } });
        }
        return;
    }
    if (response.type === 'validated' || response.type === 'validation-failed') {
        const requested = validation_ref.current;
        if (check_running_ref.current && requested && requested.request_id === response.requestId) {
            check_running_ref.current = false;
            setValidation(response.type === 'validated'
                ? { status: 'valid', config: requested.config, validation: response.validation, ...(response.recovery && { recovery: response.recovery }) }
                : { status: 'invalid', config: requested.config, message: response.message, recovery: response.recovery, diagnostics: response.diagnostics,
                    ...(response.internal ? { crashed: true, internal: response.internal } : {}) });
            pending_checks.settle(response.requestId, response.type === 'validated'
                ? { kind: 'valid', validation: response.validation }
                : { kind: 'invalid', message: response.message, recovery: response.recovery });
        }
        return;
    }
    // queries go to the query worker (see askEngine), not to the pool
    if (response.type === 'answer' || response.type === 'query-failed') {
        return;
    }
    const generation = generation_ref.current;
    if (response.type !== 'initialized' && response.runId !== undefined
        && (!generation || response.runId !== generation.run_id || !ownsReply(endRunWithError, generation, worker, response))) return;
    // what the core did in a plan or task, posted just before its result; one of a generation that ended counts nowhere
    if (response.type === 'core-counts') {
        if (generation?.core !== undefined && response.runId === generation.run_id) {
            addCoreCounts(generation.core, response.counts);
            generation.counted.set(worker, response.counts);
        }
        return;
    }
    if (response.type === 'initialized' || !generation || response.runId !== generation.run_id) {
        if (!generation && response.type === 'error' && response.runId === undefined) {
            setError(response.message);
            setErrorRecovery(null);
        }
        return;
    }
    switch (response.type) {
        case 'find-preview': {
            const { preview } = response;
            const expected = generation.running.get(worker)?.id ?? (worker === generation.planner ? 'primary' : undefined);
            if (preview.id.pass !== generation.find_pass || preview.id.task !== expected) break;
            if (preview.type === 'promoted') {
                const promotions = generation.find_promotions.get(worker) ?? [];
                promotions.push(preview);
                generation.find_promotions.set(worker, promotions);
            } else if (preview.type !== 'issued' || generation.find_confirmed.size === 0) {
                generation.find_previews.accept(preview);
                setFindPreviews(visibleFindPreviews(generation));
            }
            break;
        }
        case 'find-confirmed': {
            const { clock } = response.confirmation;
            generation.find_confirmed.add(clock);
            if (generation.capture !== undefined) generation.find_confirmations_by_worker.set(worker, clock);
            break;
        }
        case 'fill-report':
            reportFill(response.report);
            break;
        case 'log':
            setLogs(previous => [...previous, ...response.messages]);
            break;
        case 'progress': {
            const task = generation.running.get(worker);
            const label = task ? pendingClockName(task) : undefined;
            generation.detail = label ? `${label}: ${response.detail}` : response.detail;
            reportProgress(generation);
            break;
        }
        case 'planned': {
            try {
                acceptPlan(generation, response);
            } catch (error) {
                endRunWithError(error instanceof Error ? error.message : String(error));
                return;
            }
            generation.capture?.passes.set(generation.plan_wait, { stream_logs: generation.stream_logs, listing: generation.plan_listing, planned: structuredClone(response),
                tasks: new Map(), confirmed_signatures: new Set() });
            // the planning worker goes on with the primary alternative
            generation.idle = workers_ref.current.filter(it => it !== worker);
            dispatchTasks(generation);
            break;
        }
        case 'short-period-completed': {
            const counts = takeCounts(generation, worker);
            withRequestStats(response.run, counts);
            if (response.ticket) {
                delete response.proofReplays;
                for (const clock of proofClocksOf(response.run)) delete clock.proofIdentity;
            }
            if (generation.capture !== undefined) generation.capture.short_period = structuredClone(response);
            generation.short_run = response.run;
            generation.running.delete(worker);
            generation.idle.push(worker);
            publishAlternatives(generation);
            dispatchTasks(generation);
            break;
        }
        case 'primary-completed': {
            setProofOwners(proof_owners_ref.current, worker, response.primary);
            const counts = takeCounts(generation, worker);
            withRequestStats(response.primary, counts, { planning: true });
            const find_confirmation = takeFindConfirmation(generation, worker, [response.primary]);
            const kept = generation.capture?.passes.get(generation.plan_wait);
            if (kept !== undefined) kept.primary = { response: structuredClone(response), find_confirmation };
            acceptPrimary(generation, response);
            finishFindPreview(generation, worker, [response.primary]);
            generation.idle.push(worker);
            publishAlternatives(generation);
            dispatchTasks(generation);
            break;
        }
        case 'task-completed': {
            const task_runs = [response.run, response.smallerTimeStudy?.run ?? null];
            task_runs.forEach(run => setProofOwners(proof_owners_ref.current, worker, run));
            const counts = takeCounts(generation, worker);
            const find_confirmation = takeFindConfirmation(generation, worker, task_runs);
            if (response.taskId === TIGHTEN_SELECTED_MAKER) {
                const selected = generation.tightening_target;
                generation.tightening_target = undefined;
                const runs = response.run === null ? generation.runs : replaceAlternativeInRuns(generation.runs, response.run, selected);
                if (runs !== generation.runs) {
                    withRequestStats(response.run, counts, { tightening: true }, selected?.madeBy);
                    generation.runs = runs;
                } else {
                    // a tightening that found no change, or one not taken: its work stays on the clock it was tried on
                    withTriedTightening(selected, counts);
                }
            } else {
                task_runs.forEach(run => withRequestStats(run, counts));
                const assessment = generation.task_assessments.get(response.taskId);
                if (assessment !== undefined) generation.capture?.passes.get(generation.plan_wait)?.tasks.set(response.taskId,
                    { assessment, response: structuredClone(response), find_confirmation });
                acceptTask(generation, response);
                finishFindPreview(generation, worker, task_runs);
            }
            generation.running.delete(worker);
            generation.idle.push(worker);
            generation.completed++;
            generation.done.add(response.taskId);
            publishAlternatives(generation);
            dispatchTasks(generation);
            break;
        }
        case 'error':
            console.error('Simulation error:', response.message, response.stack);
            // the other tasks of the run are thrown away: their workers stop now, not when they are done
            endRunWithError(response.message, worker, response.recovery);
            break;
    }
}
