import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { LogMessage } from 'clock-generator/browser';
import { advanceOrdinary, CHECK_SELECTED_MAKER, DISPLACED_CLOCK_MAKER, NEIGHBOUR_CLOCKS_MAKER, PRE_TIGHTEN_MAKER, replaceAlternativeInRuns, reportFill, TIGHTEN_SELECTED_MAKER } from 'clock-generator/light';
import { proofClocksOf, type DispatchTicket, type RepeatedUnitsRecovery, type WorkerResponse } from '@/worker/types';
import { addCoreCounts, totalTicks } from '@/worker/coreTally';
import { settleSlot } from '@/worker/ordinaryTasks';
import { withRequestStats, withTriedTightening } from '@/utils/nerdStats';
import type { PendingChecks } from '@/utils/checkThenGenerate';
import { pendingClockName } from '@/utils/strategyNames';
import { matchingTargetIndex, type MatchingResultUpdate, type ShownResults } from '@/features/results/storage/keptResults';
import type { ClockAlternativeRunView, ClockAlternativeView } from '@/worker/resultTypes';
import { outputIdentity, ordinaryListing, pickOf, occurrenceOf } from '@/features/results/selection';
import { applyManualLongerCheck, type LongerCheckRun, type PendingLongerCheck } from '../manualLongerCheck';
import { recordCrash, acceptPlan, acceptPrimary, acceptTask, finishFindPreview, followChecks, rememberProofReplays, setProofOwners, takeCounts, takeFindConfirmation, visibleFindPreviews } from '../simulationWorkerState';
import type { Generation, SavedResponse, ValidationState } from '../simulationWorkerState';
import { continueGeneration, dispatchGenerationTasks, type DispatchDeps } from '../simulationWorkerDispatch';
import { reportProgress } from '../progress/generationProgress';
import { sameProofIdentity } from '../workerReplay';

/** Clone a run view while sharing immutable Prism count and estimate objects by reference. */
function cloneRunSharingPrism(run: ClockAlternativeRunView | null): ClockAlternativeRunView | null {
    if (run === null) return null;
    const cloneClock = (clock: ClockAlternativeView): ClockAlternativeView => {
        const { prism_counts, prism_estimate, ...rest } = clock;
        return {
            ...structuredClone(rest),
            ...(prism_counts !== undefined && { prism_counts }),
            ...(prism_estimate !== undefined && { prism_estimate }),
        };
    };
    const { alternatives, merged_windows, also, ...run_rest } = run;
    return {
        ...structuredClone(run_rest),
        alternatives: alternatives.map(cloneClock),
        ...(merged_windows !== undefined && {
            merged_windows: Object.fromEntries(Object.entries(merged_windows).map(([index, clock]) => [index, cloneClock(clock)])),
        }),
        ...(also !== undefined && { also: also.map(it => cloneRunSharingPrism(it)!) }),
    };
}

/** A copy that no change of the listed clocks reaches. Evidence, proof replays and Prism data are never mutated, so these stay shared. */
function keptResponse<Response extends SavedResponse>(response: Response): Response {
    const { resumeEvidence, proofReplays, ...rest } = response as SavedResponse;
    if (rest.type === 'primary-completed') {
        const { primary, ...primary_rest } = rest;
        return {
            ...structuredClone(primary_rest),
            primary: cloneRunSharingPrism(primary),
            ...(resumeEvidence && { resumeEvidence }),
            ...(proofReplays && { proofReplays }),
        } as Response;
    }
    const { run, smallerTimeStudy, neighbours, ...task_rest } = rest;
    return {
        ...structuredClone(task_rest),
        run: cloneRunSharingPrism(run),
        ...(smallerTimeStudy !== undefined && {
            smallerTimeStudy: { ...structuredClone({ ...smallerTimeStudy, run: null }), run: cloneRunSharingPrism(smallerTimeStudy.run) },
        }),
        ...(neighbours !== undefined && { neighbours: neighbours.map(it => cloneRunSharingPrism(it)!) }),
        ...(resumeEvidence && { resumeEvidence }),
        ...(proofReplays && { proofReplays }),
    } as Response;
}

