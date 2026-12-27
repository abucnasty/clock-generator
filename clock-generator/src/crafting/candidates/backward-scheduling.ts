import type { Config } from "../../config";
import { withPlanningPeriod } from "../../config/planning-period";
import { composedPeriod } from "../../config/setpoint-rate";
import { default_logger, type Logger } from "../../common/logger";
import { fraction } from "../../data-types/fraction";
import { proposeClocks, type Proposal, type ProposalRefusal, type ProposedClock } from "../backward-scheduling/propose";
import { withInternalTerminalSwingCount } from "../generate/output-swing-pass";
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
/** What a planned window cycle may differ from whole ticks, and a number of output cycles from a whole one */
const TICKS_TOLERANCE = 1e-6;
const CYCLES_TOLERANCE = 1e-9;

/** A clock of the strategy, not yet made: its planning run is known, and `run` checks it in the simulator */
export interface BackwardSchedulingClock {
    readonly window_cycle_ticks: number;
    readonly is_proven: boolean;
    /** The config that its planning run was made on, where that is not the build's own */
    readonly planned_on?: Config;
    readonly run: () => BlueprintGenerationResult;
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
    copies_share_a_lane: "Backward Scheduling made no clock: copies of the build take items from the same belt lane.",
    open_kit: "Backward Scheduling made no clock: a machine can stop with only a part of its ingredients while its output is less than a full hand.",
    no_clock_proven: "Backward Scheduling made no clock: in the calculation, no clock kept the output at the setpoint from every start and after every stop.",
    walk_limit: "Backward Scheduling made no clock: the calculation reached its limit before it found one.",
};

/** What a result says of a clock that the strategy's own calculation accepted and the simulator does not find stable */
export const PROVEN_NOT_STABLE = "Backward Scheduling made a clock that its own calculation accepted, but the simulator does not find it stable.";

function refusalError(refusal: ProposalRefusal, { walks, ticks }: Proposal["work"]): CodedError {
    const reason = (): MakerReason => {
        switch (refusal.code) {
            case "no_whole_hand_period": return reasonOf(refusal.code, { cause: refusal.inserter === null ? "calculation" : "own_control", inserter: refusal.inserter });
            case "copies_share_a_lane": return reasonOf(refusal.code, { copies: refusal.copies, inserter: refusal.inserter });
            case "open_kit": return reasonOf(refusal.code, { machine: refusal.machine, item: refusal.item, inserter: refusal.inserter });
            case "no_clock_proven": return reasonOf(refusal.code, { clocks_tried: refusal.clocks_tried, walks, ticks });
            case "walk_limit": return reasonOf(refusal.code, { limit_ticks: refusal.limit_ticks, walks, ticks });
        }
    };
    return new CodedError(REFUSAL_SENTENCES[refusal.code], reason(), refusal.code === "no_whole_hand_period" ? { cause: refusal.error } : undefined);
}

