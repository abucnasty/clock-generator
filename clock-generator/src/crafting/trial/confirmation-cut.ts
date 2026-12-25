import type { Config } from "../../config";
import { needsSampledCounterRecovery } from "../assessment";
import { costKey, type StableClockOnOffer } from "../search";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { hasStockTheClockDoesNotSet } from "../wake-ups/wake-ups-from-starts";

/**
 * The confirmation cut, on by default; `GenerateClockOptions.confirmation_cut` false turns it off.
 *
 * A search's confirmation is the clock-only check from a hundred and twelve start phases with the long run. Once a stable
 * clock (tier 0) is on offer, a search's clock whose long run counts strictly more wake-ups a minute than that clock ranks
 * below it: the tier, the distance from the setpoint and holding the output come before the wake-ups (`byRank`), and the
 * stable clock has the best of each. Such a check is cut, at the moment its long run is counted, to the dozen start phases
 * every clock made without a search is checked from: the unshifted run, the pickup phase starts and the long run
 * run as before. Only on a build ranked by its long-run figure (none with a stock the clock does not set,
 * whose ranking is the mean over starts), never inside a region group's own generation, and never on explored runs.
 * The stable clock is the one on offer when the stage of searches starts (`stableClockOnOffer`), never one a search of the same
 * stage made: Node's generation runs the stage's searches one after another, the site's coordinator sends them to its workers
 * together (`runClockAlternativeTask` with a `TaskConfirmationCut`), and both cut the same checks.
 * A maker runs again without the cut where its cut run lists a clock that is not stable or a shortened confirmation
 * that needs sampled counter recovery. A check of the dozen handed a cut confirmation carries the cut too.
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
    incumbent: StableClockOnOffer;
    onCut?: (event: ConfirmationCutEvent) => void;
    /** Set once a check of the maker's run was cut */
    cut_made?: true;
}

/**
 * What the site's coordinator sends a search task with (`runClockAlternativeTask`): the stable clock on offer when the stage of
 * searches started, and of the clocks assessed before the task, the signatures of those whose runs list only stable clocks
 * (a task that makes one of those again lists nothing: see `madeUnderConfirmationCut`)
 */
export interface TaskConfirmationCut {
    incumbent: StableClockOnOffer;
    stable_signatures: readonly string[];
}

let current: ConfirmationCutContext | undefined;
export function confirmationCutActive() { return current !== undefined; }
/** Whether the maker that runs had a check cut, so that it runs again where a clock of it is not stable (`needsConfirmationRedo`) */
export function confirmationCutMade() { return current?.cut_made === true; }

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

interface ListedAlternative {
    verdict: string;
    result?: { stability_check: { as_built?: { confirmation_cut?: ConfirmationCut } } };
    assessment?: { disturbance_trial: object | null };
}

function needsFullConfirmation(alternative: ListedAlternative): boolean {
    return alternative.verdict === "stable" && alternative.result?.stability_check.as_built?.confirmation_cut !== undefined
        && needsSampledCounterRecovery(alternative.assessment?.disturbance_trial);
}

const merged_clocks_needing_full_confirmation = new WeakSet<{ holds: boolean }>();

/** A clock already assessed by another task can still need full confirmation in this search. */
export function mergedClockCheck(holds: boolean, alternative?: ListedAlternative): { holds: boolean } {
    const check = { holds };
    if (alternative !== undefined && needsFullConfirmation(alternative)) merged_clocks_needing_full_confirmation.add(check);
    return check;
}

/** A maker's clocks as the redo reads them */
interface ListedRun {
    signature?: string;
    alternatives: readonly ListedAlternative[];
    also?: readonly ListedRun[];
    /** Set where the run made a clock another run assessed, and so lists nothing: whether that clock's own check held */
    merged_away?: { holds: boolean };
}

/**
 * Checks for an empty list, a non-stable clock or a clock that needs full confirmation, including shared-window variants.
 * A run merged away as a clock assessed before it (a site task's) counts as listing that clock, stable, where its run lists only
 * stable clocks (`stable_signatures`) and its own check held: Node, which passes no assessed clocks, lists the clock again
 * and judges it by its own check and the verdicts it shares by signature.
 */
function needsConfirmationRedo(run: ListedRun | null, stable_signatures: ReadonlySet<string>): boolean {
    if (run === null) return true;
    const listed_elsewhere = run.merged_away?.holds === true && run.signature !== undefined && stable_signatures.has(run.signature);
    return (run.alternatives.length === 0 && !listed_elsewhere)
        || (run.merged_away !== undefined && merged_clocks_needing_full_confirmation.has(run.merged_away))
        || [run, ...(run.also ?? [])].some(it => it.alternatives.some(alternative => alternative.verdict !== "stable" || needsFullConfirmation(alternative)));
}

/**
 * A maker run with the cut of `context`. A cut run that needs a redo runs again with the cut off, and only that run is kept.
 * Its cuts are reported with `redone`. `make` holds its effects until `keep`. `stable_signatures`: see `needsConfirmationRedo`.
 */
export function madeUnderConfirmationCut<R extends ListedRun | null>(context: ConfirmationCutContext | undefined, make: () => HeldMakerRun<R>,
    stable_signatures: ReadonlySet<string> = new Set()): R {
    const cuts: ConfirmationCutEvent[] = [];
    const first = withConfirmationCut(context === undefined ? undefined : { ...context, onCut: event => { cuts.push(event); } }, make);
    if (cuts.length === 0 || !needsConfirmationRedo(first.run, stable_signatures)) {
        first.keep();
        cuts.forEach(event => context?.onCut?.(event));
        return first.run;
    }
    cuts.forEach(event => context?.onCut?.({ ...event, redone: true }));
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
    current.cut_made = true;
    current.onCut?.({ ...cut, maker: current.maker, check, window_cycle_ticks });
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
