import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ClockAlternativeTask, FindPreviewEntry } from 'clock-generator/browser';
import { ordinaryDispatchInput, advanceOrdinary, CHECK_SELECTED_LABEL, CHECK_SELECTED_MAKER, coordinatedSourcesInputOf, DISPLACED_CLOCK_LABEL, DISPLACED_CLOCK_MAKER, NEIGHBOUR_CLOCKS_LABEL, NEIGHBOUR_CLOCKS_MAKER, outputSwingListingOf, PRE_TIGHTEN_LABEL, PRE_TIGHTEN_MAKER, proofRequested, rowsOf, TAKT_WITNESS_MAKER, TIGHTEN_SELECTED_MAKER, type RankingModelId } from 'clock-generator/light';
import type { ProofIdentity, RepeatedUnitsRecovery, WorkerRequest } from '@/worker/types';
import type { WorkerPlaces } from '@/worker/pool';
import { outputIdentity, selectionAfterLastStep, type KeptPick, occurrenceOf } from '@/features/results/selection';
import { defaultSelectionIndexOf, recommendedIndexOf } from '@/features/results';
import type { KeptResults, ShownResults } from '@/features/results/storage/keptResults';
import { taskAssessmentOf, withStrategies } from '@/worker/ordinaryTasks';
import { endCore, followChecks, generationRequest, rankedGeneration, regionInputOf, taskRunsViewOf, visibleFindPreviews, withdrawFindPreviews } from './simulationWorkerState';
import type { FinishedProof, Generation, ResultsView } from './simulationWorkerState';
import { captureHeldClock, type HeldClock } from './heldClock';
import { reportProgress, type GenerationProgressStore } from './progress/generationProgress';

export type GenerationPlaces = WorkerPlaces<Worker, ClockAlternativeTask>;

export interface DispatchDeps {
    endRunWithError: (message: string, except?: Worker, recovery?: RepeatedUnitsRecovery) => void;
    results_view_ref: MutableRefObject<ResultsView>;
    display_model_ref: MutableRefObject<RankingModelId>;
    generation_ref: MutableRefObject<Generation | null>;
    held_clock_ref: MutableRefObject<HeldClock | undefined>;
    user_selection_ref: MutableRefObject<KeptPick>;
    proof_owners_ref: MutableRefObject<WeakMap<ProofIdentity, Worker>>;
    places: GenerationPlaces;
    finished_proof_ref: MutableRefObject<FinishedProof | null>;
    progress_store: GenerationProgressStore;
    publishAlternatives: (generation: Generation, use_merged_windows?: boolean) => void;
    setFindPreviews: Dispatch<SetStateAction<FindPreviewEntry[]>>;
    setIsRunning: Dispatch<SetStateAction<boolean>>;
    updateResults: (patch: Partial<ResultsView>) => void;
    keepShown: (shown: ShownResults) => void;
    keptResultsOf: (generation: Generation, stopped: boolean) => KeptResults;
}

function dispatchTask(places: GenerationPlaces, generation: Generation, task: ClockAlternativeTask,
    build: (base: ReturnType<typeof generationRequest>) => WorkerRequest): boolean {
    const worker = places.acquireForTask(task);
    if (!worker) return false;
    worker.postMessage(build(generationRequest(places, generation, worker)));
    return true;
}

/** Publishes the updated listing and continues dispatching; releases `worker` back to its place when given. */
export function continueGeneration(deps: DispatchDeps, generation: Generation, worker?: Worker): void {
    if (deps.generation_ref.current !== generation) return;
    if (worker !== undefined) deps.places.release(worker);
    followChecks(generation);
    deps.publishAlternatives(generation);
    dispatchGenerationTasks(deps, generation);
}

