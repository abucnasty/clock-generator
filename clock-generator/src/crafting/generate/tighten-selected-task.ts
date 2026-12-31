import type { ClockAlternative, ClockAlternativeRun } from "../alternatives/alternatives-types";
import type { SerializableClockWindows } from "../clock/clock";
import type { BlueprintGenerationResult, FractionalSwings } from "../plan/unclocked-run-types";
import type { StrategyRef } from "../clock/clock-strategy";
import type { FinishedClock } from "../trial/selected-clock-check";
import type { InserterCounters } from "../wake-ups/inserter-counters";

export const TIGHTEN_SELECTED_MAKER = "tighten-selected";
const LABEL = "Tighten enable windows";

export interface WindowMergeCost {
    deciders: number;
    plain_count: number;
    export_count: number;
    groups: string[][];
    wake_ups_per_minute: number | null;
    signals_per_minute: number | null;
    inserter_signals_per_minute: number | null;
}

export interface PrescreenedCheckpoint {
    windows: SerializableClockWindows;
    /** Lowest cost key this checkpoint can reach (its screened cost, or its merged cost when close windows exist). */
    min_cost: number;
    uses_slice_three: boolean;
}

export interface PrescreenedPassData {
    checkpoints: PrescreenedCheckpoint[];
    counted_before: InserterCounters | undefined;
    needs_proven_long_run: boolean;
    best_windows?: SerializableClockWindows;
    best_wake_ups?: number;
    best_uses_slice_three?: boolean;
}

export interface PrescreenedBranchData {
    first: PrescreenedPassData;
    second?: PrescreenedPassData;
}

/**
 * Plain structured-cloneable checkpoints screened before Coordinated Sources so a later tightening or displaced step
 * confirms only qualifying checkpoints without re-screening, in Node and browser workers alike.
 */
export interface PrescreenedTightening {
    /** Lowest achievable cost key across screened checkpoints, or null when nothing screened lower. */
    fewest_wake_ups: number | null;
    without?: PrescreenedBranchData;
    with_late?: PrescreenedBranchData;
}

export interface TightenSelectedInput extends Pick<ClockAlternative, "id" | "maker" | "label" | "description" | "verdict" | "strategy" | "belt">,
    Pick<BlueprintGenerationResult, "clock_windows" | "used_terminal_swing_count" | "used_lcm" | "always_on_reasons" | "coordinated_sources"
        | "region_layer" | "search" | "fuel_hand_room_ticks" | "chest_drills" | "unplanned_inserter_clocks" | "unused_machines" | "derived_clock_windows"
        | "metered_takers" | "metered_input_windows" | "metered_output_windows" | "staggered_input_windows" | "region_copies"
        | "round_robin_polling" | "window_maker" | "pickups_from_entry">, FractionalSwings {
    period: number;
    wake_ups: number;
    output_swing_wait?: number;
    /** The clock was planned on output swings that are not whole, which the runs find again (`checkedSwingsOf`) */
    finds_output_swings?: true;
    disturbance_trial: ClockAlternative["assessment"]["disturbance_trial"];
    shared_lane_losses: ClockAlternative["assessment"]["shared_lane_losses"];
    as_built_holds: boolean;
    beside_sources?: StrategyRef;
    wired_inserters: number[];
    /** The listed clock's export, sent back with the worker task for the combinator check. */
    baseline_blueprint?: string;
    /** The verified merge that would ship if the selected clock were left alone. */
    merged_baseline?: WindowMergeCost;
    /**
     * Set where this clock is tightened a second time, since its tightened clock fell short in the check of the selected clock: the
     * clock as that check reads it. Each step gets the same check with its own windows, and one that does not pass is refused.
     */
    checked_as?: FinishedClock;
    /** What the maker of the clock says of it, for a description with what is measured of the shortened clock. Without it the description stays */
    described_as?: string;
    /**
     * The wakeups of the clock this one has to beat, as a cost key: one that ends with as many is of no use. Where no narrower clock
     * screens with fewer, none is confirmed (`passesOf`).
     */
    fewer_wake_ups_than?: number;
    /** Checkpoints already screened before Coordinated Sources (`pre-tighten`), reused without re-screening. */
    prescreened?: PrescreenedTightening;
}