function swingCountsOf(config: Config): SwingCount[] {
    return Array.from({ length: MAX_SWINGS }, (_, index) => index + 1).flatMap(swings => {
        try {
            const candidate = withInternalTerminalSwingCount(config, swings), target = TargetProductionRate.fromConfig(candidate.setpoint);
            const cycle = OutputCyclePlan.create(target, createEntityRegistryFromConfig(candidate), candidate, fraction(swings), candidate.overrides);
            const ignored = ignoredLcmItemsOf(cycle);
            const whole_hand_cycles = EntityTransferCountMap.lcm(cycle.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
            const { get_numerator: numerator, get_denominator: denominator } = composedPeriod(cycle.total_duration_ticks, 1, target.exact_setpoint);
            return [{ swings, cycle_ticks: { numerator, denominator }, whole_hand_cycles }];
        } catch {
            // the build does not allow this count
            return [];
        }
    });
}

/** The planning runs of a build by their window cycle in whole ticks, each made once */
class PlannedPeriods {
    private readonly found = new Map<number, PlannedPeriod | null>();
    private counts: SwingCount[] | undefined;
    private readonly config: Config;
    private readonly logger: Logger;

    constructor(config: Config, logger: Logger) {
        this.config = config;
        this.logger = logger;
    }

    /** The planning run on a window cycle of so many ticks, null where none can be made */
    planOn(ticks: number): PlannedPeriod | null {
        let planned = this.found.get(ticks);
        if (planned === undefined) {
            planned = this.search(ticks);
            this.found.set(ticks, planned);
        }
        return planned;
    }

    /** First with the generator's own count of output swings, then with the counts whose cycles fit, then with fractional swings */
    private search(ticks: number): PlannedPeriod | null {
        const base: Config = { ...this.config, overrides: { ...this.config.overrides, derive_clock_windows: false } };
        const own = this.attempt(base, ticks, false);
        if (own) return { plan: own };
        for (const { swings, cycles, is_natural } of this.fittingCounts(ticks)) {
            const counted = withInternalTerminalSwingCount(base, swings), planned_on = is_natural ? counted : withPlanningPeriod(counted, cycles);
            const plan = this.attempt(planned_on, ticks, false);
            if (plan) return { plan, planned_on };
        }
        const fractional = this.attempt(base, ticks, true);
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

    private attempt(config: Config, ticks: number, fractional_swings: boolean): UnclockedRun | null {
        try {
            const plan = unclockedRun(config, { logger: this.logger, ...(fractional_swings && { fractional_swings: true as const }) });
            const { ticks: planned_ticks, exact_ticks } = plan.run.duration;
            const is_asked = exact_ticks ? exact_ticks.numerator === ticks * exact_ticks.denominator : Math.abs(planned_ticks - ticks) < TICKS_TOLERANCE;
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
    return [...with_room, ...clocks].slice(0, MAX_CLOCKS);
}

/** The clock of the windows, checked in the simulator. An inserter without windows is always enabled. */
function madeClock(config: Config, { plan }: PlannedPeriod, windows: WindowRecords, logger: Logger): BlueprintGenerationResult {
    const { entity_registry, output_cycle_plan, duration } = plan.run, { ticks, exact_ticks } = duration, map = windowMap(windows);
    const left_open = new Map(config.inserters.map((it, index) => `inserter:${it.id ?? index + 1}`).filter(id => !windows[id])
        .map(id => [id, { kind: "full-duty-cycle" as const, window_cycle_ticks: ticks }]));
    const clockedOf = (inserters: ReturnType<typeof loopInserters>) => inserters.map(it => it.entity_id.id).filter(id => windows[id]);
    const in_loop_ids = clockedOf(loopInserters(entity_registry));
    const loop_ids = [...new Set([...clockedOf(alwaysEnabledInserters(entity_registry)), ...in_loop_ids])];
    // a loop that runs low shows it late, so windows on its inserters get the longer check
    const loop_run = loop_ids.length === 0 ? null : verifiedCheck("loop", plan.config, map, exact_ticks ?? ticks, logger, AS_BUILT_START_PHASES,
        undefined, LOOP_WINDOW_CHECK_TICKS, undefined, false, "wake-ups", fractionalSwingsOf(output_cycle_plan, exact_ticks), "starts");
    const made = finishedClock(plan, map, [], { logger, loop_windows: false, fuel_consumption_view: false, modulo_blueprint: false }, left_open, undefined,
        { ...(loop_run?.check.holds && { verified: { windows: map, run: loop_run } }) });
    if (loop_run === null) return made;
    return {
        ...made,
        loop_windows: { inserter_ids: loop_ids, window_count_without_loop_windows: 0, ...(in_loop_ids.length > 0 && { in_loop_ids }) },
        ...(!loop_run.check.holds && { stability_check: { ...made.stability_check, holds: false, as_built: loop_run.check } }),
    };
}

/** The clocks that are calculated for a build, the best first. Throws a `CodedError` with the reason where there is none. */
export function backwardSchedulingClocks(config: Config, options: GenerateClockOptions): BackwardSchedulingClock[] {
    const logger = options.logger ?? default_logger, periods = new PlannedPeriods(config, logger);
    const proposal = proposeClocks(config, ticks => periods.planOn(ticks) !== null);
    if ("refusal" in proposal) throw refusalError(proposal.refusal, proposal.work);

    const clocks = config.setpoint.counts === "destroyed" ? withRoomForChance(proposal.clocks, periods) : proposal.clocks;
    return clocks.map(clock => {
        const { window_cycle_ticks, is_proven } = clock, period = periods.planOn(window_cycle_ticks);
        if (period === null) {
            throw new CodedError(REFUSAL_SENTENCES.no_whole_hand_period, reasonOf("no_whole_hand_period", { cause: "planning_run", inserter: null }));
        }
        return { window_cycle_ticks, is_proven, ...(period.planned_on && { planned_on: period.planned_on }),
            run: () => madeClock(config, period, recordsOf(clock), logger) };
    });
}
