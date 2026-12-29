import { windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import { Config } from "../../config";
import { alwaysEnabledInserters } from "../sequence/unplanned-inserter-clock";
import { OpenRange } from "../../data-types";
import { Entity, EntityId, handSizeFor, ReadableEntityRegistry } from "../../entities";
import { InserterStatus, MachineStatus } from "../../state";
import { Logger } from "../../common/logger";
import { checkedClock, clockOfPlan } from "../plan/unclocked-run";
import { BlueprintGenerationResult, GenerateClockOptions, LCM_STABILITY_TOLERANCE } from "../plan/unclocked-run-types";
import { TrialRun, unclockedRun } from "../plan/unclocked-run-build";
import { checkTaktPlanningHands, checkTaktReplayHands, checkedTaktClock, taktOutputHandsApply } from "../plan/takt-output-hands";
import { cyclicUnion } from "../plan/takt-window-room";
import type { AsBuiltStabilityCheck } from "../assessment";
import { AsBuiltRun } from "../trial/trial-as-built";
import { runClockOnBuild as runClockOnWindows } from "../trial/trial-core";
import { withTickPurpose } from "../run-log/tick-ledger";

/** A run of the build on windows the full-hand search tries: its ticks are the search's */
const runClockOnBuild: typeof runClockOnWindows = (...args) => withTickPurpose("pitch_pickups", () => runClockOnWindows(...args), { claim: true });
import { StockRecording } from "../wake-ups/machine-stock";
import { Confirmed, MAX_CONFIRMATIONS, QuickTrial, SearchReport, confirm, firstRunOfQuickTrial, quickTrial } from "./search";
import { screenedSearch } from "./screened-search";
import { SpareOutputWindows, withSingleSwingOutput } from "./transforms";
import { transitionsOf, type CompactStateTransitionHistory } from "../sequence/compact-history";


const FULL_HAND_WINDOW_LENGTHS = [4, 6, 8];

const FULL_HAND_OFFSET_STEP = 1;

/** A pickup longer than this waited at the machine for more items */
const FULL_HAND_SLOW_PICKUP_TICKS = 2;

/** Only searched when the planned output windows fill hands in this many extra grabs per hand or more */
const FULL_HAND_MIN_EXTRA_GRABS_PER_HAND = 0.25;

/** Spare output capacity: every n-th window is lengthened so a second grab can drain a surplus */
const FULL_HAND_SPARE_EVERY = [3, 2];

const FULL_HAND_SPARE_TICKS = Array.from({ length: 13 }, (_, i) => i + 4);

/**
 * Warmup window cycles after which a run started with full output machines must be back at the expected output. On its way
 * back a build can lose a hand of ingredients and with it a window cycle of output: automation science without belt pickup
 * slack does in its second window cycle, and holds the expected output from the third on.
 */
const FULL_HAND_RECOVERY_WINDOW_CYCLES = [3, 4];


/** One timing of the single-swing output windows: where they start and how long they are */
interface Timing {
    offset: number;
    length: number;
}

/** What the first run of a timing found: whether it holds, and how its windows are used */
interface TimingScreen extends QuickTrial {
    /** Ticks the output machines sat output full */
    output_full: number;
    /** Pickups that waited at the machine for more items */
    slow: number;
}

/** What the quick trial of a timing found, which starts with that run */
interface TimingTrial extends TimingScreen {
    /** The windows the quick trial ran on, which the confirmation reuses when no spare capacity is added */
    windows: Map<string, OpenRange[]>;
    /** The quick trial's check, whose early stages the confirmation takes over on the same windows */
    run: AsBuiltRun;
}

/** What the full-hand search yields: the windows, the confirming check and its run, and what it tried */
interface PitchPickupsWindows {
    windows: Map<string, OpenRange[]>;
    result: TrialRun;
    check: AsBuiltStabilityCheck;
    /** The long run of the confirming check, which the clock-only check of the export takes over */
    stock?: StockRecording;
    search: SearchReport;
}

/**
 * Ticks the machines sat output full over the span the run recorded. A quick trial records one period, or on a period of
 * p/q ticks the whole counter of p ticks where one run can hold it (`firstClockSpan`). That is the same span for every
 * timing of a search, so their counts compare.
 */
export function outputFullTicks(history: CompactStateTransitionHistory, machine_ids: ReadonlySet<string>): number {
    let ticks = 0;
    for (const entity of history.entities) {
        if (!machine_ids.has(entity.entity_id)) {
            continue;
        }
        const transitions = transitionsOf(history, entity).sort((a, b) => a.tick - b.tick);
        let status = entity.initial_status;
        let since = 0;
        for (const transition of transitions) {
            if (status === MachineStatus.OUTPUT_FULL) {
                ticks += transition.tick - since;
            }
            status = transition.to_status;
            since = transition.tick;
        }
        if (status === MachineStatus.OUTPUT_FULL) {
            ticks += Math.ceil(history.total_duration_ticks) - since;
        }
    }
    return ticks;
}

/**
 * Output windows with one swing each, evenly spaced so each grab finds a full hand already in the machine
 * instead of picking up a few items at a time while the machine crafts. The start offset and window length are
 * searched (see screened-search.ts): one run at each timing where the results leave a straight line says how its windows
 * are used, and the best of them get the quick trial. Of those that keep the expected output, one whose
 * neighbouring offsets pass too is confirmed before one whose do not; of those, the one whose output machines sit
 * output full the least (at the input block, a delayed input drop in game starves the machine), then the fewest output
 * pickups that waited for items, then the shortest windows.
 * One grab per window only keeps up with production, so a surplus left by a disturbance (a slow drop onto a busy
 * belt) never drains and keeps the input drops blocked. The timing must recover from full output machines; if it
 * does not, every n-th window is lengthened for a second grab, preferring the fewest pickups that wait for items.
 * That is this search's own check before the confirmation from several clock start phases. Skipped when the planned
 * windows already fill most hands in one grab (and, with count_waits, when most pickups do not wait at the machine
 * either), unless the build moves more than the expected output under them.
 */
function pitchPickupsOutputWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    output_swings: Map<string, number>,
    output_machine_ids: Set<string>,
    window_cycle: WindowCycle,
    logger: Logger,
    report?: (detail: string) => void,
    count_waits = false,
    /** Judge each lane-phase start of the trials over its repeating cycle (see runAsBuiltCheck): observed windows do */
    pickup_phase_cycles = false,
): PitchPickupsWindows | null {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const swing_counts = Array.from(new Set(Array.from(output_swings.values(), s => Math.round(s * 1e6) / 1e6)));
    if (swing_counts.length !== 1 || !Number.isInteger(swing_counts[0]) || swing_counts[0] < 1) {
        return null;
    }
    const swings = swing_counts[0];
    const spacing = window_cycle_ticks / swings;
    const outputs = Array.from(output_swings.keys());

    const build = (timing: Timing, spare?: SpareOutputWindows) => withSingleSwingOutput(windows, outputs, swings, window_cycle_ticks, timing.offset, timing.length, spare);
    const pickupStats = (result: TrialRun) => {
        let slow = 0;
        let pickups = 0;
        let swings = 0;
        for (const entity of result.serializable_state_transition_history.entities) {
            if (!output_swings.has(entity.entity_id)) {
                continue;
            }
            const transitions = transitionsOf(result.serializable_state_transition_history, entity).sort((a, b) => a.tick - b.tick);
            transitions.forEach((transition, index) => {
                if (transition.to_status === InserterStatus.DROP_OFF) {
                    swings++;
                }
                if (transition.to_status !== InserterStatus.PICKUP) {
                    return;
                }
                pickups++;
                const next = transitions[index + 1];
                if (next && next.tick - transition.tick > FULL_HAND_SLOW_PICKUP_TICKS) {
                    slow++;
                }
            });
        }
        return { slow, pickups, swings };
    };
    const slowPickups = (result: TrialRun) => pickupStats(result).slow;

    const planned_run = runClockOnBuild(config, windows, window_cycle, logger);
    const planned = pickupStats(planned_run);
    const extra_grabs = (planned.pickups - planned.swings) / Math.max(1, planned.swings);
    const waits = planned.slow / Math.max(1, planned.swings);
    // a machine with a surplus fills every hand in one grab, which says nothing about its windows: they let the surplus out
    const { actual_output_items, expected_output_items } = planned_run.stability_check;
    const over_produces = actual_output_items > expected_output_items + LCM_STABILITY_TOLERANCE;
    logger.log(`Pitch Pickups: current enable windows take ${planned.pickups} grabs for ${planned.swings} hands, ${planned.slow} waited for items`
        + (over_produces ? `, and move ${actual_output_items} of ${expected_output_items} items` : ""));
    if (!over_produces && extra_grabs < FULL_HAND_MIN_EXTRA_GRABS_PER_HAND && !(count_waits && waits >= FULL_HAND_MIN_EXTRA_GRABS_PER_HAND)) {
        return null;
    }

    const recovers = (candidate_windows: Map<string, OpenRange[]>) => FULL_HAND_RECOVERY_WINDOW_CYCLES.every(warmup_window_cycles =>
        runClockOnBuild(config, candidate_windows, window_cycle, logger, { keep_output_buffers: true, warmup_window_cycles }).stability_check.holds);
    // shortest spare first: longer windows let more grabs wait for items
    const recoveringTiming = (timing: Timing, label: string) => {
        if (recovers(build(timing))) {
            return { spare: undefined as SpareOutputWindows | undefined };
        }
        for (const every of FULL_HAND_SPARE_EVERY) {
            for (const ticks of FULL_HAND_SPARE_TICKS.filter(t => timing.length + t < spacing)) {
                report?.(`Searching spare output capacity (${label}, every ${every} enable windows +${ticks} ticks)`);
                const spare = { every, ticks };
                const spare_windows = build(timing, spare);
                const result = runClockOnBuild(config, spare_windows, window_cycle, logger);
                if (result.stability_check.holds && recovers(spare_windows)) {
                    return { spare, output_full: outputFullTicks(result.serializable_state_transition_history, output_machine_ids), slow: slowPickups(result) };
                }
            }
        }
        return null;
    };

    // shortest windows first, every offset of each length
    const timings: Timing[] = FULL_HAND_WINDOW_LENGTHS.filter(length => length < spacing).flatMap(length => {
        const offsets: Timing[] = [];
        for (let offset = 0; offset < spacing; offset += FULL_HAND_OFFSET_STEP) {
            offsets.push({ offset, length });
        }
        return offsets;
    });
    // of a timing that fails too: the search reads from it where the timings between two others may differ from them
    const useOf = (holds: boolean, result: TrialRun) => ({ holds, output_full: outputFullTicks(result.serializable_state_transition_history, output_machine_ids), slow: slowPickups(result) });
    let timings_run = 0;
    const { picked, pick, tried } = screenedSearch<Timing, TimingTrial, Confirmed & { windows: Map<string, OpenRange[]> }, TimingScreen>({
        candidates: timings,
        quick: timing => {
            const timing_windows = build(timing);
            const trial = quickTrial(config, timing_windows, window_cycle, logger, pickup_phase_cycles);
            return { ...useOf(trial.holds, trial.result), windows: timing_windows, run: trial.run };
        },
        // the first run of the quick trial says how the windows are used, so the other starts are only run for the best timings
        screen: timing => {
            // the timings are not tried in the list's order: the count goes up, and ends early where the rest are skipped
            report?.(`Searching Pitch Pickups timing (${++timings_run}/${timings.length})`);
            const result = firstRunOfQuickTrial(config, build(timing), window_cycle, logger);
            return useOf(result.stability_check.holds, result);
        },
        // between two events of the clock the output-full ticks move by the same count with every tick of the offset
        between: (first, last, step, steps) => first.holds !== last.holds || first.slow !== last.slow ? null
            : { holds: first.holds, slow: first.slow, output_full: first.output_full + (last.output_full - first.output_full) * step / steps },
        max_confirmations: MAX_CONFIRMATIONS,
        // the offsets of one window length are listed in order, so neighbours in the list are neighbours in time, and
        // the last offset is next to the first: the windows repeat every spacing
        neighbours: (a, b) => a.length === b.length,
        tieBreak: (a, b) => a.quick.output_full - b.quick.output_full || a.quick.slow - b.quick.slow || a.candidate.length - b.candidate.length,
        // no timing has fewer than no output-full ticks and no slow pickups, nor a shorter window than the first length
        unbeatable: ({ candidate, quick }) => quick.output_full === 0 && quick.slow === 0 && candidate.length === timings[0].length,
        // this search's own check first: the timing has to get back from full output machines, with spare windows if need be
        confirm: ({ candidate: timing, quick }) => {
            let label = `Pitch Pickups (offset ${timing.offset}, ${timing.length}-tick enable windows)`;
            report?.(`Checking ${label} recovery`);
            const recovery = recoveringTiming(timing, label);
            if (!recovery) {
                logger.log(`Pitch Pickups: ${label} does not go back to its rate by itself after an output blockage`);
                return null;
            }
            const { output_full, slow } = recovery.spare ? recovery as Required<typeof recovery> : quick;
            if (recovery.spare) {
                label += `, every ${recovery.spare.every} enable windows +${recovery.spare.ticks} ticks`;
            }
            // without spare capacity the windows are the quick trial's, whose check the confirmation takes over
            const candidate_windows = recovery.spare ? build(timing, recovery.spare) : quick.windows;
            const confirmed = confirm(config, candidate_windows, window_cycle, logger, label, report,
                recovery.spare ? undefined : quick.run, pickup_phase_cycles);
            logger.log(`Pitch Pickups: ${label}, ${output_full} output-full ticks, ${slow} slow pickups, stable=${confirmed !== null}`);
            return confirmed === null ? null : { ...confirmed, windows: candidate_windows };
        },
    });
    if (picked === null || pick === null) {
        logger.log("Pitch Pickups: no timing kept the expected output; keeping the planned output enable windows.");
        return null;
    }
    return {
        ...picked,
        search: {
            kind: "full-hand timing",
            candidates: tried.map(it => ({ row: it.candidate.length, setting: it.candidate.offset, holds: it.quick.holds })),
            picked: { row: pick.candidate.length, setting: pick.candidate.offset },
        },
    };
}

