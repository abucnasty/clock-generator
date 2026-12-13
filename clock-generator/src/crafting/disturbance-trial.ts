/**
 * Whether a clock survives backpressure loss (GOALS.md, "Backpressure Loss"): an item of the build stops arriving for
 * a while, or its output stops being taken, the machines run dry or fill up, and when it comes back the build has to
 * return to its expected output under the same clock by itself.
 *
 * A loss is run as the rule words it. The belts and chests around a build are a supply that is always full and a
 * place that always takes; for the length of a loss one item is withheld from them, or one is refused by them (see
 * SupplyGate). The loss lasts until the build has stopped: nothing was picked up, dropped, crafted or burned for a
 * whole window cycle, so every machine that depends on the item is dry or full and everything else has backed up to its
 * limits. Then the item comes back, at a place in the window cycle the trial names, and what the output inserters drop
 * is counted window cycle by window cycle from that tick on.
 *
 * The trials of a loss are the same for every build and every clock (see LOSS_PLACES and LOSS_SHARES): the loss is
 * cut at four places in the window cycle, and at each it lasts a quarter, a half, three quarters and all of the time
 * the build takes to stop. A loss that runs its course is restored at the place in the window cycle it was cut at. Where
 * the clock stands when the item comes back decides which window sees a machine first, and a loss that ends before
 * the build has stopped leaves the machines part empty or part full, which one that runs its course never does.
 * One run makes the trials of a loss one after the other.
 *
 * A run of a loss stops at the first trial that the clock does not recover from. For such a loss, the trials after it are
 * then run too (withEveryTrialCounted), so that the result counts every trial of the loss. The losses of a clock stop at
 * the first it does not recover from (see disturbanceTrialOf): the clock does not recover whatever the rest do, and the
 * losses left are reported as not tried. A clock that recovers from everything runs every trial once.
 */
import assert from "../common/assert";
import { atRateFrom, cycleAtRate, firstBinAtRate, type BranchBins } from "./terminal-rate";
import { FactorioDataService, ItemName } from "../data";
import { Chest, Entity, EntityId, ReadableEntityRegistry } from "../entities";
import { ExportShortfall, ExportedItem, exportShortfallOfBins } from "./export-delivery";
import { SPOIL_LIMIT_SHARE } from "../common/rule-constants";
import type { CopiesTrialVerdict } from "./shared-lane-trial";
interface WindowCycleClock {
    readonly windowCycleDuration: { ticks: number };
    readonly is_game_clock: boolean;
    clockTick(): number;
}
import { textWords } from "./entity-name";

export type DisturbanceTrial =
    /** Nothing is cut: the run as it is, counted as the runs with a loss are */
    | { kind: "none" }
    /** The item stops arriving: no belt and no infinity chest has it */
    | { kind: "supply"; item: ItemName }
    /** The item is not taken away: the belts are full of it, and so are the chests the build puts it into */
    | { kind: "output"; item: ItemName }
    /** Results that come by chance come over their mean: their machines place more of them at once (see ExcessLoss) */
    | ExcessLoss;

/**
 * More of the results that come by chance than their expected amount, as the game's rolls give them in a run of window cycles
 * over the mean (the simulator gives every result at its expected amount). Each machine of `at` places `count` more of
 * its item at once into its result target, or into its own output where it has none, at each place in the window cycle. The
 * build has to hold its expected output through it, every window cycle: an excess the clock takes up costs it nothing, and
 * one it does not costs it a hand of its output, which it does not get back (on the recycler that voids iron ore, the
 * inserters that bring the ore in wait while what came back fills the recycler to its insertion limit). The excess is
 * the backlog the random margins say the container takes up (`CraftingMargin.backlog`, excessLossOf in
 * random-margins.ts).
 */
export interface ExcessLoss {
    kind: "excess";
    at: readonly { machine_id: string; item: ItemName; count: number }[];
}

/** The items of an excess, each once, in the order of its machines */
function excessItems(loss: ExcessLoss): ItemName[] {
    return [...new Set(loss.at.map(it => it.item))];
}

/** "supply:coal", "output:advanced-circuit", "none" */
export function lossId(loss: DisturbanceTrial): string {
    if (loss.kind === "excess") {
        return `excess:${excessItems(loss).join("+")}`;
    }
    return loss.kind === "none" ? loss.kind : `${loss.kind}:${loss.item}`;
}

/** "coal stops arriving", "advanced circuit is not taken away": the item by its game name, as a sentence has it */
export function lossLabel(loss: DisturbanceTrial): string {
    if (loss.kind === "none") {
        return "nothing is cut";
    }
    if (loss.kind === "excess") {
        const items = excessItems(loss).map(item => textWords().item(item));
        return items.length === 1 ? `${items[0]} comes over its mean` : `${items.join(" and ")} come over their mean`;
    }
    const item = textWords().item(loss.item);
    return loss.kind === "output" ? `${item} is not taken away` : `${item} stops arriving`;
}

/** One trial of a loss: where in the window cycle it starts, in ticks from the start of a window cycle, and when it ends */
type LossTrialPlan =
    /** The loss lasts until the build has stopped, and ends at this place in the window cycle */
    | { cut_at: number; restore_at: number }
    /** The loss lasts this many ticks, whatever the build is doing by then */
    | { cut_at: number; loss_ticks: number };

/** Places in the window cycle a loss is cut at, as shares of the window cycle */
export const LOSS_PLACES: readonly number[] = [0, 1 / 4, 1 / 2, 3 / 4];
/**
 * How long a loss lasts, as shares of the ticks the build takes to stop once the item is gone. 1 is a loss that
 * runs its course: it lasts until the build has stopped, and is restored at the place in the window cycle it was cut at.
 */
export const LOSS_SHARES: readonly number[] = [1 / 4, 1 / 2, 3 / 4, 1];

