import { verifiedCheck } from "../trial-as-built";
import { windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import { ChestType } from "../../common/entity-types";
import { Config } from "../../config";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { alwaysEnabledInserters } from "../sequence/unplanned-inserter-clock";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OpenRange } from "../../data-types";
import { EntityId } from "../../entities";
import { InserterStatus } from "../../state";
import { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import { Logger } from "../../common/logger";
import { chestAsModelled } from "../../config/modelled-chest";
import { positionStep, withWindowsKeepingLength, withWindowsLengthened } from "../clock";
import { unroutedInserterIds } from "../enable-control-router";
import { CodedError, reasonOf } from "../maker-log";
import { withConfirmationCut } from "../confirmation-cut";
import { withFindProductionTrial, withdrawFindCheck } from "../find-production-preview";
import { BlueprintGenerationResult, GenerateClockOptions, TrialRun, alwaysEnabledByConfig, clockOfPlan, clockOnlyRunOf, exportClock, unclockedRun, windowsFromHistory } from "../plan/unclocked-run";
import { AS_BUILT_START_PHASES, AsBuiltRun, AsBuiltStabilityCheck, FREE_RUNNING_CHECK_TICKS, FULL_CHECK_START_PHASES, runClockOnBuild, trialWithLoopWindows } from "../trial";
import { withTickPurpose } from "../tick-ledger";
import { pitchPickupsTransferWindows } from "./pitch-pickups";
import { Confirmed, QuickTrial, SearchReport, confirm, quickTrial, search } from "./search";
import { busyDeciderRanges, evenlySpacedOutputWindows, outputSwingCountsOf, paddedWindows, wholeTickWindowsOf } from "./transforms";
import { transitionsOf } from "../sequence/compact-history";
import { movedOutputSwingWindows } from "./moved-output-swing";
import { machineLoopsOf } from "./loop-windows";
import { targetItemOf, targetMachinesOf } from "../sequence/cycle/target-ends";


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
 * End padding candidates, in order: ticks added to the end of every derived enable window. The list's length is a cost
 * skip, kept until the pricing release, not a proof. A padding of 1 is the pick in 42 of 52 picked searches, but a
 * search of that pad alone, measured on all 86 record jobs, would lose 10 clocks, 7 of them alternatives that met the
 * rate, and the selected clock of one job.
 */
const DERIVED_WINDOW_END_PADDING_CANDIDATES = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16];

/** What deriving windows under given output windows yields */
export interface TimeStudyWindows {
    windows: Map<string, OpenRange[]> | null;
    end_padding_ticks: number | null;
    hand_room_inside?: true;
    verification: TrialRun | null;
    as_built: AsBuiltStabilityCheck | null;
    /** The output windows spread evenly, when that would change them: a second try for `deriveClockWindows` */
    even_output_windows: Map<string, OpenRange[]> | null;
    /** The quick trial that passed on exactly `windows`, whose early stages a confirmation of them takes over */
    verified?: AsBuiltRun;
    search: SearchReport;
}

/**
 * The windows the plan gives each inserter that takes from a buffer chest an inserter fills from a belt, into a machine
 * the target is counted at: the run the windows are read off keeps them, as it keeps the output windows. Such an inserter
 * moves the hand of the plan's ingredient a window cycle; left free, it fills its machine from the chest as fast as the
 * machine takes it, and the run moves more than the plan. An inserter the plan gives no window, or a window open the whole
 * window cycle, is left free.
 */
export function chestFeedWindowsOf(
    config: Config,
    planned_windows: ReadonlyMap<string, OpenRange[]>,
    window_cycle: WindowCycle,
    logger: Logger,
): Map<string, OpenRange[]> {
    const buffer_chests = new Set((config.chests ?? []).filter(chest => chestAsModelled(config, chest).type === ChestType.BUFFER_CHEST).map(chest => chest.id));
    const belt_filled = new Set(config.inserters.flatMap(inserter =>
        inserter.source.type === "belt" && inserter.sink.type === "chest" && buffer_chests.has(inserter.sink.id) ? [inserter.sink.id] : []));
    if (belt_filled.size === 0) {
        return new Map();
    }
    const target_machines = new Set(targetMachinesOf(targetItemOf(config.setpoint), createEntityRegistryFromConfig(config)).map(it => it.entity_id.id));
    const last_tick = Math.ceil(windowCycleTicks(window_cycle)) - 1;
    const kept = new Map<string, OpenRange[]>();
    config.inserters.forEach((inserter, index) => {
        if (inserter.source.type !== "chest" || !belt_filled.has(inserter.source.id) || inserter.sink.type !== "machine"
            || !target_machines.has(EntityId.forMachine(inserter.sink.id).id)) {
            return;
        }
        const id = EntityId.forInserter(inserter.id ?? index + 1).id;
        const ranges = planned_windows.get(id) ?? [];
        if (ranges.length === 0 || ranges.some(range => range.start_inclusive <= 0 && range.end_inclusive >= last_tick)) {
            logger.log(`Derived enable windows: ${id} takes from a chest a belt fills, but the plan gives it ${ranges.length === 0 ? "no window" : "a window open the whole window cycle"}; it runs free`);
            return;
        }
        kept.set(id, ranges);
    });
    return kept;
}

