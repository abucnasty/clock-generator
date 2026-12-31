import type { Config } from "../../config";
import { withPlanningPeriod } from "../../config/planning-period";
import { composedPeriod } from "../../config/setpoint-rate";
import { default_logger, type Logger } from "../../common/logger";
import { windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import { fraction } from "../../data-types/fraction";
import { DistinctClocks } from "../backward-scheduling/clock-parts";
import { machineDrillWindows, withoutOwnControl, type MachineDrillFallback } from "../backward-scheduling/machine-drill-windows";
import { type MachineDrillFallbackFailure } from "../clock/enable-control-router";
import { proposeClocks, type Proposal, type ProposalRefusal, type ProposedClock } from "../backward-scheduling/propose";
import { chestDrillFallbackConfig, type ChestDrillFallback } from "../generate/chest-drill-windows";
import { userForcedTerminalSwingCount, withInternalTerminalSwingCount } from "../generate/output-swing-pass";
import { EntityId } from "../../entities";
import { TargetProductionRate } from "../generate/target-production-rate";
import { windowMap, windowRecords } from "../installation";
import { ignoredLcmItemsOf } from "../plan/allocation";
import { withRoomForRandomAmounts } from "../plan/unclocked-run";
import { unclockedRun, type UnclockedRun } from "../plan/unclocked-run-build";
import { fractionalSwingsOf, type BlueprintGenerationResult, type GenerateClockOptions } from "../plan/unclocked-run-types";
import { CodedError, reasonOf, type MakerReason } from "../run-log/maker-log";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { EntityTransferCountMap } from "../sequence/cycle/swing-counts";
import { alwaysEnabledInserters, loopInserters } from "../sequence/unplanned-inserter-clock";
import { isInternalError } from "../shared-lanes/copies-verdict";
import { disturbanceTrialVerdictOf } from "../trial/trial";
import { verifiedCheck } from "../trial/trial-as-built";
import { AS_BUILT_START_PHASES } from "../trial/trial-core";
import { LOOP_WINDOW_CHECK_TICKS } from "../trial/trial-long-run";
import { finishedClock } from "./finished-clock";

/** Chosen: the most output swings an output cycle, and the most of these counts, that a planning run is tried with for a window cycle */
const MAX_SWINGS = 24;
const MAX_COUNTS_TRIED = 6;
/** Chosen: the clocks that are made once more with room for results that come by chance, and the most clocks that are made */
const CLOCKS_WITH_ROOM = 3;
const MAX_CLOCKS = 6;
/**
 * Chosen: the ticks that the walks can make where another strategy already has a stable clock. Of 210 builds that were measured, one then gets
 * no clock from this strategy that it has with the full limit. The largest walk of a recorded build makes 46 million.
 */
export const TICK_LIMIT_BESIDE_STABLE_CLOCK = 200_000_000;
/** What a planned window cycle may differ from the one that was asked for, and a number of output cycles from a whole one */
const TICKS_TOLERANCE = 1e-6;
const CYCLES_TOLERANCE = 1e-9;

/** A clock of the strategy, not yet made: its planning run is known, and `run` checks it in the simulator */
export interface BackwardSchedulingClock {
    readonly window_cycle_ticks: number;
    readonly is_proven: boolean;
    /** The config that its planning run was made on, where that is not the build's own */
    readonly planned_on?: Config;
    /** With `drills` the drills into containers get longer enable windows or none, for a clock that is not stable with their fewest */
    readonly run: (drills?: ChestDrillFallback, machine_drills?: MachineDrillFallback, failed_checks?: readonly MachineDrillFallbackFailure[]) => BlueprintGenerationResult;
}

interface PlannedPeriod {
    readonly plan: UnclockedRun;
    readonly planned_on?: Config;
}

/** The output cycle of a count of output swings, and the output cycles after which every inserter has made whole hands */
interface SwingCount {
    readonly swings: number;
    readonly cycle_ticks: { readonly numerator: number; readonly denominator: number };
    readonly whole_hand_cycles: number;
}

const REFUSAL_SENTENCES: Record<ProposalRefusal["code"], string> = {
    no_whole_hand_period: "Backward Scheduling made no clock: no period gives whole hands for this build.",
    no_planning_run: "Backward Scheduling made no clock: no planning run of this build can be made on the period of its clocks.",
    no_clock_proven: "Backward Scheduling made no clock: in the calculation, no clock kept the output at the setpoint from every start and after every stop.",
    walk_limit: "Backward Scheduling made no clock: the calculation reached its limit before it found one.",
};

function refusalError(refusal: ProposalRefusal, { walks, ticks }: Proposal["work"]): CodedError {
    const reason = (): MakerReason => {
        switch (refusal.code) {
            case "no_whole_hand_period": return reasonOf(refusal.code, { cause: refusal.inserter === null ? "calculation" : "own_control", inserter: refusal.inserter });
            case "no_planning_run": return reasonOf(refusal.code, { period_ticks: refusal.period_ticks });
            case "no_clock_proven": return reasonOf(refusal.code, { clocks_tried: refusal.clocks_tried, walks, ticks });
            case "walk_limit": return reasonOf(refusal.code, { limit_ticks: refusal.limit_ticks, walks, ticks });
        }
    };
    return new CodedError(REFUSAL_SENTENCES[refusal.code], reason(), refusal.code === "no_whole_hand_period" ? { cause: refusal.error } : undefined);
}

/** The count of swings in a row that the user forces, undefined where the user leaves it to the generator */
const forcedSwingsOf = (config: Config): number | undefined => userForcedTerminalSwingCount(config) ? config.overrides?.terminal_swing_count : undefined;

/**
 * Throws for a forced count that the windows would not keep. The strategy places the output swings of a machine one at a time, so it keeps
 * a count of 1 only. It places the input swings of an item to destroy where the machine has room, in rows of any length, so it keeps no count.
 */
function refuseForcedSwings(config: Config): void {
    const forced = forcedSwingsOf(config), is_input = config.setpoint.counts === "destroyed";
    if (forced === undefined || (forced === 1 && !is_input)) return;
    throw new CodedError(is_input ? `Backward Scheduling made no clock: it chooses the input swings in a row itself, and Force Input Swings is set to ${forced}.`
        : `Backward Scheduling made no clock: it plans one output swing at a time, and Force Output Swings is set to ${forced}.`,
    reasonOf("forced_swing_count", { terminal_swing_count: forced }));
}

/** The counts that a planning run is tried with: only the one that the config forces, where it forces one */
function swingCountsOf(config: Config): SwingCount[] {
    const forced = forcedSwingsOf(config);
    const counts = forced === undefined ? Array.from({ length: MAX_SWINGS }, (_, index) => index + 1) : [forced];
    return counts.flatMap(swings => swingCountOf(config, swings) ?? []);
}

/** The output cycle of a count of output swings, and how many of them give whole hands; undefined where the build does not allow the count */
export function swingCountOf(config: Config, swings: number): SwingCount | undefined {
    try {
        const candidate = withInternalTerminalSwingCount(config, swings), target = TargetProductionRate.fromConfig(candidate.setpoint);
        const cycle = OutputCyclePlan.create(target, createEntityRegistryFromConfig(candidate), candidate, fraction(swings), candidate.overrides);
        const ignored = ignoredLcmItemsOf(cycle);
        const whole_hand_cycles = EntityTransferCountMap.lcm(cycle.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
        const { get_numerator: numerator, get_denominator: denominator } = composedPeriod(cycle.total_duration_ticks, 1, target.exact_setpoint);
        return { swings, cycle_ticks: { numerator, denominator }, whole_hand_cycles };
    } catch {
        return undefined;
    }
}

/** The planning runs of a build by their window cycle, each made once */
class PlannedPeriods {
    private readonly found = new Map<number, PlannedPeriod | null>();
    private counts: SwingCount[] | undefined;
    private readonly config: Config;
    private readonly logger: Logger;

    constructor(config: Config, logger: Logger) {
        this.config = config;
        this.logger = logger;
    }

    /** The planning run on a window cycle, null where none can be made */
    planOn(cycle: WindowCycle): PlannedPeriod | null {
        const ticks = windowCycleTicks(cycle);
        let planned = this.found.get(ticks);
        if (planned === undefined) {
            planned = this.search(cycle);
            this.found.set(ticks, planned);
        }
        return planned;
    }

    /** First with the generator's own count of output swings, then with the counts whose cycles fit, then with fractional swings */
    private search(cycle: WindowCycle): PlannedPeriod | null {
        const base: Config = { ...this.config, overrides: { ...this.config.overrides, derive_clock_windows: false } };
        const own = this.attempt(base, cycle, false);
        if (own) return { plan: own };
        for (const { swings, cycles, is_natural } of this.fittingCounts(windowCycleTicks(cycle))) {
            const counted = withInternalTerminalSwingCount(base, swings), planned_on = is_natural ? counted : withPlanningPeriod(counted, cycles);
            const plan = this.attempt(planned_on, cycle, false);
            if (plan) return { plan, planned_on };
        }
        const fractional = this.attempt(base, cycle, true);
        return fractional && { plan: fractional };
    }

    /** The counts whose output cycle divides the ticks: first those that repeat after just these, then those with whole hands in them */
    private fittingCounts(ticks: number): { swings: number; cycles: number; is_natural: boolean }[] {
        this.counts ??= swingCountsOf(this.config);
        return this.counts.flatMap(({ swings, cycle_ticks, whole_hand_cycles }) => {
            const exact = ticks * cycle_ticks.denominator / cycle_ticks.numerator, cycles = Math.round(exact);
            if (Math.abs(exact - cycles) > CYCLES_TOLERANCE || exact < 0.5) return [];
            return [{ swings, cycles, is_whole: cycles % whole_hand_cycles === 0, is_natural: cycles === whole_hand_cycles }];
        }).sort((a, b) => Number(b.is_natural) - Number(a.is_natural) || Number(b.is_whole) - Number(a.is_whole) || a.swings - b.swings).slice(0, MAX_COUNTS_TRIED);
    }

    private attempt(config: Config, cycle: WindowCycle, fractional_swings: boolean): UnclockedRun | null {
        try {
            const plan = unclockedRun(config, { logger: this.logger, ...(fractional_swings && { fractional_swings: true as const }) });
            const { ticks: planned_ticks, exact_ticks } = plan.run.duration;
            const { numerator, denominator } = typeof cycle === "number" ? { numerator: cycle, denominator: 1 } : cycle;
            const is_asked = exact_ticks ? exact_ticks.numerator * denominator === numerator * exact_ticks.denominator
                : Math.abs(planned_ticks - windowCycleTicks(cycle)) < TICKS_TOLERANCE;
            return is_asked ? plan : null;
        } catch (error) {
            if (isInternalError(error)) throw error;
            return null;
        }
    }
}

type WindowRecords = ReturnType<typeof windowRecords>;

const recordsOf = ({ windows }: ProposedClock): WindowRecords =>
    Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(([start, end]) => ({ start, end }))]));

