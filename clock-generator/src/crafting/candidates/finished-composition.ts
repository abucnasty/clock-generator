import { default_logger } from "../../common/logger";
import type { Config } from "../../config";
import type { SerializableClockWindows } from "../clock/clock";
import { windowMap } from "../installation";
import type { UnclockedRun } from "../plan/unclocked-run-build";
import type { BlueprintGenerationResult, GenerateClockOptions } from "../plan/unclocked-run-types";
import type { compositionTrials } from "./composition-trials";
import { notHeldFields, withSources, type sourceAssembly, type GroupedInserter, type PartGroup } from "./coordinated-sources-groups";
import { chooseInputWindows, meteredInputWindows, type InputJointStage, type InputWindowJudge, type InputWindowProposal } from "./metered-input-windows";
import { meteredOutputWindows } from "./metered-output-windows";
import { chooseRegionCopies, regionCopies } from "./region-copies";
import { currentRegionScope, regionJudgeOf } from "./region-lift";
import { finishedClock } from "./round-robin-polling";
import { chooseStaggeredGroups, staggeredInputWindows } from "./staggered-input-windows";

/** The build the compositions are of: its plan, the settings of each source and the checks made so far */
export interface CompositionBuild {
    config: Config;
    made: UnclockedRun;
    trials: ReturnType<typeof compositionTrials>;
    groups: readonly PartGroup[];
    inserters: readonly GroupedInserter[];
}

/**
 * The clock of a composition through every step after the choice of its settings: the windows of the metered outputs and inputs, those
 * moved to each machine's turn, and those of one copy put on the others. The search makes its clock with it, and so does the step that
 * tries the neighbours of the settings the search ended on (sources-end.ts), so that the two differ in their settings alone.
 */
