import { verifiedCheck } from "../trial/trial-as-built";
import type { WindowCycle } from "../../common/subtick-window-cycle";
import { Config } from "../../config";
import { OpenRange } from "../../data-types";
import { Logger } from "../../common/logger";
import { unroutedInserterIds } from "../clock/enable-control-router";
import { CodedError, reasonOf } from "../run-log/maker-log";
import { withFindProductionTrial, withdrawFindCheck } from "../run-log/find-production-preview";
import { clockOfPlan, clockOnlyRunOf, exportClock } from "../plan/unclocked-run";
import { BlueprintGenerationResult, GenerateClockOptions } from "../plan/unclocked-run-types";
import { unclockedRun } from "../plan/unclocked-run-build";
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES } from "../trial/trial-core";
import { FREE_RUNNING_CHECK_TICKS } from "../trial/trial-long-run";
import { trialWithLoopWindows } from "../trial/trial-windows";
import { pitchPickupsTransferWindows } from "./pitch-pickups";
import type { SearchReport } from "./search";
import { machineLoopsOf } from "./loop-windows";
import { type TimeStudyWindows, deriveClockWindows, movedOutputSwingWindows } from "./time-study-derive";


export interface TimeStudyWindowsReport {
    /** Whether the blueprint's windows (planned or derived) pass the as-built check */
    succeeded: boolean;
    /** True when the planned windows already passed the as-built check from every start phase, so nothing was derived */
    kept_planned_windows: boolean;
    /** Ticks added to the end of every derived window; null when nothing was derived or derivation failed */
    end_padding_ticks: number | null;
    /** The zero-padding clock passed with the hand room within the busy windows. */
    hand_room_inside?: true;
    /** Machine-to-machine inserters whose observed windows were replaced by brief full-hand windows */
    full_hand_inserters?: string[];
}

/**
 * The windows of the inserters of a loop of machines on observed windows that hold, which leave them always enabled (they
 * are not read off the run, see `alwaysEnabledInserters`): tried as on planned windows (`trialWithLoopWindows`), from the
 * clock-only check of the observed windows with the long run they are read from, from as many start phases as the observed
 * windows were confirmed from. Null where the build has no loop, the options leave the loop's inserters always enabled, or
 * none of the loop's windows is kept.
 */
function feedObserved(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    options: GenerateClockOptions,
    logger: Logger,
    start_phases: number,
): ReturnType<typeof trialWithLoopWindows> {
    if (options.loop_windows === false || machineLoopsOf(config).length === 0) {
        return null;
    }
    const run = verifiedCheck("check", config, windows, window_cycle, logger, start_phases,
        (n, total) => options.onProgressDetail?.(`Checking observed windows for the loop's enable windows, clock start ${n}/${total}`),
        FREE_RUNNING_CHECK_TICKS, undefined, true);
    return trialWithLoopWindows(config, windows, window_cycle, run, start_phases, logger, options.onProgressDetail, true,
        options.loop_windows !== "out-of-loop");
}

/**
 * The observed windows candidate: the clock of the plan with the windows of every inserter but the output inserters
 * made anew from what it does in a run of the build under the output windows alone (see `deriveClockWindows`), and
 * for machine-to-machine inserters that wait at their source for a full hand, brief windows that find one
 * (`pitchPickupsTransferWindows`). With `mode` "prefer_planned" the planned windows stay where they pass the clock-only
 * check from every start phase, which is what the config override `derive_clock_windows` asks for; "always" derives
 * anyway; "moved_output_swing" derives with one output swing moved off its planned start (`movedOutputSwingWindows`).
 * The windows of the inserters of a loop are kept or dropped as for a planned clock. When nothing derived passes, the
 * planned windows are exported with the report of what was tried.
 *
 * The clock-only checks made here of the windows observed and of the planned windows judge each moving lane-phase
 * start over its repeating cycle (see runAsBuiltCheck): the windows are read off a run from one lane phase, so they can
 * hold their first window cycle from another and still fall short every few window cycles. The plan's room for one more
 * hand is decided as for any planned clock (see clockOfPlan).
 */
