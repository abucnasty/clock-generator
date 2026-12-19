import { verifiedCheck } from "./trial-as-built";
import { recording, recordLosses } from "./search/verification/record";
import type { ItemRef } from '../data/item-ref';
import { windowCycleTicks, type WindowCycle } from '../common/subtick-window-cycle';
import assert from '../common/assert';
import type { Config } from '../config';
import { unplannedInserterClocks } from './sequence/unplanned-inserter-clock';
import { createEntityRegistryFromConfig } from './sequence/config-registry';
import { Duration, OpenRange } from '../data-types';
import type { Logger } from '../common/logger';
import type { StockRecording } from './machine-stock';
import { DisturbanceTrial, DisturbanceTrialOptions, DisturbanceTrialReport, LATE_AFTER_WINDOW_CYCLES, MAX_RECOVERY_WINDOW_CYCLES, verdictOf, recoveryProofRows } from './disturbance-trial';
import { SerializableClockWindows, positionStep, rotateRanges, withWindowsLengthened } from './clock';
import { withFindProductionTrial } from './find-production-preview';
import { canonicalKey, currentRunMemo } from './plan/run-memo';
import { BlueprintGenerationResult, FractionalSwings, fractionalSwingsOf, TrialRun, alwaysEnabledByConfig } from './plan/unclocked-run';
import type { RecoveryProof } from './proof-ledger';
import { clockProofOf, type ClockProof } from './proof-ledger';
import { inLoopInserterWindows, loopInserterWindows, type OutOfLoopWindows } from './candidates/loop-windows';
import { loopStockShortOf } from './candidates/loop-stock-bound';
import { CLOCK_STARTS, StartDependence } from './start-dependence';
import { plannedWithFractionalSwings, usesEqualOutputShares } from './sequence/cycle/output-cycle';
import { canonicalVerificationJson } from './verification-signature';
import { withChestDrillWindows } from './chest-drill-windows';
import { ExhaustPlan, resultLossTrialOf } from './exhaust';
import { excessLossOf } from './random-margins';
import { verificationPlanningConfigOf, verificationTerminalCountOf } from './round-robin-polling-primitive-policy';
import { CIRCUIT_LATENCY_TICKS } from '../common/rule-constants';
import { timedCheck } from './maker-log';
import { withTickPurpose } from './tick-ledger';
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, buildAsBuiltConfig, clock_run_proof, quietLogger, trial_wiring, withExportedWiring } from './trial-core';
import type { AsBuiltStabilityCheck, ClockAssessment, TrialConfig } from './trial-core';
import { FREE_RUNNING_CHECK_TICKS, LOOP_WINDOW_CHECK_TICKS, disturbanceTrialOf, longRunOfFreeRunningBuild, startDependenceOf } from './trial-long-run';


export { completedAsBuiltCheck, runAsBuiltCheck, startPhaseProofOn, withStartPhaseProof } from './trial-as-built';

export { exhaustiveStartPhases, startShiftsOf } from './trial-start-phases';

export type { ExhaustiveStartPhasesOutcome } from './trial-start-phases';


export { FREE_RUNNING_CHECK_TICKS, LOOP_WINDOW_CHECK_TICKS, clockFromWindows, disturbanceTrialOf, isWakeLessLongRunPeriod, longRunWindowCyclesOf, rateObservationOf, simulateClockOnly, spanProofPasses, startDependenceOf, wakeUpsFromStartsOf, withRepeatCertificate } from './trial-long-run';


export type { LongRunLimit, SpanProofInputs } from './trial-long-run';



export { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, buildAsBuiltConfig, clockRunProofOf, clockSeamInputs, clockVerdictOf, competingTakersOf, deciderBuildOrderOf, firstClockSpan, otherTakerOrdersOf, runClockOnBuild, withExportedWiring, withTrialWiring } from './trial-core';



export type { AsBuiltStabilityCheck, ClockAssessment, ClockTrialOptions, ClockVerdict, StartUpShortfall } from './trial-core';




export { clockProofOf, type ClockProof };





/**
 * Internal proof key: fixed main controls remain dark for the initial circuit latency, which the physical state
 * key does not encode. Equal periodic phases before/after that blackout do not yet have equal futures.
 */
export function exhaustiveCrossingKey(physical_key: string, tick: number): string {
    return `${Math.max(0, CIRCUIT_LATENCY_TICKS - tick)}:${physical_key}`;
}





/** Ticks between two places tried for windows out of a loop placed one a hand (see `placedOutOfLoopWindows`) */
const OUT_OF_LOOP_PHASE_STEP_TICKS = 4;





/** Places in a row that have to pass before the windows out of a loop placed one a hand are put at the middle one */
const OUT_OF_LOOP_PHASE_RUN = 3;





