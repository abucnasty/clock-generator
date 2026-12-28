import { sameItem } from "../../data/item-ref";
import { windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
/**
 * The disturbance trials of a clock on the copies that share a lane (docs/stability.md, "Copies that share a lane").
 *
 * The trials of one copy (disturbance-trial.ts) run on a build whose belts are supplies that are always full: a supply
 * stop withholds the item at the belt, and every hand stops at once. A lane the copies share has no such gate: the
 * copies' takers empty it from its entry downstream, and when the item comes back it refills from the entry. So the
 * trials are made again on the run of the copies that the shared-lane verdict makes (shared-lane-verdict.ts), with the
 * same losses, places and lengths: a supply stop closes the entry of each shared lane that carries the item, and the lane
 * drains as the takers take from it; an output blockage refuses the product where every copy puts it, or, where the config
 * states its output belt, shuts the infinite end of the output belt: the belt lane is blocked from draining to the belt it joins,
 * every lane upstream backs up from there, and a hand is held only when its side belt is full. After each trial
 * every copy has to be back at the expected output of one copy, as the trials judge one copy: exactly in every window
 * cycle once its state, the lanes included, repeats, or in its last window cycles where none repeats. A trial a copy is
 * not back from runs on until the lanes settle (the state repeats), at most MAX_RUN_ON_WINDOW_CYCLES after the item is
 * back, before the copy is called short.
 *
 * They are made for a clock that holds on one copy, gets back from every loss there, and keeps every copy at its target
 * on the shared lanes; on each run of the copies the verdict makes (each reading of a lane of unknown end, each way the
 * items move), in that order, and no further than the first loss after which a copy is not back. A build whose copies
 * share no lane is not run.
 */
import { Config } from "../../config";
import { Logger } from "../../common/logger";
import type { OpenRange } from "../../data-types";
import { buildToNameOf } from "../names/build-names";
import { SerializableClockWindows } from "../clock/clock";
import { windowMap } from "../installation";
import { lanesInSentence, NO_BUILD, type BuildToName } from "../names/entity-name";
import {
    recoveredOnSampledCounter, withSampledCounterRecovery, type RecoveryProof,
} from "../assessment";
import { type CopyNotJudgedReason, DisturbanceTrial, disturbanceTrialsOf, LossOutcome, lossId, lossLabel, type PartCopyJudged, lossLimitOf, type SkippedTrial, trialCountOf,
    type TrialCount, recoveryProofRows, rememberCopiesRecovery, withEveryTrialCounted } from "../trial/disturbance-trial";
import { canonicalKey } from "../plan/canonical-key";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { copyMembershipAssumed, lossOutcomeOnSharedLanes } from "./shared-lane-model";
import { LaneFeeders, type SharedLaneLayout, sharedLaneRunsOf } from "./shared-lane-layout";
import { SHARED_LANES_JUDGED_BY_RATE } from "./shared-lane-judge-switch";
import { withoutOutputBelt } from "./shared-lane-verdict-runs";
import { outputBeltsNotRun } from "../../entities/belt/join/output-line";
import { deciderBuildOrderOf } from "../trial/trial-core";
import { plannedOutputLinesOf } from "../../config/output-lines-plan";

/** A copy that is not back at the expected output after a trial on the copies */
export interface CopyShortAfterLoss {
    /** The copy, counted from the lanes' entry: 1 is the config's own */
    copy: number;
    /** Items of the target it put down in each window cycle it ended in: the cycle that repeats, or its last ones */
    items_per_window_cycle: number[];
}

/** What the trials on the copies that share a lane found about one clock */
export interface CopiesTrialVerdict {
    /** Every copy got back to the expected output of one copy after every trial */
    survives: boolean;
    /** The lanes the copies share, by "belt/lane" */
    lanes: string[];
    /** Items one copy puts down a window cycle at its expected output */
    expected_output_items: number;
    /** The loss after which a copy is not back, as lossLabel words it; absent where every copy is back */
    broken_by?: string;
    /**
     * The trial of that loss: where in the window cycle it was cut, how long the item was gone, whether the state of the
     * run repeated (the lanes settled, and the copies end so for good), and the window cycles it was run for after the
     * item was back
     */
    trial?: { cut_at: number; loss_ticks: number; until_stopped: boolean; proven: boolean; window_cycles_after: number };
    /** The trials of that loss on the copies, as numbers, in the shape of the trials of one copy (`DisturbanceTrialVerdict.trial_counts`); absent where every copy is back */
    trial_counts?: TrialCount[];
    /** The copies not back after it, from the lanes' entry */
    short?: CopyShortAfterLoss[];
    /** The copies whose output is not judged: a partial copy whose members or share are not known, or a copy with no output inserter */
    copies_not_judged?: number[];
    /** Each of `copies_not_judged` with why (the core's reasons) */
    copies_not_judged_reasons?: { copy: number; reason: CopyNotJudgedReason }[];
    /**
     * "Copy membership assumed": the takers of a lane the copies share have no positions, or two of them stand at one place
     * along the flow on either side of the partial copy's edge, so the partial copy's takers follow the config's array order. A partial copy is then not judged at its share; a copy judged before keeps its verdict.
     */
    copy_membership_assumed?: true;
    /** Each partial copy judged at its share, with its members and its verdict */
    partial_copies?: PartialCopyVerdict[];
    /** The most window cycles a copy took to be back over the trials; null where one is not back */
    recovered_after_window_cycles: number | null;
    /** Why the trials were not made on the copies; absent where they were */
    not_tried?: string;
    /** The sentence the result shows, where a copy is not back */
    text?: string;
}

/** A partial copy judged at its share of each branch it holds, over the trials on the copies */
export interface PartialCopyVerdict {
    /** The copy, counted from the lanes' entry */
    copy: number;
    /** Its takers on each lane the copies share, in order along the flow */
    members: { lane: string; takers: string[] }[];
    /** What it was judged at: its output inserters, its parts and their shares (normalized once), the branches it does not hold */
    judged_at: PartCopyJudged;
    /** It was back at its share after every trial it was judged in */
    recovers: boolean;
    /**
     * The trial that decides the verdict, as the proof ledger's recovery rows name it (`copies_run`, `loss` by `lossId`,
     * `plan_index`): the first it is not back from, else the last it was judged in
     */
    evidence: { copies_run: number; loss: string; plan_index: number; proven: boolean };
}

/** The takers a copy (from 1) holds on each lane the copies share, in order along the flow */
function membersOf(layout: SharedLaneLayout, copy: number): PartialCopyVerdict["members"] {
    return layout.rows.filter(row => row.copies > 1).map(row => ({ lane: `${row.belt_id}/${row.lane}`,
        takers: row.takers.filter(taker => taker.copy === copy - 1).map(taker => taker.inserter_id) }));
}

/** "3" or "3 and 4" or "3, 4 and 5" */
const listed = (values: readonly (number | string)[]) => values.length <= 1 ? values.join("") : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;

/**
 * "Accumulator stops arriving at the entry of the accumulator lane, which the 11 copies share, and comes back. Copy 3 from
 * the entry ends at 288, 288 and 304 a window cycle, where one copy makes 352." One fact a sentence. With `infinite_end`,
 * the output blockage of a config that states its output belt: "Automation science pack is not taken away at the infinite
 * end of the output belt: the infinite end is shut, and every lane upstream backs up from there. Then the infinite end
 * opens again. ..." A lane is named by its item (entity-name.ts, `build`: the config's). A short partial copy (`partial`) is named
 * so, with its share as the output it is short of: "Copy 2 from the entry, the partial copy, ends at 64 and 48 a window
 * cycle, where its share makes 64. One copy makes 96."
 */
export function describeCopiesShort(loss: DisturbanceTrial, lanes: readonly string[], copies: number, short: readonly CopyShortAfterLoss[], expected: number,
    infinite_end = false, build: BuildToName = NO_BUILD, partial: readonly Pick<PartialCopyVerdict, "copy" | "judged_at">[] = []): string {
    const label = lossLabel(loss);
    const figure = (items: number) => items.toLocaleString("en-US");
    const shareOf = (copy: number) => partial.find(it => it.copy === copy)?.judged_at.expected_per_bin;
    const each = short.map(it => {
        const share = shareOf(it.copy);
        const ends = `ends at ${listed(it.items_per_window_cycle.map(figure))} a period`;
        return share === undefined ? `Copy ${it.copy} from the entry ${ends}` : `Copy ${it.copy} from the entry, the partial copy, ${ends}, where its share makes ${figure(share)}`;
    });
    // a partial copy is short of its share, not of one copy's output
    const ends = short.some(it => shareOf(it.copy) !== undefined)
        ? `${each.join(". ")}. One copy makes ${figure(expected)}.`
        : `${each.join(". ")}, where one copy makes ${figure(expected)}.`;
    if (infinite_end) {
        return `${label[0].toUpperCase()}${label.slice(1)} at the infinite end of the output belt: the infinite end is shut, and every lane `
            + `upstream backs up from there. Then the infinite end opens again. ${ends}`;
    }
    const where = loss.kind === "supply"
        ? ` at the entry of ${lanesInSentence(lanes.map(key => { const [belt_id, lane] = key.split("/").map(Number); return { belt_id, lane }; }), build)}, `
            + (copies > 1 ? `which the ${copies} copies share` : "which several inserters of the build take from")
        : copies > 1 ? ` from the ${copies} copies` : " from the build";
    const back = loss.kind === "supply" ? "comes back" : "is taken away again";
    return `${label[0].toUpperCase()}${label.slice(1)}${where}, and ${back}. ${ends}`;
}

/**
 * The trials of a clock on the copies that share a lane (see the module's description); null where the copies share no
 * lane, which makes no run. `given` is the config the shared-lane verdict judges the clock on, with its output swings; a stated
 * output belt that the simulator cannot run is left out, as there.
 * Made every time it is asked: the verdict with the copies (copies-verdict.ts) keeps it for a generation.
 */
export function copiesDisturbanceTrial(given: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle,
    expected_output_items: number, logger: Logger, feeders?: LaneFeeders): CopiesTrialVerdict | null {
    const config = outputBeltsNotRun(given).size === 0 ? given : withoutOutputBelt(given);
    const { lanes, readings } = sharedLaneRunsOf(config, undefined, feeders);
    if (!lanes.some(lane => lane.shared)) return null;
    return triedOnCopies(config, lanes, readings, clock_windows, window_cycle, expected_output_items, logger);
}

/**
 * What the trials of a clock on the copies that share a lane are a function of: which trials they are (those on the copies, with the
 * lanes they share, apart from those of one copy: `disturbanceTrialKey`), the config, the order the window deciders are built in on
 * each reading of the lanes it runs (in a tick in which two windows open together, it decides which inserter goes first), the windows,
 * the window cycle and the items one copy is expected to move a window cycle. Null where one of them cannot be written as a key
 * (`canonicalKey`) or the order cannot be worked out: the trials are then made without the memo.
 */
export function copiesTrialKey(config: Config, clock_windows: SerializableClockWindows, window_cycle_ticks: number, expected_output_items: number): string | null {
    return copiesCheckKeys(config, clock_windows, window_cycle_ticks, expected_output_items).trials;
}

/**
 * The keys of the two checks of a clock with the copies, from one reading of the config: of the check of the lanes the copies share
 * (`shared_lanes`: which check it is, the lanes, the config, the order of the window deciders on each reading of the lanes, the windows
 * and the window cycle; null where the build has no lane the check runs) and of the trials on the copies (`trials`: `copiesTrialKey`;
 * null where the copies share no lane). Either is null too where it cannot be made, whatever stops it: that check is then made
 * without the memo, and an error of the config or the windows is met there, where the check's own handling gives it.
 */
export function copiesCheckKeys(config: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle,
    expected_output_items: number, feeders?: LaneFeeders): { shared_lanes: string | null; trials: string | null } {
    try {
        return checkKeysOf(config, clock_windows, window_cycle, expected_output_items, feeders);
    } catch {
        return { shared_lanes: null, trials: null };
    }
}

/** Why the key of a check of the shared lanes could not be made: building it threw, or it holds a value a key cannot write (`canonicalKey`) */
export type JudgedKeyUnavailable = "key_threw" | "key_not_canonical";

/** The key of one check of the shared lanes (`sharedLaneJudgedKeyOf`), or why there is none */
export type JudgedCheckKey = { key: string } | { unavailable: JudgedKeyUnavailable };

/** What the keys of both checks with the copies are made of, from one reading of the config (`checkKeysOf`) */
interface CheckKeyParts {
    runs: ReturnType<typeof sharedLaneRunsOf>;
    /** The feeders of the lanes, sorted, where the build has any */
    fed: { feeders?: [string, readonly unknown[]][] };
    /** The windows as ranges, and the window cycle in ticks, as the runs of the copies build each reading */
    windows: Map<string, OpenRange[]>;
    window_cycle_ticks: number;
}

function checkKeyPartsOf(config: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle, feeders?: LaneFeeders): CheckKeyParts {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const runs = sharedLaneRunsOf(config, undefined, feeders);
    // the feeders of the lanes, where the build has any, are part of both keys: the runs of the copies take their items from them
    const fed = feeders === undefined || feeders.size === 0 ? {} : { feeders: [...feeders].sort(([a], [b]) => a.localeCompare(b)) };
    const windows = windowMap(clock_windows);
    return { runs, fed, windows, window_cycle_ticks };
}

/** The order the window deciders are built in on each reading of the lanes, as the runs of the copies build each reading (runOnSharedLanes) */
function deciderOrdersOf(parts: CheckKeyParts): Record<string, number>[] {
    return parts.runs.readings.map(({ under }) => deciderBuildOrderOf({ ...under, overrides: { ...under.overrides, derive_clock_windows: false } }, parts.windows, parts.window_cycle_ticks));
}

/**
 * The run memo's key of the check of the shared lanes of a build that has a lane the check runs: which check it is, the lanes it
 * runs, the config, the order of the window deciders on each reading of the lanes, the windows and the window cycle. Null where one
 * of them cannot be written as a key (`canonicalKey`).
 */
function sharedLanesKeyOf(parts: CheckKeyParts, decider_orders: readonly Record<string, number>[], config: Config,
    clock_windows: SerializableClockWindows, window_cycle: WindowCycle): string | null {
    const modelled = parts.runs.lanes.map(lane => `${lane.belt_id}/${lane.lane}`);
    // the judge of the lanes is part of the key only where it is switched on, so that the key stays as it was with it off
    return canonicalKey([{ check: "shared_lanes", lanes: modelled, ...(SHARED_LANES_JUDGED_BY_RATE && { by_rate: true }), ...parts.fed }, config, decider_orders, clock_windows, window_cycle]);
}

/**
 * The key of one check of the shared lanes, from what the check is given (lane-row provenance, `judgedConfigHashOf`): never throws.
 * Where the build has a lane the check runs, it is the run memo's key of the check (`copiesCheckKeys`), the same text, so that two
 * checks with one key are one check. Where it has none (the output belt alone, a plain output lane), the run memo keeps no key and
 * this one is made in the same shape with no lane, the order of the window deciders read from the config as given, its wiring
 * included (`deciderBuildOrderOf`): two such checks that differ only in their wiring have two keys. Where building the key throws,
 * `key_threw`; where it holds a value a key cannot write, `key_not_canonical`.
 */
export function sharedLaneJudgedKeyOf(config: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle, feeders?: LaneFeeders): JudgedCheckKey {
    let key: string | null;
    try {
        const parts = checkKeyPartsOf(config, clock_windows, window_cycle, feeders);
        if (parts.runs.lanes.length > 0) key = sharedLanesKeyOf(parts, deciderOrdersOf(parts), config, clock_windows, window_cycle);
        else {
            const order = deciderBuildOrderOf({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, parts.windows, parts.window_cycle_ticks);
            key = canonicalKey([{ check: "shared_lanes", lanes: [], ...(SHARED_LANES_JUDGED_BY_RATE && { by_rate: true }), ...parts.fed }, config, [order], clock_windows, window_cycle]);
        }
    } catch {
        return { unavailable: "key_threw" };
    }
    return key === null ? { unavailable: "key_not_canonical" } : { key };
}

function checkKeysOf(config: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle,
    expected_output_items: number, feeders?: LaneFeeders): { shared_lanes: string | null; trials: string | null } {
    const parts = checkKeyPartsOf(config, clock_windows, window_cycle, feeders);
    const { runs, fed } = parts;
    const lanes = runs.lanes.filter(lane => lane.shared).map(lane => `${lane.belt_id}/${lane.lane}`);
    if (runs.lanes.length === 0) return { shared_lanes: null, trials: null };
    const decider_orders = deciderOrdersOf(parts);
    return {
        shared_lanes: sharedLanesKeyOf(parts, decider_orders, config, clock_windows, window_cycle),
        trials: lanes.length === 0 ? null : canonicalKey([{ trial: "copies", lanes, ...fed }, config, decider_orders, clock_windows, window_cycle, expected_output_items]),
    };
}

/**
 * What the trials on the copies say of the copies not judged (with the core's reasons) and of each partial copy judged at
 * its share, gathered over the runs of the copies: `note` each outcome with its layout and run (from 1), then `fields` gives
 * them for the verdict. A partial copy's verdict is its first trial it is not back from, else the last it was judged in.
 */
export function copiesJudged(): {
    note(outcome: LossOutcome, layout: SharedLaneLayout, copies_run: number): void;
    fields(): Pick<CopiesTrialVerdict, "copies_not_judged" | "copies_not_judged_reasons" | "partial_copies">;
} {
    const not_judged = new Set<number>();
    const reasons = new Map<number, CopyNotJudgedReason>();
    const partial = new Map<number, PartialCopyVerdict>();
    return {
        note: (outcome, layout, copies_run) => outcome.trials.forEach(trial => {
            trial.copies_not_judged?.forEach(copy => not_judged.add(copy));
            trial.copies_not_judged_reasons?.forEach(({ copy, reason }) => { if (!reasons.has(copy)) reasons.set(copy, reason); });
            for (const judged of trial.copies ?? []) {
                if (judged.part === undefined) continue;
                const prior = partial.get(judged.copy);
                if (prior !== undefined && !prior.recovers) continue;
                partial.set(judged.copy, { copy: judged.copy, members: membersOf(layout, judged.copy), judged_at: judged.part, recovers: judged.recovers,
                    evidence: { copies_run, loss: lossId(outcome.loss), plan_index: trial.plan_index, proven: trial.proven } });
            }
        }),
        fields: () => ({
            ...(not_judged.size > 0 && { copies_not_judged: [...not_judged].sort((a, b) => a - b) }),
            ...(reasons.size > 0 && { copies_not_judged_reasons: [...reasons].sort(([a], [b]) => a - b).map(([copy, reason]) => ({ copy, reason })) }),
            ...(partial.size > 0 && { partial_copies: [...partial.values()].sort((a, b) => a.copy - b.copy) }),
        }),
    };
}

function triedOnCopies(config: Config, lanes: ReturnType<typeof sharedLaneRunsOf>["lanes"], readings: ReturnType<typeof sharedLaneRunsOf>["readings"],
    clock_windows: SerializableClockWindows, window_cycle: WindowCycle, expected_output_items: number, logger: Logger): CopiesTrialVerdict {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const windows = windowMap(clock_windows);
    const shared_keys = lanes.filter(lane => lane.shared).map(lane => `${lane.belt_id}/${lane.lane}`);
    const registry = createEntityRegistryFromConfig(config);
    const losses = disturbanceTrialsOf(registry, config.setpoint.item);
    const loss_limit = lossLimitOf(registry);
    const assumed = readings.some(({ under, layouts }) => layouts.some(layout => copyMembershipAssumed(under, layout)));
    const base: CopiesTrialVerdict = { survives: true, lanes: shared_keys, expected_output_items, recovered_after_window_cycles: 0,
        ...(assumed && { copy_membership_assumed: true as const }) };
    const judged = copiesJudged();
    const noted = (outcome: LossOutcome, layout: SharedLaneLayout) => judged.note(outcome, layout, copies_run);
    const judgedCopies = () => judged.fields();
    let recovered = 0;
    let needs_sampled_recovery = false;
    let copies_run = 0;
    const rows: RecoveryProof[] = [];
    for (const [reading, { under, layouts }] of readings.entries()) {
        for (const [layout_index, layout] of layouts.entries()) {
            copies_run++;
            const at = { reading, layout_index };
            // `runOnSharedLanes(...).disturbance_trial`, through the run backend's hook above the seam where one is installed
            const runOf = (loss: DisturbanceTrial, skipped?: readonly SkippedTrial[]): LossOutcome => lossOutcomeOnSharedLanes(under, windows, window_cycle, layout, 1, logger,
                { loss, window_cycle_ticks, expected_output_items, loss_limit_ticks: loss_limit?.ticks, observe_repeat_proof: true, ...(skipped !== undefined && { skipped_trials: skipped }) });
            // a loss a copy is not back from has every trial of its plan counted (withEveryTrialCounted)
            const outcomeOf = (loss: DisturbanceTrial): LossOutcome => {
                const outcome = withEveryTrialCounted(runOf(loss), skipped => runOf(loss, skipped));
                rows.push(...recoveryProofRows(outcome, copies_run, false, at));
                return outcome;
            };
            // the run with nothing cut, judged as the others: copies that are not at the expected output in every window
            // cycle without a loss cannot be judged after one
            const undisturbed = outcomeOf({ kind: "none" });
            noted(undisturbed, layout);
            if (!undisturbed.recovers) {
                const short = (undisturbed.trials[0]?.copies ?? []).filter(it => !it.recovers).map(it => it.copy);
                return rememberCopiesRecovery({ ...base, recovered_after_window_cycles: null,
                    not_tried: `with nothing cut, copy ${listed(short)} from the entry is not at the expected output in every period` }, rows);
            }
            for (const loss of losses) {
                const outcome = outcomeOf(loss);
                noted(outcome, layout);
                if (!outcome.recovers) {
                    const trial = outcome.trials[outcome.trials.length - 1];
                    const count = trialCountOf(outcome);
                    const short = (trial.copies ?? []).filter(it => !it.recovers).map(it => ({ copy: it.copy, items_per_window_cycle: it.ends_in }));
                    const loss_lanes = loss.kind === "supply"
                        ? lanes.filter(lane => lane.shared && sameItem(under.belts.find(belt => belt.id === lane.belt_id)?.lanes[lane.lane - 1]?.ingredient, loss.item)).map(lane => `${lane.belt_id}/${lane.lane}`)
                        : shared_keys;
                    const copies = under.setpoint.copies;
                    logger.log(`On the ${copies} copies, ${lossLabel(loss)}: copy ${listed(short.map(it => it.copy))} not back`);
                    return rememberCopiesRecovery({ ...base, survives: false, broken_by: lossLabel(loss), recovered_after_window_cycles: null,
                        trial: { cut_at: trial.cut_at, loss_ticks: trial.loss_ticks, until_stopped: trial.until_stopped, proven: trial.proven,
                            window_cycles_after: trial.output_per_bin.length * outcome.window_cycles_per_bin }, short,
                        ...(count !== null && { trial_counts: [count] }),
                        ...judgedCopies(),
                        text: describeCopiesShort(loss, loss_lanes.length > 0 ? loss_lanes : shared_keys, copies, short, expected_output_items,
                            loss.kind === "output" && (under.output_belt !== undefined || plannedOutputLinesOf(under) !== null) && sameItem(loss.item, under.setpoint.item), buildToNameOf(config),
                            judged.fields().partial_copies) }, rows);
                }
                recovered = Math.max(recovered, (outcome.recovered_after_bins ?? 0) * outcome.window_cycles_per_bin);
                needs_sampled_recovery ||= recoveredOnSampledCounter(outcome);
            }
        }
    }
    return rememberCopiesRecovery(withSampledCounterRecovery({
        ...base, recovered_after_window_cycles: recovered,
        ...judgedCopies(),
    }, needs_sampled_recovery), rows);
}