// Browser generation owns every pool reply: a check settles by worker and number, a proof by run and occurrence,
// and a generation reply only through the ticket its worker holds now.
export interface ResponseDeps extends DispatchDeps {
    run_id_ref: MutableRefObject<number>;
    shown_ref: MutableRefObject<ShownResults | null>;
    pending_checks: PendingChecks<Worker>;
    longer_check_ref: MutableRefObject<PendingLongerCheck | null>;
    setLongerCheckRun: Dispatch<SetStateAction<LongerCheckRun | null>>;
    setShown: (shown: ShownResults | null) => void;
    persistLongerCheck: (update: MatchingResultUpdate) => void;
    setValidation: Dispatch<SetStateAction<ValidationState>>;
    setError: Dispatch<SetStateAction<string | null>>;
    setErrorRecovery: Dispatch<SetStateAction<RepeatedUnitsRecovery | null>>;
    setLogs: Dispatch<SetStateAction<LogMessage[]>>;
}

// Even an error or a progress message must belong to the current dispatch.
// Plan and primary are two ordered replies to the same request.
function ownsReply(fail: (message: string) => void, generation: Generation, worker: Worker, response: WorkerResponse & { ticket?: DispatchTicket }): boolean {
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
        case 'task-completed':
            if (response.taskId !== expected.id || worker === generation.planner) return false;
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
        if (run !== undefined && ![run, task?.smallerTimeStudy?.run ?? null, ...task?.neighbours ?? []].flatMap(proofClocksOf).every(ordinaryListing)) {
            fail('Unexpected clock in an ordinary search');
            return false;
        }
        if (run === undefined || !generation.search || !settleSlot(generation.search, expected.id, run, counts, task?.smallerTimeStudy, false,
            task?.smallerTimeStudyAllowance, task?.check, task)) return false;
    }
    generation.tickets.delete(worker);
    return true;
}