/**
 * In a build with always-enabled inserters, every other inserter's windows are the plan's (see
 * `windowsOfThePlanWhereInsertersRunFree`): a count of windows and not of hands moved, so there is no hand to read.
 */
export function hasPlannedWindowsNotHands(always_enabled: ReadonlySet<string>, inserter_id: string): boolean {
    return always_enabled.size > 0 && !always_enabled.has(inserter_id);
}

/**
 * Machine-to-machine inserters that move a full hand every swing but wait at the source machine for it get brief,
 * evenly spaced windows instead (one inserter at a time), kept only when the clock-only check passes from every
 * start phase. In game, a long window keeps the inserter rescanning both machines while it waits.
 */
export function pitchPickupsTransferWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    verification: TrialRun,
    output_inserter_ids: Set<string>,
    entity_registry: ReadableEntityRegistry,
    window_cycle: WindowCycle,
    logger: Logger,
    report?: (detail: string) => void,
): { windows: Map<string, OpenRange[]>; result: TrialRun; check: AsBuiltStabilityCheck; inserters: string[] } | null {
    let current: PitchPickupsWindows | null = null;
    const inserters: string[] = [];
    const always_enabled = new Set(alwaysEnabledInserters(entity_registry).map(it => it.entity_id.id));
    for (const [entity_id, transfers] of verification.transfer_history.entries()) {
        const entity = entity_registry.getEntityByIdOrThrow(entity_id);
        if (!Entity.isInserter(entity) || output_inserter_ids.has(entity_id.id)
            || !EntityId.isMachine(entity.source.entity_id) || !EntityId.isMachine(entity.sink.entity_id)) {
            continue;
        }
        // In a build with always-enabled inserters the windows of these are the plan's (see
        // `windowsOfThePlanWhereInsertersRunFree`), a count of windows and not of hands moved: there is no hand to read
        if (hasPlannedWindowsNotHands(always_enabled, entity_id.id)) {
            continue;
        }
        const source = entity_registry.getEntityByIdOrThrow(entity.source.entity_id);
        const stack_size = Entity.isMachine(source) ? handSizeFor(entity, source.output.item_name) : entity.metadata.stack_size;
        if (!Entity.isMachine(source) || source.output.output_block === null || stack_size >= source.output.output_block.ingredients_blocked_at
            || transfers.length === 0 || transfers.some(t => t.amount !== stack_size)) {
            continue;
        }
        // the windows around these are observed windows, checked as they are (see timeStudyWindowsClock)
        const found = pitchPickupsOutputWindows(config, current?.windows ?? windows, new Map([[entity_id.id, transfers.length]]),
            new Set([source.entity_id.id]), window_cycle, logger, report, true, true);
        if (found) {
            current = found;
            inserters.push(entity_id.id);
        }
    }
    return current && { windows: current.windows, result: current.result, check: current.check, inserters };
}