/**
 * The windows out of a loop that `loopInserterWindows` places one a hand (`phase_slot`) are moved together over their
 * slot, OUT_OF_LOOP_PHASE_STEP_TICKS at a time from where they open, and the clock with them is checked at each place (the
 * clock-only check from `start_phases` start phases with its standard long run), until OUT_OF_LOOP_PHASE_RUN places in a
 * row pass: they are put at the middle one, so that a tick or a few either way still holds. Where no run is that long,
 * at the middle of the longest, the first of the longest. Where no place passes, or none of them is placed one a hand,
 * the proposal is returned as it is. On agricultural science's Time-Study clock of one output swing 9 and 10 pass with
 * their windows opening at ticks 0 to 14 and 42 to 54 of each 96 (tried 2 ticks apart; the other places fail the check, a
 * moved tick or a loss), so they open at tick 4.
 */
function placedOutOfLoopWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    proposal: Map<string, OutOfLoopWindows>,
    window_cycle_ticks: number,
    start_phases: number,
    logger: Logger,
    pickup_phase_cycles: boolean,
    swings: FractionalSwings,
): Map<string, OutOfLoopWindows> {
    const slot = Math.max(0, ...Array.from(proposal.values(), it => it.phase_slot ?? 0));
    if (slot === 0) {
        return proposal;
    }
    const at = (phase: number) => new Map(Array.from(proposal, ([id, it]) =>
        [id, it.phase_slot === undefined ? it : { ...it, windows: OpenRange.reduceRanges(rotateRanges(it.windows, phase, window_cycle_ticks)) }] as const));
    const phases = Array.from({ length: Math.ceil(slot / OUT_OF_LOOP_PHASE_STEP_TICKS) }, (_, k) => k * OUT_OF_LOOP_PHASE_STEP_TICKS);
    const passesAt = (phase: number) => {
        const candidate = new Map(windows);
        for (const [id, it] of at(phase)) {
            candidate.set(id, it.windows);
        }
        const check = verifiedCheck("screen", config, candidate, window_cycle_ticks, logger, start_phases, undefined, FREE_RUNNING_CHECK_TICKS, undefined,
            pickup_phase_cycles, "hands", swings, "loop-placement").check;
        return check.holds && check.failed_start_offset === undefined;
    };
    // in order, until OUT_OF_LOOP_PHASE_RUN places in a row pass: the middle one is the pick
    const started = Date.now();
    const passes: boolean[] = [];
    for (const phase of phases) {
        passes.push(passesAt(phase));
        if (passes.length >= OUT_OF_LOOP_PHASE_RUN && passes.slice(-OUT_OF_LOOP_PHASE_RUN).every(it => it)) break;
    }
    // else the longest run of places that pass, around the slot, the first of the longest
    let best: { from: number; length: number } | null = null;
    for (let from = 0; from < passes.length; from++) {
        const wraps = passes.length === phases.length && passes.some(it => !it);
        if (!passes[from] || (from > 0 || wraps) && passes[(from - 1 + passes.length) % passes.length]) continue;
        let length = 0;
        while (length < passes.length && passes[(from + length) % passes.length] && (wraps || from + length < passes.length)) length++;
        if (best === null || length > best.length) best = { from, length };
    }
    const picked = best === null ? null : phases[(best.from + Math.floor(best.length / 2)) % phases.length];
    logger.log(`Loop enable windows placed one a hand: of the places every ${OUT_OF_LOOP_PHASE_STEP_TICKS} ticks of ${slot} tried (${passes.length}, `
        + `${((Date.now() - started) / 1000).toFixed(1)} s), ` + (picked === null ? "none passes" : `${phases.filter((_, k) => passes[k]).join(", ")} pass; at ${picked}`));
    return picked === null ? proposal : at(picked);
}





/**
 * The windows of the inserters of a loop are an optimisation, kept when the build passes the same check with them as it
 * did without: the long run of the check just made (`run`) gives the output of every machine and the hands of every
 * inserter, so no other run is needed to make them. First the windows of the inserters that take out of a loop
 * (`loopInserterWindows`), kept where the check passes with them; then, unless `in_loop` is false, those of the
 * inserters of the loop itself (`inLoopInserterWindows`), kept where the check passes with them, the loop's machines hold
 * at least a craft's worth over the longest gap between their feeders' windows (`loopStockShortOf`), and the check still
 * passes with each set of identical windows of the loop's inserters and of those out of it moved a tick either way
 * (`loopWindowsMargin`). Returns the check with what was kept, the windows with theirs in, their ids and item names
 * (identical windows and items share one combinator, as the nutrient inserters of the egg biochambers do), or null when
 * there are none or none passes. Whether the clock with them gets back from a loss is judged where the clock is
 * assessed (see `runAlternativeOf`).
 */
