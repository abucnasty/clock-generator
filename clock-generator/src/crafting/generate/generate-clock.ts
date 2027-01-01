import { bestOfContainerWindows, highestContainerSwingCount } from "./container-ways";
import type { ContainerWindows } from "../plan/container-windows";
import { activeOutputSwingPass, NoAllowedOutputSwingCount, swingCountAllowed, userForcedTerminalSwingCount, withInternalTerminalSwingCount } from "./output-swing-pass";
import { ClockWindowCycleLimitError, type SwingWindowCycleRejection } from "../plan/clock-window-cycle-limit";
import { wholeSwingWindowCyclesBelow } from "./whole-swing-window-cycles";
import { Config } from "../../config";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { default_logger, type Logger } from "../../common/logger";
import { roundRobinPollingClock, roundRobinPollingRefusedBeforeAnyCheck } from "../candidates/round-robin-polling";
import { timeStudyWindowsClock } from "../candidates/time-study-windows";
import { exhaustClockOfPlan } from "../candidates/exhaust-clock";
import { PlannedClock, checkedClock, clockOfPlan, clockOfWindows, handRoomInsideWindows } from "../plan/unclocked-run";
import { BlueprintGenerationResult, GenerateClockOptions, SwingAttemptResult, SwingBackoffReport } from "../plan/unclocked-run-types";
import { UnclockedRun, DEFAULT_WARMUP_WINDOW_CYCLES, unclockedRun } from "../plan/unclocked-run-build";
import { type GhostWindow, windowsWithoutGhostWakeUps } from "../plan/ghost-windows";
import { ghostWakeUpsOfStock } from "../wake-ups/wake-ups";
import { inserterEnds } from "../wake-ups/inserter-counters";
import { LONG_RUN_SETTLE_SHARE } from "../assessment";
import type { AsBuiltRun } from "../trial/trial-as-built";
import { ArithmeticWindowsNotApplicable, batchedSwingsWindowsByArithmetic } from "../plan/batched-arithmetic";
import { estimatedOutputSwings } from "../plan/output-swing-estimate";
import { disturbanceTrialVerdictOf } from "../trial/trial";
import { startPhaseProofOn, withStartPhaseProof } from "../trial/trial-core";
import { newOutOfLoopPhaseReuse } from "../trial/trial-windows";
import { OpenRange } from "../../data-types";
import { primitiveRoundRobinPollingOptionsSupported, verifiedPrimitiveRoundRobinPollingClock } from "../candidates/round-robin-polling-primitive-verified";
import type { PrimitiveRoundRobinPollingAttemptReport } from "../candidates/round-robin-polling-primitive-policy";
import { type FractionalSwingsRefusedError, fractionalSwingsWholeAt } from "../sequence/cycle/swing-distribution";
import { loweredFractionalSwing, skippedOutputShareError } from "../plan/allocation";
import { currentRunMemo } from "../plan/run-backend";
import { graphOf } from "../plan";
import { machineLoopsOf } from "../candidates/loop-windows";
import { isFluidSetpoint } from "../../config/setpoint-check";
import { fillsAreObserved } from "./fill-report";
import { equalShareTaktClock, settledTaktClock, taktWindowRoomApplies, taktWindowRoomClock } from "../plan/takt-window-room";
import { checkTaktDraftWindows, checkTaktPlanningHands, checkedTaktClock, checkedTaktDraft, taktOutputHandsApply, TaktOutputHandsError } from "../plan/takt-output-hands";
import { withConfirmationCut } from "../trial/confirmation-cut";
import { BackoffSteps } from "./backoff-steps";

/** New budget-pruned results retain planner-unit requests separately from legacy final-taker aggregate reporting. */
export function terminalCountForAlternativePlanning(result: Pick<BlueprintGenerationResult, 'used_terminal_swing_count' | 'swing_backoff_report' | 'primitive_round_robin_polling' | 'secondary_planning'>): number {
    if (result.primitive_round_robin_polling !== undefined) return result.primitive_round_robin_polling.terminal_swing_count;
    if (result.secondary_planning !== undefined) return result.secondary_planning.terminal_swing_count;
    const report = result.swing_backoff_report;
    return report?.window_cycle_limit_pruning === undefined ? result.used_terminal_swing_count
        : report.stable_terminal_swing_count ?? report.initial_terminal_swing_count;
}

/**
 * Generates a clock from a configuration: the planning run (`unclockedRun`), the clock of the plan with its room
 * (`clockOfPlan`), and the clock-only check and export (`checkedClock`). The config override `derive_clock_windows`
 * makes the observed windows candidate instead, keeping the planned windows where they pass.
 *
 * With `options.shared_windows` it makes only the clock of the grouped hands with shared windows; where there is none the result does not hold.
 *
 * @param config The configuration for the simulation
 * @param options Optional generation options (debug, logger, the clock-only check, …)
 * @returns The generated blueprint and related metadata
 */
export function generateClockForConfig(
    given: Config,
    options: GenerateClockOptions = {}
): BlueprintGenerationResult {
    return generatePlannedClock(given, options);
}

/** The fractional alternative in a sequential listing with quiet logs. The reporter reads live options. */
export function generateClockForQuietFractionalAlternative(given: Config, options: GenerateClockOptions,
    progressIsUnobserved: () => boolean): BlueprintGenerationResult {
    return generatePlannedClock(given, options, () => !fillsAreObserved() && progressIsUnobserved());
}

function generatePlannedClock(given: Config, given_options: GenerateClockOptions, trialIsUnobserved?: () => boolean): BlueprintGenerationResult {
    // read here only: every check below reads the switch (startPhaseProofOn), whatever options its caller made again
    const { prove_start_phases, ...rest } = given_options;
    return withStartPhaseProof(prove_start_phases === true, () => bestOfContainerWindows(withoutOutsideSupply(given), given_options.logger ?? default_logger,
        way => generatePlannedClockWith(given, way === undefined ? rest : { ...rest, container_windows: way }, trialIsUnobserved)));
}