/** The trials of a loss that runs its course: one for each place */
export function lossTrialsUntilStopped(bin_ticks: number, places: readonly number[] = LOSS_PLACES): LossTrialPlan[] {
    return places.map(place => ({ cut_at: Math.floor(place * bin_ticks), restore_at: Math.floor(place * bin_ticks) }));
}

/**
 * The trials of a loss that ends part of the way: for each share under 1 and each place, a loss of that share of
 * `stops_after_ticks`, the ticks the build takes to stop.
 */
export function lossTrialsPartOfTheWay(
    bin_ticks: number,
    stops_after_ticks: number,
    places: readonly number[] = LOSS_PLACES,
    shares: readonly number[] = LOSS_SHARES,
): LossTrialPlan[] {
    return shares.filter(share => share < 1).flatMap(share => places.map(place =>
        ({ cut_at: Math.floor(place * bin_ticks), loss_ticks: Math.max(1, Math.ceil(share * stops_after_ticks)) })));
}

/**
 * How many trials a loss has, as runLossTrials plans them: one with nothing cut; an excess, or a loss of fixed ticks, one at
 * each place; any other loss one at each place that runs its course (one at the first place where `shares` has no 1) and one
 * at each place for each share under 1. A run stops at the first trial that does not recover; withEveryTrialCounted runs
 * the rest.
 */
export function plannedTrialsOf(loss: DisturbanceTrial, places: readonly number[], shares: readonly number[], fixed_loss_ticks?: number): number {
    if (loss.kind === "none") return 1;
    if (loss.kind === "excess" || fixed_loss_ticks !== undefined) return places.length;
    return (shares.includes(1) ? places.length : 1) + places.length * shares.filter(share => share < 1).length;
}

/**
 * The trials of a loss that breaks a clock, as numbers: those its plan has, those run (every trial of the plan, see
 * withEveryTrialCounted: `run` equals `planned`), those the build recovers from, and the first it does not recover from.
 * The counts are of the run that broke it: from the cold start on one copy, or the first run of the copies under which
 * the clock does not recover.
 */
export interface TrialCount {
    /** The loss: a supply stop, an output blockage or an excess of results that come by chance, and its items */
    loss: { kind: "supply" | "output" | "excess"; items: ItemName[] };
    planned: number;
    run: number;
    recovered: number;
    /**
     * The first trial the build does not recover from: where in the window cycle it was cut (LossTrial.cut_at), how long
     * the item was gone, and whether the loss was to last until the build had stopped. `over` where the bins it ended in carry
     * more than the expected output (each copy that is not back, in a run of the copies): it did not fall short, it put down
     * more; absent where it fell short or was at the expected output in sum.
     */
    first_not_recovered: { cut_at: number; loss_ticks: number; until_stopped: boolean; over?: true };
}

/** Whether bins carry more than `expected_per_bin` each, in sum */
const overExpected = (bins: readonly number[], expected_per_bin: number) =>
    bins.length > 0 && bins.reduce((sum, it) => sum + it, 0) > expected_per_bin * bins.length;

/** Whether a trial that does not recover ended over its expected output: its own bins, or in a run of the copies each copy's that is not back */
function endedOver(trial: LossTrial, expected_per_bin: number): boolean {
    const not_back = trial.copies?.filter(copy => !copy.recovers);
    return not_back !== undefined && not_back.length > 0 ? not_back.every(copy => overExpected(copy.ends_in, expected_per_bin))
        : trial.copies === undefined && overExpected(trial.ends_in, expected_per_bin);
}

/** The trials of a loss as numbers (TrialCount); null for a loss the clock recovers from, or one with no trial */
export function trialCountOf(outcome: Pick<LossOutcome, "loss" | "trials" | "planned_trials" | "recovers" | "every_trial" | "expected_per_bin">): TrialCount | null {
    const loss = outcome.loss;
    const first = outcome.trials.find(trial => !trial.recovers);
    if (outcome.recovers || loss.kind === "none" || first === undefined) return null;
    return {
        loss: { kind: loss.kind, items: loss.kind === "excess" ? excessItems(loss) : [loss.item] },
        planned: outcome.planned_trials,
        run: outcome.every_trial?.run ?? outcome.trials.length,
        recovered: outcome.every_trial?.recovered ?? outcome.trials.filter(trial => trial.recovers).length,
        first_not_recovered: { cut_at: first.cut_at, loss_ticks: first.loss_ticks, until_stopped: first.until_stopped,
            ...(endedOver(first, outcome.expected_per_bin) && { over: true as const }) },
    };
}

/**
 * A loss the clock does not recover from, with every trial of its plan run: the run of the loss stops at the first trial
 * that does not recover, so `rerun` runs the loss again from the same start with each trial that did not recover left out
 * (DisturbanceTrialOptions.skipped_trials), as often as a trial after them does not recover. The runs are the same up to
 * the trial left out, so the trial after it starts from the state the build was in before that trial began: the state of
 * the run at the end of the last bin of the trial before (at the end of the warm-up, before the first trial), as if that
 * loss had not happened. The outcome stays the one given (its trials up to the first that does not recover, which the
 * verdict names), with `every_trial` and the ticks of the runs added. A loss it recovers from is given back as it is, and
 * `rerun` is not called.
 */
export function withEveryTrialCounted(outcome: LossOutcome, rerun: (skipped: readonly SkippedTrial[]) => LossOutcome): LossOutcome {
    if (outcome.recovers || outcome.loss.kind === "none") return outcome;
    const skipped: SkippedTrial[] = [];
    let last = outcome;
    let ticks = outcome.ticks;
    for (let failed = last.trials.find(trial => !trial.recovers); failed !== undefined; failed = last.trials.find(trial => !trial.recovers)) {
        // each run leaves out one more trial of the plan: at most as many runs as it has trials
        assert(skipped.length < outcome.planned_trials, `The trials of ${lossId(outcome.loss)} do not end after the ${outcome.planned_trials} planned`);
        skipped.push({ plan_index: failed.plan_index, stopped_after_ticks: failed.stopped_after_ticks });
        last = rerun(skipped);
        ticks += last.ticks;
    }
    return { ...outcome, ticks, every_trial: { run: last.trials.length + skipped.length, recovered: last.trials.length } };
}