export function trialWithLoopWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    run: { check: AsBuiltStabilityCheck; stock?: StockRecording },
    start_phases: number,
    logger: Logger,
    report?: (detail: string) => void,
    /** Judge each lane-phase start over its repeating cycle (see runAsBuiltCheck) */
    pickup_phase_cycles: boolean = false,
    /** Whether the inserters of the loop itself are given windows too */
    in_loop: boolean = true,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): {
    result: TrialRun;
    check: AsBuiltStabilityCheck;
    stock?: StockRecording;
    windows: Map<string, OpenRange[]>;
    loop_windows: NonNullable<BlueprintGenerationResult["loop_windows"]>;
    item_names: Map<string, ItemRef[]>;
} | null {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    if (typeof window_cycle !== "number") swings = { ...swings, exact_window_cycle: window_cycle };
    if (run.stock === undefined) {
        return null;
    }
    // a check that held is matched start phase for start phase; one that failed (tried as well, see
    // `checkedClock`) by the windows' own check holding from every start phase it runs
    const passesAsBefore = (check: AsBuiltStabilityCheck) => check.holds && check.failed_start_offset === undefined
        && (!run.check.holds || check.start_phases_checked === run.check.start_phases_checked);
    const checkOf = (candidate: Map<string, OpenRange[]>, what: string) => withFindProductionTrial(() => verifiedCheck("loop", config, candidate, window_cycle, logger, start_phases,
        (n, total) => report?.(`Checking the enable windows ${what}, clock start ${n}/${total}`), LOOP_WINDOW_CHECK_TICKS, undefined,
        pickup_phase_cycles, "wake-ups", swings, start_phases === FULL_CHECK_START_PHASES ? "starts" : "loop-candidate"));
    let kept: (AsBuiltRun & { windows: Map<string, OpenRange[]>; item_names: Map<string, ItemRef[]>; in_loop_ids: string[] }) | null = null;
    const out_of_loop = placedOutOfLoopWindows(config, windows, loopInserterWindows(config, window_cycle_ticks, run.stock, logger),
        window_cycle_ticks, Math.min(start_phases, AS_BUILT_START_PHASES), logger, pickup_phase_cycles, swings);
    if (out_of_loop.size > 0) {
        const looped_windows = new Map(windows);
        for (const [inserter_id, it] of out_of_loop) {
            looped_windows.set(inserter_id, it.windows);
        }
        const looped_run = checkOf(looped_windows, "out of the loop");
        const passes = passesAsBefore(looped_run.check);
        logger.log(`Loop enable windows: ${passes ? "kept" : "dropped, the as-built check with them does not pass as without"}`);
        if (passes) {
            kept = { ...looped_run, windows: looped_windows, in_loop_ids: [],
                item_names: new Map(Array.from(out_of_loop, ([inserter_id, it]) => [inserter_id, it.items])) };
        }
    }
    if (in_loop) {
        const base = kept?.windows ?? windows;
        const own = inLoopInserterWindows(config, window_cycle_ticks, base, new Set(kept?.item_names.keys() ?? []), run.stock, logger);
        if (own.size > 0) {
            const with_own = new Map(base);
            for (const [inserter_id, it] of own) {
                with_own.set(inserter_id, it.windows);
            }
            const own_run = checkOf(with_own, "of the loop");
            const why = !passesAsBefore(own_run.check) ? "the as-built check with them does not pass as without"
                : loopStockShortOf(config, Object.fromEntries(Array.from(with_own, ([id, ranges]) =>
                    [id, ranges.map(range => ({ start: range.start_inclusive, end: range.end_inclusive }))])), window_cycle_ticks)
                    ?? loopWindowsMargin(config, with_own, [...own.keys(), ...(kept?.item_names.keys() ?? [])], window_cycle_ticks, logger, pickup_phase_cycles, swings, report);
            logger.log(`Loop enable windows of the loop's own inserters: ${why === null ? "kept" : `dropped, ${why}`}`);
            if (why === null) {
                kept = { ...own_run, windows: with_own, in_loop_ids: Array.from(own.keys()),
                    item_names: new Map([...(kept?.item_names ?? []), ...Array.from(own, ([inserter_id, it]) => [inserter_id, it.items] as const)]) };
            }
        }
    }
    if (kept === null) {
        return null;
    }
    const inserter_ids = Array.from(kept.item_names.keys());
    return {
        result: kept.result,
        check: kept.check,
        stock: kept.stock,
        windows: kept.windows,
        loop_windows: {
            inserter_ids,
            window_count_without_loop_windows: inserter_ids.reduce((sum, id) => sum + (windows.get(id)?.length ?? 0), 0),
            ...(kept.in_loop_ids.length > 0 && { in_loop_ids: kept.in_loop_ids }),
        },
        item_names: kept.item_names,
    };
}





/**
 * The one-tick margin of the windows of a loop (`inserter_ids`, those of the loop's own inserters and of those out of
 * it): each set of identical windows among them is moved a tick earlier and a tick later, the others where they are,
 * and the build has to hold with it in the as-built check from AS_BUILT_START_PHASES start phases and its standard long
 * run. A window that is on all the window cycle is not moved. Null where every move holds; else the first that does not.
 */
