import { itemLabel } from "../data/item-ref";
import { ItemSet, compareItems, sameItem } from "../data/item-ref";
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
 * The trials of a loss are the same for every build and every clock (LOSS_PLACES and LOSS_SHARES of the core's
 * execution/loss.rs): the loss is cut at four places in the window cycle, and at each it lasts a quarter, a half, three quarters and all of the time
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
import { FactorioDataService, ItemName } from "../data";
import { Chest, Entity, EntityId, ReadableEntityRegistry } from "../entities";
import { ExportShortfall } from "./export-delivery";
import { SPOIL_LIMIT_SHARE } from "../common/rule-constants";
import type { CopiesTrialVerdict } from "./shared-lane-trial";
import { textWords } from "./entity-name";
import type { RecoveryProof, RepeatProof } from "./proof-ledger";
import { loss_proof_recipes, proof_requests } from "./proof-ledger";
import { attachRowWitness, copiesScopeOf, row_layouts, SINGLE_COPY_SCOPE, wire_witnesses } from "./return-witness";
import type { RepeatCertificate } from "./plan/unclocked-run";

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
    return [...new ItemSet(loss.at.map(it => it.item))];
}

/** "supply:coal", "output:advanced-circuit", "none" */
export function lossId(loss: DisturbanceTrial): string {
    if (loss.kind === "excess") {
        return `excess:${excessItems(loss).map(item => itemLabel(item)).join("+")}`;
    }
    return loss.kind === "none" ? loss.kind : `${loss.kind}:${itemLabel(loss.item)}`;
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
const counted_trials = new WeakMap<LossOutcome, readonly LossTrial[]>();

export function withEveryTrialCounted(outcome: LossOutcome, rerun: (skipped: readonly SkippedTrial[]) => LossOutcome): LossOutcome {
    if (outcome.recovers || outcome.loss.kind === "none") return outcome;
    const skipped: SkippedTrial[] = [];
    let last = outcome;
    let ticks = outcome.ticks;
    const observed = new Map(outcome.trials.map(trial => [trial.plan_index, trial]));

    for (let failed = last.trials.find(trial => !trial.recovers); failed !== undefined; failed = last.trials.find(trial => !trial.recovers)) {
        // each run leaves out one more trial of the plan: at most as many runs as it has trials
        assert(skipped.length < outcome.planned_trials, `The trials of ${lossId(outcome.loss)} do not end after the ${outcome.planned_trials} planned`);
        skipped.push({ plan_index: failed.plan_index, stopped_after_ticks: failed.stopped_after_ticks });
        last = rerun(skipped);
        ticks += last.ticks;
        for (const trial of last.trials) {
            if (!observed.has(trial.plan_index)) observed.set(trial.plan_index, trial);
        }
    }
    const counted = { ...outcome, ticks, every_trial: { run: last.trials.length + skipped.length, recovered: last.trials.length } };
    counted_trials.set(counted, [...observed.values()]);
    return counted;
}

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
    const items = new ItemSet();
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
    for (const item of Array.from(items).sort(compareItems)) {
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
): { recovery_bins: number; hold_bins: number } {
    const recovery = Math.max(1, Math.ceil(max_recovery_window_cycles / window_cycles_per_bin));
    const hold = Math.max(1, Math.ceil(recovery_hold_window_cycles / window_cycles_per_bin));
    if (window_cycles_per_bin <= 1) {
        return { recovery_bins: recovery, hold_bins: hold };
    }
    const hold_bins = Math.max(hold, MULTI_CYCLE_HOLD_BINS);
    return { recovery_bins: Math.max(recovery, hold_bins + 1), hold_bins };
}

export interface DisturbanceTrialOptions {
    observe_repeat_proof?: true;
    loss: DisturbanceTrial;
    /** Ticks of the window cycle the windows are of */
    window_cycle_ticks: number;
    /** Items the output inserters are expected to drop in a window cycle */
    expected_output_items: number;
    /** Places in the window cycle to cut at, in place of LOSS_PLACES (execution/loss.rs): fewer make the run shorter */
    places?: readonly number[];
    /** Shares of the time the build takes to stop, in place of LOSS_SHARES (execution/loss.rs) */
    shares?: readonly number[];
    max_loss_window_cycles?: number;
    max_recovery_window_cycles?: number;
    recovery_hold_window_cycles?: number;
    /** In place of RUN_ON_EXACT_WINDOW_CYCLES (execution/loss.rs) */
    run_on_exact_window_cycles?: number;
    /** In place of MAX_RUN_ON_WINDOW_CYCLES (execution/loss.rs); 0 or less than the window: no trial runs on */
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
    copies?: {
        lanes: [];
        /**
         * The takers of a shared lane were placed by the config's array order (no positions): a partial copy's members are
         * assumed, so the core leaves a partial copy it would judge at its share unjudged (`membership_unknown`)
         */
        membership_assumed?: true;
    };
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
    /** A partial copy (one that holds only some of the output inserters): what it was judged at; absent on a full copy */
    part?: PartCopyJudged;
}

/** What a partial copy was judged at: each part of a branch it holds, at the share of that branch its arms carry */
export interface PartCopyJudged {
    /** The output inserters it holds, by the ids of their twins in the config's own copy */
    outputs: string[];
    /** Its target a bin: its parts' summed */
    expected_per_bin: number;
    /**
     * One part per branch, sink and product: the arms that may trade work, held to the branch's target a bin times the
     * planned items they carry over the branch's (`share`, frozen from the plan before the loss)
     */
    shares: { branch: string; sink: string; product: string; arms: string[]; share: number; per_bin: number }[];
    /** The branches none of its arms belong to: not judged for it */
    absent_branches?: string[];
}

/** Why a copy of a run of the copies is not judged */
export type CopyNotJudgedReason = "membership_unknown" | "missing_group" | "no_scorable_output" | "indeterminate_share";

export interface LossTrial {
    /** The trial's place in the plan of the loss, from 0 */
    plan_index: number;
    /**
     * Where in the window cycle the item went: ticks from the start of the trials, in their bin. The trials start at a
     * tick the clock counts 1 (clock_counts_one_at of execution/loss.rs; so on every run of four samples, 2026-11-14), so
     * this is the tick of the window cycle from 0. The item is gone from the tick after.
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
     * The build is back at its expected output, exactly or at the rate of every branch, and stays there (execution/loss.rs);
     * in the restore-aligned bins or in complete cycles counted from the output clock's zero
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
    repeat_proof?: RepeatProof;
    priced_repeat?: PricedRecovery;
    /** What the container held of the watched items (DisturbanceTrialOptions.watched_backlog) after each bin; absent where none are watched */
    backlog_per_bin?: number[];
    /**
     * In a run of the copies (DisturbanceTrialOptions.copies): each copy whose output is judged, in order. Absent in a run of
     * one copy. `output_per_bin` is then the output of those copies together.
     */
    copies?: CopyAfterLoss[];
    /** In a run of the copies: the copies whose output is not judged (a partial copy whose share or members are not known, or a copy with no output inserter) */
    copies_not_judged?: number[];
    /** Each of `copies_not_judged` with why */
    copies_not_judged_reasons?: { copy: number; reason: CopyNotJudgedReason }[];
    /**
     * The export belts that received less than their consumers take in those bins; absent when none did. A build that
     * is at its expected output and shortchanges an export has not recovered.
     */
    export_shortfalls?: ExportShortfall[];
}

type TrialCountAtRate = Pick<LossTrial, "recovers" | "ends_in" | "ends_in_on_the_clock">;

export type PricedRecovery = { bins: number; ticks_added: number } & (
    | { status: "sampled"; reason: "cap" | "fork_failed" }
    | { status: "proved"; evidence: RepeatCertificate; judgment: TrialCountAtRate & { proven: boolean }; copies: CopyAfterLoss[] | null }
);

/** A witness promises whole hands in every judged counter bin: a full copy's `expected`, a partial copy its own target. */
export function exactWitnessTrial(trial: TrialCountAtRate & { proven: boolean }, copies: readonly (TrialCountAtRate & Pick<CopyAfterLoss, "part">)[] | undefined,
    expected: number): boolean {
    const judged = copies ?? [trial];
    return trial.recovers && judged.length > 0 && judged.every(copy => {
        const counter = copy.ends_in_on_the_clock ?? (judged.length === 1 ? trial.ends_in_on_the_clock : undefined);
        if (judged.length > 1 && counter === undefined) return false;
        const tail = counter ?? copy.ends_in;
        const bins = trial.proven ? tail : tail.slice(-8);
        const target = ("part" in copy ? copy.part?.expected_per_bin : undefined) ?? expected;
        return copy.recovers && bins.length >= (trial.proven ? 1 : 8) && bins.every(items => items === target);
    });
}

export interface LossOutcome {
    loss: DisturbanceTrial;
    /** Ticks in a bin: the window cycle, or the whole ticks after which a fractional window cycle repeats */
    bin_ticks: number;
    /** Clock window cycles in a bin */
    window_cycles_per_bin: number;
    no_proof_stride?: true;
    expected_per_bin: number;
    /** Trials from the cold start, up to the first that does not recover */
    trials: LossTrial[];
    /** The trials the loss has: each place in the window cycle for each length; `trials` stops at the first that does not recover */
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
    const supplied = new ItemSet();
    const taken_away = new ItemSet();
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
    const outputs = Array.from(taken_away).sort((a, b) => Number(sameItem(b, target_item)) - Number(sameItem(a, target_item)));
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
export function itemsCarried(entity_registry: Pick<ReadableEntityRegistry, "getEntityById">, inserter: { filtered_items: ItemSet; source: { entity_id: EntityId } }): ItemName[] {
    if (inserter.filtered_items.size > 0) {
        return Array.from(inserter.filtered_items);
    }
    const source = entity_registry.getEntityById(inserter.source.entity_id);
    return source !== null && Entity.isMachine(source) ? source.outputs.map(output => output.item_name) : [];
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

/** One observation per planned recovery actually run, including trials counted after the first failure. */
export function recoveryProofRows(
    outcome: LossOutcome,
    copies_run?: number,
    witness = false,
    at?: { reading: number; layout_index: number },
): RecoveryProof[] {
    return (counted_trials.get(outcome) ?? outcome.trials).map(trial => {
        const row: RecoveryProof = {
            part: "recovery", loss: lossId(outcome.loss), plan_index: trial.plan_index,
            ...(copies_run !== undefined && { copies_run }),
            ...(trial.repeat_proof ?? { status: "sampled", window_cycles: trial.output_per_bin.length * outcome.window_cycles_per_bin }),
        };
        if (at !== undefined) row_layouts.set(row, at);
        if (row.status === "proved") {
            if (copies_run === undefined) {
                attachRowWitness(row, trial, SINGLE_COPY_SCOPE);
            } else if (at !== undefined) {
                const raw_witness = wire_witnesses.get(trial);
                if (raw_witness !== undefined) {
                    attachRowWitness(row, trial, copiesScopeOf(raw_witness, copies_run, at, trial.copies ?? [], trial.copies_not_judged));
                }
            }
        }
        const request = proof_requests.get(trial);
        if (request !== undefined) {
            const exact = witness && outcome.loss.kind !== "none";
            const baseline = (!exact || exactWitnessTrial(trial, trial.copies, outcome.expected_per_bin))
                && trial.recovers && !trial.copies_not_judged?.length;
            loss_proof_recipes.set(row, { request, witness: exact, baseline, no_stride: outcome.no_proof_stride });
        }
        return row;
    });
}

/** Copies verdicts are reused by object identity, as in the sampled-counter mark. */
const copies_recovery_rows = new WeakMap<CopiesTrialVerdict, readonly RecoveryProof[]>();

export function rememberCopiesRecovery<T extends CopiesTrialVerdict>(verdict: T, rows: readonly RecoveryProof[]): T {
    copies_recovery_rows.set(verdict, rows);
    return verdict;
}

export function copiesRecoveryProofRows(verdict: CopiesTrialVerdict | null): readonly RecoveryProof[] {
    return verdict === null ? [] : copies_recovery_rows.get(verdict) ?? [];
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
const verdicts_needing_sampled_recovery = new WeakSet<object>();

export function withSampledCounterRecovery<T extends { survives: boolean }>(verdict: T, needed: boolean): T {
    if (verdict.survives && needed) verdicts_needing_sampled_recovery.add(verdict);
    return verdict;
}

export function needsSampledCounterRecovery(verdict: object | null | undefined): boolean {
    return verdict != null && verdicts_needing_sampled_recovery.has(verdict);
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