/** A loss ends at the latest after this many window cycles, whether the build has stopped or not */
export const MAX_LOSS_WINDOW_CYCLES = 200;

/** The losses a build whose items spoil is tried with: shorter than `ticks`, which `item`, its first to spoil, sets */
export interface LossLimit {
    ticks: number;
    item: ItemName;
}

/**
 * The limit of the losses a build is tried with, when an item of it spoils: SPOIL_LIMIT_SHARE of the spoil time of the
 * item that spoils first, of every item its machines take, make or burn and its inserters are set to move. In the game
 * a loss longer than that spoils the items the build holds, and no clock brings it back: a loss reaches them later than
 * it starts (the items in a machine are older than the loss), and an item that comes back takes a while to reach them.
 * Null for a build none of whose items spoil.
 */
export function lossLimitOf(
    entity_registry: Pick<ReadableEntityRegistry, "getAll">,
    spoilTicksOf: (item: ItemName) => number | null = item => FactorioDataService.itemSpoilTicks(item),
): LossLimit | null {
    const items = new Set<ItemName>();
    for (const entity of entity_registry.getAll()) {
        if (Entity.isMachine(entity)) {
            entity.inputs.forEach((_, item) => items.add(item));
            entity.outputs.forEach(output => items.add(output.item_name));
            if (entity.fuel_slot !== undefined) {
                items.add(entity.fuel_slot.fuel.item_name);
            }
        } else if (Entity.isInserter(entity)) {
            entity.filtered_items.forEach(item => items.add(item));
        }
    }
    let first: { item: ItemName; spoil_ticks: number } | null = null;
    for (const item of Array.from(items).sort()) {
        const spoil_ticks = spoilTicksOf(item);
        if (spoil_ticks !== null && (first === null || spoil_ticks < first.spoil_ticks)) {
            first = { item, spoil_ticks };
        }
    }
    return first === null ? null : { ticks: first.spoil_ticks * SPOIL_LIMIT_SHARE, item: first.item };
}
/**
 * Window cycles after the item is back in which the build has to be at its expected output again. A run on clock windows
 * alone repeats once its state does, so most trials end long before: with the state of a window cycle boundary seen
 * before, what the build did since then is what it does for good.
 */
export const MAX_RECOVERY_WINDOW_CYCLES = 40;
/**
 * Where the state cannot be compared (a fuel inserter on a clock of its own does not repeat with the window cycle), the
 * build has recovered when this many window cycles at the end of the recovery are all at the expected output.
 */
const RECOVERY_HOLD_WINDOW_CYCLES = 8;
/**
 * A trial that is short late in its window runs on (see runsOn): until this many window cycles at the expected output follow
 * its last short one, or its state repeats, and is judged on them. More than any stretch at the expected output that a
 * short window cycle followed in the samples' trials (35 window cycles, agricultural science's batched swings after a loss of
 * nutrients, run on to 200 window cycles); as many as the window has (MAX_RECOVERY_WINDOW_CYCLES), a choice of its own.
 */
export const RUN_ON_EXACT_WINDOW_CYCLES = 40;
/** A trial that runs on ends at the latest this many window cycles after the item is back */
export const MAX_RUN_ON_WINDOW_CYCLES = 200;
/**
 * A trial is short late when it was at the expected output in the RECOVERY_HOLD_WINDOW_CYCLES before this mark (as a recovery
 * without a repeated state has to end) and is short after it only: it would be back in a window this long, and falls
 * short in the last RECOVERY_HOLD_WINDOW_CYCLES of MAX_RECOVERY_WINDOW_CYCLES.
 */
export const LATE_AFTER_WINDOW_CYCLES = MAX_RECOVERY_WINDOW_CYCLES - RECOVERY_HOLD_WINDOW_CYCLES;

/**
 * Where a bin holds more than one window cycle (the whole ticks a subtick clock repeats in), the fewest bins a trial is held
 * to at its end (see recoveryBinsOf)
 */
export const MULTI_CYCLE_HOLD_BINS = 2;

const RECOVERY_TRANSIENT_TICKS = 48_000;
const RECOVERY_HOLD_TICKS = 24_000;
const MIN_TRANSIENT_BINS = 3;
const MIN_HOLD_BINS = 2;

/**
 * The bins a trial is given to be back at its expected output (`recovery_bins`) and the bins at its end it is held to where no
 * state repeated (`hold_bins`): the window cycles of each, in whole bins. A bin of one window cycle has them as they are. A bin
 * of more window cycles (a subtick clock's) is held to MULTI_CYCLE_HOLD_BINS at least, and given one bin more than it is held
 * to: the first bin after the item is back holds what the loss held back (the hand an output blockage kept, the backlog that
 * drains), so it is never one of the bins the trial is held to exactly.
 */
export function recoveryBinsOf(
    window_cycles_per_bin: number,
    max_recovery_window_cycles = MAX_RECOVERY_WINDOW_CYCLES,
    recovery_hold_window_cycles = RECOVERY_HOLD_WINDOW_CYCLES,
    bin_ticks?: number,
): { recovery_bins: number; hold_bins: number } {
    const recovery = Math.max(1, Math.ceil(max_recovery_window_cycles / window_cycles_per_bin));
    const hold = Math.max(1, Math.ceil(recovery_hold_window_cycles / window_cycles_per_bin));
    const base_hold = window_cycles_per_bin <= 1 ? hold : Math.max(hold, MULTI_CYCLE_HOLD_BINS);
    const base_recovery = window_cycles_per_bin <= 1 ? recovery : Math.max(recovery, base_hold + 1);
    if (bin_ticks === undefined || bin_ticks <= 1200 || recovery_hold_window_cycles !== RECOVERY_HOLD_WINDOW_CYCLES) {
        return { recovery_bins: base_recovery, hold_bins: base_hold };
    }
    const hold_bins = Math.min(base_hold, Math.max(MIN_HOLD_BINS, Math.ceil(RECOVERY_HOLD_TICKS / bin_ticks)));
    const transient_bins = Math.max(MIN_TRANSIENT_BINS, Math.ceil(RECOVERY_TRANSIENT_TICKS / bin_ticks));
    return { recovery_bins: Math.min(base_recovery, Math.max(transient_bins, hold_bins) + hold_bins), hold_bins };
}