export function loopWindowsMargin(
    config: TrialConfig,
    windows: Map<string, OpenRange[]>,
    inserter_ids: readonly string[],
    window_cycle_ticks: number,
    logger: Logger,
    pickup_phase_cycles: boolean = false,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
    /** Given a line before each move is checked: its number, of at most two a set of identical windows */
    report?: (detail: string) => void,
): string | null {
    // The wiring policy can resolve differently for each move, so key by its identity across the whole margin check.
    const memo = currentRunMemo();
    const key = memo === undefined ? null : canonicalKey([config, config[trial_wiring]?.memo_key, swings, window_cycle_ticks, pickup_phase_cycles, inserter_ids,
        Array.from(windows, ([id, ranges]) => [id, ranges.map(range => [range.start_inclusive, range.end_inclusive])])]);
    return memo === undefined || key === null ? marginOfLoopWindows(config, windows, inserter_ids, window_cycle_ticks, logger, pickup_phase_cycles, swings, report)
        : memo.judgement(key, () => marginOfLoopWindows(config, windows, inserter_ids, window_cycle_ticks, logger, pickup_phase_cycles, swings, report));
}





function marginOfLoopWindows(
    config: Config,
    windows: Map<string, OpenRange[]>,
    inserter_ids: readonly string[],
    window_cycle_ticks: number,
    logger: Logger,
    pickup_phase_cycles: boolean,
    swings: FractionalSwings,
    report?: (detail: string) => void,
): string | null {
    const span = Number.isInteger(window_cycle_ticks) ? window_cycle_ticks : Math.ceil(window_cycle_ticks);
    const groups = new Map<string, string[]>();
    for (const id of inserter_ids) {
        const ranges = windows.get(id);
        if (ranges === undefined || ranges.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0) >= Math.floor(window_cycle_ticks)) {
            continue;
        }
        const key = ranges.map(range => `${range.start_inclusive}-${range.end_inclusive}`).join(",");
        groups.set(key, [...(groups.get(key) ?? []), id]);
    }
    // the first move that does not hold ends the margin: the moves made are at most two a set of identical windows
    const most_moves = 2 * groups.size;
    let move = 0;
    for (const ids of groups.values()) {
        for (const ticks of [-1, 1]) {
            report?.(`Checking the loop's enable windows moved a tick, margin move ${++move} of at most ${most_moves}`);
            const moved = new Map(windows);
            for (const id of ids) {
                moved.set(id, OpenRange.reduceRanges(windows.get(id)!.flatMap(range => {
                    const first = ((range.start_inclusive + ticks) % span + span) % span;
                    const last = first + range.end_inclusive - range.start_inclusive;
                    return last < span ? [OpenRange.from(first, last)] : [OpenRange.from(first, span - 1), OpenRange.from(0, last - span)];
                })));
            }
            const check = verifiedCheck("screen", config, moved, window_cycle_ticks, logger, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS,
                undefined, pickup_phase_cycles, "hands", swings, "loop-margin").check;
            if (!check.holds || check.failed_start_offset !== undefined) {
                return `the enable windows of ${ids.join(", ")} do not hold moved ${ticks > 0 ? "+" : ""}${ticks} tick`;
            }
        }
    }
    return null;
}





/** What runAsBuiltCheck yields */
export interface AsBuiltRun {
    result: TrialRun;
    check: AsBuiltStabilityCheck;
    /** The long run of the check, when it made one */
    stock?: StockRecording;
}





export interface LaneHandRoomDecision {
    helps: boolean;
    /**
     * The check that decided for the room, with the exact windows it ran on: a caller checking the same windows
     * reuses it instead of running the identical check again (see checkedClock). Null when no check ran, or when
     * the room is left out.
     */
    verified: { windows: Map<string, OpenRange[]>; run: AsBuiltRun } | null;
}





/**
 * The room for one more hand (laneHandRoomTicks) lets a hand that starts late fill inside its window, but in a short
 * window cycle it can also leave time for a hand the plan does not have when the machine is not at its insertion
 * limit. `helps` is false only when the clock-only check passes without the room but not with it, or lands further
 * from the expected output with it; on a p/q-tick window cycle also whenever it passes without the room. The config is checked with `derive_clock_windows` off, which only
 * `generateClockForConfig` reads: the run is the same as on the config as given.
 */