/**
 * Derives clock windows by simulating with only the output inserters clocked (their planned windows)
 * and every other inserter free, then turning each inserter's busy time (pickup through return swing)
 * into a decider window. Windows are padded and accepted only if a clock-only simulation stays stable.
 * Drills keep their planned windows.
 *
 * On a p/q-tick window cycle the windows read off the whole ticks of the planning run are a tick short in every window
 * cycle but the one that starts on a whole tick. They are tried first as they are, padded at their ends; where nothing
 * holds, again made in the clock's positions (`withWindowsKeepingLength`), each as long in every window cycle as in the
 * planning run, padded and given their room in positions, with the evenly spaced output windows as the second try.
 */
function deriveClockWindows(
    config: Config,
    planned_history: InventoryTransferHistory,
    output_inserter_ids: Set<string>,
    lane_hand_room: Map<string, number>,
    window_cycle: WindowCycle,
    logger: Logger,
    report?: (detail: string) => void,
    room_outside?: boolean,
): TimeStudyWindows {
    const base_config: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const read = windowsFromHistory(planned_history, createEntityRegistryFromConfig(config), alwaysEnabledByConfig(config));
    // drills only report WORKING/DISABLED, so their activity gives no useful window to derive
    const drill_ids = new Set(Array.from(planned_history.keys()).filter(EntityId.isDrill).map(it => it.id));

    const deriveFrom = (planned_windows: Map<string, OpenRange[]>, in_positions: boolean, label: string): TimeStudyWindows => {
        const output_windows = new Map(Array.from(planned_windows).filter(([key]) => output_inserter_ids.has(key)));
        const drill_windows = new Map(Array.from(planned_windows).filter(([key]) => drill_ids.has(key)));
        const chest_feed_windows = chestFeedWindowsOf(config, planned_windows, window_cycle, logger);
        const planned = deriveTimeStudyWindows(base_config, output_windows, drill_windows, output_inserter_ids, lane_hand_room, window_cycle,
            `planned output${label}`, logger, report, true, in_positions, chest_feed_windows, room_outside);
        if (planned.windows !== null || planned.even_output_windows === null) {
            return planned;
        }
        // Bunched output swings (e.g. a double swing then a long gap) can leave a partial stack in hand when the window closes
        const even = deriveTimeStudyWindows(base_config, planned.even_output_windows, drill_windows, output_inserter_ids, lane_hand_room, window_cycle,
            `evenly spaced output${label}`, logger, report, true, in_positions, chest_feed_windows, room_outside);
        if (even.windows !== null) {
            return even;
        }
        return (even.as_built?.actual_output_items ?? 0) > (planned.as_built?.actual_output_items ?? 0) ? even : planned;
    };
    const step = positionStep(window_cycle);
    if (step === null || step === 1) {
        return deriveFrom(read, true, "");
    }
    const as_read = deriveFrom(read, false, "");
    if (as_read.windows !== null) {
        return as_read;
    }
    // where neither holds, the first try is what is reported, as before the second existed
    const kept = deriveFrom(withWindowsKeepingLength(read, window_cycle), true, ", in the clock's positions");
    return kept.windows !== null ? kept : as_read;
}

/** The clock-only check a single unshifted run stands for, where no check from several start phases was made */
function checkOfRun(run: TrialRun): AsBuiltStabilityCheck {
    return {
        holds: run.stability_check.holds,
        actual_output_items: run.stability_check.actual_output_items,
        start_phases_checked: 1,
        failed_start_offset: run.stability_check.holds ? undefined : 0,
        repeat_window_cycles: run.stability_check.repeat_window_cycles,
        repeat_output_items: run.stability_check.repeat_output_items,
    };
}