/**
 * The bins at the end of an unproven trial that its verdict held to the expected output. With `bin_ticks`, a long bin has a
 * shorter first horizon (recoveryBinsOf): a trial back in it ends there, held to its `hold_bins`. A trial not back in it runs on
 * to the full horizon and is judged as without the first, held to the full `hold_bins`.
 */
export function heldBinsOf(bins_run: number, window_cycles_per_bin: number, bin_ticks: number): number {
    const first = recoveryBinsOf(window_cycles_per_bin, undefined, undefined, bin_ticks);
    return bins_run <= first.recovery_bins ? first.hold_bins : recoveryBinsOf(window_cycles_per_bin).hold_bins;
}

/**
 * Ticks from a cut to the first tick at or after `elapsed` ticks from it that is a whole number of window cycles from it, within
 * a tick: where the clock stands where it stood at the cut. The window cycle is `bin.ticks / bin.window_cycles` (a subtick
 * clock's p/q), counted in whole numbers so that no rounding moves the tick; for a whole-tick window cycle, the next multiple of it.
 */
export function wholeWindowCyclesAfter(elapsed: number, bin: { ticks: number; window_cycles: number }): number {
    if (elapsed <= 0) {
        return 0;
    }
    // the fewest window cycles k whose ticks, rounded up, reach `elapsed`: k * p / q > elapsed - 1
    const window_cycles = Math.floor(((elapsed - 1) * bin.window_cycles) / bin.ticks) + 1;
    return Math.ceil((window_cycles * bin.ticks) / bin.window_cycles);
}

/**
 * Whether a trial that is not back at the end of its window runs on: no state of it repeated (one that did proves what
 * it does for good), it is not at the rate from any bin before `late_after_bins` on (it fell behind its share after the
 * mark), and it was at the rate over the `back_bins` bins before the mark. A bin of many window cycles (a subtick clock's)
 * leaves no room for that: such a trial does not run on.
 *
 * @param branches the bins of each branch of the terminal outputs into sinks that never block (see terminal-rate.ts);
 *                 without them the output as one branch with no hand to spare
 */
export function runsOn(
    output_per_bin: readonly number[],
    expected_per_bin: number,
    repeats_from: number | null,
    late_after_bins: number,
    back_bins: number,
    branches: readonly BranchBins[] = [{ bins: output_per_bin, share_per_bin: expected_per_bin, hand: 0, takes_surplus: false }],
): boolean {
    if (repeats_from !== null || late_after_bins < back_bins || back_bins < 1) {
        return false;
    }
    const before_the_mark = branches.map(branch => ({ ...branch, bins: branch.bins.slice(late_after_bins - back_bins, late_after_bins) }));
    return firstBinAtRate(branches) >= late_after_bins && atRateFrom(before_the_mark, 0);
}

export interface DisturbanceTrialOptions {
    loss: DisturbanceTrial;
    /** Ticks of the window cycle the windows are of */
    window_cycle_ticks: number;
    /** Items the output inserters are expected to drop in a window cycle */
    expected_output_items: number;
    /** Places in the window cycle to cut at, in place of LOSS_PLACES: fewer make the run shorter */
    places?: readonly number[];
    /** Shares of the time the build takes to stop, in place of LOSS_SHARES */
    shares?: readonly number[];
    max_loss_window_cycles?: number;
    max_recovery_window_cycles?: number;
    recovery_hold_window_cycles?: number;
    /** In place of RUN_ON_EXACT_WINDOW_CYCLES */
    run_on_exact_window_cycles?: number;
    /** In place of MAX_RUN_ON_WINDOW_CYCLES; 0 or less than the window: no trial runs on */
    max_run_on_window_cycles?: number;
    /** In place of LATE_AFTER_WINDOW_CYCLES */
    late_after_window_cycles?: number;
    /** A loss lasts fewer ticks than this (see lossLimitOf); without it, as long as the build takes to stop */
    loss_limit_ticks?: number;
    /**
     * Every trial cuts the item for this many ticks, at each place, and none runs until the build has stopped: for a loss
     * whose recovery is worked out by arithmetic and only confirmed here (a result of windows for results that come by
     * small chances, exhaust.ts)
     */
    fixed_loss_ticks?: number;
    /**
     * Items whose count in a container is watched: a trial recovers only where, after its recovery window cycles, the container
     * holds no more of them than `limit` (the backlog the loss left has drained)
     */
    watched_backlog?: { container_id: string; items: readonly ItemName[]; limit: number };
    /**
     * The run holds every copy of the build on the lanes they share (shared-lane-trial.ts): a supply stop closes the entry of
     * each of those lanes that carries the item, and the output of each copy is judged on its own
     */
    copies?: { lanes: [] };
    /**
     * Trials of the plan that are not run (by their place in the plan, LossTrial.plan_index): the next trial starts from the
     * state the run was in before such a trial, at the end of the last bin of the trial before it (or at the start of the
     * trials), as the build would be had that loss not happened. Each keeps the ticks it took to stop, for the lengths of the
     * trials that end part of the way (see withEveryTrialCounted).
     */
    skipped_trials?: readonly SkippedTrial[];
}

