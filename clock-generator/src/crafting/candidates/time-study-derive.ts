import { windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import { ChestType } from "../../common/entity-types";
import { Config } from "../../config";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { alwaysEnabledInserters } from "../sequence/unplanned-inserter-clock";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OpenRange } from "../../data-types";
import { compareEntityKeys, EntityId } from "../../entities";
import { InserterStatus } from "../../state";
import { Logger } from "../../common/logger";
import { chestAsModelled } from "../../config/modelled-chest";
import { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import { lastPosition, positionStep, windowTicks, withWindowsKeepingLength, withWindowsLengthened } from "../clock/clock";
import { withConfirmationCut } from "../trial/confirmation-cut";
import { TrialRun } from "../plan/unclocked-run-build";
import { alwaysEnabledByConfig, windowsFromHistory } from "../plan/unclocked-run-helpers";
import type { AsBuiltStabilityCheck } from "../assessment";
import { AsBuiltRun } from "../trial/trial-as-built";
import { runClockOnBuild } from "../trial/trial-core";
import { withTickPurpose } from "../run-log/tick-ledger";
import { Confirmed, QuickTrial, SearchReport, confirm, quickTrial, search } from "./search";
import { busyDeciderRanges, evenlySpacedOutputWindows, outputSwingCountsOf, paddedWindows, wholeTickWindowsOf, withOutputWindowMoved } from "./transforms";
import { transitionsOf } from "../sequence/compact-history";
import { targetItemOf, targetMachinesOf } from "../sequence/cycle/target-ends";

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
            logger.log(`Derived enable windows: ${id} takes from a chest a belt fills, but the plan gives it ${ranges.length === 0 ? "no window" : "a window open the whole period"}; it runs free`);
            return;
        }
        kept.set(id, ranges);
    });
    return kept;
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
    // the simulator lists them by the text of their keys. The order of the windows decides the order in which inserters with the same windows are wired
    for (const entity of [...history.entities].sort((a, b) => compareEntityKeys(a.entity_id, b.entity_id))) {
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
export function deriveClockWindows(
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

/** Positions tried for moved output swings; each costs dozens of clock-only simulations */
const MAX_UNEVEN_OUTPUT_CANDIDATES = 24;

interface MovedOutputSwingCandidate {
    /** Index of the moved window among each output inserter's windows, in clock order */
    window_index: number;
    shift_ticks: number;
    output_windows: Map<string, OpenRange[]>;
}

/**
 * The planned output windows with one window moved earlier or later in steps of a craft, the first window staying
 * put as the reference. A moved window keeps at least its own length clear of its neighbours. Every output inserter
 * moves the same window by the same amount, in whole ticks. On a p/q-tick window cycle the windows are given in its
 * clock's positions (`withWindowsKeepingLength`), so a moved window keeps its length in every window cycle. Empty when
 * there is a single window per window cycle, or the window cycle is fractional with no subtick clock.
 */
export function movedOutputSwingCandidates(
    output_windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    step_ticks: number,
): MovedOutputSwingCandidate[] {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const sorted = new Map(Array.from(output_windows, ([key, ranges]) =>
        [key, [...ranges].sort((a, b) => a.start_inclusive - b.start_inclusive)] as const));
    const count = Math.min(...Array.from(sorted.values(), ranges => ranges.length));
    // a tick, or the 1/q tick between two positions of a subtick clock
    const position = positionStep(window_cycle);
    if (position === null || sorted.size === 0 || count < 2
        || Array.from(sorted.values()).some(ranges => ranges.length !== count)) {
        return [];
    }
    const last = lastPosition(window_cycle);

    // shifts every output inserter has room for, per moved window
    const room: { window_index: number; min: number; max: number }[] = [];
    for (let window_index = 1; window_index < count; window_index++) {
        let min = -Infinity;
        let max = Infinity;
        for (const ranges of sorted.values()) {
            const window = ranges[window_index];
            const length = windowTicks(window, window_cycle);
            const next_start = window_index + 1 < count ? ranges[window_index + 1].start_inclusive : ranges[0].start_inclusive + window_cycle_ticks;
            min = Math.max(min, ranges[window_index - 1].end_inclusive + length + position - window.start_inclusive);
            max = Math.min(max, next_start - length - position - window.end_inclusive, last - window.end_inclusive);
        }
        room.push({ window_index, min, max });
    }
    const span = room.reduce((sum, it) => sum + Math.max(0, it.max - it.min), 0);
    const step = Math.max(step_ticks, span / MAX_UNEVEN_OUTPUT_CANDIDATES, 1);

    const candidates: MovedOutputSwingCandidate[] = [];
    for (const { window_index, min, max } of room) {
        const shifts = new Set<number>();
        for (let n = 1; n * step <= Math.max(max, -min); n++) {
            shifts.add(Math.round(n * step));
            shifts.add(-Math.round(n * step));
        }
        for (const shift_ticks of Array.from(shifts).filter(it => it >= min && it <= max).sort((a, b) => a - b)) {
            candidates.push({ window_index, shift_ticks, output_windows: withOutputWindowMoved(sorted, window_index, shift_ticks) });
        }
    }
    return candidates;
}

/**
 * Like deriveClockWindows, but with one output swing moved off its planned start: a machine only has to make up for
 * its output over the whole window cycle, so it can craft more between one pair of swings than the next. Every candidate
 * position gets its own observed windows, which is its quick trial; of those that pass, one whose neighbouring
 * positions pass too is confirmed before one whose do not, the smallest move of those (see search.ts). Null when there
 * is nothing to move or no position passes.
 */
export function movedOutputSwingWindows(
    config: Config,
    planned_history: InventoryTransferHistory,
    output_inserter_ids: Set<string>,
    lane_hand_room: Map<string, number>,
    window_cycle: WindowCycle,
    step_ticks: number,
    logger: Logger,
    report?: (detail: string) => void,
    room_outside?: boolean,
): TimeStudyWindows | null {
    const base_config: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    // read off the whole ticks of the planning run: on a p/q-tick window cycle made again in the clock's positions, as long
    // in every window cycle as in the planning run's
    const planned_windows = withWindowsKeepingLength(
        windowsFromHistory(planned_history, createEntityRegistryFromConfig(config), alwaysEnabledByConfig(config)), window_cycle);
    const output_windows = new Map(Array.from(planned_windows).filter(([key]) => output_inserter_ids.has(key)));
    const drill_ids = new Set(Array.from(planned_history.keys()).filter(EntityId.isDrill).map(it => it.id));
    const drill_windows = new Map(Array.from(planned_windows).filter(([key]) => drill_ids.has(key)));
    const chest_feed_windows = chestFeedWindowsOf(config, planned_windows, window_cycle, logger);

    const candidates = movedOutputSwingCandidates(output_windows, window_cycle, step_ticks);
    const describe = (candidate: MovedOutputSwingCandidate) => `output swing ${candidate.window_index + 1} moved ${candidate.shift_ticks} ticks`;
    const { picked, pick, tried } = search<MovedOutputSwingCandidate, QuickTrial & { derived: TimeStudyWindows }, Confirmed>({
        candidates,
        // each position gets its own observed windows, with the padding search and its pick taken on the quick trial
        quick: (candidate, index) => {
            const derived = deriveTimeStudyWindows(base_config, candidate.output_windows, drill_windows, output_inserter_ids,
                lane_hand_room, window_cycle, describe(candidate), logger,
                report && (detail => report(`Position ${index + 1}/${candidates.length}: ${detail}`)), false, true, chest_feed_windows, room_outside);
            // only the windows that pass are read again; the runs of a position that does not are let go
            return derived.windows === null
                ? { holds: false, derived: { ...derived, verification: null, as_built: null, even_output_windows: null } }
                : { holds: true, derived };
        },
        // candidates are listed per moved window in shift order, so neighbours in the list are neighbours in time
        neighbours: (a, b) => a.window_index === b.window_index,
        tieBreak: (a, b) => Math.abs(a.candidate.shift_ticks) - Math.abs(b.candidate.shift_ticks),
        confirm: ({ candidate, quick: { derived } }) => derived.hand_room_inside
            ? { result: derived.verification!, check: derived.as_built! }
            : confirm(base_config, derived.windows!, window_cycle, logger, describe(candidate), report, derived.verified, true),
    });
    logger.log(`Moved Output Swing: ${tried.filter(it => it.quick.holds).length} of ${candidates.length} positions pass the quick trial`);
    if (picked === null || pick === null) {
        return null;
    }
    return {
        windows: pick.quick.derived.windows,
        end_padding_ticks: pick.quick.derived.end_padding_ticks,
        ...(pick.quick.derived.hand_room_inside && { hand_room_inside: true }),
        verification: picked.result,
        as_built: picked.check,
        even_output_windows: null,
        search: {
            kind: "moved output swing",
            candidates: tried.map(it => ({ row: it.candidate.window_index + 1, setting: it.candidate.shift_ticks, holds: it.quick.holds })),
            picked: { row: pick.candidate.window_index + 1, setting: pick.candidate.shift_ticks },
        },
    };
}