/** Clocks with windows that have room for results that come by chance, then the clocks as they were calculated */
function withRoomForChance(clocks: readonly ProposedClock[], periods: PlannedPeriods): ProposedClock[] {
    const with_room = clocks.slice(0, CLOCKS_WITH_ROOM).flatMap((clock): ProposedClock[] => {
        const plan = periods.planOn(clock.window_cycle_ticks)?.plan;
        if (plan === undefined) return [];
        try {
            const room = windowRecords(withRoomForRandomAmounts(plan, windowMap(recordsOf(clock))).windows);
            const windows = Object.fromEntries(Object.entries(room).map(([id, ranges]) => [id, ranges.map(({ start, end }): [number, number] => [start, end])]));
            return JSON.stringify(windows) === JSON.stringify(clock.windows) ? [] : [{ ...clock, windows }];
        } catch (error) {
            if (isInternalError(error)) throw error;
            return [];
        }
    });
    const distinct = new DistinctClocks();
    return [...with_room, ...clocks].filter(it => distinct.add(it)).slice(0, MAX_CLOCKS);
}

/**
 * The clock of the windows, checked in the simulator. An inserter without windows is always enabled. A drill into a container gets the
 * windows of every other clock (`chestDrillWindows`); a drill into a machine gets evenly spaced windows (`machineDrillWindows`), and when
 * the clock does not hold or recover with them, tries them a tick longer and then leaves the drill always enabled. The config can set both.
 */