/** A trial of a plan that a run of the loss leaves out (DisturbanceTrialOptions.skipped_trials) */
export interface SkippedTrial {
    plan_index: number;
    stopped_after_ticks: number | null;
}

/** What one copy put down after a trial of a run of the copies, and whether it was back at the expected output */
export interface CopyAfterLoss {
    /** The copy, counted from the lanes' entry: 1 is the config's own */
    copy: number;
    recovers: boolean;
    /** The bins the copy ended in: those that repeat when the state did, or the last ones it was held to */
    ends_in: number[];
    /** The complete counter bins the copy was held to when sampled on its clock */
    ends_in_on_the_clock?: number[];
    /** When the copy recovered on its sampled counter, in bins from the first tick after restoration */
    recovered_after_bins?: number;
}

export interface LossTrial {
    /** The trial's place in the plan of the loss, from 0 */
    plan_index: number;
    /**
     * Where in the window cycle the item went: ticks from the start of the trials, in their bin. The trials start at a
     * tick the clock counts 1 (clockCountsOneAt; so on every run of four samples, 2026-11-14), so this is the tick of the
     * window cycle from 0. The item is gone from the tick after.
     */
    cut_at: number;
    /** Where in the window cycle it came back */
    restore_at: number;
    /** Whether the loss lasted until the build had stopped; false for one that was planned to end part of the way */
    until_stopped: boolean;
    /** Ticks the item was gone */
    loss_ticks: number;
    /** The loss was to last until the build had stopped, and ended at the loss limit first (loss_limit_ticks) */
    ended_at_limit?: true;
    /** What the output inserters dropped in those ticks */
    output_during_loss: number;
    /** Ticks from the cut to the last thing the build did; null when it was still doing something as the loss ended */
    stopped_after_ticks: number | null;
    /** What the output inserters dropped in each bin after the item was back, the first bin starting in that tick */
    output_per_bin: number[];
    /**
     * The build is back at its expected output, exactly or at the rate of every branch, and stays there (see judgeRecovery);
     * in the restore-aligned bins or in complete cycles counted from the output clock's zero (see judgedCopies)
     */
    recovers: boolean;
    /**
     * Bins after the item was back before the first from which it is at the rate. For a repeat counted on the clock, this
     * is the bin its repeat begins at. For a sampled counter, this is the wait from the first tick after restoration in
     * units of one complete bin. Null when it does not recover.
     */
    recovered_after_bins: number | null;
    /** The state of the build repeated, so what it did in its last bins it does for good; without it the verdict is of the bins run */
    proven: boolean;
    /** The bins the build ended in: those that repeat when `proven`, or the last ones it was held to */
    ends_in: number[];
    /**
     * In a run of one copy that was counted on the clock, the cycles of the repeat or the complete sampled bins it was
     * held to. In a run of the copies, each copy's sampled bins are reported on that copy.
     */
    ends_in_on_the_clock?: number[];
    /** Bins run past the recovery window, as a trial short late in it runs on; absent when it did not */
    ran_on_bins?: number;
    /** What the container held of the watched items (DisturbanceTrialOptions.watched_backlog) after each bin; absent where none are watched */
    backlog_per_bin?: number[];
    /**
     * In a run of the copies (DisturbanceTrialOptions.copies): each copy whose output is judged, in order. Absent in a run of
     * one copy. `output_per_bin` is then the output of those copies together.
     */
    copies?: CopyAfterLoss[];
    /** In a run of the copies: the copies that hold only part of the output inserters, whose output is not judged */
    copies_not_judged?: number[];
    /**
     * The export belts that received less than their consumers take in those bins; absent when none did. A build that
     * is at its expected output and shortchanges an export has not recovered.
     */
    export_shortfalls?: ExportShortfall[];
}

/** An export belt of the build, with the inserters that fill it as the simulation holds them */
export interface WatchedExport {
    exported: ExportedItem;
}

export interface LossOutcome {
    loss: DisturbanceTrial;
    /** Ticks in a bin: the window cycle, or the whole ticks after which a fractional window cycle repeats */
    bin_ticks: number;
    /** Clock window cycles in a bin */
    window_cycles_per_bin: number;
    expected_per_bin: number;
    /** Trials from the cold start, up to the first that does not recover */
    trials: LossTrial[];
    /** The trials the loss has: each place in the window cycle for each length (plannedTrialsOf); `trials` stops at the first that does not recover */
    planned_trials: number;
    /** Where the trials after the first that does not recover were run too (withEveryTrialCounted): every trial planned, and those the build recovers from */
    every_trial?: { run: number; recovered: number };
    /** Every trial recovers */
    recovers: boolean;
    /** The most bins a trial took to be back at the expected output; null when one does not recover */
    recovered_after_bins: number | null;
    /** The most ticks the build went on after a cut, over the trials that ran their course; null when it had not stopped at the cap in one of them */
    stopped_after_ticks: number | null;
    /** Ticks simulated for the trials of the loss */
    ticks: number;
}

/**
 * The losses a build can have: one for each item an inserter takes off a belt or out of an infinity chest, and one
 * for each item an inserter puts onto a belt or into a chest nothing takes from. The product the build is for comes
 * first among the last kind. A mining drill is no supply that stops: the ore is in the ground. Fluids are left out,
 * as the simulator leaves them out: a loss of a fluid is not tried.
 */