function generatePlannedClockWith(given: Config, given_options: GenerateClockOptions & { container_windows?: ContainerWindows }, trialIsUnobserved?: () => boolean): BlueprintGenerationResult {
    // read here only: no maker or check below is given it
    const { backoff_count, ...options } = given_options;
    // the build that is clocked: outside supply gets no window (outside-supply.ts)
    const config = withoutOutsideSupply(given);
    if (config.overrides?.derive_clock_windows) return timeStudyWindowsClock(config, options, "prefer_planned");
    const plan = unclockedRun(config, options);
    if (plan.run.output_cycle_plan.exhaust !== undefined) return exhaustClockOfPlan(plan, options);
    if (options.shared_windows === true) {
        // only the grouped hands' windows with the takers that open together sharing one; where there are none the clock is the
        // plan's, not checked and not holding, so that the output swings back off to the next count
        if (options.verify_as_built !== true) throw new Error("shared enable windows are made for a clock that is checked as built");
        const shared = roundRobinPollingClock(plan, options);
        if (shared !== null && shared.stability_check.holds) return shared;
        const unmade = clockOfPlan(plan, { ...options, lane_hand_room: "always" });
        const unchecked = checkedClock(plan, unmade, unmade.windows, { ...options, verify_as_built: false, modulo_blueprint: false, fuel_consumption_view: false });
        return { ...unchecked, stability_check: { ...unchecked.stability_check, holds: false } };
    }
    // what each clock below was made and checked on, for the shaping of the primary against ghost wakeups
    const made: MadeClocks = new Map();
    let refusal: TaktOutputHandsError | undefined;
    let planned: BlueprintGenerationResult | null = null;
    let planning_checked = false;
    try {
        if (options.takt_window_room !== undefined) checkTaktPlanningHands(plan);
        planning_checked = true;
        if (backoff_count === true && options.verify_as_built === true && noPlannedMakerCanHold(plan, options)) {
            return uncheckedClockOf(plan, options);
        }
        const clock = clockOfPlan(plan, options);
        planned = checkedAndKept(made, plan, clock, clock.windows, options);
    } catch (error) {
        if (!(error instanceof TaktOutputHandsError)) throw error;
        refusal = error;
        plan.logger.log(error.message);
        if (options.verify_as_built !== true) throw error;
    }
    if (refusal?.reason.code === "takt_output_hands" && refusal.reason.stage === "planning") {
        if (!planning_checked && refusal.reason.cycle === 0) {
            // This reason is only produced after the original ledger and a complete drop trace have been checked.
            const draft = tryTaktRetry(plan, () => withConfirmationCut(undefined, () => recoveredTaktDraft(plan, options)));
            if (draft !== null) return draft;
        }
        const settled = tryTaktRetry(plan, () => settledTaktClock(plan, options));
        if (settled !== null) return settled;
    }
    // where the planned windows do not hold, windows made from the hands and the sources take their place, if they do
    if (planned !== null && (options.verify_as_built !== true || (planned.stability_check.as_built?.holds ?? planned.stability_check.holds))) {
        // beside a planned clock that holds as built, the windows made by arithmetic. Not where it does not hold:
        // a clock that holds there would stop the searches whose clocks are selected on such builds (the blocked output
        // fixture of stack 3 lost its shifted swings, 25.0 wake-ups a minute, to the arithmetic's 37.5)
        return options.verify_as_built === true ? improvePlannedClock(made, plan, planned, options, trialIsUnobserved) : planned;
    }
    const grouped = tryTaktRetry(plan, () => roundRobinPollingClock(plan, options,
        refusal?.reason.stage === "planning" ? refusal : undefined));
    if (grouped !== null && grouped.stability_check.holds) return grouped;
    const from_entry = clockWithPickupsFromTheirEntry(made, plan, options);
    const fallback = from_entry === null ? planned : withoutGhostWakeUps(made, from_entry, options);
    // last, where no maker above holds as built: the clock made from the steady cycle with room for the late output hands
    if (options.takt_window_room !== undefined && fallback?.stability_check.as_built?.holds !== true) {
        const steady = taktWindowRoomClock(plan, options, options.takt_window_room).kept
            ?? equalShareTaktClock(plan, options, options.takt_window_room);
        if (steady !== null) return steady;
    }
    if (fallback === null) throw refusal!;
    return fallback;
}

function improvePlannedClock(made: MadeClocks, plan: UnclockedRun, planned: BlueprintGenerationResult, options: GenerateClockOptions,
    trialIsUnobserved?: () => boolean, check?: typeof checkedTaktClock): BlueprintGenerationResult {
    const arithmetic = arithmeticWindowsOf(plan);
    const primary = arithmetic === null ? planned : arithmeticBesidePlanned(made, plan, planned, arithmetic, options, check);
    const inside = withHandRoomInside(made, plan, primary, options, check);
    return withoutGhostWakeUps(made, inside, options, trialIsUnobserved, check);
}

function recoveredTaktDraft(plan: UnclockedRun, options: GenerateClockOptions): BlueprintGenerationResult | null {
    const made: MadeClocks = new Map();
    const clock = clockOfPlan(plan, options, taktDraftRoomScreen(plan, options));
    const draft = checkedAndKept(made, plan, clock, clock.windows, options, checkedTaktDraft);
    const final = improvePlannedClock(made, plan, draft, options, undefined, checkedTaktDraft);
    const recovery = disturbanceTrialVerdictOf(plan.config, final, plan.logger, options.onProgressDetail);
    if (recovery.disturbance_trial?.survives !== true) {
        plan.logger.log("Takt draft refused: the exported clock did not prove one-build recovery");
        return null;
    }
    plan.logger.log(`Takt draft kept at ${plan.run.duration.ticks} ticks after its independent output and recovery checks`);
    return final;
}

function taktDraftRoomScreen(plan: UnclockedRun, options: GenerateClockOptions) {
    return (windows: Map<string, OpenRange[]>) => tryTaktRetry(plan, () => {
        checkTaktDraftWindows(plan, windows, options);
        return true;
    }) === true;
}

const SILENT: Logger = { log: () => { }, warn: () => { }, error: () => { }, debug: () => { } };

