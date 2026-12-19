import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ClockAlternativeTask, Config, FindPreviewEntry, LogMessage } from 'clock-generator/browser';
import { canRecommendClock, findContextOf, SMALLER_TIME_STUDY_MAKER, recommendationOf, coordinatedSourcesInputOf, fillsAreObserved, isListedOrdinaryClock, mergedWindowReplacementOf, nextOutputSwingPass, outputSwingListingOf, outputSwingRanking, proofRequested, qualifiesAtOutputWait, regionSearchIsNeeded, replaceAlternativeInRuns, reportFill, confirmationIncumbent, nothingQualifies, searchesToRun, SHORT_PERIOD_CLOCK_ID, stableClockOnOffer, TAKT_WITNESS_MAKER, taktWitnessTaskOf, TIGHTEN_SELECTED_MAKER, tightenSelectedTaskOf } from 'clock-generator/light';
import type { ClockAlternativeView, ProofIdentity, RepeatedUnitsRecovery, WorkerRequest, WorkerResponse } from '../worker/types';
import { addCoreCounts } from '../worker/coreTally';
import { withRequestStats, withTriedTightening } from '../utils/nerdStats';
import type { PendingChecks } from '../utils/checkThenGenerate';
import { recommendedIndexOf } from '../utils/recommendedClock';
import { pendingClockName } from '../utils/strategyNames';
import { selectionAfterRun, type KeptPick, type KeptResults, type ShownResults } from '../utils/resultsCache';
import { acceptPlan, acceptPrimary, acceptTask, confirmationCutFor, endCore, finishFindPreview, generationRequest, listedIdsOf, queueOf, rankedGeneration, rebaseReusedRun, regionInputOf, rememberReusedProofs, restoreFindConfirmation, reusePlan, runSlotOf, sameProofIdentity, sameSmallerTimeStudyAllowance, setDeeperOverrides, setProofOwners, signatureForDeeperSearch, signaturesOf, skippedSearchesOf, takeCounts, takeFindConfirmation, visibleFindPreviews, withStrategies, withdrawFindPreviews } from './simulationWorkerState';
import type { DeeperSearchSource, Generation, GenerationProgressStore, ResultsView, TaskAssessment, ValidationState } from './simulationWorkerState';

