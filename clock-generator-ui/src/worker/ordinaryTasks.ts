// Translate between the browser worker protocol and the ordinary planner. Search owns eligibility and ordering.
import { advanceOrdinary, type OrdinaryState, type coordinatedSourcesInputOf, type ordinaryDispatchInput } from 'clock-generator/light';
import type { SmallerTimeStudyAllowanceState } from 'clock-generator/browser';
import { totalTicks, type CoreTaskCounts } from './coreTally';
import type { TaskCompletedResponse, TaskRequest } from './types';
import type { ClockAlternativeRunView, ClockAlternativeView } from './resultTypes';

export type TaskAssessment = Pick<TaskRequest, 'assessedSignatures' | 'confirmationCut' | 'smallerTimeStudyAllowance' | 'listedIds' | 'hasStableClock'>;

/** The assessment sent to the worker and retained for replay. Find context belongs only to the live request. */
export function taskAssessmentOf(input: ReturnType<typeof ordinaryDispatchInput>): TaskAssessment {
    const { listed_ids, confirmation_cut: cut, smaller_time_study_allowance } = input;
    return {
        assessedSignatures: input.assessed_signatures,
        ...(listed_ids && { listedIds: listed_ids }),
        ...(cut && { confirmationCut: { incumbent: cut.incumbent, stableSignatures: cut.stable_signatures } }),
        ...(input.has_stable_clock && { hasStableClock: true }),
        ...(smaller_time_study_allowance && { smallerTimeStudyAllowance: smaller_time_study_allowance }),
    };
}

/**
 * Engine listing of the current prefix.
 */
function ordinaryRun(run: ClockAlternativeRunView | null, lineage: string[] = []): OrdinaryState['runs'][number] {
    if (!run) return null;
    const parent = [...lineage, run.signature];
    const project = (clock: ClockAlternativeView) => ({
        id: clock.id, label: clock.label, ranking: clock.ranking, qualification: clock.qualification,
        assessment: { holds: clock.assessment.holds }, verdict: clock.verdict, judged_output_wait: clock.judged_output_wait,
        origin: JSON.stringify(clock.strategy ?? clock.id), lineage: parent,
        proof: clock.proofIdentity && JSON.stringify(clock.proofIdentity),
        finished: clock.finished, confirmation_cut: clock.asBuilt?.confirmation_cut !== undefined,
        tightenInput: clock.tightenInput, blueprintString: clock.blueprintString, window_merge_cost: clock.windowMergeCost, outputSwingQualified: clock.outputSwingQualified,
    });
    return {
        signature: run.signature, alternatives: run.alternatives.map(project),
        merged_windows: run.merged_windows && Object.fromEntries(Object.entries(run.merged_windows)
            .map(([index, clock]) => [index, project(clock)])),
        also: run.also?.map(child => ordinaryRun(child, parent)!),
    };
}

export function settleSlot(search: OrdinaryState, id: string, run: ClockAlternativeRunView | null,
    counts?: CoreTaskCounts, smaller?: TaskCompletedResponse['smallerTimeStudy'], reused = false, allowance?: SmallerTimeStudyAllowanceState,
    check?: TaskCompletedResponse['check'], { sourcesEnd, neighbours, prescreened }: Pick<TaskCompletedResponse, 'sourcesEnd' | 'neighbours' | 'prescreened'> = {}): boolean {
    const ticket = search.pending.find(item => item.id === id);
    if (!ticket) return false;
    const work = reused ? 0 : counts?.ticks === undefined ? null : totalTicks(counts.ticks);
    if (ticket.finished) return check !== undefined && advanceOrdinary(search, { kind: 'checked', ticket, work, check });
    return advanceOrdinary(search, { kind: 'reply', ticket, work,
        run: ordinaryRun(run), allowance, smaller: smaller && ordinaryRun(smaller.run),
        sources_end: sourcesEnd, neighbours: neighbours?.map(it => ordinaryRun(it)!), prescreened });
}

/** A run for `coordinatedSourcesInputOf`: its alternatives that carry a strategy (a live generation's all do; a clock kept before it was carried does not) */
export function withStrategies(run: ClockAlternativeRunView | null): Parameters<typeof coordinatedSourcesInputOf>[0][number] {
    if (run === null) return null;
    return {
        signature: run.signature,
        parts: run.parts,
        wider_composition: run.wider_composition,
        alternatives: run.alternatives.flatMap(({ id, strategy, ranking }) => strategy === undefined ? [] : [{ id, strategy, ranking }]),
        also: run.also?.map(withStrategies).filter(also => also !== null),
    };
}