export function disturbanceTrialsOf(entity_registry: Pick<ReadableEntityRegistry, "getAll" | "getEntityById">, target_item?: ItemName): DisturbanceTrial[] {
    const inserters = entity_registry.getAll().filter(Entity.isInserter);
    const supplied = new Set<ItemName>();
    const taken_away = new Set<ItemName>();
    for (const inserter of inserters) {
        const source = entity_registry.getEntityById(inserter.source.entity_id);
        if (source !== null && (Entity.isBelt(source) || (Entity.isChest(source) && Chest.isInfinityChest(source)))) {
            inserter.filtered_items.forEach(item_name => supplied.add(item_name));
        }
        const sink = entity_registry.getEntityById(inserter.sink.entity_id);
        if (sink !== null && (Entity.isBelt(sink) || (Entity.isChest(sink) && !isEmptiedByTheBuild(inserters, sink.entity_id)))) {
            itemsCarried(entity_registry, inserter).forEach(item_name => taken_away.add(item_name));
        }
    }
    const outputs = Array.from(taken_away).sort((a, b) => Number(b === target_item) - Number(a === target_item));
    return [
        ...Array.from(supplied, item => ({ kind: "supply", item }) as const),
        ...outputs.map(item => ({ kind: "output", item }) as const),
    ];
}

/** Whether an inserter of the build takes from the chest, so that what is put into it does not stay */
export function isEmptiedByTheBuild(inserters: readonly { source: { entity_id: EntityId } }[], chest_id: EntityId): boolean {
    return inserters.some(it => it.source.entity_id.id === chest_id.id);
}

/** The items an inserter moves: its filters, or without any, what the machine it takes from makes */
export function itemsCarried(entity_registry: Pick<ReadableEntityRegistry, "getEntityById">, inserter: { filtered_items: Set<ItemName>; source: { entity_id: EntityId } }): ItemName[] {
    if (inserter.filtered_items.size > 0) {
        return Array.from(inserter.filtered_items);
    }
    const source = entity_registry.getEntityById(inserter.source.entity_id);
    return source !== null && Entity.isMachine(source) ? source.outputs.map(output => output.item_name) : [];
}

/**
 * Whether the build is back at its expected output, from what it dropped in each bin after the item came back: exactly
 * in every bin, or, where every terminal output drops into a sink that never blocks, back at the rate of every branch
 * (terminal-rate.ts), each carrying its share over the cycle in whole hands. The bins before the first from which every
 * branch is at the rate to the end are the ones it took to get back.
 *
 * @param repeats_from with the state at the end of the last bin equal to the state at the end of this bin (0: the
 *                     tick the item came back), the bins after it repeat for good: they have to carry every share
 *                     (cycleAtRate); null when no state repeated
 * @param hold_bins without a repeat, the bins at the end that all have to be at the rate, from the first of them
 * @param branches the bins of each branch; without them the output as one branch with no hand to spare
 */
export function judgeRecovery(
    output_per_bin: readonly number[],
    expected_per_bin: number,
    repeats_from: number | null,
    hold_bins: number,
    branches: readonly BranchBins[] = [{ bins: output_per_bin, share_per_bin: expected_per_bin, hand: 0, takes_surplus: false }],
): Pick<LossTrial, "recovers" | "recovered_after_bins" | "proven" | "ends_in"> {
    const proven = repeats_from !== null;
    const ends_in = proven ? output_per_bin.slice(repeats_from) : output_per_bin.slice(-hold_bins);
    const from = firstBinAtRate(branches);
    const from_bin = (start: number) => branches.map(branch => ({ ...branch, bins: branch.bins.slice(start) }));
    const recovers = ends_in.length > 0 && (proven
        ? cycleAtRate(from_bin(repeats_from)) && from <= repeats_from
        : output_per_bin.length >= hold_bins && from <= output_per_bin.length - hold_bins && atRateFrom(branches, output_per_bin.length - hold_bins));
    return { recovers, recovered_after_bins: recovers ? from : null, proven, ends_in };
}

/**
 * A recovery that also holds the export belts to what their consumers take, in the bins the output is judged on: the bins
 * that repeat when the state did, or the last ones the build was held to. A build at its expected output that comes up short
 * on an export has not recovered.
 */
export function judgedWithExports(
    judged: JudgedRecovery,
    watched: readonly WatchedExport[],
    export_per_bin: readonly (readonly number[])[],
    bin_ticks: number,
    repeats_from: number | null,
    hold_bins: number,
): JudgedRecovery & Pick<LossTrial, "export_shortfalls"> {
    const short = watched.flatMap((it, at) => {
        const bins = repeats_from !== null ? export_per_bin[at].slice(repeats_from) : export_per_bin[at].slice(-hold_bins);
        return bins.length === 0 ? [] : exportShortfallOfBins(it.exported, bins, bin_ticks, judged.proven) ?? [];
    });
    return short.length === 0 ? judged : { ...judged, recovers: false, recovered_after_bins: null, export_shortfalls: short };
}

/** What a trial's output is judged to have done, including the bins counted on the clock where used */
export type JudgedRecovery = Pick<LossTrial, "recovers" | "recovered_after_bins" | "proven" | "ends_in" | "ends_in_on_the_clock">;

/**
 * Whether a trial's repeat is counted again on the clock where its bins are not at the rate: in the trials of a loss, on
 * one copy and on the copies. The run with nothing cut is the check of what the clock holds, and the runs from the other
 * lane phases are that check too: they are judged in their bins only.
 */
export function countedOnTheClock(loss: DisturbanceTrial): boolean {
    return loss.kind !== "none";
}

/**
 * The tick of the run at which the clock of the window cycle counts 1, as one of the ticks `bin_ticks` apart that do: from
 * the clocks of the game of that window cycle (the windows of the clock) where the run has them, else from any clock of it.
 * The bins are whole ticks: the window cycle, or the whole ticks a subtick clock repeats in, which its count also starts
 * again at. Null where the run has no such clock or its clocks do not agree.
 */
export function clockCountsOneAt(clocks: readonly WindowCycleClock[], window_cycle_ticks: number, bin_ticks: number, now: number): number | null {
    const of_the_cycle = clocks.filter(clock => Math.abs(clock.windowCycleDuration.ticks - window_cycle_ticks) < 1e-9);
    const game = of_the_cycle.filter(clock => clock.is_game_clock);
    const starts = new Set((game.length > 0 ? game : of_the_cycle).map(clock => ((now - clock.clockTick()) % bin_ticks + bin_ticks) % bin_ticks));
    return starts.size === 1 ? [...starts][0] : null;
}