/** The fewest ticks any busy window covers after its last pickup. A window with no pickup contributes no room. */
function minBusyTailTicks(
    ranges: OpenRange[],
    initial_status: string,
    transitions: { tick: number; to_status: string }[],
    period: number,
): number {
    const pickup = new Uint8Array(period);
    const sorted = [...transitions].sort((a, b) => a.tick - b.tick);
    let status = initial_status;
    let next = 0;
    for (let tick = 1; tick <= period; tick++) {
        while (next < sorted.length && sorted[next].tick <= tick) {
            status = sorted[next++].to_status;
        }
        if (status === InserterStatus.PICKUP) {
            pickup[(((tick - CIRCUIT_LATENCY_TICKS) % period) + period) % period] = 1;
        }
    }

    let min_tail = period;
    for (const { start, ticks } of wholeTickWindowsOf(ranges, period)) {
        let tail = 0;
        // Walk back from the closing edge so that pickups after tick zero count as later in a wrapped window.
        for (let offset = ticks - 1; offset >= 0; offset--) {
            if (pickup[(start + offset) % period]) {
                tail = ticks - 1 - offset;
                break;
            }
        }
        min_tail = Math.min(min_tail, tail);
    }
    return min_tail;
}

function remainingHandRoomTicks(lane_hand_room: ReadonlyMap<string, number>, busy_tails: ReadonlyMap<string, number>): Map<string, number> {
    return new Map(Array.from(lane_hand_room, ([id, room]) => [id, Math.max(0, room - (busy_tails.get(id) ?? 0))]));
}

type PaddingTrial = { holds: false } | (ReturnType<typeof quickTrial> & { windows: Map<string, OpenRange[]> });

/**
 * The build run free under the output windows given, each other inserter's busy ticks read off the run as its windows,
 * and the padding of their ends searched (see search.ts): every padding gets the quick trial, and of those that pass
 * one whose neighbours pass too is confirmed before one whose do not, the smallest of those. Without `confirm_pick`
 * the regular pick is taken on its quick trial, for a caller that confirms its own pick. Zero padding with the room
 * inside the busy windows must pass both neighbours and confirmation before it can replace the regular search.
 * When no padding is confirmed, the quick trial that moved the most is reported, as one run from the generator's start.
 */