export function dispatchGenerationTasks(deps: DispatchDeps, generation: Generation): void {
    const {
        results_view_ref, display_model_ref, generation_ref, held_clock_ref, user_selection_ref, proof_owners_ref,
        places, finished_proof_ref, progress_store, publishAlternatives,
        setFindPreviews, setIsRunning, updateResults, keepShown, keptResultsOf,
    } = deps;
    if (generation_ref.current !== generation) return;
    if (!generation.primary_pending && !places.hasBusyTasks()) generation.detail = undefined;
    const search = generation.search;
    if (!search || !generation.context) return;
    const stillCurrent = () => generation_ref.current === generation && generation.search === search;
    const pass = generation.context.output_swing_pass;
    const issued = (id: string) => search.pending.some(ticket => ticket.id === id);

    // A region request must be resolved against the actual recommendation and worker input.
    const region = search.pending.find(ticket => ticket.kind === 'region-input');
    if (region) advanceOrdinary(search, { kind: 'region', ticket: region, applicable: regionInputOf(generation) !== null });
    followChecks(generation);
    const previous = generation.skipped.length;
    const waiting = generation.waiting.length;
    const queued = new Set(search.queue.map(ticket => ticket.id));
    const omitted = new Set(search.omissions.map(item => item.id));
    generation.skipped = search.omissions.flatMap(item => {
        const task = generation.tasks.find(candidate => candidate.id === item.id);
        return task && item.id !== TIGHTEN_SELECTED_MAKER && item.id !== PRE_TIGHTEN_MAKER ? [task] : [];
    });
    generation.composition_deferred = search.omissions.some(item => item.reason === 'zero-wakeups'
        && search.slots.some(slot => slot.id === item.id && slot.group === 'composition'));
    generation.region_deferred = search.omissions.some(item => item.status === 'deferred'
        && search.slots.some(slot => slot.id === item.id && slot.group === 'region'));
    generation.waiting = generation.waiting.filter(task => !issued(task.id) && !queued.has(task.id) && !omitted.has(task.id));
    if (generation.finding && search.found && !generation.find_note) {
        const found = search.found;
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
    if (previous !== generation.skipped.length || waiting !== generation.waiting.length || issued(TAKT_WITNESS_MAKER)) publishAlternatives(generation);
    // Free places count as capacity; only when no worker can be started and none is active can the run not progress.
    if (!places.hasGenerationCapacity() && !generation.tickets.size && search.status !== 'complete') {
        deps.endRunWithError('No simulation worker available');
        return;
    }
    if (search.output) {
        if (search.output.report) generation.output_swing_report = search.output.report;
        if (search.status === 'next-pass') {
            const next = search.output.next;
            const worker = places.acquireForNextPassPlan();
            if (!worker) {
                if (!generation.tickets.size) deps.endRunWithError('No simulation worker available');
                return;
            }
            const listing = pass!.listing ?? outputSwingListingOf(generation.context);
            generation.primary_pending = true;
            generation.context = null;
            generation.completed = 0;
            generation.done.clear();
            generation.composition_parts = [];
            generation.skipped = [];
            generation.composition_deferred = false;
            generation.region_deferred = false;
            withdrawFindPreviews(generation, 'replaced');
            setFindPreviews(visibleFindPreviews(generation));
            generation.find_pass++;
            generation.find_note = undefined;
            user_selection_ref.current = null;
            generation.plan_wait = next;
            generation.plan_listing = listing;
            places.stopIdle();
            reportProgress(progress_store, generation, places.runningTasks());
            // A synchronous progress listener may have cancelled or replaced this run.
            if (!stillCurrent()) return;
            worker.postMessage({ type: 'plan', ...generationRequest(places, generation, worker),
                outputSwingWait: next, outputSwingListing: listing,
                findPreviewPass: generation.find_pass } satisfies WorkerRequest);
            return;
        }
    }
    // An in-process worker can reply and dispatch more tickets before postMessage returns.
    for (;;) {
        if (!stillCurrent()) return;
        if (!places.hasGenerationCapacity()) break;
        const assigned = new Set([...generation.tickets.values()].map(({ ticket }) => ticket.id));
        const ticket = search.pending.find(t => t.kind === 'execute' && !assigned.has(t.id));
        if (!ticket) break;
        let dispatched: boolean;
        if (ticket.id === TIGHTEN_SELECTED_MAKER) {
            const combined = rankedGeneration(generation);
            generation.tightening_target = combined.alternatives[combined.selected_index];
            const task = { id: ticket.id, label: 'Tighten enable windows', only_when_needed: false };
            generation.tasks.push(task);
            dispatched = dispatchTask(places, generation, task, base => ({ type: 'tighten-selected', ...base, input: ticket.input! }));
        } else if (ticket.pre_tighten) {
            const { slot, offset } = ticket.pre_tighten;
            generation.tightening_target = rowsOf(generation.runs[slot])[offset];
            const task = { id: PRE_TIGHTEN_MAKER, label: PRE_TIGHTEN_LABEL, only_when_needed: false };
            generation.tasks.push(task);
            dispatched = dispatchTask(places, generation, task, base => ({ type: 'tighten-selected', ...base, input: ticket.input!, preTighten: true }));
        } else if (ticket.displaced) {
            const { slot, offset } = ticket.displaced;
            generation.tightening_target = rowsOf(generation.runs[slot])[offset];
            const task = { id: DISPLACED_CLOCK_MAKER, label: DISPLACED_CLOCK_LABEL, only_when_needed: false };
            generation.tasks.push(task);
            dispatched = dispatchTask(places, generation, task, base => ({ type: 'tighten-selected', ...base, input: ticket.input!, displaced: true }));
        } else if (ticket.finished) {
            const task = { id: CHECK_SELECTED_MAKER, label: CHECK_SELECTED_LABEL, only_when_needed: false };
            generation.tasks.push(task);
            const clock = ticket.finished;
            dispatched = dispatchTask(places, generation, task, base => ({ type: 'check-selected', ...base, clock }));
        } else if (ticket.neighbours) {
            const task = { id: NEIGHBOUR_CLOCKS_MAKER, label: NEIGHBOUR_CLOCKS_LABEL, only_when_needed: false };
            generation.tasks.push(task);
            const input = ticket.neighbours;
            dispatched = dispatchTask(places, generation, task, base => ({ type: 'neighbour-clocks', ...base, input }));
        } else {
            const task = generation.tasks.find(candidate => candidate.id === ticket.id)!;
            const input = ordinaryDispatchInput(search, ticket);
            if (task.id === TAKT_WITNESS_MAKER) {
                dispatched = dispatchTask(places, generation, task, base => ({ type: 'takt-witness', ...base,
                    ...(generation.find_confirmed.size === 0 && { findPreviewPass: generation.find_pass }),
                    assessedSignatures: input.assessed_signatures }));
            } else {
                const assessment = taskAssessmentOf(input);
                dispatched = dispatchTask(places, generation, task, base => ({
                    type: 'task', ...base,
                    context: generation.context!,
                    taskId: task.id,
                    ...(generation.finding && { finding: true }),
                    ...(generation.find_confirmed.size === 0 && { findPreviewPass: generation.find_pass }),
                    ...assessment,
                    ...(input.find_context && { findContext: input.find_context }),
                    ...(task.coordinated_sources === true && { coordinatedSources: coordinatedSourcesInputOf(taskRunsViewOf(generation).map(withStrategies),
                        (({ alternatives, order }) => order.map(index => alternatives[index].id))(rankedGeneration(generation)), generation.composition_parts) }),
                    ...(task.copies_layer === true && { copiesLayer: regionInputOf(generation)! }),
                    ...(task.region_layer === true && { regionLayer: regionInputOf(generation)! }),
                }));
            }
        }
        if (!dispatched) {
            if (!generation.tickets.size && search.status !== 'complete') {
                deps.endRunWithError('No simulation worker available');
                return;
            }
            break;
        }
    }
    if (search.status !== 'complete' || generation.tickets.size > 0 || places.hasBusyTasks() || generation.primary_pending) {
        places.stopIdle();
        reportProgress(progress_store, generation, places.runningTasks());
        return;
    }
    if (!search.result || !generation.attempt?.finish(search.result)) {
        deps.endRunWithError('Inconsistent generation result');
        return;
    }
    generation_ref.current = null;
    const deferred = generation.finding ? search.omissions
        .filter(item => item.status === 'deferred' && item.id !== TIGHTEN_SELECTED_MAKER && item.id !== PRE_TIGHTEN_MAKER).map(item => item.id) : [];
    if (generation.finding) updateResults({ find_note: generation.find_note ?? null, deferred_find: deferred });
    if (!generation.searched_deeper && !generation.finding) held_clock_ref.current = captureHeldClock(generation);
    progress_store.set(null);
    setIsRunning(false);
    if (generation.assumptions) {
        generation.assumptions = { ...generation.assumptions, complete: true };
        updateResults({ generation_assumptions: generation.assumptions });
    }
    // A completed generation opens its new recommendation, also after a clock was inspected mid-run. A clock that was picked while only
    // the strategy that runs last was left stays open: that step can take long, and the reader can be at work on it.
    publishAlternatives(generation, true);
    withdrawFindPreviews(generation, 'dropped');
    setFindPreviews([]);
    const made = results_view_ref.current.alternatives;
    const axiom_recommended = pass === undefined ? recommendedIndexOf(made) : search.result!.display ?? recommendedIndexOf(made);
    const default_index = defaultSelectionIndexOf(made, display_model_ref.current, axiom_recommended);
    const { index: picked, pick } = selectionAfterLastStep(made, generation.pick_in_last_step ?? null, default_index);
    user_selection_ref.current = pick;
    // pick_gone stays: a pick that the list lost during the run is named after it.
    updateResults({ selected_alternative_index: picked, axiom_default_index: axiom_recommended, has_explicit_selection: pick !== null });
    keepShown({ results: keptResultsOf(generation, false), pick });
    // Preserve automatic priced-proof checks on Axiom's completion selection even while viewing Prism.
    const axiom_picked = selectionAfterLastStep(made, generation.pick_in_last_step ?? null, axiom_recommended).index;
    const proof_clock = made[axiom_picked];
    const identity = proofRequested(generation.config, {}) ? proof_clock?.proofIdentity : undefined;
    const owner = identity === undefined ? undefined : proof_owners_ref.current.get(identity);
    const live_owner = owner !== undefined && places.owns(owner) ? owner : undefined;
    if (identity !== undefined && live_owner !== undefined && proof_clock !== undefined) {
        places.markProof(live_owner);
    }
    endCore(generation, { forEach: visit => places.forEachLive(visit) }, 'done', live_owner);
    places.endGeneration();
    if (identity !== undefined && live_owner !== undefined && proof_clock !== undefined) {
        finished_proof_ref.current = { worker: live_owner, run_id: generation.run_id, identity, occurrence: occurrenceOf(proof_clock)!, output: outputIdentity(proof_clock) };
        live_owner.postMessage({ type: 'priced-proof', runId: generation.run_id, identity } satisfies WorkerRequest);
    }
}