export function laneHandRoomTrial(
    config: Config,
    windows: Map<string, OpenRange[]>,
    room: Map<string, number>,
    window_cycle_ticks: number,
    expected_output: number,
    logger: Logger,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): LaneHandRoomDecision {
    // a fractional window cycle with no subtick clock gets no room (withWindowsLengthened): nothing to decide
    if (Array.from(room.values()).every(ticks => ticks === 0) || positionStep(swings.exact_window_cycle ?? window_cycle_ticks) === null) {
        return { helps: true, verified: null };
    }
    const base_config: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const with_room_windows = withWindowsLengthened(windows, room, swings.exact_window_cycle ?? window_cycle_ticks);
    const check = (checked: Map<string, OpenRange[]>) => withFindProductionTrial(() => verifiedCheck("check", base_config, checked, window_cycle_ticks, logger, AS_BUILT_START_PHASES, undefined,
        FREE_RUNNING_CHECK_TICKS, undefined, false, "loop-windows", swings));
    // on a p/q-tick window cycle the room is added only where the clock does not hold without it: its windows were held
    // without it until the room could be added there, and each tick of it costs wakeups
    if (!Number.isInteger(window_cycle_ticks) && check(windows).check.holds) {
        return { helps: false, verified: null };
    }
    const with_room = check(with_room_windows);
    if (with_room.check.holds) {
        return { helps: true, verified: { windows: with_room_windows, run: with_room } };
    }
    const without_room = check(windows).check;
    logger.log(`Room for one hand: clock-only actual with=${with_room.check.actual_output_items} without=${without_room.actual_output_items} expected=${expected_output}`);
    if (without_room.holds) {
        return { helps: false, verified: null };
    }
    const helps = Math.abs(with_room.check.actual_output_items - expected_output) <= Math.abs(without_room.actual_output_items - expected_output);
    return { helps, verified: helps ? { windows: with_room_windows, run: with_room } : null };
}





/**
 * Tries a clock from every start of CLOCK_STARTS (see `startDependenceOf`). Null when the runs cannot be made on it,
 * which is logged. The config is the one the clock was planned on.
 */
export function startDependenceVerdictOf(
    planned_on: Config,
    result: BlueprintGenerationResult,
    cold_holds: boolean,
    logger: Logger,
    report?: (detail: string) => void,
    errors: "report" | "throw" = "report",
): StartDependence | null {
    const config = withExportedWiring(verificationPlanningConfigOf(planned_on, result), result);
    const quiet: Logger = { log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } };
    try {
        report?.("Trying other starts");
        return startDependenceOf(config, result.clock_windows, result.simulation_duration.ticks, result.stability_check.expected_output_items, cold_holds, quiet,
            CLOCK_STARTS, fractionalSwingsOf(result.output_cycle_plan, result.simulation_duration.exact_ticks));
    } catch (error) {
        if (errors === "throw") throw error;
        logger.log(`Start dependence could not be tried: ${error instanceof Error ? error.message : error}`);
        return null;
    }
}





/** What the backpressure loss trials of a clock found, or why they could not be run on it */
export type DisturbanceTrialAssessment = Pick<ClockAssessment, "disturbance_trial" | "disturbance_trial_not_tried"> & {
    recovery_proof_rows?: readonly RecoveryProof[];
};





export function assessDisturbanceReport(report: DisturbanceTrialReport, observed = report, witness = false): DisturbanceTrialAssessment {
    return {
        disturbance_trial: verdictOf(report),
        recovery_proof_rows: [observed.undisturbed, ...observed.losses].flatMap(outcome => recoveryProofRows(outcome, undefined, witness)),
    };
}





/**
 * Tries a clock that holds its expected output for backpressure loss. When the trials cannot be run on it, which is
 * logged, the verdict is null and `disturbance_trial_not_tried` is the reason (see `clockVerdictOf`).
 */
export function disturbanceTrialVerdictOf(
    planned_on: Config,
    result: BlueprintGenerationResult,
    logger: Logger,
    report?: (detail: string) => void,
    errors: "report" | "throw" = "report",
): DisturbanceTrialAssessment {
    if (recording()) {
        const observed = observedDisturbanceTrial(planned_on, result, logger, report, errors);
        recordLosses(observed.reports, observed.reused);
        return observed.assessment;
    }
    return assessLosses(planned_on, result, logger, report, errors);
}

/** Keep the report only for this request. A memo hit supplies a verdict but no new execution. */
export function observedDisturbanceTrial(...args: Parameters<typeof disturbanceTrialVerdictOf>) {
    const [config, result, logger, report, errors] = args;
    const reports: DisturbanceTrialReport[] = [];
    let reused = true;
    const assessment = assessLosses(config, result, logger, report, errors, reports, () => { reused = false; });
    // A failed attempt can have no completed report. Only skipping the callback means reuse.
    return { assessment, reports, reused };
}

function assessLosses(
    planned_on: Config, result: BlueprintGenerationResult, logger: Logger,
    report?: (detail: string) => void, errors: "report" | "throw" = "report",
    reports?: DisturbanceTrialReport[], onAttempt?: () => void,
): DisturbanceTrialAssessment {
    // a clock is tried once in a generation, whichever alternative asks: the trials take seconds, and the one that picks the
    // windows of a clock and the one that assesses it are of the same clock
    const memo = currentRunMemo();
    let key: string | undefined;
    try {
        key = memo === undefined ? undefined : disturbanceTrialKey(planned_on, result);
    } catch (error) {
        if (errors === "throw") throw error;
        // a clock whose key cannot be made is tried as before, and fails in the trial if it cannot be tried
    }
    // A previously unavailable legacy trial is not a completed strict assessment.
    const assess = () => {
        onAttempt?.();
        return timedCheck("loss_trials_one_copy", () => withTickPurpose("trial_one_copy",
            () => triedDisturbanceTrial(planned_on, result, logger, report, errors, reports), { claim: true }));
    };
    const assessed = memo === undefined || key === undefined ? assess() : memo.disturbanceTrial(key, assess);
    return errors === "throw" && assessed.disturbance_trial === null ? assess() : assessed;
}





