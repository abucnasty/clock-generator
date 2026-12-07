import type { Config } from "../config";
import type { ClockAlternativeRun } from "./alternatives";
import { ClockRanking, clockCost, combineClockAlternativeRuns, costKey, selectableAsStable } from "./rank";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { hasStockTheClockDoesNotSet } from "./wake-ups-from-starts";

/**
 * The confirmation cut, on by default; `GenerateClockOptions.confirmation_cut` false turns it off (the site never sets it).
 *
 * A search's confirmation is the clock-only check from a hundred and twelve start phases with the long run. Once a stable
 * clock (tier 0) is on offer, a search's clock whose long run counts strictly more wake-ups a minute than that clock ranks
 * below it: the tier, the distance from the setpoint and holding the output come before the wake-ups (`byRank`), and the
 * stable clock has the best of each. Such a check is cut, at the moment its long run is counted, to the dozen start phases
 * every clock made without a search is checked from: the unshifted run, the pickup phase starts, the long run and the other
 * taker orders run as before. Only on a build ranked by its long-run figure (none with a stock the clock does not set,
 * whose ranking is the mean over starts), never inside a region group's own generation, and never on explored runs.
 * A maker whose cut run lists a clock that is not stable runs again without the cut (`madeUnderConfirmationCut`), so its
 * clocks are the ones it makes with the switch off. A check of the dozen handed a cut confirmation carries the cut too.
 */
export interface ConfirmationCut {
    /** The start phases the check was asked for and did not run */
    phases_not_run: number;
    /** The stable clock made before this one that the cut compared it with */
    incumbent_id: string;
    incumbent_label: string;
    incumbent_wake_ups_per_minute: number;
    /** This clock's wake-ups a minute from its long run */
    wake_ups_per_minute: number;
}

/** One cut as the cut log has it: the cut, the maker that made the check, and which check it was */
export interface ConfirmationCutEvent extends ConfirmationCut {
    maker: string;
    /** "confirm": a search's confirmation; "planned": the planned windows' check after their dozen held */
    check: "confirm" | "planned";
    window_cycle_ticks: number;
    /** The maker ran again without the cut (see `madeUnderConfirmationCut`): this cut's run was not kept */
    redone?: true;
}

/** The stable clock a maker's checks are compared with, and where its cuts are reported */
export interface ConfirmationCutContext {
    maker: string;
    incumbent: { id: string; label: string; wake_ups_per_minute: number };
    on_cut?: (event: ConfirmationCutEvent) => void;
}

let current: ConfirmationCutContext | undefined;

/** Runs `make` with the cut of `context`, or with no cut at all where it is undefined */
export function withConfirmationCut<T>(context: ConfirmationCutContext | undefined, make: () => T): T {
    const before = current;
    current = context;
    try {
        return make();
    } finally {
        current = before;
    }
}

/** A maker's run made with its effects held: `keep` lets them out (its clocks not made, its log) */
export interface HeldMakerRun<R> {
    run: R;
    keep: () => void;
}

/** A maker's clocks as the redo reads them */
interface ListedRun {
    alternatives: readonly { verdict: string }[];
    also?: readonly ListedRun[];
}

/** A run that lists nothing, or lists a clock (its copies made with shared windows included) that is not stable */
function listsNothingOrNotStable(run: ListedRun | null): boolean {
    return run === null || run.alternatives.length === 0 || [run, ...(run.also ?? [])].some(it => it.alternatives.some(alternative => alternative.verdict !== "stable"));
}

/**
 * A maker run with the cut of `context`. Where a check of that run was cut and the run lists nothing, or lists a clock
 * that is not stable, the cut may have hidden what the hundred and twelve phases would find: the maker runs again with no
 * cut, as it runs with the switch off, and only that run is kept. Its cuts are reported with `redone`. Else the run made
 * with the cut is kept. `make` holds its effects until `keep`.
 */
export function madeUnderConfirmationCut<R extends ListedRun | null>(context: ConfirmationCutContext | undefined, make: () => HeldMakerRun<R>): R {
    const cuts: ConfirmationCutEvent[] = [];
    const first = withConfirmationCut(context === undefined ? undefined : { ...context, on_cut: event => { cuts.push(event); } }, make);
    if (cuts.length === 0 || !listsNothingOrNotStable(first.run)) {
        first.keep();
        cuts.forEach(event => context?.on_cut?.(event));
        return first.run;
    }
    cuts.forEach(event => context?.on_cut?.({ ...event, redone: true }));
    const again = withConfirmationCut(undefined, make);
    again.keep();
    return again.run;
}

/**
 * Whether a generation of `config` may cut: the off switch is not set, the generation is not a region group's own, and the
 * build is ranked by its long-run figure, not by the mean over starts
 */
export function confirmationCutApplies(config: Config, option: false | undefined, in_region_group: boolean): boolean {
    return option !== false && !in_region_group && !hasStockTheClockDoesNotSet(createEntityRegistryFromConfig(config));
}

/**
 * The stable clock of the runs made so far: the clock the selection ends on, where it can be selected as stable and its
 * wake-ups were counted. Undefined otherwise: then no cut is sound.
 */
export function confirmationCutIncumbent<T extends { id: string; label: string }>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
): ConfirmationCutContext["incumbent"] | undefined {
    const { alternatives, selected_index } = combineClockAlternativeRuns(runs, rankingOf);
    const selected = alternatives[selected_index];
    if (selected === undefined) return undefined;
    const ranking = rankingOf(selected);
    const cost = clockCost(ranking);
    if (!selectableAsStable(ranking) || cost === null || !Number.isFinite(cost)) return undefined;
    return { id: selected.id, label: selected.label, wake_ups_per_minute: cost };
}

/**
 * The cut of a final check whose long run counted `wake_ups_per_minute`, where a cut is open and the figure is strictly
 * above the stable clock's (to a thousandth, as `costKey`); undefined on a tie, below it, without a finite figure, or with
 * no cut open. Reports the cut where the context asks.
 */
export function confirmationCutOf(wake_ups_per_minute: number | undefined, phases_not_run: number, window_cycle_ticks: number,
    check: ConfirmationCutEvent["check"]): ConfirmationCut | undefined {
    if (current === undefined || wake_ups_per_minute === undefined || !Number.isFinite(wake_ups_per_minute)) return undefined;
    const { incumbent } = current;
    if (costKey({ wake_ups_per_minute }) <= costKey(incumbent)) return undefined;
    const cut: ConfirmationCut = {
        phases_not_run, incumbent_id: incumbent.id, incumbent_label: incumbent.label,
        incumbent_wake_ups_per_minute: incumbent.wake_ups_per_minute, wake_ups_per_minute,
    };
    current.on_cut?.({ ...cut, maker: current.maker, check, window_cycle_ticks });
    return cut;
}

/** The sentence of a clock's description where its check was cut */
export function confirmationCutNote(cut: ConfirmationCut | undefined, checked_phases: number): string {
    if (cut === undefined) return "";
    const round = (figure: number) => Math.round(figure).toLocaleString("en-US");
    return ` The search checked this clock from ${checked_phases} clock phases, not ${cut.phases_not_run}.`
        + ` ${cut.incumbent_label}, a stable clock made before it, has ${round(cut.incumbent_wake_ups_per_minute)} wakeups a minute.`
        + ` This clock has ${round(cut.wake_ups_per_minute)}.`;
}