/**
 * Whether no maker of the planned clock (`generatePlannedClock`) can make a clock that holds from a plan whose planning
 * run does not hold, so that the verdict at the plan's count is false whatever the as-built checks find. Each maker on
 * either side of the planned clock's as-built verdict is judged before any check, by what makes it unable to hold:
 * - the windows by arithmetic are none (`arithmeticWindowsOf`): the primary stays the planned clock, whose verdict is the
 *   planning run's and the check's;
 * - the room for one hand inside the windows, and the shaping against ghost wakeups, copy the verdict of the planning run
 *   they are made on, the planned clock's;
 * - the grouped hands' clock is refused before it checks anything (`roundRobinPollingRefusedBeforeAnyCheck`);
 * - the clock with pickups counted from their entry is not made (no pickup counted from a take), or its own planning run
 *   does not hold either and counts what the plan's does, so that the count's attempt reads the same either way.
 * It runs planning runs only, never a check, and logs nothing; where one of them throws, the makers run as they do.
 */
function noPlannedMakerCanHold(plan: UnclockedRun, options: GenerateClockOptions): boolean {
    try {
        const own = plan.run.stability_check;
        if (own.holds) return false;
        // the Takt window room step makes its clock from the steady cycle, whose verdict is its own
        if (options.takt_window_room !== undefined && taktWindowRoomApplies(plan)) return false;
        if (arithmeticWindowsOf({ ...plan, logger: SILENT }) !== null) return false;
        if (!roundRobinPollingRefusedBeforeAnyCheck(plan, { ...options, logger: SILENT })) return false;
        if (plan.run.pickups_from_the_take > 0) {
            const from_entry = unclockedRun(plan.config, { ...options, logger: SILENT, pickup_start: "entry" }).run.stability_check;
            if (from_entry.holds || from_entry.actual_output_items !== own.actual_output_items
                || from_entry.expected_output_items !== own.expected_output_items) return false;
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * The clock of the plan, not checked as built, with the planning run's verdict (which does not hold): what a count of the
 * backoff gives where no maker can hold (`noPlannedMakerCanHold`). The room for one more hand is not tried, since that
 * costs a check.
 */
function uncheckedClockOf(plan: UnclockedRun, options: GenerateClockOptions): BlueprintGenerationResult {
    plan.logger.log(`Swing count ${plan.config.overrides?.terminal_swing_count ?? "?"}: the planning run does not hold and no clock made from it can, `
        + "so its clocks are not checked as built");
    const lane_hand_room = options.lane_hand_room === undefined || options.lane_hand_room === "trial" ? "never" : options.lane_hand_room;
    const clock = clockOfPlan(plan, { ...options, lane_hand_room });
    const unchecked_options = { ...options, verify_as_built: false, modulo_blueprint: false, fuel_consumption_view: false };
    return options.takt_window_room === undefined ? checkedClock(plan, clock, clock.windows, unchecked_options)
        : checkedTaktClock(plan, clock, clock.windows, unchecked_options);
}

/**
 * The batched-swings windows of the plan made by arithmetic (batched-arithmetic.ts), where the arithmetic has a rule for
 * the build and they are not the planning run's own; null elsewhere, the reason logged
 */
function arithmeticWindowsOf(plan: UnclockedRun): Map<string, OpenRange[]> | null {
    const { run } = plan;
    try {
        const { windows } = batchedSwingsWindowsByArithmetic({ entity_registry: run.entity_registry,
            output_cycle_plan: run.output_cycle_plan, window_cycle_ticks: run.duration.ticks, recipe_lcm: run.recipe_lcm,
            always_enabled_by_config: run.always_enabled_by_config });
        if (sameWindows(windows, plan.unslacked_windows)) {
            plan.logger.log("Enable windows by arithmetic: the unclocked run's own");
            return null;
        }
        return windows;
    } catch (error) {
        if (!(error instanceof ArithmeticWindowsNotApplicable)) throw error;
        plan.logger.log(`Enable windows by arithmetic: none (${error.message})`);
        return null;
    }
}

function sameWindows(a: ReadonlyMap<string, OpenRange[]>, b: ReadonlyMap<string, OpenRange[]>): boolean {
    const text = (windows: ReadonlyMap<string, OpenRange[]>) => Array.from(windows).filter(([, ranges]) => ranges.length > 0)
        .sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0)
        .map(([key, ranges]) => `${key}:${ranges.map(range => `${range.start_inclusive}-${range.end_inclusive}`).join(",")}`).join(" ");
    return text(a) === text(b);
}

/**
 * The clock of the windows made by arithmetic, checked as the planned clock is (the clock-only check from every start
 * phase): on a plan of its own whose stability check is the arithmetic clock's alone, not the planning run's
 */
function checkedArithmeticClock(made: MadeClocks, plan: UnclockedRun, windows: Map<string, OpenRange[]>, options: GenerateClockOptions,
    check?: typeof checkedTaktClock): BlueprintGenerationResult {
    const own: UnclockedRun = { ...plan, run: { ...plan.run, stability_check: { ...plan.run.stability_check, holds: true, as_built: undefined } } };
    const screenRoom = check === checkedTaktDraft ? taktDraftRoomScreen(own, options) : undefined;
    const clock = clockOfWindows(own, windows, options, screenRoom);
    const checked = checkedAndKept(made, own, clock, clock.windows, options, check);
    const as_built = checked.stability_check.as_built;
    plan.logger.log(`Enable windows by arithmetic: the clock ${as_built?.holds ? "holds" : "does not hold"} as built`
        + (as_built?.wake_ups === undefined ? "" : `, ${as_built.wake_ups.wake_ups_per_minute.toFixed(2)} wakeups a minute`));
    const result: BlueprintGenerationResult = { ...checked, window_maker: "arithmetic" };
    const kept = made.get(checked);
    if (kept !== undefined) made.set(result, kept);
    return result;
}

/**
 * Which of the two clocks of a plan whose planned clock holds as built is the primary (the arithmetic maker
 * beside the planning run), decided by what both are checked to do: the clock made by arithmetic where it holds as built,
 * wakes its inserters fewer times a minute, and gets back from every backpressure loss the planned clock gets back from;
 * the planned clock everywhere else
 */
function arithmeticBesidePlanned(clocks: MadeClocks, plan: UnclockedRun, planned: BlueprintGenerationResult, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, check?: typeof checkedTaktClock): BlueprintGenerationResult {
    const made = tryTaktRetry(plan, () => checkedArithmeticClock(clocks, plan, windows, options, check));
    if (made === null) return planned;
    const wakeUps = (result: BlueprintGenerationResult) => result.stability_check.as_built?.wake_ups?.wake_ups_per_minute;
    const made_wake_ups = wakeUps(made), planned_wake_ups = wakeUps(planned);
    if (!made.stability_check.holds || made_wake_ups === undefined || planned_wake_ups === undefined || !(made_wake_ups < planned_wake_ups)) {
        return planned;
    }
    const survives = (result: BlueprintGenerationResult) => disturbanceTrialVerdictOf(plan.config, result, plan.logger, options.onProgressDetail).disturbance_trial?.survives === true;
    if (!survives(made) && survives(planned)) {
        plan.logger.log("Enable windows by arithmetic: fewer wakeups, but the clock does not go back to its rate by itself after a supply stop or an output blockage, as the planned one does");
        return planned;
    }
    plan.logger.log(`Enable windows by arithmetic: the primary clock (${made_wake_ups.toFixed(2)} against ${planned_wake_ups.toFixed(2)} wakeups a minute)`);
    return made;
}

/**
 * The primary clock so far (the planned clock, or the clock by arithmetic beside it), or the planned windows with the
 * room for one hand they hold already (`handRoomInsideWindows`) in place of the room added after them, where every
 * window with the room stays open its ticks after its last pickup: the clock made so where it holds as built, wakes its
 * inserters fewer times a minute than the primary and gets back from every backpressure loss the primary gets back
 * from. The room added after such a window lets the arm, back from its last drop, start a hand the plan does not have,
 * and where that hand waits at its machine it costs a wake-up; it can also join two windows of a window cycle into one
 * (the logistic science sample's two pickup windows of 176 ticks: 20.57 wake-ups a minute with the room inside, 61.71
 * joined by the room added; docs/wake-ups.md).
 */
function withHandRoomInside(made: MadeClocks, plan: UnclockedRun, primary: BlueprintGenerationResult,
    options: GenerateClockOptions, check?: typeof checkedTaktClock): BlueprintGenerationResult {
    if (options.lane_hand_room !== "always" || !Number.isInteger(plan.run.duration.ticks) || handRoomInsideWindows(plan) === null) {
        return primary;
    }
    // checked on a copy of the plan: the check writes the as-built result into the stability check of the plan it is given
    const own: UnclockedRun = { ...plan, run: { ...plan.run, stability_check: { ...plan.run.stability_check, as_built: undefined } } };
    const clock = clockOfPlan(own, { ...options, lane_hand_room: "inside" });
    const inside = tryTaktRetry(plan, () => checkedAndKept(made, own, clock, clock.windows, options, check));
    if (inside === null) return primary;
    const wakeUps = (result: BlueprintGenerationResult) => result.stability_check.as_built?.wake_ups?.wake_ups_per_minute;
    const inside_wake_ups = wakeUps(inside), primary_wake_ups = wakeUps(primary);
    if (!(inside.stability_check.as_built?.holds ?? false) || inside_wake_ups === undefined || primary_wake_ups === undefined
        || !(inside_wake_ups < primary_wake_ups)) {
        return primary;
    }
    const survives = (result: BlueprintGenerationResult) => disturbanceTrialVerdictOf(plan.config, result, plan.logger, options.onProgressDetail).disturbance_trial?.survives === true;
    if (!survives(inside) && survives(primary)) {
        plan.logger.log("Room for one hand inside the enable windows: fewer wakeups, but the clock does not go back to its rate by itself after a supply stop or an output blockage, as the primary one does");
        return primary;
    }
    plan.logger.log(`Room for one hand inside the enable windows: the primary clock (${inside_wake_ups.toFixed(2)} against ${primary_wake_ups.toFixed(2)} wakeups a minute)`);
    return inside;
}

/** A clock checked as built, with the plan, clock and windows it was checked on and the check's run (see `checkedAndKept`) */
interface MadeClock {
    plan: UnclockedRun;
    clock: PlannedClock;
    windows: Map<string, OpenRange[]>;
    run: AsBuiltRun | undefined;
}
type MadeClocks = Map<BlueprintGenerationResult, MadeClock>;

/** `checkedClock`, keeping in `made` what the result was made and checked on */
function checkedAndKept(made: MadeClocks, plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, check: typeof checkedTaktClock = options.takt_window_room === undefined ? checkedClock : checkedTaktClock): BlueprintGenerationResult {
    let run: AsBuiltRun | undefined;
    const onAsBuilt = (checked: AsBuiltRun) => { run = checked; };
    const result = check(plan, clock, windows, options, { onAsBuilt });
    made.set(result, { plan, clock, windows, run });
    return result;
}

/** A refused Takt rewrite leaves the earlier eligible clock in consideration. */
function tryTaktRetry<T>(plan: UnclockedRun, check: () => T | null): T | null {
    try {
        return check();
    } catch (error) {
        if (!(error instanceof TaktOutputHandsError)) throw error;
        plan.logger.log(error.message);
        return null;
    }
}

/**
 * The primary clock, or its windows shaped against ghost wakeups (`windowsWithoutGhostWakeUps`): each window
 * whose switch-off left its inserter asleep on a machine's, a container's or a belt's list in the primary's clock-only run
 * closes before the inserter went to sleep or took the hand it held, or is dropped where that leaves it nothing. The clock
 * made so where it holds as built, wakes its inserters fewer times a minute than the primary and gets back from every backpressure loss
 * the primary gets back from. The windows with room for one more hand or for a hand of fuel, the windows of a loop, and
 * the windows of an inserter that would keep none, are left as they are.
 */
function withoutGhostWakeUps(made: MadeClocks, primary: BlueprintGenerationResult, options: GenerateClockOptions,
    trialIsUnobserved?: () => boolean, checkDraft?: typeof checkedTaktClock): BlueprintGenerationResult {
    const kept = made.get(primary);
    const stock = kept?.run?.stock;
    if (kept === undefined || stock === undefined || !(primary.stability_check.as_built?.holds ?? false)) return primary;
    const { plan, clock, windows, run } = kept;
    const check_hands = options.takt_window_room !== undefined && taktOutputHandsApply(plan);
    const check = run!.check;
    // the part of the run its wake-ups are counted on (trial.ts)
    const from = check.long_run_proven ? check.first_judged_tick ?? 0 : Math.floor(stock.ticks / LONG_RUN_SETTLE_SHARE);
    const ghosts = ghostWakeUpsOfStock(stock, inserterEnds(plan.config), from);
    if (ghosts.length === 0) return primary;
    const fixed = new Set([
        ...clock.lane_hand_room.keys(),
        ...clock.fuel_hand_room.keys(),
        ...primary.loop_windows?.inserter_ids ?? [],
    ]);
    const left: string[] = [];
    const offset = check.clock_tick_at_first_judged === undefined || check.first_judged_tick === undefined ? undefined
        : check.first_judged_tick - check.clock_tick_at_first_judged;
    const shaped = windowsWithoutGhostWakeUps(windows, plan.run.duration.ticks, stock, ghosts, fixed, offset, (id, why) => left.push(`${id}: ${why}`));
    if (left.length > 0) plan.logger.log(`Ghost wakeups: enable windows left as they are (${left.join("; ")})`);
    if (shaped === null) return primary;
    const wakeUps = (it: BlueprintGenerationResult) => it.stability_check.as_built?.wake_ups?.wake_ups_per_minute;
    const textOf = (moved: readonly GhostWindow[]) => moved.map(it => `${it.inserter_id} ${it.window.start_inclusive}-${it.window.end_inclusive}`
        + ` -> ${it.shaped === null ? "dropped" : `${it.shaped.start_inclusive}-${it.shaped.end_inclusive}`}`).join(", ");
    // checked on a copy of the plan: the check writes the as-built result into the stability check of the plan it is given
    const ownPlan = (): UnclockedRun => ({ ...plan, run: { ...plan.run, stability_check: { ...plan.run.stability_check, as_built: undefined } } });
    // the rounds: one check of every window shaped, then, where that is not used and more than one inserter is shaped, one
    // check for each shaped inserter. Each line of a round's check says which round it is
    const inserters = Array.from(new Set(shaped.shaped.map(it => it.inserter_id)));
    const most_rounds = 1 + (inserters.length > 1 ? inserters.length : 0);
    let round = 0;
    const roundOptions = (): GenerateClockOptions => {
        const report = options.onProgressDetail;
        if (report === undefined) return options;
        const of_round = `Ghost round ${++round} of at most ${most_rounds}`;
        return { ...options, onProgressDetail: detail => report(`${of_round}: ${detail}`) };
    };
    const checkClock = checkDraft ?? (check_hands ? checkedTaktClock : checkedClock);
    const phase_reuse = newOutOfLoopPhaseReuse();
    const takeReused = () => { const used = phase_reuse.reused; phase_reuse.reused = false; return used; };
    const checked = (shaped_windows: Map<string, OpenRange[]>, fewer_wake_ups_than?: number) => tryTaktRetry(plan,
        () => checkClock(ownPlan(), clock, shaped_windows, roundOptions(),
            { out_of_loop_phase_reuse: phase_reuse, ...(fewer_wake_ups_than !== undefined && { fewer_wake_ups_than }) }));
    const fewer = (it: BlueprintGenerationResult, than: BlueprintGenerationResult) => (it.stability_check.as_built?.holds ?? false)
        && wakeUps(it) !== undefined && wakeUps(than) !== undefined && wakeUps(it)! < wakeUps(than)!;
    // every window shaped at once; where that does not hold or wake fewer, the windows of one inserter at a time, kept
    // where they wake fewer than what is kept so far
    let best = primary, best_windows = windows, best_reused_phase = false;
    const moved: GhostWindow[] = [];
    // A callback in the original check can change the inputs or register for progress before a retry begins.
    let unobserved_since_original = trialIsUnobserved?.() === true;
    const all = checked(shaped.windows);
    const all_reused = takeReused();
    if (all !== null && fewer(all, primary)) {
        best = all;
        best_windows = shaped.windows;
        best_reused_phase = all_reused;
        moved.push(...shaped.shaped);
    } else {
        plan.logger.log(`Enable windows shaped against ${ghosts.length} ghost wakeups (${textOf(shaped.shaped)}): not used, `
            + (all?.stability_check.as_built?.holds ? `${wakeUps(all)?.toFixed(2)} against ${wakeUps(primary)?.toFixed(2)} wakeups a minute` : "it does not hold as built"));
        if (inserters.length > 1) for (const id of inserters) {
            const own = new Map(best_windows);
            own.set(id, shaped.windows.get(id)!);
            const kept_wakeups = wakeUps(best);
            unobserved_since_original &&= trialIsUnobserved?.() === true;
            const previous_wakeups = !check_hands && all !== null
                && unobserved_since_original && kept_wakeups !== undefined && Number.isFinite(kept_wakeups)
                ? repeatedGhostTrialWakeups(plan, options, all, shaped.windows, own) : undefined;
            const one = previous_wakeups === undefined || kept_wakeups === undefined ? checked(own, kept_wakeups)
                : checkedClock(ownPlan(), clock, own, roundOptions(), { out_of_loop_phase_reuse: phase_reuse }, wakeups => {
                    unobserved_since_original &&= trialIsUnobserved?.() === true;
                    return unobserved_since_original && wakeups === previous_wakeups && wakeups >= kept_wakeups;
                });
            const one_reused = takeReused();
            const shaped_of = shaped.shaped.filter(it => it.inserter_id === id);
            if (one !== null && fewer(one, best)) {
                best = one;
                best_windows = own;
                best_reused_phase = one_reused;
                moved.push(...shaped_of);
            } else {
                plan.logger.log(`Enable windows of ${id} shaped against ghost wakeups (${textOf(shaped_of)}): not used`);
            }
        }
    }
    if (best === primary) return primary;
    // Where the kept round reused an out-of-loop phase, run one full placement search for its windows; full search wins on a tie.
    if (best_reused_phase) {
        const final_options = options.onProgressDetail === undefined ? options
            : { ...options, onProgressDetail: (detail: string) => options.onProgressDetail!(`Ghost final placement: ${detail}`) };
        const full = tryTaktRetry(plan, () => checkClock(ownPlan(), clock, best_windows, final_options));
        if (full !== null && (full.stability_check.as_built?.holds ?? false)
            && wakeUps(full) !== undefined && wakeUps(best) !== undefined && wakeUps(full)! <= wakeUps(best)!) best = full;
    }
    const survives = (it: BlueprintGenerationResult) => disturbanceTrialVerdictOf(plan.config, it, plan.logger, options.onProgressDetail).disturbance_trial?.survives === true;
    if (!survives(best) && survives(primary)) {
        plan.logger.log(`Enable windows shaped against ghost wakeups (${textOf(moved)}): fewer wakeups, but the clock does not go back to its rate by itself after a supply stop or an output blockage, as the primary one does`);
        return primary;
    }
    plan.logger.log(`Enable windows shaped against ghost wakeups (${textOf(moved)}): the primary clock (${wakeUps(best)!.toFixed(2)} against ${wakeUps(primary)!.toFixed(2)} wakeups a minute)`);
    const range = (it: OpenRange) => ({ start: it.start_inclusive, end: it.end_inclusive });
    return { ...best, ...(primary.window_maker !== undefined && { window_maker: primary.window_maker }),
        ghost_wakeup_windows: moved.map(it => ({ inserter_id: it.inserter_id, window: range(it.window), shaped: it.shaped === null ? null : range(it.shaped),
            ghost_wake_ups: it.ghost_wake_ups })) };
}

/** A shifted run already finished for this exact attempt in the all-windows check. */
function repeatedGhostTrialWakeups(plan: UnclockedRun, options: GenerateClockOptions, all: BlueprintGenerationResult,
    original: ReadonlyMap<string, OpenRange[]>, retry: ReadonlyMap<string, OpenRange[]>): number | undefined {
    const check = all.stability_check.as_built;
    const ticks = plan.run.duration.ticks;
    const first_span_ticks = (DEFAULT_WARMUP_WINDOW_CYCLES + 1) * ticks;
    if (check?.failed_start_offset === undefined || check.failed_start_offset <= 0
        || !Number.isInteger(ticks) || first_span_ticks >= (currentRunMemo()?.min_ticks ?? Infinity)
        || startPhaseProofOn() || (typeof process !== "undefined" && process.env?.CLOCK_PROOF_PHASES === "1")
        || all.chest_drills !== undefined || Object.keys(all.unplanned_inserter_clocks ?? {}).length > 0) return undefined;
    // Integer windows within the cycle rotate without a range clamp. Keep map and range order for the installed deciders.
    const earlier = Array.from(original);
    if (retry.size !== earlier.length || !Array.from(retry).every(([id, windows], index) => {
        const [old_id, old_windows] = earlier[index];
        return id === old_id && windows.length === old_windows.length && windows.every((range, at) => {
            const { start_inclusive: start, end_inclusive: end } = range;
            return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end >= start && end < ticks
                && Object.is(start, old_windows[at].start_inclusive) && Object.is(end, old_windows[at].end_inclusive);
        });
    })) return undefined;
    // An unavailable graph does not rule out a loop check or its side effects.
    if (options.loop_windows !== false && (graphOf(plan.config) === null || machineLoopsOf(plan.config).length > 0)) return undefined;
    return check.wake_ups?.wake_ups_per_minute;
}

/**
 * The clock of the same planning run with every pickup recorded from its entry, where neither the
 * plan's clock nor the grouped hands' holds as built: kept where it holds, else null. The plan's belt-fed pickups after a wait at their
 * machine's output block count from the take that freed them (`PickupStartAtTheTake`), so such a window opens a tick
 * before the hand's first stack in the planning run, and a clock that reaches it without the block lets the hand act a
 * tick before the plan did. Both starts are the plan's; the as-built check decides. Null where no pickup of the
 * planning run was counted from a take.
 */
function clockWithPickupsFromTheirEntry(made: MadeClocks, plan: UnclockedRun, options: GenerateClockOptions): BlueprintGenerationResult | null {
    if (!(plan.run.pickups_from_the_take > 0)) return null;
    const from_entry = unclockedRun(plan.config, { ...options, pickup_start: "entry" });
    const checked = tryTaktRetry(from_entry, () => {
        if (options.takt_window_room !== undefined) checkTaktPlanningHands(from_entry);
        const clock = clockOfPlan(from_entry, options);
        return checkedAndKept(made, from_entry, clock, clock.windows, options);
    });
    if (checked === null) return null;
    const holds = checked.stability_check.as_built?.holds ?? checked.stability_check.holds;
    plan.logger.log(`Pickups counted from their entry, not from the take that freed them: the clock ${holds ? "holds, kept" : "does not hold either"}`);
    return holds ? { ...checked, pickups_from_entry: true } : null;
}

/**
 * Generates a blueprint from a configuration with automatic output swing stability backoff.
 *
 * If the first simulation attempt produces unstable output — i.e. the items transferred
 * by output inserters deviate from the expected amount by more than SWING_STABILITY_TOLERANCE
 * (e.g. half-frequency due to excessive output blocking) — this function retries with
 * progressively lower terminal_swing_count values (initial → initial-1 → … → 1) until a
 * stable result is found or all options are exhausted. Where the attempts are far from the expected
 * amount, the counts between two of them are not tried (BackoffSteps).
 *
 * Backoff is skipped when `config.overrides.terminal_swing_count` is set: that count is forced as-is.
 *
 * Euclidean Swings (`options.fractional_swings`) that the insertion limits refuse at a count
 * (FractionalSwingsRefusedError) are planned at the whole counts below it, the first the cycle plan accepts; a
 * forced count is not. Where the first plan is refused and the count it is made at has every inserter's swings whole,
 * no clock is made: it would be the clock of that many whole output swings, which is offered on its own.
 *
 * A `swing_backoff_report` is always attached to the returned result describing what
 * happened (triggered / not triggered, which swing counts were tried, which was stable).
 *
 * @param config  The configuration for the simulation
 * @param options Optional generation options (debug, logger, …)
 * @param generate How the clock is made at each count
 * @returns The generated blueprint result from the first stable swing count, with an attached
 *          backoff report. Falls back to the initial result if no stable swing count is found.
 */
export function generateClockWithSwingBackoff(
    config: Config,
    options: GenerateClockOptions = {},
    /** The way the clock is made at each swing count: a planned clock unless a candidate is named */
    generate: (config: Config, options: GenerateClockOptions) => BlueprintGenerationResult = generateClockForConfig,
): BlueprintGenerationResult {
    const logger = options.logger ?? default_logger;

    if (isFluidSetpoint(config)) return generate(config, options);
    const pass = options.fractional_swings === true ? undefined : activeOutputSwingPass(config);
    const swing_count_forced = pass === undefined ? config.overrides?.terminal_swing_count !== undefined : userForcedTerminalSwingCount(config);
    const skipped = new Set<number>();
    let highest: number | undefined;
    const allowed = (count: number) => {
        if (!swing_count_forced && count > (highest ??= highestContainerSwingCount(config))) return false;
        if (swingCountAllowed(pass, count)) return true;
        skipped.add(count);
        return false;
    };
    const can_prune_window_cycles = !swing_count_forced && options.fractional_swings !== true
        && config.setpoint.counts !== "destroyed";
    const window_cycle_rejections: SwingWindowCycleRejection[] = [];
    let requested_initial_count: number | undefined;
    let first_window_cycle_refusal: ClockWindowCycleLimitError | undefined;
    let first_output_share_refusal: Error | undefined;
    let first_takt_refusal: TaktOutputHandsError | undefined;
    let window_cycle_frontier: ReturnType<typeof wholeSwingWindowCyclesBelow> | undefined;
    let generated_count: number | undefined;
    let primitive_attempt: PrimitiveRoundRobinPollingAttemptReport | undefined;
    let first_fractional_refusal: FractionalSwingsRefusedError | undefined;
    const withCount = (count: number): Config => withInternalTerminalSwingCount(config, count);
    // the counts tried after the first are told so where the clock is the planned one (GenerateClockOptions.backoff_count):
    // its checks stop where its verdict is false whatever they find. The first count, a forced one, and every other way of
    // making the clock are given the options as they are
    const loop_options: GenerateClockOptions = generate === generateClockForConfig ? { ...options, backoff_count: true } : options;
    let steps: BackoffSteps | null = null;
    const generateWithinBudget = (first: Config, in_loop: boolean = false): BlueprintGenerationResult | null => {
        let candidate = first;
        for (;;) {
            const requested = candidate.overrides?.terminal_swing_count;
            if (requested !== undefined && !allowed(requested)) {
                let count = requested - 1;
                while (count > 0 && !allowed(count)) count--;
                if (count <= 0) return null;
                candidate = withCount(count);
            }
            const floor = steps?.floor ?? 0;
            if ((candidate.overrides?.terminal_swing_count ?? Infinity) <= floor) return null;
            let attempted = candidate;
            if (window_cycle_frontier !== undefined) {
                const ceiling = candidate.overrides?.terminal_swing_count ?? Infinity;
                let eligible: number | undefined;
                for (let next = window_cycle_frontier.next(); !next.done; next = window_cycle_frontier.next()) {
                    const { at_limit, ...window_cycle } = next.value;
                    if (window_cycle.terminal_swing_count > ceiling || !allowed(window_cycle.terminal_swing_count)) continue;
                    if (window_cycle.terminal_swing_count <= floor) return null;
                    if (at_limit ?? (window_cycle.window_cycle_ticks >= window_cycle.limit_ticks)) window_cycle_rejections.push(window_cycle);
                    else { eligible = window_cycle.terminal_swing_count; break; }
                }
                if (eligible === undefined) return null;
                attempted = withCount(eligible);
            }
            try {
                const generated = generate(attempted, in_loop ? loop_options : options);
                if (pass !== undefined) {
                    for (const count of generated.output_cycle_plan.output_swing_pruning?.skipped ?? []) skipped.add(count);
                }
                generated_count = attempted.overrides?.terminal_swing_count;
                return generated;
            } catch (error) {
                if (error instanceof NoAllowedOutputSwingCount) return null;
                if (can_prune_window_cycles && error instanceof TaktOutputHandsError) {
                    first_takt_refusal ??= error;
                    requested_initial_count ??= error.terminal_swing_count;
                    if (error.terminal_swing_count <= 1) return null;
                    candidate = withCount(error.terminal_swing_count - 1);
                    continue;
                }
                const lowered_fraction = loweredFractionalSwing(error, swing_count_forced, options.fractional_swings === true);
                if (lowered_fraction !== null) {
                    first_fractional_refusal ??= lowered_fraction.refusal;
                    if (lowered_fraction.below === null) return null;
                    candidate = withCount(lowered_fraction.below);
                    continue;
                }
                const skipped_share = skippedOutputShareError(config, error, {
                    forced: swing_count_forced, fractional: options.fractional_swings === true,
                    attempted_count: attempted.overrides?.terminal_swing_count,
                });
                if (skipped_share !== null) {
                    first_output_share_refusal ??= skipped_share;
                    requested_initial_count ??= skipped_share.terminal_swing_count;
                    logger.log(`Skipping terminal_swing_count=${skipped_share.terminal_swing_count}: ${skipped_share.message}`);
                    if (skipped_share.terminal_swing_count <= 1) return null;
                    candidate = withCount(skipped_share.terminal_swing_count - 1);
                    continue;
                }
                if (!can_prune_window_cycles || !(error instanceof ClockWindowCycleLimitError) || error.arithmetic === undefined) throw error;
                const initial_refusal = first_window_cycle_refusal === undefined && attempted === config;
                first_window_cycle_refusal ??= error;
                requested_initial_count ??= error.rejection.terminal_swing_count;
                window_cycle_rejections.push({ ...error.rejection });
                const below = Math.min(error.arithmetic.terminal_swing_count, attempted.overrides?.terminal_swing_count ?? Infinity);
                window_cycle_frontier = wholeSwingWindowCyclesBelow({ ...error.arithmetic, terminal_swing_count: below }, error.rejection.limit_ticks, pass);
                if (initial_refusal && generate === generateClockForConfig && primitiveRoundRobinPollingOptionsSupported(config, options)) {
                    const primitive = verifiedPrimitiveRoundRobinPollingClock(config, options, error.rejection.terminal_swing_count);
                    primitive_attempt = primitive.report;
                    if (primitive.clock !== null && allowed(primitive.clock.primitive_round_robin_polling!.terminal_swing_count)) {
                        generated_count = primitive.clock.primitive_round_robin_polling!.terminal_swing_count;
                        return primitive.clock;
                    }
                }
                candidate = withCount(below - 1);
            }
        }
    };
    const pruningReport = () => ({ ...(pass === undefined ? {} : { output_swing_pruning: { wait: pass.wait, skipped: [...skipped].sort((a, b) => a - b) } }), ...(primitive_attempt === undefined ? {} : { primitive_grouped_attempt: primitive_attempt }),
        ...(window_cycle_rejections.length === 0 ? {} : { window_cycle_limit_pruning: {
        requested_terminal_swing_count: requested_initial_count!, rejections: window_cycle_rejections,
    } }) });
    const initial_result = generateWithinBudget(config);
    if (initial_result === null) throw first_takt_refusal ?? first_window_cycle_refusal ?? first_output_share_refusal ?? first_fractional_refusal ?? new NoAllowedOutputSwingCount();
    if (first_fractional_refusal !== undefined && !initial_result.output_cycle_plan.fractional_swings_enabled) {
        throw fractionalSwingsWholeAt(first_fractional_refusal, initial_result.used_terminal_swing_count);
    }
    const initial_swing_count = (window_cycle_frontier !== undefined || first_output_share_refusal !== undefined || first_takt_refusal !== undefined) && generated_count !== undefined
        ? generated_count : initial_result.used_terminal_swing_count;
    requested_initial_count ??= initial_swing_count;

    if (initial_result.stability_check.holds || swing_count_forced || initial_swing_count <= 1) {
        return {
            ...initial_result,
            swing_backoff_report: {
                triggered: false,
                ...pruningReport(),
                initial_terminal_swing_count: initial_swing_count,
                initial_attempt: {
                    terminal_swing_count: initial_swing_count,
                    holds: initial_result.stability_check.holds,
                    actual_output_items: initial_result.primitive_round_robin_polling === undefined ? initial_result.stability_check.actual_output_items
                        : initial_result.stability_check.as_built!.actual_output_items,
                    expected_output_items: initial_result.stability_check.expected_output_items,
                },
                stable_terminal_swing_count: initial_result.stability_check.holds ? initial_swing_count : null,
                attempts: [],
            },
        };
    }

    logger.log(`\n--- Output Swing Stability Backoff ---`);
    logger.log(
        `Initial swing count ${initial_swing_count} produced unstable output ` +
        `(actual=${initial_result.stability_check.actual_output_items}, ` +
        `expected=${initial_result.stability_check.expected_output_items}). ` +
        `Attempting backoff...`
    );

    // the output swing estimate beside the counts it backs off through, for the batched clock (output-swing-estimate.ts):
    // a shadow, logged and never used to skip a count, until it is shown to drop none that meets the rate
    const estimate = generate === generateClockForConfig && options.fractional_swings !== true
        ? estimatedOutputSwings(config, initial_swing_count) : null;
    const estimated = (swings: number) => estimate?.above.find(it => it.swings === swings)?.verdict
        ?? (estimate?.swings !== null && estimate?.swings !== undefined && swings <= estimate.swings ? "keeps up" : undefined);
    if (estimate !== null) {
        logger.log(`Output swing estimate (shadow): ${estimate.swings ?? "none"}`
            + estimate.above.map(it => `; ${it.swings} ${it.verdict}${it.verdict === "no rule" ? ` (${it.reason})` : ""}`).join(""));
    }

    const attempts: SwingAttemptResult[] = [];
    let stable_result: BlueprintGenerationResult | null = null;
    let stable_swing_count: number | null = null;

    const initial_attempt: SwingAttemptResult = {
        terminal_swing_count: initial_swing_count,
        holds: false,
        actual_output_items: initial_result.stability_check.actual_output_items,
        expected_output_items: initial_result.stability_check.expected_output_items,
    };

    const countsLowered = () => window_cycle_frontier !== undefined || first_fractional_refusal !== undefined
        || first_output_share_refusal !== undefined || first_takt_refusal !== undefined;
    steps = new BackoffSteps(initial_attempt);
    // a leap can land on a count that holds: the counts leapt over are tried first, and the first that holds is the answer, as in single steps
    let landed: { swings: number; result: BlueprintGenerationResult } | null = null;
    // the counts the window cycle time allows are listed downwards only: the list from the landing down waits while the counts above are tried
    let frontier_below: typeof window_cycle_frontier;
    for (let asked = steps.next(), going_back = false; asked >= 1; asked = steps.next()) {
        if (going_back !== (steps.floor > 0)) {
            going_back = !going_back;
            if (going_back) frontier_below = window_cycle_frontier;
            window_cycle_frontier = going_back ? undefined : frontier_below;
        }
        if (!allowed(asked)) { steps.passOver(asked); continue; }
        logger.log(`Attempting terminal_swing_count=${asked}...`);
        const attempt_result = generateWithinBudget(withCount(asked), true);
        if (attempt_result === null) { steps.refused(asked); continue; }
        const swings = countsLowered() && generated_count !== undefined ? generated_count : asked;

        attempts.push({
            terminal_swing_count: swings,
            holds: attempt_result.stability_check.holds,
            actual_output_items: attempt_result.stability_check.actual_output_items,
            expected_output_items: attempt_result.stability_check.expected_output_items,
        });

        logger.log(
            `swings=${swings}: actual=${attempt_result.stability_check.actual_output_items}, ` +
            `expected=${attempt_result.stability_check.expected_output_items}, ` +
            `stable=${attempt_result.stability_check.holds}`
            + (estimated(swings) === undefined ? "" : `, estimate: ${estimated(swings)}`)
        );

        const verdict = steps.tried(asked, attempts.at(-1)!);
        // after the attempt: the counts leapt over are still tried where a refusal lowered the count the leap landed on
        if (countsLowered()) steps.stopLeaping();
        if (verdict === "taken") {
            stable_result = attempt_result;
            stable_swing_count = swings;
            break;
        }
        if (attempt_result.stability_check.holds) landed = { swings, result: attempt_result };
    }
    if (stable_result === null && landed !== null) {
        stable_result = landed.result;
        stable_swing_count = landed.swings;
    }

    const swing_backoff_report: SwingBackoffReport = {
        triggered: true,
        ...pruningReport(),
        initial_terminal_swing_count: initial_swing_count,
        initial_attempt,
        stable_terminal_swing_count: stable_swing_count,
        attempts: attempts.sort((a, b) => b.terminal_swing_count - a.terminal_swing_count),
    };

    if (stable_result !== null) {
        logger.log(`Backoff successful: stable swing count=${stable_swing_count}`);
        return { ...stable_result, swing_backoff_report };
    }

    logger.log(`Backoff exhausted: no stable swing count found. Returning initial result.`);
    return { ...initial_result, swing_backoff_report };
}