function triedDisturbanceTrial(
    planned_on: Config,
    result: BlueprintGenerationResult,
    logger: Logger,
    report?: (detail: string) => void,
    errors: "report" | "throw" = "report",
    reports?: DisturbanceTrialReport[],
): DisturbanceTrialAssessment {
    // the config the clock was planned on has its output swings each output cycle
    const config = withExportedWiring(verificationPlanningConfigOf(planned_on, result), result);
    const quiet: Logger = { log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } };
    // a build with results that come by chance is tried with the backlog of them its margins say it takes up, too
    const excess = result.random_margins === undefined ? null : excessLossOf(result.random_margins.crafting);
    try {
        const observed = disturbanceTrialOf(config, result.clock_windows, result.simulation_duration.ticks,
            result.stability_check.expected_output_items, quiet, { observe_repeat_proof: true }, (_loss, index, total) => report?.(`Trying loss trial ${index + 1}/${total}`),
            result.exhaust === undefined ? undefined : resultLossOptionsOf(result.exhaust.plans), excess === null ? [] : [excess],
            fractionalSwingsOf(result.output_cycle_plan, result.simulation_duration.exact_ticks));
        reports?.push(observed);
        return assessDisturbanceReport(observed);
    } catch (error) {
        if (errors === "throw") throw error;
        const reason = error instanceof Error ? error.message : String(error);
        logger.log(`Loss trials could not be made: ${reason}`);
        return { disturbance_trial: null, disturbance_trial_not_tried: reason };
    }
}





/**
 * How the losses of a clock of windows for results that come by small chances are tried: a result's output is not taken
 * away for a few window cycles, not until the build stops, and the trial runs on for twice the window cycles the window's margin
 * drains what that left (resultLossTrialOf), where the build has to be back at its output and the backlog gone. The
 * recovery from the worst backlog is the arithmetic's (`drain_window_cycles` of each window, within the window cycles a trial gives).
 * Every other loss as for any clock.
 */
function resultLossOptionsOf(plans: readonly ExhaustPlan[]): (loss: DisturbanceTrial) => Partial<DisturbanceTrialOptions> {
    return loss => {
        const trial = loss.kind === "output" ? resultLossTrialOf(plans, loss.item, MAX_RECOVERY_WINDOW_CYCLES - LATE_AFTER_WINDOW_CYCLES) : null;
        return trial === null ? {} : {
            fixed_loss_ticks: trial.loss_ticks, max_recovery_window_cycles: trial.recovery_window_cycles,
            watched_backlog: { container_id: trial.container_id, items: trial.items, limit: trial.backlog_limit },
        };
    };
}





/**
 * The windows of a clock whose window cycle is not a whole number of ticks, as its blueprint runs them when it counts the
 * window cycle rounded down to `window_cycle_ticks`: a window that opens after the last tick is gone, one that ends after it ends
 * there.
 */
export function windowsRoundedTo(clock_windows: SerializableClockWindows, window_cycle_ticks: number): SerializableClockWindows {
    const last = window_cycle_ticks - 1;
    return Object.fromEntries(Object.entries(clock_windows).map(([entity_id, ranges]) => [entity_id, ranges
        .filter(range => range.start <= last)
        .map(range => ({ start: Math.floor(range.start), end: Math.min(Math.floor(range.end), last) }))]));
}





/** What a clock rounded down to whole ticks was found to do on its own window cycle (see `roundedClockTrial`) */
export interface RoundedClockTrial {
    /** The clock as it runs: its windows rounded, its clock-only check (`stability_check.as_built`) of its own window cycle */
    result: BlueprintGenerationResult;
    holds: boolean;
    loss: DisturbanceTrialAssessment;
    start_dependence: StartDependence | null;
}





/**
 * Tries the clock of a window cycle that is not whole as its blueprint runs it, rounded down to `window_cycle_ticks`: on its own
 * window cycle the clock-only check (its start phases, moving lane phases and long run), and, when it holds, the
 * backpressure loss trials and, when the config asks, the other starts, as for a clock of whole ticks. The output it is
 * to move a window cycle is the plan's, in fewer ticks. The config is the one the clock was planned on.
 */