function madeClock(
    config: Config,
    plan: UnclockedRun,
    windows: WindowRecords,
    options: GenerateClockOptions,
    logger: Logger,
    machine_drills?: MachineDrillFallback,
    failed_checks?: readonly MachineDrillFallbackFailure[],
): BlueprintGenerationResult {
    const { entity_registry, output_cycle_plan, duration } = plan.run, { ticks, exact_ticks } = duration, base_map = windowMap(windows);
    const machine_drill_ids = (config.drills?.configs ?? []).filter(it => it.target.type === "machine").map(it => EntityId.forDrill(it.id).id);
    const clockedOf = (inserters: ReturnType<typeof loopInserters>) => inserters.map(it => it.entity_id.id).filter(id => windows[id]);
    const in_loop_ids = clockedOf(loopInserters(entity_registry));
    const loop_ids = [...new Set([...clockedOf(alwaysEnabledInserters(entity_registry)), ...in_loop_ids])];

    const attempt = (extra_ticks: MachineDrillFallback, fallback_reasons?: readonly MachineDrillFallbackFailure[]) => {
        const drills = machineDrillWindows(plan.config, entity_registry, output_cycle_plan, base_map, ticks, extra_ticks, fallback_reasons);
        const run_plan = drills.suppressed_own_ids.length === 0 ? plan : {
            ...plan,
            config: withoutOwnControl(plan.config, drills.suppressed_own_ids),
            run: {
                ...plan.run,
                inserter_clocks: new Map([...plan.run.inserter_clocks].filter(([id]) => !drills.suppressed_own_ids.includes(id))),
            },
        };
        const left_open = new Map([
            ...[...config.inserters.map((it, index) => `inserter:${it.id ?? index + 1}`), ...machine_drill_ids]
                .filter(id => !drills.windows.has(id) && !plan.run.always_enabled_by_config.has(id))
                .map(id => [id, drills.left_open.get(id) ?? { kind: "full-duty-cycle" as const, window_cycle_ticks: ticks }] as const),
        ]);
        // a loop that runs low shows it late, so windows on its inserters get the longer check
        const loop_run = loop_ids.length === 0 ? null : verifiedCheck("loop", run_plan.config, drills.windows, exact_ticks ?? ticks, logger, AS_BUILT_START_PHASES,
            undefined, LOOP_WINDOW_CHECK_TICKS, undefined, false, "wake-ups", fractionalSwingsOf(output_cycle_plan, exact_ticks), "starts");
        const made = finishedClock(run_plan, drills.windows, [], { logger, loop_windows: false, fuel_consumption_view: options.fuel_consumption_view, modulo_blueprint: options.modulo_blueprint },
            left_open, undefined, { ...(loop_run?.check.holds && { verified: { windows: drills.windows, run: loop_run } }) });
        const result = loop_run === null ? made : {
            ...made,
            loop_windows: { inserter_ids: loop_ids, window_count_without_loop_windows: 0, ...(in_loop_ids.length > 0 && { in_loop_ids }) },
            ...(!loop_run.check.holds && { stability_check: { ...made.stability_check, holds: false, as_built: loop_run.check } }),
        };
        return { result, planned_ids: drills.planned_ids, config: run_plan.config };
    };

    if (machine_drills !== undefined) {
        return attempt(machine_drills, failed_checks).result;
    }

    const failuresOf = ({ result, config: run_config }: ReturnType<typeof attempt>): MachineDrillFallbackFailure[] => {
        const failed: MachineDrillFallbackFailure[] = [];
        if (!result.stability_check.holds) failed.push("holds");
        if (disturbanceTrialVerdictOf(run_config, result, logger).disturbance_trial?.survives === false) failed.push("recovery");
        return failed;
    };
    const seen_failures = new Set<MachineDrillFallbackFailure>();
    let first: ReturnType<typeof attempt> | undefined;
    let first_error: unknown;
    let has_first_error = false;
    for (const extra_ticks of [0, 1, "always enabled"] as const) {
        try {
            const made = attempt(extra_ticks, extra_ticks === "always enabled" ? [...seen_failures] : undefined);
            if (extra_ticks === 0) first = made;
            if (extra_ticks === 0 && made.planned_ids.length === 0) return made.result;
            const failed = failuresOf(made);
            if (failed.length === 0) return made.result;
            failed.forEach(it => seen_failures.add(it));
        } catch (error) {
            if (isInternalError(error)) throw error;
            if (!has_first_error && first === undefined) {
                first_error = error;
                has_first_error = true;
            }
            seen_failures.add("error");
            logger.log(`Backward Scheduling drill window attempt (${extra_ticks}) failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    if (first !== undefined) return first.result;
    throw first_error;
}

/**
 * The clocks that are calculated for a build, the best first. Throws a `CodedError` with the reason where there is none. `tick_limit` is
 * the most ticks that the walks make, the calculation's own limit where it is left out.
 */
export function backwardSchedulingClocks(config: Config, options: GenerateClockOptions, tick_limit?: number): BackwardSchedulingClock[] {
    refuseForcedSwings(config);
    const logger = options.logger ?? default_logger, periods = new PlannedPeriods(config, logger);
    const proposal = proposeClocks(config, cycle => periods.planOn(cycle) !== null, tick_limit);
    if ("refusal" in proposal) throw refusalError(proposal.refusal, proposal.work);

    const clocks = config.setpoint.counts === "destroyed" ? withRoomForChance(proposal.clocks, periods) : proposal.clocks;
    return clocks.map(clock => {
        const { window_cycle_ticks, exact_ticks, is_proven } = clock, period = periods.planOn(exact_ticks ?? window_cycle_ticks);
        if (period === null) {
            throw refusalError({ code: "no_planning_run", period_ticks: window_cycle_ticks }, proposal.work);
        }
        return { window_cycle_ticks, is_proven, ...(period.planned_on && { planned_on: period.planned_on }),
            run: (drills, machine_drills, failed_checks) => {
                const { plan } = period, on = drills === undefined ? plan : { ...plan, config: chestDrillFallbackConfig(plan.config, drills) };
                return madeClock(config, on, recordsOf(clock), options, logger, machine_drills, failed_checks);
            } };
    });
}