export function deriveTimeStudyWindows(
    base_config: Config,
    output_windows: Map<string, OpenRange[]>,
    drill_windows: Map<string, OpenRange[]>,
    output_inserter_ids: Set<string>,
    /** The room for one more hand of each belt-fed inserter (laneHandRoomTicks), using its busy windows first */
    lane_hand_room: Map<string, number>,
    window_cycle: WindowCycle,
    label: string,
    logger: Logger,
    report?: (detail: string) => void,
    confirm_pick: boolean = true,
    /**
     * On a p/q-tick window cycle, whether the windows are padded and given their room in the clock's positions, each
     * covering its ticks in every window cycle, with an evenly spaced second try; false pads the ends of the windows as
     * read off whole ticks, with neither the room nor the second try
     */
    in_positions: boolean = true,
    /**
     * The plan's windows of the inserters that take from a buffer chest a belt fills (`chestFeedWindowsOf`): kept in the run
     * as the output windows are, and neither read off it nor padded
     */
    chest_feed_windows: ReadonlyMap<string, OpenRange[]> = new Map(),
    room_outside: boolean = false,
): TimeStudyWindows {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const whole_ticks = Number.isInteger(window_cycle_ticks);
    const as_read = !in_positions && !whole_ticks;
    const fixed_windows = new Map([...output_windows, ...drill_windows, ...chest_feed_windows]);
    report?.(`Simulating with only the output inserters clocked (${label} enable windows)`);
    const derivation = withTickPurpose("window_derivation", () => runClockOnBuild(base_config, fixed_windows, window_cycle, logger), { claim: true });
    logger.log(`Derived enable windows (${label}): output-only run actual=${derivation.stability_check.actual_output_items} expected=${derivation.stability_check.expected_output_items}`);
    const even_output_windows = as_read ? null
        : evenlySpacedOutputWindows(output_windows, outputSwingCountsOf(derivation, new Set(output_windows.keys()), window_cycle_ticks), window_cycle);
    const reportOf = (tried: { candidate: number; quick: QuickTrial }[], picked: number | null): SearchReport => ({
        kind: "padding",
        candidates: tried.map(it => ({ row: 1, setting: it.candidate, holds: it.quick.holds })),
        picked: picked === null ? null : { row: 1, setting: picked },
    });
    if (!derivation.stability_check.holds) {
        return { windows: null, end_padding_ticks: null, verification: derivation, as_built: null, even_output_windows, search: reportOf([], null) };
    }

    const always_enabled_by_config = alwaysEnabledByConfig(base_config);
    // the inserters of a loop stay always enabled, as the plan leaves them (see alwaysEnabledInserters)
    const always_enabled = new Set(alwaysEnabledInserters(createEntityRegistryFromConfig(base_config)).map(it => it.entity_id.id));
    const busy_windows = new Map<string, OpenRange[]>();
    const busy_tails = new Map<string, number>();
    const history = derivation.serializable_state_transition_history;
    for (const entity of history.entities) {
        if (entity.entity_type !== "inserter" || output_inserter_ids.has(entity.entity_id) || chest_feed_windows.has(entity.entity_id)
            || always_enabled_by_config.has(entity.entity_id) || always_enabled.has(entity.entity_id)) {
            continue;
        }
        const transitions = transitionsOf(history, entity);
        const ranges = busyDeciderRanges(entity.initial_status, transitions, window_cycle_ticks);
        if (ranges.length > 0) {
            busy_windows.set(entity.entity_id, ranges);
            if (!room_outside && whole_ticks && (lane_hand_room.get(entity.entity_id) ?? 0) > 0) {
                busy_tails.set(entity.entity_id, minBusyTailTicks(ranges, entity.initial_status, transitions, window_cycle_ticks));
            }
        }
    }
    const unpadded = new Map([...fixed_windows, ...busy_windows]);
    const ticks = (padding: number) => `${padding} tick${padding === 1 ? "" : "s"} of padding (${label} windows)`;
    const can_probe_shorter = whole_ticks && busy_tails.size > 0
        && Array.from(busy_tails).every(([id, tail]) => tail >= lane_hand_room.get(id)! + 1);

    const quickAt = (padding: number, room: Map<string, number>): PaddingTrial => {
        const padded = paddedWindows(unpadded, busy_windows.keys(), padding, window_cycle, !as_read);
        // A clocked inserter with no windows would run always enabled in the simulator.
        if (padding < 0 && Array.from(busy_windows.keys()).some(id => (padded.get(id)?.length ?? 0) === 0)) {
            return { holds: false };
        }
        const windows = as_read ? padded : withWindowsLengthened(padded, room, window_cycle);
        report?.(`Trying ${ticks(padding)}`);
        const trial = quickTrial(base_config, windows, window_cycle, logger, true);
        logger.log(`Derived enable windows (${label}): end padding ${padding} -> actual=${trial.result.stability_check.actual_output_items} holds=${trial.holds}`);
        return { ...trial, windows };
    };
    const runPaddingSearch = (room: Map<string, number>, tight_only = false) => {
        let all_hold = true;
        return search<number, PaddingTrial, Confirmed>({
            candidates: tight_only ? [-1, 0, 1] : DERIVED_WINDOW_END_PADDING_CANDIDATES,
            eligible: tight_only ? padding => padding === 0 : undefined,
            quick: padding => {
                const quick = quickAt(padding, room);
                all_hold &&= quick.holds;
                return quick;
            },
            neighbours: () => true,
            tieBreak: (a, b) => a.candidate - b.candidate,
            // the paddings are listed smallest first, and the page shows the candidates of shifts only (simulation.worker.ts)
            in_order: true,
            confirm: ({ candidate: padding, quick }) => {
                // The generic search can pick a candidate with a failed neighbour after trying the row.
                if (!("windows" in quick) || (tight_only && !all_hold)) {
                    return null;
                }
                const confirmPadding = () => confirm(base_config, quick.windows, window_cycle, logger, ticks(padding), report, quick.run, true);
                if (tight_only) return withConfirmationCut(undefined, confirmPadding);
                return confirm_pick ? confirmPadding() : { result: quick.result, check: checkOfRun(quick.result) };
            },
        });
    };
    const tight = can_probe_shorter ? runPaddingSearch(remainingHandRoomTicks(lane_hand_room, busy_tails), true) : null;
    const { picked, pick, tried } = tight?.picked ? tight : runPaddingSearch(lane_hand_room);
    if (picked !== null && pick !== null && "windows" in pick.quick) {
        return { windows: pick.quick.windows, end_padding_ticks: pick.candidate, verification: picked.result, as_built: picked.check, even_output_windows,
            ...(tight?.picked && { hand_room_inside: true }), verified: pick.quick.run, search: reportOf(tried, pick.candidate) };
    }
    const best = tried.map(it => it.quick).filter(quick => "windows" in quick)
        .reduce((a, b) => b.result.stability_check.actual_output_items > a.result.stability_check.actual_output_items ? b : a);
    return { windows: null, end_padding_ticks: null, verification: best.result, as_built: { ...checkOfRun(best.result), holds: false, failed_start_offset: 0 }, even_output_windows, search: reportOf(tried, null) };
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
        config, final_history, output_inserter_ids, clock.lane_hand_room, window_cycle,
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