export function roundedClockTrial(
    planned_on: Config,
    result: BlueprintGenerationResult,
    window_cycle_ticks: number,
    logger: Logger,
    report?: (detail: string) => void,
): RoundedClockTrial {
    assert(Number.isInteger(window_cycle_ticks), `A rounded clock has a whole number of ticks, not ${window_cycle_ticks}`);
    const clock_windows = windowsRoundedTo(result.clock_windows, window_cycle_ticks);
    const planning = withExportedWiring(verificationPlanningConfigOf(planned_on, result), result, true);
    const config = { ...planning, overrides: { ...planning.overrides, derive_clock_windows: false } };
    const windows = new Map(Object.entries(clock_windows).map(([entity_id, ranges]) =>
        [entity_id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const as_built = verifiedCheck("check", config, windows, window_cycle_ticks, quietLogger(logger), AS_BUILT_START_PHASES,
        (n, total) => report?.(`Checking the clock rounded to ${window_cycle_ticks} ticks, clock start ${n}/${total}`), FREE_RUNNING_CHECK_TICKS,
        undefined, false, "loop-windows", fractionalSwingsOf(result.output_cycle_plan));
    const rounded: BlueprintGenerationResult = {
        ...result,
        clock_windows,
        simulation_duration: Duration.ofTicks(window_cycle_ticks),
        stability_check: { ...result.stability_check, holds: as_built.check.holds, as_built: as_built.check },
    };
    const holds = as_built.check.holds;
    logger.log(`Clock rounded to ${window_cycle_ticks} ticks: as-built=${as_built.check.actual_output_items}/${result.stability_check.expected_output_items} holds=${holds}`);
    const loss = holds ? disturbanceTrialVerdictOf(planned_on, rounded, logger, report) : { disturbance_trial: null };
    const start_dependence = planned_on.overrides?.check_start_dependence === true
        ? startDependenceVerdictOf(planned_on, rounded, holds, logger, report) : null;
    // the result keeps the window cycle the plan has: the rounded clock is the same export, counting it rounded down
    return { result: { ...rounded, simulation_duration: result.simulation_duration }, holds, loss, start_dependence };
}





/**
 * What a clock that failed its first check moves a window cycle, for listing it. The first check measures one window cycle after
 * a warm-up, and a build that does not repeat with its clock moves different amounts in the window cycles that follow (the
 * circuit export build: 480 to 608 items, 608 in the window cycle measured, 546 on average, which is what the game makes), so
 * a clock that fails it is listed by the mean items a window cycle over the judged part of its long run, as one that fails
 * later is (`longRunOfFreeRunningBuild`). The check itself, and the clocks the generator picks by it, are not changed.
 * A window cycle too long for a long run keeps the one window cycle the check measured, and says so.
 */
export function withSettledOutput(
    planned_on: Config,
    result: BlueprintGenerationResult,
    window_cycle: WindowCycle,
    logger: Logger,
): BlueprintGenerationResult {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const { as_built } = result.stability_check;
    if (as_built === undefined || as_built.first_check_failed !== true || as_built.fluid_balance !== undefined) {
        return result;
    }
    const one_window_cycle = { ...as_built, output_basis: "one period" as const };
    const reported = (check: AsBuiltStabilityCheck): BlueprintGenerationResult =>
        ({ ...result, stability_check: { ...result.stability_check, as_built: check } });
    try {
        const planning = withExportedWiring(verificationPlanningConfigOf(planned_on, result), result);
        const config = { ...planning, overrides: { ...planning.overrides, derive_clock_windows: false } };
        const swings = fractionalSwingsOf(result.output_cycle_plan, typeof window_cycle === "number" ? undefined : window_cycle);
        const windows = withChestDrillWindows(config, new Map(Object.entries(result.clock_windows).map(([entity_id, ranges]) =>
            [entity_id, ranges.map(range => OpenRange.from(range.start, range.end))] as const)), window_cycle_ticks);
        const long_run = longRunOfFreeRunningBuild(config, windows, window_cycle_ticks, result.stability_check.expected_output_items, quietLogger(logger), FREE_RUNNING_CHECK_TICKS, swings, "hands", undefined, true);
        return reported(long_run === null ? one_window_cycle
            : { ...as_built, actual_output_items: long_run.output_items_per_window_cycle, output_basis: "long-run mean", [clock_run_proof]: long_run.proof });
    } catch (error) {
        logger.log(`The long run of a clock that fails its first check could not be made, so it is listed by the one window cycle measured: ${error instanceof Error ? error.message : String(error)}`);
        return reported(one_window_cycle);
    }
}





/**
 * The config a clock is verified on: the one it was planned on with its output swings each output cycle and without the derivation
 * of windows, built as the clock is (`buildAsBuiltConfig`). All physical config, including supply, geometry, seeds, entity
 * order and overrides, stays in it. With it, whether its runs plan with fractional swings where that changes them.
 */
function verificationConfigOf(config: Config, result: BlueprintGenerationResult): { config: Config; fractional_swings: boolean } {
    config = withExportedWiring(verificationPlanningConfigOf(config, result), result);
    const windows = new Map(Object.entries(result.clock_windows).map(([id, ranges]) =>
        [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const verification_config = buildAsBuiltConfig({ ...config, overrides: { ...config.overrides,
        derive_clock_windows: false, terminal_swing_count: verificationTerminalCountOf(result) } }, windows, result.simulation_duration.ticks);
    const fractional_swings = fractionalSwingsChangeChecksOn(verification_config, result) && plannedWithFractionalSwings(result.output_cycle_plan);
    return { config: verification_config, fractional_swings };
}





/**
 * Whether planning a clock's runs with fractional swings can change them: at a forced whole swing count, fractional mode
 * changes only the AUTO swing distribution, which clocked and always controls do not use, so it can where the
 * count is not whole or an own-clock fuel inserter still needs AUTO. `verification_config` is the clock built as built.
 */
function fractionalSwingsChangeChecksOn(verification_config: Config, result: BlueprintGenerationResult): boolean {
    const fully_controlled = verification_config.inserters.every(inserter => inserter.overrides?.enable_control?.mode !== "AUTO")
        && (verification_config.drills?.configs.every(drill => drill.overrides?.enable_control?.mode !== "AUTO") ?? true);
    return !(fully_controlled && Number.isInteger(verificationTerminalCountOf(result)));
}





/** Whether planning the checks of a clock with fractional swings can change them (`fractionalSwingsChangeChecksOn`) */
export function fractionalSwingsChangeChecksOf(planned_on: Config, result: BlueprintGenerationResult): boolean {
    return fractionalSwingsChangeChecksOn(verificationConfigOf(planned_on, result).config, result);
}





/**
 * Identity of a candidate's verification, not its planning strategy or export object order.
 * Recovery forces the actual output swing count and turns off window derivation. All physical config, including
 * supply, geometry, seeds, entity order and overrides, stays in the key, along with the observed clock-only check.
 */
export function clockVerificationSignature(config: Config, result: BlueprintGenerationResult): string {
    const verification = verificationConfigOf(config, result);
    return canonicalVerificationJson({ config: verification.config, fractional_swings: verification.fractional_swings, window_cycle_ticks: result.simulation_duration.ticks, windows: result.clock_windows,
        ...(usesEqualOutputShares(result.output_cycle_plan) && { equal_output_shares: true }),
        belt_kind: result.belt?.kind ?? null,
        expected_output: result.stability_check.expected_output_items,
        base_cycle_ticks: result.output_cycle_plan.total_duration.ticks,
        transfer_plan: result.serializable_transfer_plan,
        inserter_clocks: result.unplanned_inserter_clocks,
        check: withoutOutputReason(result.stability_check.as_built) ?? result.stability_check });
}





/** A check without its output reason: the reason is read off the same long run as the rest of the check, and adds nothing to tell two clocks apart */
function withoutOutputReason(check: AsBuiltStabilityCheck | undefined): AsBuiltStabilityCheck | undefined {
    if (check?.output_reason === undefined) return check;
    const rest = { ...check };
    delete rest.output_reason;
    return rest;
}





/**
 * What the trials of a loss on one copy are a function of: which trials they are (those of one copy, apart from those on the copies:
 * `copiesTrialKey`), the config the clock is verified on, its windows and window cycle, and the items it is expected to move a window
 * cycle. The trials run on nothing else, so two clocks with this key have the same verdict. The config is the one built as the
 * blueprint builds the clock (`buildAsBuiltConfig`), so it holds the order its window deciders are built in. The cycles
 * of the clock (the planner's period, `planningPeriodOf`) are left out where they set nothing: they set the window cycle of a run that is not given one, which
 * a whole window cycle is, and the clocks of the inserters outside the plan, which a build without any has none of.
 */
export function disturbanceTrialKey(planned_on: Config, result: BlueprintGenerationResult): string {
    const window_cycle_ticks = result.simulation_duration.ticks;
    const { config: verification_config, fractional_swings } = verificationConfigOf(planned_on, result);
    const cycles_set_nothing = Number.isInteger(window_cycle_ticks)
        && unplannedInserterClocks(createEntityRegistryFromConfig(verification_config), window_cycle_ticks, new Map(), new Map(), alwaysEnabledByConfig(verification_config)).size === 0;
    const config = cycles_set_nothing ? { ...verification_config, overrides: { ...verification_config.overrides, lcm: undefined } } : verification_config;
    // the excess trial is of the margins: two clocks of the same windows are tried alike only with the same one
    const excess = result.random_margins === undefined ? null : excessLossOf(result.random_margins.crafting);
    return canonicalVerificationJson({ trial: "one_copy", config, fractional_swings, window_cycle_ticks, windows: result.clock_windows, expected_output: result.stability_check.expected_output_items,
        ...(usesEqualOutputShares(result.output_cycle_plan) && { equal_output_shares: true }),
        ...(excess !== null && { excess }) });
}
