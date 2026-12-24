import type { DisturbanceTrialAssessment } from "./trial";
import { finish_starts } from "./assessment";
import type { BlueprintGenerationResult } from "./plan/unclocked-run-types";
import type { ClockAlternative, ClockAlternativeRun } from "./alternatives-types";

/**
 * Provisional clocks: a search needs the loss trials of one clock only, the one it selects. While it searches, each clock
 * that holds is taken to hold from every start and to get back from every loss (`assume`). The clock selected is then tried (`run`). Where it gets back,
 * the clocks behind it cannot be selected and stay untried, and the listing says so (`skip`). Where none gets back, the search
 * is made again with every trial.
 */
export type LossMode = "run" | "assume" | "skip";

let mode: LossMode = "run";

export function withLossMode<T>(next: LossMode, work: () => T): T {
    const before = mode;
    mode = next;
    try {
        return work();
    } finally {
        mode = before;
    }
}

export function lossMode(): LossMode {
    return mode;
}

export const LOSSES_NOT_TRIED = "the selected clock ranks before it";

let losses_assumed = 0;

/** How many clocks a search took to get back from every loss so far */
export function lossesAssumed(): number {
    return losses_assumed;
}

/** The start phases left to make are seldom many where a search ends with no clock that holds */
const STARTS_LEFT_KEPT = 4;
let assumed_here: { losses_before: number; starts_left: (() => { holds: boolean })[] } | undefined;

/** Notes what `work` takes to pass, for `assumedRightly` */
export function withAssumptionsNoted<T>(work: () => T): T {
    const before = assumed_here;
    assumed_here = { losses_before: losses_assumed, starts_left: [] };
    try {
        return work();
    } finally {
        assumed_here = before;
    }
}

/** Notes a clock whose start phases a search leaves for the end */
export function noteStartsLeft(finish: () => { holds: boolean }): void {
    if (assumed_here !== undefined && assumed_here.starts_left.length <= STARTS_LEFT_KEPT) assumed_here.starts_left.push(finish);
}

/**
 * Whether the checks a search took to pass do pass, where they are few start phases and no loss trial: its clocks are then what
 * a search with every check gives.
 */
export function assumedRightly(): boolean {
    return assumed_here !== undefined && losses_assumed === assumed_here.losses_before && assumed_here.starts_left.length <= STARTS_LEFT_KEPT
        && withLossMode("run", () => assumed_here!.starts_left.every(finish => finish().holds));
}

/** What stands for the loss trials of a clock that are not run */
export function lossesNotRun(): DisturbanceTrialAssessment {
    if (mode === "assume") losses_assumed++;
    return mode === "skip" ? { disturbance_trial: null, disturbance_trial_not_tried: LOSSES_NOT_TRIED }
        : { disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 0, recovered_after_ticks: 0, assumed: true } };
}

/** A clock whose start phases were taken to hold, with them made (`run`) or with the one start it was run from (`skip`) */
export function withStartsSettled(result: BlueprintGenerationResult): BlueprintGenerationResult {
    const { stability_check } = result;
    const finish = stability_check.as_built?.[finish_starts];
    if (finish === undefined || mode === "assume") return result;
    const { [finish_starts]: _, ...held } = stability_check.as_built!;
    const as_built = mode === "run" ? finish() : { ...held, start_phases_checked: 1 };
    return { ...result, stability_check: { ...stability_check, as_built, holds: stability_check.holds && as_built.holds } };
}

/** Whether start phases of a clock are still to be made */
export function startsPending({ stability_check }: BlueprintGenerationResult): boolean {
    return stability_check.as_built?.[finish_starts] !== undefined;
}

/** Assesses a listed clock again in the loss mode of the caller. A symbol key: copies of the clock keep it, messages leave it out. */
export const assess_again = Symbol("assess again");

export type AssessableClock = ClockAlternative & { [assess_again]?: () => ClockAlternativeRun | null };

/** Whether some of a clock's checks are taken to pass, so that it is not to be selected as it is */
export function isAssumed(clock: AssessableClock | undefined): boolean {
    return clock?.[assess_again] !== undefined;
}

/** The runs with every clock that `wanted` picks assessed again; its id, maker and label stay those it was listed with */
export function assessedAgain(runs: (ClockAlternativeRun | null)[], wanted: (clock: ClockAlternative) => boolean): (ClockAlternativeRun | null)[] {
    const again = (run: ClockAlternativeRun): ClockAlternativeRun => {
        const alternatives = [...run.alternatives];
        const merged_windows = { ...run.merged_windows };
        run.alternatives.forEach((clock: AssessableClock, index) => {
            const merged = run.merged_windows?.[index];
            if (!wanted(clock) && !(merged !== undefined && wanted(merged))) return;
            const made = clock[assess_again]?.();
            const [next] = made?.alternatives ?? [];
            if (made === null || made === undefined || next === undefined) throw new Error(`Clock "${clock.label}" could not be assessed again`);
            const named = (it: ClockAlternative) => ({ ...it, id: clock.id, maker: clock.maker, label: clock.label });
            alternatives[index] = named(next);
            const next_merged = made.merged_windows?.[0];
            if (next_merged === undefined) delete merged_windows[index];
            else merged_windows[index] = named(next_merged);
        });
        const { merged_windows: _, ...rest } = run;
        return { ...rest, alternatives, ...(Object.keys(merged_windows).length > 0 && { merged_windows }),
            ...(run.also !== undefined && { also: run.also.map(again) }) };
    };
    return runs.map(run => run === null ? null : again(run));
}