/**
 * The window cycles of a repeat counted on the clock, from the running total of a branch's items at the start of each bin
 * (and at the end of the last: one more value than `marks`) and at the tick the clock counts 1 in each bin. A repeated state
 * does for good what it did since, so the window cycle that runs from the last bin's mark over the end of the repeat goes on
 * from the repeat's start to the first bin's mark: the repeat is as many whole window cycles on the clock as it has bins.
 */
export function repeatOnTheClock(starts: readonly number[], marks: readonly number[], repeats_from: number): number[] {
    const bins = marks.length;
    const window_cycles: number[] = [];
    for (let bin = repeats_from; bin < bins - 1; bin++) window_cycles.push(marks[bin + 1] - marks[bin]);
    window_cycles.push(starts[bins] - marks[bins - 1] + marks[repeats_from] - starts[repeats_from]);
    return window_cycles;
}

/**
 * A repeat whose bins are not at the rate, judged again by its window cycles counted on the clock (`on_the_clock`: each
 * branch's, see repeatOnTheClock): where every window cycle is at the rate by the judgement of a repeat's bins
 * (cycleAtRate), the trial is back from the bin the repeat begins at. A hand that drops on one side of a bin's edge or the
 * other moves items between bins, not between the window cycles of the clock. A trial that is back in its bins stays as it
 * is judged; so does one with no repeat.
 */
export function judgedOnTheClock(judged: JudgedRecovery, on_the_clock: readonly BranchBins[], repeats_from: number | null): JudgedRecovery {
    if (judged.recovers || repeats_from === null || !judged.proven) return judged;
    const window_cycles = on_the_clock[0].bins.map((_items, at) => on_the_clock.reduce((sum, branch) => sum + branch.bins[at], 0));
    return cycleAtRate(on_the_clock)
        ? { ...judged, recovers: true, recovered_after_bins: repeats_from, ends_in_on_the_clock: window_cycles }
        : { ...judged, ends_in_on_the_clock: window_cycles };
}

interface SampledCounter {
    /** Ticks from the first post-restore tick to the first observed boundary */
    first_boundary_after_ticks: number;
    /** Cumulative output before the boundary tick in each restore bin */
    marks: readonly number[];
    /** Cumulative output after the last observed tick */
    end: number;
}

/** Complete cycles between observed counter boundaries. The observation end can supply a boundary if it aligns. */
export function sampledCounterBins(counter: SampledCounter): number[] {
    const { first_boundary_after_ticks, marks, end } = counter;
    const bins = marks.slice(1).map((total, index) => total - marks[index]);
    if (first_boundary_after_ticks === 0 && marks.length > 0) bins.push(end - marks[marks.length - 1]);
    return bins;
}

/** What one copy of a trial put down after the item was back (with one copy, the build's output) */
export interface CopyBins {
    bins: readonly number[];
    /** The bins of each of its branches (terminal-rate.ts) */
    branches: readonly BranchBins[];
    /**
     * Where its repeat is counted on the clock: each branch's running total at the start of each bin and at the end of the
     * last (`starts`), and at the tick the clock counts 1 in each bin (`marks`), as repeatOnTheClock takes them
     */
    on_the_clock?: { starts: readonly (readonly number[])[]; marks: readonly (readonly number[])[] };
    /** Counts for a sampled trial whose output clocks on this copy agree on zero */
    sampled_on_the_clock?: SampledCounter;
}

/**
 * A trial of one copy or of the copies: each copy judged on its own (judgeRecovery), its repeat counted again on the clock
 * where its bins are not at the rate and it has the totals for it (judgedOnTheClock). Once observation is finished, an
 * exact-target copy of a disturbed trial may also be counted over its complete observed cycles. The trial is back when
 * every copy is (judgedTogether).
 */
export function judgedCopies(copies: readonly CopyBins[], output_per_bin: readonly number[], expected_per_bin: number, repeats_from: number | null,
    hold_bins: number, sampled?: { disturbed: boolean; bin_ticks: number }): { each: JudgedRecovery[]; judged: JudgedRecovery } {
    const each = copies.map(copy => {
        const judged = judgeRecovery(copy.bins, expected_per_bin, repeats_from, hold_bins, copy.branches);
        if (judged.recovers) return judged;
        const totals = copy.on_the_clock;
        if (repeats_from !== null) {
            if (totals === undefined) return judged;
            const counted = copy.branches.map((branch, index) => ({ ...branch, bins: repeatOnTheClock(totals.starts[index], totals.marks[index], repeats_from) }));
            return judgedOnTheClock(judged, counted, repeats_from);
        }
        const counter = copy.sampled_on_the_clock;
        const [branch] = copy.branches;
        if (!sampled?.disturbed || counter === undefined || copy.branches.length !== 1 || branch.takes_surplus || branch.hand !== 0) return judged;
        const bins = sampledCounterBins(counter);
        const counted = judgeRecovery(bins, expected_per_bin, null, hold_bins, [{ ...branch, bins }]);
        const from = counted.recovered_after_bins;
        return {
            ...judged,
            recovers: counted.recovers,
            recovered_after_bins: from === null ? null : (counter.first_boundary_after_ticks + from * sampled.bin_ticks) / sampled.bin_ticks,
            ends_in_on_the_clock: counted.ends_in,
        };
    });
    return { each, judged: judgedTogether(each, output_per_bin, repeats_from, hold_bins) };
}

/**
 * A trial of the copies, each copy judged on its own (`each`): back where every copy is, after the most bins a copy took.
 * With one copy, as that copy is.
 *
 * @param output_per_bin the output of the copies together, whose bins the trial ends in are those of the repeat, or the last `hold_bins`
 */