export function finishedComposition({ config, made, trials, groups, inserters }: CompositionBuild, choice: ReadonlyMap<string, number>,
    { window_cycle_ticks: shared_ticks, windows, left_open }: ReturnType<ReturnType<typeof sourceAssembly>>, options: GenerateClockOptions): BlueprintGenerationResult {
    const { trialOf, holdsOf, lossOf, marginOf, copiesVerdictOf, holdsWithCopies } = trials;
    const metered = new Set<string>();
    for (const group of groups) {
        for (const part of group.choices[choice.get(group.source)!].parts) {
            for (const id of part.metered_takers ?? []) if (group.inserters.includes(id)) metered.add(id);
        }
    }
    const finish = { ...options, loop_windows: false as const };
    let service: ReturnType<typeof meteredOutputWindows> | undefined;
    // the input step reads the stock of the check that made the clock the output step leaves (`composed`)
    let inputs: ReturnType<typeof meteredInputWindows> | undefined;
    let composed = windows;
    let result = finishedClock(made, windowMap(windows), [], finish, left_open, undefined, metered.size === 0 ? {} : {
        onAsBuilt: run => {
            service = meteredOutputWindows(made, windows, metered, run);
            inputs = meteredInputWindows(made, windows, metered, run);
        },
    });
    let output_decisions: NonNullable<BlueprintGenerationResult["metered_output_windows"]> | undefined;
    if (service) {
        const { changes, decisions } = service;
        if (Object.keys(changes).length > 0) {
            const trial = trialOf({ ...windows, ...changes }, left_open);
            if (holdsOf(trial) && marginOf(trial) === null && lossOf(trial)?.survives === true && holdsWithCopies(trial)) {
                composed = trial.windows;
                result = finishedClock(made, trial.map, [], finish, left_open, undefined, {
                    onAsBuilt: run => { inputs = meteredInputWindows(made, composed, metered, run); },
                });
            } else {
                for (const id of Object.keys(changes)) decisions[id] = { kind: "retained", reason: "joint_check_failed" };
            }
        }
        output_decisions = decisions;
    }
    // the proposal the input step takes, which the stagger step's clock carries
    let inputs_taken: InputWindowProposal | null = null;
    if (inputs) {
        const { proposals, decisions, witnesses } = inputs;
        if (proposals.length > 0) {
            // the clock the output step leaves with a proposal's windows; with none, that clock itself
            const trialWith = (changes: SerializableClockWindows) => trialOf({ ...composed, ...changes }, left_open);
            const judge: InputWindowJudge = {
                longRun: changes => {
                    const trial = trialWith(changes);
                    return { holds: trial.holds_to_long_run, wake_ups: trial.wake_ups,
                        stage: trial.holds_to_long_run ? null : notHeldFields(trial).check as InputJointStage };
                },
                // the whole check the output step asks, part by part
                wholeCheck: changes => {
                    const trial = trialWith(changes);
                    if (!holdsOf(trial)) return "whole_check";
                    if (marginOf(trial) !== null) return "margin";
                    if (lossOf(trial)?.survives !== true) return "loss";
                    return holdsWithCopies(trial) ? null : "copies";
                },
                recovery: changes => {
                    const trial = trialWith(changes);
                    return { one_copy: lossOf(trial)?.recovered_after_window_cycles ?? null,
                        copies: copiesVerdictOf(trial)?.copies_trial?.recovered_after_window_cycles ?? null };
                },
            };
            const chosen = chooseInputWindows(proposals, witnesses, judge);
            Object.assign(decisions, chosen.decisions);
            inputs_taken = chosen.taken;
            if (chosen.taken !== null) result = finishedClock(made, trialWith(chosen.taken.changes).map, [], finish, left_open);
        }
        result = { ...result, metered_input_windows: decisions };
    }
    if (output_decisions) result = { ...result, metered_output_windows: output_decisions };
    // the judge of the clock `base` with a proposal's windows, with the gates of the input step: the stagger step and the copy step ask it
    const judgeOn = (base: SerializableClockWindows): InputWindowJudge => {
        const trialWith = (changes: SerializableClockWindows) => trialOf({ ...base, ...changes }, left_open);
        return {
            longRun: changes => {
                const trial = trialWith(changes);
                return { holds: trial.holds_to_long_run, wake_ups: trial.wake_ups,
                    stage: trial.holds_to_long_run ? null : notHeldFields(trial).check as InputJointStage };
            },
            wholeCheck: changes => {
                const trial = trialWith(changes);
                if (!holdsOf(trial)) return "whole_check";
                if (marginOf(trial) !== null) return "margin";
                if (lossOf(trial)?.survives !== true) return "loss";
                return holdsWithCopies(trial) ? null : "copies";
            },
            recovery: changes => {
                const trial = trialWith(changes);
                return { one_copy: lossOf(trial)?.recovered_after_window_cycles ?? null,
                    copies: copiesVerdictOf(trial)?.copies_trial?.recovered_after_window_cycles ?? null };
            },
        };
    };
    // the stagger step: a belt-fed window that inputs share, moved to each machine's turn, on the clock the input step leaves
    const left: SerializableClockWindows = { ...composed, ...inputs_taken?.changes };
    let staggered = left;
    // inside a repeated group's generation (region-lift.ts): the step judges each proposal on the clock lifted onto the whole build,
    // with recovery by the worse of the two readings, and it also proposes what a group planned alone can give (RegionStaggerOptions)
    const region = currentRegionScope();
    const regionJudge = region === undefined || metered.size === 0 ? null : regionJudgeOf(region, made, left_open);
    let clusters: SerializableClockWindows = {};
    if (regionJudge !== null && result.metered_input_windows !== undefined) {
        // the inputs the input step left already bounded, observed as that step observes an input with no window: their windows
        // opened on the clock it leaves, each one's main cluster
        const bounded = Object.entries(result.metered_input_windows).filter(([, decision]) => decision.kind === "already_bounded").map(([id]) => id);
        if (bounded.length > 0) {
            const opened: SerializableClockWindows = { ...left, ...Object.fromEntries(bounded.map(id => [id, [{ start: 0, end: made.run.duration.ticks - 1 }]])) };
            const opened_map = windowMap(opened);
            let seen: ReturnType<typeof meteredInputWindows> | undefined;
            finishedClock(made, opened_map, [], finish, left_open, undefined, { onAsBuilt: run => { seen = meteredInputWindows(made, opened, metered, run); } });
            const main = seen?.proposals.find(proposal => proposal.form === "main_cluster");
            if (main !== undefined) clusters = Object.fromEntries(bounded.filter(id => main.changes[id] !== undefined).map(id => [id, main.changes[id]]));
        }
    }
    const staggers = metered.size === 0 ? null : staggeredInputWindows(made, left, metered, output_decisions ?? {}, regionJudge === null ? undefined : { clusters });
    if (staggers) {
        // each group judged against the clock the group before leaves, with the gates of the input step
        const { clock, decisions } = regionJudge === null ? chooseStaggeredGroups(staggers.groups, left, judgeOn)
            : chooseStaggeredGroups(staggers.groups, left, regionJudge, "worse_of_two", (belt, outcomes) => {
                for (const outcome of outcomes) {
                    const reason = outcome.decision?.kind === "retained" ? outcome.decision.reason : null;
                    region!.stagger_log.push({ window_cycle_ticks: made.run.duration.ticks, belt, reference: outcome.reference,
                        wake_ups: outcome.cost === Infinity ? null : outcome.cost / 1000,
                        outcome: outcome.taken ? "taken" : outcome.decision === null ? "not_reached" : "retained", reason,
                        ...(outcome.decision?.kind === "retained" && outcome.decision.reason === "joint_check_failed" && { stage: outcome.decision.stage }),
                        ...(outcome.recovery !== undefined && { recovery: outcome.recovery }) });
                }
            });
        if (clock !== left) {
            const { metered_input_windows, metered_output_windows } = result;
            result = { ...finishedClock(made, trialOf(clock, left_open).map, [], finish, left_open),
                ...(metered_input_windows && { metered_input_windows }), ...(metered_output_windows && { metered_output_windows }) };
        }
        staggered = clock;
        result = { ...result, staggered_input_windows: { ...staggers.decisions, ...decisions } };
    }
    // the copy step: where parts of the build are copies of one another, one region's windows on every copy, on the clock the stagger step leaves
    const open = new Set([...left_open.keys(), ...made.run.always_enabled_by_config, ...made.run.inserter_clocks.keys()]);
    const copies = regionCopies(config, staggered, shared_ticks, metered, open);
    if (copies) {
        const { clock, decisions } = chooseRegionCopies(copies, staggered, shared_ticks, inserters.map(it => it.id), judgeOn);
        if (clock !== staggered) {
            const { metered_input_windows, metered_output_windows, staggered_input_windows } = result;
            result = { ...finishedClock(made, trialOf(clock, left_open).map, [], finish, left_open),
                ...(metered_input_windows && { metered_input_windows }), ...(metered_output_windows && { metered_output_windows }),
                ...(staggered_input_windows && { staggered_input_windows }) };
        }
        result = { ...result, region_copies: decisions };
    }
    return withSources(config, result, groups, choice, options.logger ?? default_logger);
}