export function handleWorkerResponse(deps: ResponseDeps, worker: Worker, response: WorkerResponse): void {
    const {
        finished_proof_ref, run_id_ref, results_view_ref, updateResults, shown_ref, setShown, user_selection_ref, held_clock_ref,
        setValidation, pending_checks, longer_check_ref, setLongerCheckRun, persistLongerCheck, generation_ref, progress_store,
        setError, setErrorRecovery, setFindPreviews, setLogs, workers_ref,
        proof_owners_ref, endRunWithError,
    } = deps;
    if (response.type === 'longer-check-completed' || response.type === 'longer-check-failed') {
        const active = longer_check_ref.current;
        if (!active || active.worker !== worker || active.request_id !== response.requestId) return;
        longer_check_ref.current = null;
        if (response.type === 'longer-check-failed') {
            setLongerCheckRun({
                status: 'failed',
                build_key: active.build_key,
                clock_id: active.clock_id,
                occurrence: active.occurrence,
                output: active.output,
                clock_label: active.clock_label,
                message: response.message,
            });
            return;
        }
        setLongerCheckRun(null);
        const view = results_view_ref.current;
        if (generation_ref.current !== null || !view.generated_for
            || view.generated_for.key !== active.build_key
            || view.generated_for.generatedAt !== active.generated_at) return;
        const applied = applyManualLongerCheck(view.alternatives, active, response.check, user_selection_ref.current);
        if (!applied) return;
        const finished = finished_proof_ref.current;
        const before_clock = view.alternatives[applied.target_index];
        if (finished && before_clock && sameProofIdentity(before_clock.proofIdentity, finished.identity)
            && finished.occurrence === active.occurrence && finished.output === active.output) {
            finished_proof_ref.current = { ...finished, output: outputIdentity(applied.alternatives[applied.target_index]) };
        }
        user_selection_ref.current = applied.pick;
        updateResults({
            alternatives: applied.alternatives,
            ...(applied.recommendation !== undefined && { recommendation: applied.recommendation }),
            ...(applied.axiom_default_index !== undefined && { axiom_default_index: applied.axiom_default_index }),
        });
        const shown = shown_ref.current;
        if (shown && shown.results.generatedFor.key === active.build_key
            && shown.results.generatedFor.generatedAt === active.generated_at
            && shown.results.alternatives === view.alternatives) {
            const next_results = { ...shown.results, alternatives: applied.alternatives };
            setShown({ results: next_results, pick: applied.pick });
            const target = { id: active.clock_id, occurrence: active.occurrence, output: active.output, match: 'manual-check' as const };
            const check = response.check;
            persistLongerCheck({
                key: active.build_key,
                generatedAt: active.generated_at,
                stopped: shown.results.stopped,
                target,
                apply: (existing, current_pick) => {
                    const merged = applyManualLongerCheck(existing.alternatives, active, check, current_pick);
                    return merged ? { results: { ...existing, alternatives: merged.alternatives }, pick: merged.pick } : null;
                },
                shownAt: Date.now(),
            });
        }
        return;
    }
    if (response.type === 'priced-proof-completed') {
        const finished = finished_proof_ref.current;
        if (finished?.worker !== worker || finished.run_id !== response.runId || run_id_ref.current !== response.runId
            || !sameProofIdentity(finished.identity, response.identity)) return;
        finished_proof_ref.current = null;
        const view = results_view_ref.current;
        // the user can have selected another clock while the proof ran
        const index = view.alternatives.findIndex(clock => sameProofIdentity(clock.proofIdentity, finished.identity)
            && occurrenceOf(clock) === finished.occurrence && outputIdentity(clock) === finished.output);
        if (response.proof === undefined || index === -1) return;
        const clock = view.alternatives[index];
        const alternatives = [...view.alternatives];
        const updated_clock = { ...clock, assessment: { ...clock.assessment, ...response.proof } };
        alternatives[index] = updated_clock;
        const next_output = outputIdentity(updated_clock);
        const active_check = longer_check_ref.current;
        if (active_check && view.generated_for?.key === active_check.build_key
            && view.generated_for.generatedAt === active_check.generated_at
            && active_check.clock_id === clock.id
            && active_check.occurrence === finished.occurrence
            && active_check.output === finished.output) {
            longer_check_ref.current = { ...active_check, output: next_output };
            setLongerCheckRun(previous => (
                previous && previous.status === 'running'
                && previous.build_key === active_check.build_key
                && previous.clock_id === active_check.clock_id
                && previous.occurrence === active_check.occurrence
                && previous.output === active_check.output
                    ? { ...previous, output: next_output }
                    : previous
            ));
        }
        updateResults({ alternatives });
        const held = finished.held;
        const held_clock = held !== undefined && held === held_clock_ref.current ? held.view.alternatives[0] : undefined;
        if (held !== undefined && held_clock !== undefined && held_clock.blueprintString === clock.blueprintString
            && (held_clock.proofIdentity === undefined || sameProofIdentity(held_clock.proofIdentity, finished.identity))) {
            held.view = { ...held.view, alternatives: [{ ...held_clock, assessment: { ...held_clock.assessment, ...response.proof } }] };
        }
        const shown = shown_ref.current;
        if (shown?.results.alternatives === view.alternatives) {
            const prior = shown.pick;
            const pick = prior && prior.occurrence === finished.occurrence && prior.output === finished.output
                ? pickOf(alternatives[index], prior.label) : prior;
            user_selection_ref.current = pick;
            const next_results = { ...shown.results, alternatives };
            setShown({ pick, results: next_results });
            const proof = response.proof;
            const proof_target = {
                id: clock.id,
                occurrence: finished.occurrence,
                output: finished.output,
                match: 'priced-proof' as const,
            };
            persistLongerCheck({
                key: shown.results.generatedFor.key,
                generatedAt: shown.results.generatedFor.generatedAt,
                stopped: shown.results.stopped,
                target: proof_target,
                apply: (existing, current_pick) => {
                    const existing_index = matchingTargetIndex(existing.alternatives, proof_target);
                    if (existing_index === -1) return null;
                    const existing_clock = existing.alternatives[existing_index];
                    if (!sameProofIdentity(existing_clock.proofIdentity, response.identity)) return null;
                    const merged_clock = { ...existing_clock, assessment: { ...existing_clock.assessment, ...proof } };
                    const merged_alternatives = existing.alternatives.map((item, i) => (i === existing_index ? merged_clock : item));
                    const existing_output = outputIdentity(existing_clock);
                    const merged_pick = current_pick
                        && current_pick.id === existing_clock.id
                        && current_pick.occurrence === occurrenceOf(existing_clock)
                        && current_pick.output === existing_output
                        ? pickOf(merged_clock, current_pick.label)
                        : current_pick;
                    return { results: { ...existing, alternatives: merged_alternatives }, pick: merged_pick };
                },
                shownAt: Date.now(),
            });
        }
        return;
    }
    if (response.type === 'validated' || response.type === 'validation-failed') {
        const config = pending_checks.settle(worker, response.requestId, response.type === 'validated'
            ? { kind: 'valid', validation: response.validation }
            : { kind: 'invalid', message: response.message, recovery: response.recovery });
        if (config) setValidation(response.type === 'validated'
            ? { status: 'valid', config, validation: response.validation, ...(response.recovery && { recovery: response.recovery }) }
            : { status: 'invalid', config, message: response.message, recovery: response.recovery, diagnostics: response.diagnostics,
                ...(response.internal ? { crashed: true, internal: response.internal } : {}) });
        return;
    }
    // queries go to the query worker (see askEngine), not to the pool
    if (response.type === 'answer' || response.type === 'query-failed') {
        return;
    }
    if (response.type === 'initialized') return;
    const generation = generation_ref.current;
    if (response.runId === undefined) {
        if (!generation && response.type === 'error') {
            setError(response.message);
            setErrorRecovery(null);
        }
        return;
    }
    if (!generation || response.runId !== generation.run_id || !ownsReply(endRunWithError, generation, worker, response)) return;
    switch (response.type) {
        // what the core did in a plan or task, posted just before its result; one of a generation that ended counts nowhere
        case 'core-counts':
            addCoreCounts(generation.core, response.counts);
            generation.counted.set(worker, response.counts);
            break;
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
            reportProgress(progress_store, generation);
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
            dispatchGenerationTasks(deps, generation);
            break;
        }
        case 'primary-completed': {
            setProofOwners(proof_owners_ref.current, worker, response.primary);
            rememberProofReplays(generation, [response.primary], response.proofReplays);
            const counts = takeCounts(generation, worker);
            withRequestStats(response.primary, counts, { planning: true });
            const find_confirmation = takeFindConfirmation(generation, worker, [response.primary]);
            const kept = generation.capture?.passes.get(generation.plan_wait);
            if (kept !== undefined) kept.primary = { response: keptResponse(response), find_confirmation };
            acceptPrimary(generation, response);
            finishFindPreview(generation, worker, [response.primary]);
            continueGeneration(deps, generation, worker);
            break;
        }
        case 'task-completed': {
            const task_runs = [response.run, response.smallerTimeStudy?.run ?? null, ...response.neighbours ?? []];
            task_runs.forEach(run => setProofOwners(proof_owners_ref.current, worker, run));
            rememberProofReplays(generation, task_runs, response.proofReplays);
            const counts = takeCounts(generation, worker);
            const find_confirmation = takeFindConfirmation(generation, worker, task_runs);
            if (response.taskId === TIGHTEN_SELECTED_MAKER) {
                const selected = generation.tightening_target;
                generation.tightening_target = undefined;
                const runs = response.run === null ? generation.runs : replaceAlternativeInRuns(generation.runs, response.run, selected);
                if (runs !== generation.runs) {
                    withRequestStats(response.run, counts, { tightening: true }, selected?.madeBy);
                    generation.untightened = generation.runs;
                    generation.runs = runs;
                } else {
                    // a tightening that found no change, or one not taken: its work stays on the clock it was tried on
                    withTriedTightening(selected, counts);
                }
            } else if (response.taskId === PRE_TIGHTEN_MAKER) {
                const target = generation.tightening_target;
                generation.tightening_target = undefined;
                generation.pre_tightened = response.run;
                if (response.run === null) withTriedTightening(target, counts);
                else withRequestStats(response.run, counts, { tightening: true }, target?.madeBy);
            } else if (response.taskId === DISPLACED_CLOCK_MAKER) {
                const target = generation.tightening_target;
                generation.tightening_target = undefined;
                generation.displaced = response.run;
                if (response.run === null) withTriedTightening(target, counts);
                else withRequestStats(response.run, counts, { tightening: true }, target?.madeBy);
            } else if (response.taskId === NEIGHBOUR_CLOCKS_MAKER) {
                task_runs.forEach(run => withRequestStats(run, counts));
                generation.neighbours = response.neighbours;
            } else if (response.taskId !== CHECK_SELECTED_MAKER) {
                task_runs.forEach(run => withRequestStats(run, counts));
                const assessment = generation.task_assessments.get(response.taskId);
                if (assessment !== undefined) generation.capture?.passes.get(generation.plan_wait)?.tasks.set(response.taskId,
                    { assessment, response: keptResponse(response), find_confirmation });
                acceptTask(generation, response);
                followChecks(generation);
                finishFindPreview(generation, worker, task_runs);
            }
            // a clock made again for its full confirmation was counted before
            if ([CHECK_SELECTED_MAKER, TIGHTEN_SELECTED_MAKER, PRE_TIGHTEN_MAKER].includes(response.taskId) || !generation.done.has(response.taskId)) generation.completed++;
            generation.done.add(response.taskId);
            continueGeneration(deps, generation, worker);
            break;
        }
        case 'error':
            console.error('Simulation error:', response.message, response.stack);
            // the other tasks of the run are thrown away: their workers stop now, not when they are done
            endRunWithError(response.message, worker, response.recovery);
            break;
    }
}