interface DispatchDeps {
    results_view_ref: MutableRefObject<ResultsView>;
    generation_ref: MutableRefObject<Generation | null>;
    deeper_source_ref: MutableRefObject<DeeperSearchSource | undefined>;
    user_selection_ref: MutableRefObject<KeptPick>;
    proof_owners_ref: MutableRefObject<WeakMap<ProofIdentity, Worker>>;
    workers_ref: MutableRefObject<Worker[]>;
    finished_proof_ref: MutableRefObject<{ worker: Worker; run_id: number; identity: ProofIdentity } | null>;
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
    const dispatch = (next_generation: Generation) => dispatchGenerationTasks(deps, next_generation);
    if (!generation.primary_pending && generation.running.size === 0) generation.detail = undefined;
    const startShortPeriod = () => {
        if (generation.short_period_started) return;
        const task = { id: SHORT_PERIOD_CLOCK_ID, label: 'Short-period clock', only_when_needed: false };
        const kept = fillsAreObserved() ? undefined : generation.resume?.short_period;
        if (kept !== undefined) {
            // The ordinary clock triggers the short attempt, but the worker only uses the build config.
            reportProgress(generation, task);
            generation.short_period_started = true;
            const saved = structuredClone(kept);
            rememberReusedProofs(generation, [saved.run], saved.proofReplays);
            generation.short_period_clock = saved.run?.alternatives[0];
            if (generation.short_period_clock !== undefined) setDeeperOverrides(generation.short_period_clock);
            publishAlternatives(generation);
            return;
        }
        const worker = generation.idle.pop();
        if (worker === undefined) return;
        generation.short_period_started = true;
        generation.running.set(worker, task);
        worker.postMessage({ type: 'short-period', ...generationRequest(generation, true) } satisfies WorkerRequest);
    };
    if (!generation.short_period_started && results_view_ref.current.alternatives.some(isListedOrdinaryClock)) {
        startShortPeriod();
    }
    const pass = generation.context?.output_swing_pass;
    const ranking = (clock: ClockAlternativeView) => outputSwingRanking(clock, pass);
    if (generation.finding && !generation.primary_pending && !generation.find_note) {
        const listed = rankedGeneration(generation, true);
        const pick = recommendationOf(listed);
        if (pick !== null) {
            const clock = listed.alternatives[pick];
            const last = [...generation.done].at(-1) ?? 'primary';
            // A worker returns the smaller trial with its parent. Node appends a slot only when the trial made a run or parts.
            const smaller = generation.smaller_time_study_slot;
            const child = generation.runs[smaller];
            const id = last === 'derived' && child ? SMALLER_TIME_STUDY_MAKER : last;
            const slot = id === 'primary' ? 0 : id === SMALLER_TIME_STUDY_MAKER ? smaller : runSlotOf(generation, id);
            const index = slot > smaller && !child && !generation.composition_parts[smaller] ? slot - 1 : slot;
            generation.find_note = { slot: { id, index },
                clock: clock.id, pass: pass?.wait ?? null, labels: clock.qualification!.labels };
            generation.skipped.push(...generation.queue, ...generation.waiting, ...generation.last);
            generation.region_deferred = generation.region_last.length > 0 && regionInputOf(generation) !== null;
            if (generation.region_deferred) generation.skipped.push(...generation.region_last);
            generation.queue = [];
            generation.waiting = [];
            generation.last = [];
            generation.region_last = [];
        }
    }
    // The short attempt depends only on the build. Its reply cannot change ordinary task aliases or order.
    const ordinaryIdle = () => generation.running.size === 0 || (generation.finding && !generation.resume
        && [...generation.running.values()].every(task => task.id === SHORT_PERIOD_CLOCK_ID));
    while (generation.waiting.length > 0 && generation.queue.length === 0 && ordinaryIdle() && !generation.primary_pending) {
        // every clock made before them is in: first the deferred lower output swing counts when no stable clock with
        // counted wake-ups is on offer, then the searches when none can be selected as stable or those that can still
        // improve on the stable one (searchesToRun), then the fallbacks (a clock for another belt than the config's)
        // when still none can; last the swing counts whose wake-ups the long run cannot count, when no stable clock
        // with counted wake-ups is on offer (the engine's wakeLessFallbacksToRun)
        const deferred_lower = generation.waiting.filter(task => task.deferred_lower_swings === true);
        const searches = generation.waiting.filter(task => !task.fallback && task.deferred_lower_swings !== true);
        const fallbacks = generation.waiting.filter(task => task.fallback === true && task.wake_less_fallback !== true);
        const stage = deferred_lower.length > 0 ? deferred_lower : searches.length > 0 ? searches : fallbacks.length > 0 ? fallbacks : generation.waiting;
        generation.waiting = generation.waiting.filter(task => !stage.includes(task));
        const run = deferred_lower.length > 0 ? (stableClockOnOffer(generation.runs, ranking) === undefined ? stage : [])
            : searches.length > 0 ? searchesToRun(generation.runs, ranking, stage, generation.context!.window_cycle_ticks)
            : fallbacks.length > 0 ? (nothingQualifies(generation.runs, ranking) ? stage : [])
            : stableClockOnOffer(generation.runs, ranking) === undefined ? stage : [];
        // the searches are cut against the stable clock on offer when that stage starts, whatever order they finish in (none for deferred counts or fallbacks)
        generation.incumbent = deferred_lower.length === 0 && searches.length > 0 ? confirmationIncumbent(generation.runs, ranking) : undefined;
        generation.queue = queueOf(generation, run);
        generation.skipped = [...generation.skipped, ...stage.filter(task => !run.includes(task))];
        publishAlternatives(generation);
    }
    // the per-branch clock, once every other clock is in: from their parts, on the window cycle of the one they recommend; with no
    // clock to start from it is not made
    if (generation.last.length > 0 && generation.waiting.length === 0 && generation.queue.length === 0 && ordinaryIdle()
        && !generation.primary_pending) {
        const combined = rankedGeneration(generation);
        const last = generation.last;
        generation.last = [];
        if (combined.alternatives.length > 0) generation.queue = last;
        else if (!generation.finding) generation.skipped = [...generation.skipped, ...last];
    }
    // then the region step, once the per-branch clock is in: from the clock every run before it recommends
    if (generation.region_last.length > 0 && generation.last.length === 0 && generation.waiting.length === 0 && generation.queue.length === 0
        && ordinaryIdle() && !generation.primary_pending) {
        const last = generation.region_last;
        generation.region_last = [];
        const applicable = regionInputOf(generation) !== null;
        generation.region_deferred = applicable && !regionSearchIsNeeded(generation.runs, ranking, generation.searched_deeper);
        if (applicable && !generation.region_deferred) generation.queue = last;
        else if (!generation.finding || generation.region_deferred) generation.skipped = [...generation.skipped, ...last];
    }
    if (generation_ref.current === generation && generation.context !== null && !generation.primary_pending
        && generation.running.size === 0 && generation.queue.length === 0 && generation.waiting.length === 0
        && generation.last.length === 0 && generation.region_last.length === 0 && !generation.done.has(TIGHTEN_SELECTED_MAKER)) {
        const shipped = rankedGeneration(generation);
        const witness = generation.find_note || generation.done.has(TAKT_WITNESS_MAKER) ? null : taktWitnessTaskOf(generation.config, shipped.alternatives);
        if (witness !== null) {
            generation.tasks = [...generation.tasks, witness];
            generation.runs.push(null);
            generation.not_made.push([]);
            generation.queue.push(witness);
            publishAlternatives(generation);
        } else {
            if (pass !== undefined) {
                for (const count of generation.context.output_swing_skipped ?? []) generation.output_swing_skipped.add(count);
                if (!shipped.alternatives.some(clock => qualifiesAtOutputWait(clock, pass.wait))) {
                    const next = nextOutputSwingPass(pass, shipped.alternatives, generation.output_swing_waits);
                    const worker = generation.idle.pop();
                    if (worker !== undefined) {
                        if (next === null) generation.output_swing_report = { wait: null, skipped: [], placement: pass.limit.placement };
                        const listing = pass.listing ?? outputSwingListingOf(generation.context);
                        generation.primary_pending = true;
                        generation.context = null;
                        generation.completed = 0;
                        generation.done.clear();
                        generation.composition_parts = [];
                        generation.skipped = [];
                        generation.region_deferred = false;
                        generation.incumbent = undefined;
                        withdrawFindPreviews(generation, 'replaced');
                        setFindPreviews(visibleFindPreviews(generation));
                        generation.find_pass++;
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
                        worker.postMessage({ type: 'plan', ...generationRequest(generation, true),
                            outputSwingWait: next, outputSwingListing: listing,
                            findPreviewPass: generation.find_pass } satisfies WorkerRequest);
                        reportProgress(generation);
                        return;
                    }
                } else {
                    generation.output_swing_report = { wait: pass.wait, skipped: [...generation.output_swing_skipped].sort((a, b) => a - b),
                        placement: pass.limit.placement };
                }
            }
            generation.done.add(TIGHTEN_SELECTED_MAKER);
            const selected = shipped.alternatives[shipped.selected_index];
            const merged = selected === undefined ? undefined : mergedWindowReplacementOf(generation.runs, selected);
            const task = generation.finding || generation.searched_deeper ? null : tightenSelectedTaskOf(selected, merged?.windowMergeCost);
            const worker = task === null ? undefined : generation.idle.pop();
            if (task !== null && worker !== undefined) {
                generation.tasks = [...generation.tasks, task];
                generation.running.set(worker, task);
                worker.postMessage({ type: 'tighten-selected', ...generationRequest(generation),
                    input: { ...task.input, output_swing_wait: pass?.wait } } satisfies WorkerRequest);
            }
        }
    }
    while (generation.idle.length > 0 && generation.queue.length > 0
        && ((!generation.resume && !generation.finding) || (!generation.primary_pending && ordinaryIdle()))) {
        const task = generation.queue.shift()!;
        if (task.id === TAKT_WITNESS_MAKER) {
            const worker = generation.idle.pop()!;
            generation.running.set(worker, task);
            worker.postMessage({ type: 'takt-witness', ...generationRequest(generation),
                ...(generation.find_confirmed.size === 0 && { findPreviewPass: generation.find_pass }),
                assessedSignatures: [...new Set([...generation.assessed_signatures,
                    ...generation.runs.flatMap(run => run === null ? [] : signaturesOf(run))])] } satisfies WorkerRequest);
            continue;
        }
        const before = generation.finding ? generation.runs : generation.runs.slice(0, runSlotOf(generation, task.id));
        // An earlier display entry can replace this task only after it has replied.
        const assessed_signatures = [...new Set([...generation.assessed_signatures,
            ...before.flatMap(run => task.coordinated_sources === true || task.region_layer === true ? (run === null ? [] : signaturesOf(run)) : run?.alternatives.length ? [run.signature] : [])])];
        const assessment: TaskAssessment = {
            assessedSignatures: assessed_signatures,
            ...confirmationCutFor(generation, task, before),
            ...(task.id === 'derived' && generation.smaller_time_study_allowance !== undefined && {
                smallerTimeStudyAllowance: generation.smaller_time_study_allowance,
            }),
        };
        const kept = generation.reused_pass?.tasks.get(task.id);
        const previous_signatures = kept?.assessment.assessedSignatures;
        if (!fillsAreObserved() && !task.fallback && !task.coordinated_sources && !task.region_layer && kept !== undefined
            && kept.assessment.confirmationCut === undefined && assessment.confirmationCut === undefined
            && sameSmallerTimeStudyAllowance(kept.assessment.smallerTimeStudyAllowance, assessment.smallerTimeStudyAllowance)
            && previous_signatures?.length === assessed_signatures.length
            && previous_signatures.every((signature, index) => signatureForDeeperSearch(generation, signature) === assessed_signatures[index])) {
            reportProgress(generation, task);
            const response = structuredClone(kept.response);
            restoreFindConfirmation(generation, response.run, kept.find_confirmation);
            restoreFindConfirmation(generation, response.smallerTimeStudy?.run ?? null, kept.find_confirmation);
            rebaseReusedRun(generation, response.run);
            rebaseReusedRun(generation, response.smallerTimeStudy?.run ?? null);
            rememberReusedProofs(generation, [response.run, response.smallerTimeStudy?.run ?? null], response.proofReplays);
            acceptTask(generation, response);
            generation.done.add(task.id);
            generation.completed++;
            publishAlternatives(generation);
            if (generation.queue.length === 0) {
                dispatch(generation);
                return;
            }
            continue;
        }
        if (generation.capture !== undefined) generation.task_assessments.set(task.id, assessment);
        const worker = generation.idle.pop()!;
        generation.running.set(worker, task);
        const listed_ids = task.id === 'derived' ? [...new Set(before.flatMap(listedIdsOf))] : [];
        worker.postMessage({
            type: 'task',
            ...generationRequest(generation, !task.fallback && !task.coordinated_sources && !task.region_layer),
            context: generation.context!,
            taskId: task.id,
            ...(generation.finding && { finding: true }),
            ...(generation.find_confirmed.size === 0 && { findPreviewPass: generation.find_pass }),
            ...assessment,
            ...(generation.finding && task.id === 'derived' && { findContext: findContextOf(before, runSlotOf(generation, task.id)) }),
            ...(listed_ids.length > 0 && { listedIds: listed_ids }),
            ...(task.coordinated_sources === true && { coordinatedSources: coordinatedSourcesInputOf(generation.runs.map(withStrategies),
                (({ alternatives, order }) => order.map(index => alternatives[index].id))(rankedGeneration(generation)), generation.composition_parts) }),
            ...(task.region_layer === true && { regionLayer: regionInputOf(generation)! }),
        } satisfies WorkerRequest);
    }
    // Start the short attempt at the end if it hasn't started yet. No clock with enable windows may have
    // arrived, or all workers may have been busy when one arrived.
    if (generation.running.size === 0 && generation.queue.length === 0 && !generation.primary_pending) startShortPeriod();
    if (generation.running.size > 0 || generation.queue.length > 0 || generation.primary_pending) {
        reportProgress(generation);
        return;
    }
    generation_ref.current = null;
    const deferred = generation.finding ? generation.skipped.map(task => task.id) : [];
    // The witness is planned after the ordinary tasks. A holding listing defers it in the Node manifest.
    if (generation.finding && !generation.done.has(TAKT_WITNESS_MAKER)
        && (generation.find_note || rankedGeneration(generation).alternatives.some(clock => clock.assessment.holds))) {
        deferred.push(TAKT_WITNESS_MAKER);
    }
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
    const legacy = pass === undefined ? undefined : rankedGeneration(generation, true);
    const recommended = legacy?.alternatives.length ? legacy.selected_index : recommendedIndexOf(made);
    const picked = selectionAfterRun(made, null, recommended).index;
    updateResults({ pick_gone: null, selected_alternative_index: picked });
    keepShown({ results: keptResultsOf(generation, false), pick: null });
    const selected = made[picked];
    const identity = proofRequested(generation.config, {}) ? selected?.proofIdentity : undefined;
    const owner = identity === undefined ? undefined : proof_owners_ref.current.get(identity);
    const recipes = identity === undefined ? undefined : generation.reused_proofs.get(identity);
    const ledger = selected?.assessment.proof_ledger;
    const replay = recipes !== undefined && ledger !== undefined ? { ledger, recipes } : undefined;
    const proof_worker = owner ?? (replay === undefined ? undefined : workers_ref.current[0]);
    endCore(generation, workers_ref.current, 'done', owner);
    if (identity !== undefined && proof_worker !== undefined) {
        finished_proof_ref.current = { worker: proof_worker, run_id: generation.run_id, identity };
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
    endRunWithError: (message: string, except?: Worker, recovery?: RepeatedUnitsRecovery) => void;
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
        if (response.proof === undefined || !sameProofIdentity(clock?.proofIdentity, response.identity)) return;
        const alternatives = [...view.alternatives];
        alternatives[index] = { ...clock, assessment: { ...clock.assessment, ...response.proof } };
        updateResults({ alternatives });
        const shown = shown_ref.current;
        if (shown?.results.alternatives === view.alternatives) {
            keepShown({ ...shown, results: { ...shown.results, alternatives } });
        }
        return;
    }
    if (response.type === 'validated' || response.type === 'validation-failed') {
        const requested = validation_ref.current;
        if (requested && requested.request_id === response.requestId) {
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
    // what the core did in a plan or task, posted just before its result; one of a generation that ended counts nowhere
    if (response.type === 'core-counts') {
        if (generation?.core !== undefined && response.runId === generation.run_id) {
            addCoreCounts(generation.core, response.counts);
            generation.counted.set(worker, response.counts);
        }
        return;
    }
    if (response.type === 'initialized' || !generation || response.runId !== generation.run_id) {
        if (response.type === 'error' && response.runId === undefined) {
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
            acceptPlan(generation, response);
            generation.capture?.passes.set(generation.plan_wait, { listing: generation.plan_listing, planned: structuredClone(response),
                tasks: new Map(), confirmed_signatures: new Set() });
            // the planning worker goes on with the primary alternative
            generation.idle = workers_ref.current.filter(it => it !== worker);
            dispatchTasks(generation);
            break;
        }
        case 'short-period-completed': {
            const counts = takeCounts(generation, worker);
            withRequestStats(response.run, counts);
            if (generation.capture !== undefined) generation.capture.short_period = structuredClone(response);
            generation.short_period_clock = response.run?.alternatives[0];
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
                const combined = rankedGeneration(generation);
                const selected = combined.alternatives[combined.selected_index];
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