/**
 * The full-hand output candidate: the clock of the plan with the output inserters' windows replaced by one swing each,
 * timed so the machine already holds a full hand (`pitchPickupsOutputWindows`), checked and exported as a planned clock is.
 * Not searched where a full hand would wait past the output block, which would refuse input drops every cycle; the
 * planned windows are exported then, and when no timing keeps the expected output.
 */
export function pitchPickupsClock(config: Config, options: GenerateClockOptions = {}): BlueprintGenerationResult {
    const plan = unclockedRun(config, options);
    const planned = clockOfPlan(plan, options);
    const { output_inserters, output_machine_state_machines, swing_counts, output_inserter_ids, recipe_lcm, duration } = plan.run;
    // waiting for a full hand past the output block would refuse input drops every cycle
    const full_hand_fits = output_inserters.length > 0 && output_inserters.every((inserter, index) => {
        const output = output_machine_state_machines[index].output;
        return output.output_block !== null && handSizeFor(inserter, output.item_name) < output.output_block.ingredients_blocked_at;
    });
    const output_swings = new Map<string, number>();
    for (const [entity_id, etc] of swing_counts.entries()) {
        if (output_inserter_ids.has(entity_id.id)) {
            output_swings.set(entity_id.id, etc.total_transfer_count.toDecimal() * recipe_lcm);
        }
    }
    const fullHandOn = (base: typeof planned) => !full_hand_fits ? null : pitchPickupsOutputWindows(
        { ...plan.config, overrides: { ...config.overrides, derive_clock_windows: false } },
        base.windows, output_swings,
        new Set(output_inserters.map(inserter => inserter.source.entity_id.id)),
        duration.exact_ticks ?? duration.ticks, plan.logger, options.onProgressDetail,
    );
    // On a p/q-tick window cycle the room for one more hand is decided on this clock's own windows, not on the planned
    // clock's it builds on: where the planned windows took the room, the timing is searched first on them without it,
    // and kept where that clock passes the search's own check.
    const bare = !Number.isInteger(duration.ticks) && planned.lane_hand_room.size > 0
        ? clockOfPlan(plan, { ...options, lane_hand_room: "never" }) : null;
    const bare_full_hand = bare === null ? null : fullHandOn(bare);
    const clock = bare_full_hand !== null ? bare! : planned;
    const full_hand = bare_full_hand ?? fullHandOn(planned);
    const check_planned_hands = taktOutputHandsApply(plan);
    if (full_hand === null && check_planned_hands) {
        checkTaktPlanningHands(plan);
        return checkedTaktClock(plan, clock, clock.windows, options);
    }
    // A search may lead back to the planned circuit after final loop and counter windows are settled.
    const planned_check = { ...plan.run.stability_check };
    return checkedClock(plan, clock, full_hand?.windows ?? clock.windows, options, {
        search: full_hand?.search,
        verified: full_hand === null ? undefined
            : { windows: full_hand.windows, run: { result: full_hand.result, check: full_hand.check, stock: full_hand.stock } },
        validateWindows: full_hand === null || !check_planned_hands ? undefined : (final, clocks) => {
            const reference = { ...plan, run: { ...plan.run, stability_check: planned_check } };
            const exported = checkedClock(reference, clock, clock.windows, { ...options, modulo_blueprint: false, fuel_consumption_view: false });
            if (final.size !== Object.keys(exported.clock_windows).length) return;
            const matches = Array.from(final).every(([id, ranges]) => {
                const baseline = exported.clock_windows[id];
                return baseline !== undefined && JSON.stringify(cyclicUnion(baseline, duration.ticks)) === JSON.stringify(
                    cyclicUnion(ranges.map(range => ({ start: range.start_inclusive, end: range.end_inclusive })), duration.ticks));
            });
            if (!matches) return;
            checkTaktPlanningHands(reference);
            checkTaktReplayHands(reference, final, clocks);
        },
    });
}