export function judgedTogether(each: readonly JudgedRecovery[], output_per_bin: readonly number[], repeats_from: number | null, hold_bins: number): JudgedRecovery {
    if (each.length === 1) return each[0];
    const recovers = each.every(it => it.recovers);
    return {
        recovers,
        recovered_after_bins: recovers ? Math.max(...each.map(it => it.recovered_after_bins!)) : null,
        proven: repeats_from !== null,
        ends_in: repeats_from !== null ? output_per_bin.slice(repeats_from) : output_per_bin.slice(-hold_bins),
    };
}

/** What a clock does under every loss of its build */
export interface DisturbanceTrialReport {
    window_cycle_ticks: number;
    expected_output_items: number;
    /** The run with nothing cut, counted as the others: a clock that is off here is off without any loss */
    undisturbed: LossOutcome;
    /** Those of the losses of the build (see disturbanceTrialsOf) that were tried, in the order they were tried */
    losses: LossOutcome[];
    /** The losses after the first the clock does not get back from, which were not tried (see disturbanceTrialOf) */
    not_tried: DisturbanceTrial[];
    /** The clock holds its expected output undisturbed and gets back to it after every loss */
    survives: boolean;
    /** The losses it does not get back from, by lossId */
    broken_by: string[];
    /** The most window cycles it took to be back at the expected output over all trials; null when it does not survive */
    recovered_after_window_cycles: number | null;
    /** Ticks simulated for the trials of all losses, without the warm-up of each run */
    ticks: number;
    /** The limit of the losses tried, for a build whose items spoil (lossLimitOf); null for any other */
    loss_limit: LossLimit | null;
}

export function reportOf(
    window_cycle_ticks: number,
    expected_output_items: number,
    undisturbed: LossOutcome,
    losses: LossOutcome[],
    loss_limit: LossLimit | null = null,
    not_tried: DisturbanceTrial[] = [],
): DisturbanceTrialReport {
    const broken_by = losses.filter(outcome => !outcome.recovers).map(outcome => lossId(outcome.loss));
    const survives = undisturbed.recovers && broken_by.length === 0;
    return {
        window_cycle_ticks,
        expected_output_items,
        undisturbed,
        losses,
        not_tried,
        survives,
        broken_by,
        recovered_after_window_cycles: survives ? Math.max(0, ...losses.map(outcome => (outcome.recovered_after_bins ?? 0) * outcome.window_cycles_per_bin)) : null,
        ticks: undisturbed.ticks + losses.reduce((sum, outcome) => sum + outcome.ticks, 0),
        loss_limit,
    };
}

/** What the trials found about one clock, in the words a list of clocks needs */
export interface DisturbanceTrialVerdict {
    /** The clock gets back to its expected output after every loss of its build */
    survives: boolean;
    /** The losses it does not get back from, as lossLabel words them: "coal stops arriving" */
    broken_by: string[];
    /**
     * The losses that were not tried, as lossLabel words them, since an earlier loss already showed that the clock does
     * not recover: the ones after the first that it does not get back from. Absent when every loss was tried.
     */
    not_tried?: string[];
    /** The most window cycles it took to be back at the expected output over all trials; null when it does not survive */
    recovered_after_window_cycles: number | null;
    /** The longest elapsed recovery after restore on one copy, in game ticks. Older verdicts may lack it. */
    recovered_after_ticks?: number | null;
    /** For a build whose items spoil: the losses were shorter than this (lossLimitOf); absent for any other build */
    loss_limit?: LossLimit;
    /**
     * The trials on the copies that share a lane (shared-lane-trial.ts), where the copies share one and the clock gets back
     * from every loss on one copy: a loss after which a copy is not back is in `broken_by` too. Absent where they were not
     * made.
     */
    on_copies?: CopiesTrialVerdict;
    /** The trials of each loss of one copy that breaks the clock, as numbers, in the order of `broken_by`; absent where none breaks it */
    trial_counts?: TrialCount[];
}

/**
 * The recovery judge only tries sampled counter bins after the restore-aligned count fails.
 * Read the final trial verdict, which includes checks such as export delivery.
 */
export function recoveredOnSampledCounter(outcome: LossOutcome): boolean {
    return outcome.loss.kind !== "none" && outcome.recovers && outcome.trials.some(trial =>
        trial.recovers && !trial.proven && (trial.ends_in_on_the_clock !== undefined
            || trial.copies?.some(copy => copy.recovers && copy.ends_in_on_the_clock !== undefined)));
}

// Keep this with the verdict object so memoized assessments can use it without exporting it with the clock.
const verdictsNeedingSampledRecovery = new WeakSet<object>();

export function withSampledCounterRecovery<T extends { survives: boolean }>(verdict: T, needed: boolean): T {
    if (verdict.survives && needed) verdictsNeedingSampledRecovery.add(verdict);
    return verdict;
}

export function needsSampledCounterRecovery(verdict: object | null | undefined): boolean {
    return verdict != null && verdictsNeedingSampledRecovery.has(verdict);
}

export function verdictOf(report: DisturbanceTrialReport): DisturbanceTrialVerdict {
    const trial_counts = report.losses.flatMap(outcome => trialCountOf(outcome) ?? []);
    return withSampledCounterRecovery({
        survives: report.survives,
        broken_by: report.losses.filter(outcome => !outcome.recovers).map(outcome => lossLabel(outcome.loss)),
        ...(report.not_tried.length > 0 && { not_tried: report.not_tried.map(lossLabel) }),
        recovered_after_window_cycles: report.recovered_after_window_cycles,
        recovered_after_ticks: report.survives
            ? Math.max(0, ...report.losses.map(outcome => Math.round((outcome.recovered_after_bins ?? 0) * outcome.bin_ticks)))
            : null,
        ...(report.loss_limit !== null && { loss_limit: report.loss_limit }),
        ...(trial_counts.length > 0 && { trial_counts }),
    }, report.survives && report.losses.some(recoveredOnSampledCounter));
}