/** Protocols with their own clock controls keep the windows their maker checked. */
export function canTightenSelected({ result, assessment, rounded }: Pick<ClockAlternative, "result" | "assessment" | "rounded">): boolean {
    const { ticks, exact_ticks } = result.simulation_duration;
    return (assessment.wake_ups_per_minute ?? 0) > 0 && Number.isInteger(ticks) && (exact_ticks?.denominator ?? 1) === 1
        && assessment.product_kind !== "fluid" && result.subtick === undefined && rounded === undefined
        && result.loop_windows === undefined && result.output_witness === undefined && result.output_cycle_plan.exhaust === undefined
        && result.secondary_planning === undefined && result.primitive_round_robin_polling === undefined
        && result.stability_check.as_built?.holds === true;
}

/** The worker view carries this only for clocks that can be tightened. */
export function tightenSelectedTaskOf(clock: { tightenInput?: TightenSelectedInput; blueprintString?: string } | undefined,
    merged_baseline?: WindowMergeCost) {
    const input = clock?.tightenInput;
    if (input === undefined || !input.as_built_holds || !(input.wake_ups > 0) || !Number.isInteger(input.period)) return null;
    const blueprint = clock?.blueprintString;
    return { id: TIGHTEN_SELECTED_MAKER, label: LABEL, only_when_needed: false as const,
        input: { ...input, ...(blueprint === undefined ? {} : { baseline_blueprint: blueprint }),
            ...(merged_baseline === undefined ? {} : { merged_baseline }) } };
}

/** Find the verified merge of the unmerged winner, including in a child run. */
export function mergedWindowReplacementOf<T>(runs: readonly (ClockAlternativeRun<T> | null)[], selected: T): T | undefined {
    const seen = new Set<string>();
    const find = (run: ClockAlternativeRun<T> | null): { merged: T | undefined } | undefined => {
        if (run === null || seen.has(run.signature)) return undefined;
        seen.add(run.signature);
        const index = run.alternatives.indexOf(selected);
        if (index >= 0) return { merged: run.merged_windows?.[index] };
        for (const child of run.also ?? []) {
            const match = find(child);
            if (match !== undefined) return match;
        }
        return undefined;
    };
    for (const run of runs) {
        const match = find(run);
        if (match !== undefined) return match.merged;
    }
    return undefined;
}

/** Replace the listed winner in its original run, including when it was listed by a child run. */
export function replaceAlternativeInRuns<T extends { id: string }>(
    runs: (ClockAlternativeRun<T> | null)[], replacement: ClockAlternativeRun<T>, selected?: T,
): (ClockAlternativeRun<T> | null)[] {
    const [clock] = replacement.alternatives;
    if (clock === undefined || (selected !== undefined && selected.id !== clock.id)) return runs;
    return replaceClockInRuns(runs, replacement, it => selected === undefined ? it.id === clock.id : it === selected);
}

/** Put the clock of `replacement` in the place of the first clock that `isReplaced` names. */
export function replaceClockInRuns<T>(
    runs: (ClockAlternativeRun<T> | null)[], replacement: ClockAlternativeRun<T>, isReplaced: (clock: T) => boolean,
): (ClockAlternativeRun<T> | null)[] {
    const [clock] = replacement.alternatives;
    let replaced_signature: string | undefined;
    const seen = new Set<string>();
    const replace = (run: ClockAlternativeRun<T>): ClockAlternativeRun<T> => {
        if (seen.has(run.signature)) return run;
        seen.add(run.signature);
        const index = replaced_signature === undefined ? run.alternatives.findIndex(isReplaced) : -1;
        if (index >= 0) {
            replaced_signature = run.signature;
            const { merged_windows, ...original } = run;
            const merged = { ...merged_windows };
            delete merged[index];
            if (replacement.merged_windows?.[0] !== undefined) merged[index] = replacement.merged_windows[0];
            return { ...original, signature: replacement.signature, ...(Object.keys(merged).length > 0 && { merged_windows: merged }),
                alternatives: run.alternatives.map((it, i) => i === index ? clock : it) };
        }
        if (run.also === undefined) return run;
        const also = run.also.map(replace);
        return also.some((it, i) => it !== run.also![i]) ? { ...run, also } : run;
    };
    const updated = runs.map(run => run === null ? null : replace(run));
    if (replaced_signature === undefined) return runs;
    // A duplicate of the original run was hidden by the old signature. Keep it hidden after the replacement.
    const discard = (run: ClockAlternativeRun<T>): ClockAlternativeRun<T> | null => {
        if (run.signature === replaced_signature && run.signature !== replacement.signature) return null;
        if (run.also === undefined) return run;
        const also = run.also.flatMap(child => discard(child) ?? []);
        return also.length !== run.also.length || also.some((it, i) => it !== run.also![i]) ? { ...run, also } : run;
    };
    return updated.map(run => run === null ? null : discard(run));
}