export function timeStudyWindowsClock(
    config: Config,
    options: GenerateClockOptions = {},
    mode: "prefer_planned" | "always" | "moved_output_swing" = "prefer_planned",
): BlueprintGenerationResult {
    const plan = unclockedRun(config, options);
    const clock = clockOfPlan(plan, options);
    const { logger, run } = plan;
    const { stability_check, duration, final_history, output_inserter_ids, output_machine_state_machines, entity_registry } = run;
    const window_cycle = duration.exact_ticks ?? duration.ticks;
    const planned_windows = clock.windows;
    const planned_stable = stability_check.holds;
    const non_deriving_config: Config = { ...plan.config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const checkPlanned = () => verifiedCheck("planned", non_deriving_config, planned_windows, window_cycle, logger, AS_BUILT_START_PHASES,
        (n, total) => options.onProgressDetail?.(`Checking planned windows, clock start ${n}/${total}`), FREE_RUNNING_CHECK_TICKS, undefined, true);
    const planned_run = planned_stable && mode === "prefer_planned" ? withFindProductionTrial(checkPlanned) : checkPlanned();
    let planned_check = planned_run.check;
    let clock_only_run = clockOnlyRunOf(planned_run.result);
    if (planned_stable && planned_check.holds) {
        // the check just made covered the unshifted run, every pickup phase start and the long run on these windows
        planned_check = verifiedCheck("confirm", non_deriving_config, planned_windows, window_cycle, logger, FULL_CHECK_START_PHASES,
            (n, total) => options.onProgressDetail?.(`Confirming planned windows, clock start ${n}/${total}`),
            FREE_RUNNING_CHECK_TICKS, { run: planned_run, long_run_ticks: FREE_RUNNING_CHECK_TICKS }, true).check;
    }
    logger.log(`Derived enable windows: planned enable windows as-built actual=${planned_check.actual_output_items} stable=${planned_check.holds} (${planned_check.start_phases_checked} start phases)`);
    // the windows of the inserters of a loop are part of the planned windows, kept or dropped here as without derivation
    const feedPlanned = () => {
        const fed = planned_stable && planned_check.holds && options.loop_windows !== false
            ? trialWithLoopWindows(non_deriving_config, planned_windows, window_cycle, { check: planned_check, stock: planned_run.stock },
                planned_check.start_phases_checked > AS_BUILT_START_PHASES ? FULL_CHECK_START_PHASES : AS_BUILT_START_PHASES, logger, options.onProgressDetail, true,
                options.loop_windows !== "out-of-loop")
            : null;
        if (fed !== null) {
            withdrawFindCheck(planned_check, "loop changed");
            planned_check = fed.check;
            clock_only_run = clockOnlyRunOf(fed.result);
        }
        return fed;
    };
    const exportPlanned = (fed: ReturnType<typeof feedPlanned>, derived_clock_windows: TimeStudyWindowsReport, report?: SearchReport): BlueprintGenerationResult =>
        exportClock(plan, clock, fed?.windows ?? planned_windows, options,
            { clock_only_run, loop_windows: fed?.loop_windows, item_names: fed?.item_names, derived_clock_windows, search: report });
    if (planned_stable && planned_check.holds && mode === "prefer_planned") {
        // planned windows keep the plan's batched swings, which derived windows would break into per-craft swings
        const fed = feedPlanned();
        stability_check.as_built = planned_check;
        return exportPlanned(fed, { succeeded: true, kept_planned_windows: true, end_padding_ticks: null });
    }

    const uneven = mode !== "moved_output_swing" ? null : movedOutputSwingWindows(
        plan.config, final_history, output_inserter_ids, clock.lane_hand_room, window_cycle,
        Math.min(...output_machine_state_machines.map(machine => machine.crafting_rate.ticks_per_craft)),
        logger, options.onProgressDetail, options.time_study_hand_room_outside);
    // without a moved swing that works there is nothing to export; plain observed windows are their own alternative
    const derived: Omit<TimeStudyWindows, "even_output_windows" | "search"> & { search?: SearchReport } = mode === "moved_output_swing"
        ? uneven ?? { windows: null, end_padding_ticks: null, verification: null, as_built: null }
        : deriveClockWindows(plan.config, final_history, output_inserter_ids, clock.lane_hand_room, window_cycle, logger, options.onProgressDetail,
            options.time_study_hand_room_outside);
    const report: TimeStudyWindowsReport = {
        succeeded: derived.windows !== null,
        kept_planned_windows: false,
        end_padding_ticks: derived.end_padding_ticks,
        ...(derived.hand_room_inside && { hand_room_inside: true }),
    };
    stability_check.as_built = derived.as_built ?? undefined;
    // the planning run's windows are not this clock's: it holds when its own windows hold, as even hands do. The swing
    // backoff goes by this: on the express moving underground pickups the run the windows are observed in moves 560
    // of 528 a window cycle at 3 output swings, and the windows hold 528 from every start, and do in the game
    stability_check.holds = derived.windows !== null && (derived.as_built?.holds ?? false);

    if (derived.windows !== null && derived.verification !== null) {
        const full_hand = pitchPickupsTransferWindows(non_deriving_config, derived.windows, derived.verification,
            output_inserter_ids, entity_registry, window_cycle, logger, options.onProgressDetail);
        let windows = full_hand?.windows ?? derived.windows;
        if (full_hand) {
            if (stability_check.as_built !== undefined) withdrawFindCheck(stability_check.as_built, "export changed");
            stability_check.as_built = full_hand.check;
            stability_check.holds = full_hand.check.holds;
            report.full_hand_inserters = full_hand.inserters;
        }
        // the inserters of a loop, which the observed windows leave always enabled, get theirs as on planned windows
        const fed = stability_check.holds ? feedObserved(non_deriving_config, windows, window_cycle, options, logger,
            (stability_check.as_built?.start_phases_checked ?? 0) > AS_BUILT_START_PHASES ? FULL_CHECK_START_PHASES : AS_BUILT_START_PHASES) : null;
        if (fed !== null) {
            if (stability_check.as_built !== undefined) withdrawFindCheck(stability_check.as_built, "loop changed");
            windows = fed.windows;
            stability_check.as_built = fed.check;
        }
        // observed windows are what the inserters did, fuel hands included, and the run shown is the trial of them
        return exportClock(plan, clock, windows, options,
            { histories: fed?.result ?? full_hand?.result ?? derived.verification, fuel_hand_room_ticks: {}, derived_clock_windows: report, search: derived.search,
                loop_windows: fed?.loop_windows, item_names: fed?.item_names,
                validateWindows(clock_windows, inserter_clocks) {
                    const missing = unroutedInserterIds(entity_registry, {
                        hasWindows: id => clock_windows.has(id),
                        inserterClock: id => inserter_clocks.get(id),
                        override: run.always_enabled_by_config,
                        swung: new Set(Array.from(final_history.entries()).filter(([, transfers]) => transfers.length > 0).map(([id]) => id.id)),
                    });
                    if (missing.length > 0) {
                        throw new CodedError(`Time Study found no window for ${missing.join(", ")} at repeat ${run.recipe_lcm} (${duration.ticks} ticks per window cycle).`,
                            reasonOf("time_study_missing_window", { inserter: missing[0], lcm: run.recipe_lcm, window_cycle_ticks: duration.ticks }));
                    }
                },
            });
    }
    logger.log("Derived enable windows: no padding passed the as-built check; falling back to the planned enable windows.");
    const fed = feedPlanned();
    stability_check.as_built = planned_check;
    stability_check.holds = planned_stable && planned_check.holds;
    return exportPlanned(fed, report, derived.search);
}
