import type { ClockRanking, FindQualification } from "../search";
import type { ClockAssessment, ProofLedgerRow, ReturnWitness } from "../assessment";
import type { TightenSelectedInput } from "../generate/tighten-selected-task";
import type { LossesTried, UntriedLosses } from "../trial/losses-of-one-clock";

/**
 * How a clock is listed once its losses are tried, which a search does only on the clock it is about to select (docs/stability.md):
 * the same for the planner's rows, the clocks of a script and those of the page.
 */

/** The sentence on a clock whose losses were not tried, after a space */
export const LOSSES_NOT_TRIED_NOTE = " Its supply stops and output blockages were not tried, so whether it goes back to its rate by itself after one is not known: only the clock that is selected is tried.";

/** `tightenInput` is what the tightening reads of the clock */
interface ListedClock extends Partial<Record<"tightenInput", TightenSelectedInput>> {
    id: string;
    ranking: ClockRanking;
    qualification?: FindQualification;
    assessment: { holds: boolean } & Partial<Pick<ClockAssessment, "disturbance_trial" | "disturbance_trial_not_tried" | "recovery_not_checked" | "proof_ledger">>;
    description?: string;
    return_witnesses?: ReturnWitness[];
    untried_losses?: UntriedLosses;
}

/** Whether every trial was made, on every copy, and the clock gets back from each loss */
export function recoversInFull({ disturbance_trial, disturbance_trial_not_tried }: LossesTried): boolean {
    const copies = disturbance_trial?.on_copies;
    return disturbance_trial?.survives === true && disturbance_trial.not_tried === undefined && disturbance_trial_not_tried === undefined
        && copies?.not_tried === undefined && !copies?.copies_not_judged?.length;
}

function qualificationAfter(before: FindQualification, tried: LossesTried): FindQualification {
    const { if_it_recovers, ...rest } = before;
    const copies = tried.disturbance_trial?.on_copies;
    if (if_it_recovers === undefined || !recoversInFull(tried)
        || !if_it_recovers.lanes.every(lane => copies?.lanes.includes(lane))) return rest;
    return { qualifies: true, labels: [...new Set([...rest.labels, ...(copies?.copy_membership_assumed ? ["copy membership assumed"] : [])])] };
}

/** Whether the trials found what the search counted on: the clock recovers, and qualifies where only its losses were left to try */
export function recoversAsCounted(clock: Pick<ListedClock, "qualification">, tried: LossesTried): boolean {
    return tried.disturbance_trial?.survives === true
        && (clock.qualification?.if_it_recovers === undefined || qualificationAfter(clock.qualification, tried).qualifies);
}

/** The clock with its losses tried, where it recovers */
export function withLossesTried<T extends ListedClock>(clock: T, tried: LossesTried): T {
    const { disturbance_trial, disturbance_trial_not_tried, proof_rows, return_witnesses } = tried;
    const loss = disturbance_trial?.recovered_after_window_cycles != null ? disturbance_trial : undefined;
    const run_rows: readonly ProofLedgerRow[] | undefined = clock.assessment.proof_ledger?.filter(row => row.part !== "recovery");
    const witnesses = return_witnesses === undefined || run_rows === undefined ? [] : return_witnesses.map(it => ({ ...it, clock: clock.id, ledger_index: it.ledger_index + run_rows.length }));
    const assessment = { ...clock.assessment, disturbance_trial, ...(disturbance_trial_not_tried !== undefined && { disturbance_trial_not_tried }),
        ...(run_rows !== undefined && { proof_ledger: [...run_rows, ...proof_rows] }) };
    delete assessment.recovery_not_checked;
    const listed = {
        ...clock, assessment,
        ranking: { ...clock.ranking, recovery_window_cycles: loss?.recovered_after_window_cycles ?? null, recovery_ticks: loss?.recovered_after_ticks ?? null },
        ...(clock.qualification && { qualification: qualificationAfter(clock.qualification, tried) }),
        ...(clock.description !== undefined && { description: clock.description.replace(LOSSES_NOT_TRIED_NOTE, "") }),
        ...(clock.tightenInput && { tightenInput: { ...clock.tightenInput, disturbance_trial,
            description: clock.tightenInput.description?.replace(LOSSES_NOT_TRIED_NOTE, "") } }),
        ...(witnesses.length > 0 && { return_witnesses: [...clock.return_witnesses ?? [], ...witnesses] }),
    };
    delete listed.untried_losses;
    return listed;
}
