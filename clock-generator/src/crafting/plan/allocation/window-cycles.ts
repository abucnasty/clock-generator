import { planningPeriodOf } from "../../../config/planning-period";
import { activeOutputSwingPass, NoAllowedOutputSwingCount, swingCountAllowed, withOutputSwingPass, type OutputSwingPass } from "../../generate/output-swing-pass";
import { composedPeriod } from "../../../config/setpoint-rate";
/**
 * The main-period choices of a build: the output swing counts today's alternatives are listed for (the planned count,
 * the counts above and below the main one, and fractional swings), each with its window cycle, kept or
 * pruned by arithmetic before any simulation. The one rule that prunes is P-limit: a window cycle of SIMULATION_BUDGET_TICKS or
 * more cannot be simulated, nor, under whole-counter checks, a fractional window cycle whose whole counter
 * is that long (`counterOverLimitOf`). Each count's hands come from today's cycle plan (`OutputCyclePlan.create`), never
 * worked out again here; an alternative's count that the cycle plan refuses is listed as refused, with the plan's reason,
 * as its run fails. Fractional swings an inserter cannot make within its insertion limits are listed, as their run makes
 * them, at the first whole count below that the cycle plan accepts, unless the config forces a count; refused where none is,
 * or where every inserter's swings are whole at it.
 */
import assert from "../../../common/assert";
import type { Config } from "../../../config";
import { sameItem } from "../../../data/item-ref";
import type { WindowCycleChoice, WindowCycleListing, ExhaustDecision } from "../../../data-types/build-plan";
import Fraction, { fraction } from "../../../data-types/fraction";
import { Entity, type Inserter, type ReadableEntityRegistry } from "../../../entities";
import { targetInsertersOf, targetMachinesOf, type TargetItem } from "../../sequence/cycle/target-ends";
import { MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS, SIMULATION_BUDGET_TICKS, periodLimitViolation, periodOverBudget } from "../clock-window-cycle-limit";
import { OutputCyclePlan, plannedTerminalSwingCount, usesMachineOutputShares } from "../../sequence/cycle/output-cycle";
import { OutputShareAllocationError } from "../../sequence/cycle/output-shares";
import { FractionalSwingsRefusedError, fractionalSwingsWholeAt } from "../../sequence/cycle/swing-distribution";
import { TargetProductionRate } from "../../generate/target-production-rate";
import { CycleMeasure, cycleMeasureOf, ratioOf, type TransferGroups } from "./composition";
import type { GroupShape } from "./groups";

/**
 * Output swing counts above the planned one offered as alternatives. A cost skip, kept until the pricing release, not a
 * proof: no fixed number says a longer cycle cannot work. Measured on all 86 record jobs, listing up to 3 counts further
 * (416 counts) found 10 alternatives that met the rate, in 3 jobs. Where the plan backed off to a lower count, the counts
 * above the main clock's are also held to LISTED_SWINGS_ABOVE_MAIN: a plan that starts at 3 and holds at 2 is offered 3, 4
 * and 5, not 6, and one that starts at 38 and holds at 3 is offered 4, 5 and 6, not every count up to 40.
 */
const EXTENDED_SWING_COUNTS = 3;

/**
 * The most output swing counts above the main clock's that are offered. Measured, not derived: on the 87 jobs of the
 * record, 3 is the tightest such cap that kept every selected clock and every part of a per-branch clock, and the only
 * clocks above the main clock's count that were selected or used as parts sat exactly 3 above it (6 swings over 3). The
 * counts it leaves out were each simulated in full and none was selected; on the steel plate builds they were 34 of 37.
 */
const LISTED_SWINGS_ABOVE_MAIN = 3;

/**
 * The output swing counts offered as alternatives beside the main clock's `swings`: every lower count, and the higher
 * ones up to `planned` + EXTENDED_SWING_COUNTS, and at most LISTED_SWINGS_ABOVE_MAIN above `swings`, where the main window
 * cycle is at most MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS. The planned count only covers what a machine crafts before its
 * output blocks; it keeps crafting while the output inserter takes hands, so longer cycles can work too, but the machine
 * holds the planned count when a cycle's swings start: the farthest count is only tried as a multiple of it (the planned
 * cycle repeated). A forced count is the only one.
 */
export function swingCountsListed(swings: number, planned: number, forced: boolean, window_cycle_ticks: number, pass?: OutputSwingPass): { lower: number[]; higher: number[] } {
    const lower = forced ? [] : Array.from({ length: Math.max(0, swings - 1) }, (_, i) => swings - 1 - i);
    const higher = forced || window_cycle_ticks > MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS ? []
        : Array.from({ length: planned + EXTENDED_SWING_COUNTS - swings }, (_, i) => swings + 1 + i)
            .filter(count => count < planned + EXTENDED_SWING_COUNTS || (planned > 1 && count % planned === 0))
            .filter(count => count <= swings + LISTED_SWINGS_ABOVE_MAIN);
    return { lower: lower.filter(count => swingCountAllowed(pass, count)), higher: higher.filter(count => swingCountAllowed(pass, count)) };
}

/**
 * Output swing counts at which no other clock is made. A cost skip, not a proof: a clock planned at one of them, or at
 * a count the config forces, is made as before, and the build plan still lists them.
 */
const SKIPPED_OTHER_SWING_COUNTS: ReadonlySet<number> = new Set([3, 5]);

/** The listed output swing counts (`swingCountsListed`) that get a clock of their own */
export function otherSwingCountsOffered(...listing: Parameters<typeof swingCountsListed>): ReturnType<typeof swingCountsListed> {
    const { lower, higher } = swingCountsListed(...listing);
    const offered = (count: number) => !SKIPPED_OTHER_SWING_COUNTS.has(count);
    return { lower: lower.filter(offered), higher: higher.filter(offered) };
}

/** What the window cycles of a build are planned from: today's cycle arithmetic */
export interface CycleArithmetic {
    readonly config: Config;
    readonly registry: ReadableEntityRegistry;
    /**
     * For a target that counts an item made: the output swings a cycle the output machines can make before they block,
     * as the planning run's prepare step finds them on the config with fractional swings on or off (planOutputCycle's
     * `max_swings_possible`); null for a target that counts an item destroyed
     */
    readonly maxSwings: ((fractional: boolean) => Fraction) | null;
}

/** A count planned: its cycle and what it measures */
interface PlannedCount {
    readonly swings: number;
    /** The swings as the exact fraction a fractional plan is made on */
    readonly swings_exact?: Fraction;
    readonly fractional: boolean;
    readonly listed_as: WindowCycleListing;
    readonly cycle: OutputCyclePlan;
    readonly measure: CycleMeasure;
}

/** The window cycles of a build: each group's choices and the counts the composition reads */
export interface PlannedWindowCycles {
    /** The choices of each group, in the order of the groups */
    readonly per_group: readonly (readonly WindowCycleChoice[])[];
    /** The counts with a cycle plan, from the first tried down to the first under the limit. */
    readonly tried: readonly PlannedCount[];
    /** The main clock's count: the last of `tried` */
    readonly main: PlannedCount;
    /** Whether a count over the limit may be backed off from (today's swing backoff) */
    readonly can_back_off: boolean;
    /** The main and the planned count the lists of other counts start from; null where none is listed */
    readonly listed_from: { readonly swings: number; readonly planned: number } | null;
}

/** An alternative's count whose cycle the cycle plan refuses */
interface RefusedCount {
    /** The count asked for; null where the plan refused it before it had one (fractional swings) */
    readonly swings: number | null;
    readonly fractional: boolean;
    readonly listed_as: WindowCycleListing;
    readonly refused: string;
}

type ListedCount = PlannedCount | RefusedCount;

/** A choice of a group: its window cycle at the count, kept or pruned by P-limit, or refused by the cycle plan */
function choiceOf(count: ListedCount, group: number): WindowCycleChoice {
    if ("refused" in count) {
        return { swings: count.swings, fractional: count.fractional, listed_as: count.listed_as,
            pruned: { rule: "cycle-refused", terms: { reason: count.refused } } };
    }
    const exact = count.swings_exact;
    const head = {
        swings: count.swings,
        ...(exact === undefined || exact.get_denominator === 1 ? {} : { swings_exact: ratioOf(exact) }),
        fractional: count.fractional,
        listed_as: count.listed_as,
    };
    const cycles = count.measure.override_lcm ?? count.measure.group_cycles[group];
    const rate = count.cycle.production_rate.exact_setpoint;
    const period = composedPeriod(count.measure.cycle_ticks, cycles, rate);
    const window_cycle_ticks = period.toDecimal();
    const base = { ...head, cycle_ticks: ratioOf(count.measure.cycle_ticks), cycles, window_cycle_ticks };
    const limit = periodLimitViolation(period, rate);
    return limit === null ? { ...base, kept: true }
        : { ...base, pruned: { rule: "P-limit", terms: { window_cycle_ticks, limit_ticks: SIMULATION_BUDGET_TICKS,
            ...(limit.kind === "counter" && { counter_ticks: limit.counter_ticks }) } } };
}

/**
 * The output-share allocation error when automatic whole-swing planning may skip the count and try lower counts, else
 * null. Forced counts, explicit planning periods, fractional swings and destroyed targets are never lowered here.
 */
export function skippedOutputShareError(
    config: Config,
    error: unknown,
    { forced, fractional, attempted_count }: { forced: boolean; fractional?: boolean; attempted_count?: number },
): OutputShareAllocationError | null {
    if (forced || fractional || config.setpoint.counts === "destroyed" || planningPeriodOf(config) !== undefined
        || !(error instanceof OutputShareAllocationError)) {
        return null;
    }
    if (attempted_count !== undefined && attempted_count !== error.terminal_swing_count) return null;
    return error;
}

/**
 * The next whole output-swing count strictly below a refused fractional plan (5 below 5 1/3, 4 below 5), or `below: null`
 * when no whole count remains; null when the error is not a lowerable fractional refusal.
 */
export function loweredFractionalSwing(
    error: unknown,
    forced: boolean,
    fractional = true,
): { refusal: FractionalSwingsRefusedError; below: number | null } | null {
    if (forced || !fractional || !(error instanceof FractionalSwingsRefusedError) || error.swings_per_cycle === undefined) {
        return null;
    }
    const refused = error.swings_per_cycle;
    const below = Math.ceil(refused.get_numerator / refused.get_denominator) - 1;
    return { refusal: error, below: below >= 1 ? below : null };
}

/**
 * The hands the first output machine gives up a cycle over all inserters sharing its output end (or, for a destroyed
 * target, the hands brought into the first destroying machine over all inserters bringing them).
 */
export function outputSwingsPerCycleOf(
    cycle: OutputCyclePlan,
    first_output_inserter: Inserter,
    all_output_inserters: readonly Inserter[],
): number {
    if (usesMachineOutputShares(cycle)) return plannedTerminalSwingCount(cycle)!;
    const destroyed = cycle.production_rate.counts === "destroyed";
    const endOf = (inserter: Inserter) => (destroyed ? inserter.sink : inserter.source).entity_id.id;
    const first_end_id = endOf(first_output_inserter);
    const output_ids = new Set(all_output_inserters
        .filter(it => endOf(it) === first_end_id)
        .map(it => it.entity_id.id));
    // of an inserter that carries other items too, the hands of the target alone
    const { item } = cycle.production_rate.machine_production_rate;
    let swings = 0;
    for (const [entity_id, planned] of cycle.entity_transfer_map.entries()) {
        if (!output_ids.has(entity_id.id)) continue;
        const of_target = destroyed || planned.item_transfers.length === 1 ? undefined : planned.item_transfers.find(it => sameItem(it.item_name, item));
        swings += (of_target?.transfer_count ?? planned.total_transfer_count).toDecimal();
    }
    return swings || 1;
}

/**
 * The output swings a cycle of the first output machine, over every inserter that takes the target from it, rounded and
 * at least 1: the count a planning run reports it used (`used_terminal_swing_count`), which the alternatives' lists of
 * counts start from. It is the planned count but for fractional swings and takers that share a machine's output.
 */
function outputSwingsOf(cycle: OutputCyclePlan, registry: ReadableEntityRegistry, target: TargetItem): number {
    if (usesMachineOutputShares(cycle)) return Math.max(1, Math.round(plannedTerminalSwingCount(cycle)!));
    const machines = targetMachinesOf(target, registry);
    const takers_of = machines.map(machine => new Set(targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
    const inserters = registry.getAll().filter(Entity.isInserter);
    const all_takers = Array.from(new Set(takers_of.flatMap(ids => inserters.filter(inserter => ids.has(inserter.entity_id.id)))));
    const first = inserters.find(inserter => takers_of[0].has(inserter.entity_id.id));
    assert(first !== undefined, "the first output machine has no inserter taking the target from it");
    return Math.max(1, Math.round(outputSwingsPerCycleOf(cycle, first, all_takers)));
}

/**
 * The window cycles of a build's groups at every count today's alternatives are listed for. `exhaust` is the decision of
 * a destroyed target's results (plan/allocation/exhaust.ts), which its cycle is made with.
 */
export function plannedWindowCyclesOf(
    input: CycleArithmetic,
    groups: readonly GroupShape[],
    group_of: TransferGroups,
    exhaust: ExhaustDecision | null,
): PlannedWindowCycles {
    const pass = activeOutputSwingPass(input.config);
    if (pass === undefined) return listWindowCycles(input, groups, group_of, exhaust);
    const listed = withOutputSwingPass(input.config, undefined, () => listWindowCycles(input, groups, group_of, exhaust, pass));
    if (!swingCountAllowed(pass, listed.main.swings)) throw new NoAllowedOutputSwingCount();
    return listed;
}

function listWindowCycles(
    input: CycleArithmetic,
    groups: readonly GroupShape[],
    group_of: TransferGroups,
    exhaust: ExhaustDecision | null,
    pass?: OutputSwingPass,
): PlannedWindowCycles {
    const { config, registry } = input;
    const overrides = config.overrides ?? {};
    const target = TargetProductionRate.fromConfig(config.setpoint);
    const forced = overrides.terminal_swing_count !== undefined;
    const planned = (cycle: OutputCyclePlan, listed_as: WindowCycleListing, is_fractional = false, swings_exact?: Fraction): PlannedCount => {
        const swings = target.counts === "destroyed" ? exhaust!.hands : plannedTerminalSwingCount(cycle);
        assert(swings !== undefined, "the cycle plan has no output swing count");
        return { swings, ...(is_fractional && swings_exact !== undefined ? { swings_exact } : {}), fractional: is_fractional, listed_as, cycle,
            measure: cycleMeasureOf(config, cycle, groups, group_of) };
    };

    if (target.counts === "destroyed") {
        assert(exhaust !== null, "a destroyed target is planned with the decision of its results' enable windows");
        // planned by arithmetic: one count, no backoff, no other count offered (even hands moves the same hands)
        const main = planned(OutputCyclePlan.create(target, registry, config, fraction(1), overrides, exhaust), "main");
        return { per_group: groups.map((_, at) => [choiceOf(main, at)]), tried: [main], main, can_back_off: false, listed_from: null };
    }

    assert(input.maxSwings !== null, "a target that counts an item made is planned on the swings its prepare step found");
    const maxSwings = input.maxSwings;
    const atCount = (count: number, listed_as: WindowCycleListing) => planned(OutputCyclePlan.create(target, registry, config, fraction(count),
        { ...overrides, terminal_swing_count: count }), listed_as);
    const under = (count: PlannedCount) => !periodOverBudget(count.measure.main_window_cycle, target.exact_setpoint);

    // the planning run's count, then today's swing backoff while the window cycle is over the limit; the main clock's count
    // is the first under it, or the planned one where there is none
    const can_back_off = !forced;
    let first_refusal: OutputShareAllocationError | undefined;
    const tryWholeCount = (listed_as: WindowCycleListing, make: () => PlannedCount): PlannedCount | (RefusedCount & { swings: number }) => {
        try {
            return make();
        } catch (error) {
            const skipped = skippedOutputShareError(config, error, { forced });
            if (skipped === null) throw error;
            first_refusal ??= skipped;
            return { swings: skipped.terminal_swing_count, listed_as, fractional: false, refused: skipped.message };
        }
    };
    const max_whole = maxSwings(false);
    const first = tryWholeCount("planned", () =>
        planned(OutputCyclePlan.create(target, registry, config, max_whole, overrides), "planned", false, max_whole));
    const listed_tried: ListedCount[] = [first];
    const tried: PlannedCount[] = "refused" in first ? [] : [first];
    if (can_back_off && ("refused" in first || !under(first))) {
        for (let count = first.swings - 1; count >= 1; count--) {
            const next = tryWholeCount("backed-off", () => atCount(count, "backed-off"));
            listed_tried.push(next);
            if ("refused" in next) continue;
            tried.push(next);
            if (under(next)) break;
        }
    }
    const main_at = Math.max(0, tried.findIndex(under));
    const main_plan = tried[main_at];
    if (main_plan === undefined) throw first_refusal!;
    const main: PlannedCount = { ...main_plan, listed_as: "main" };
    tried[main_at] = main;
    listed_tried[listed_tried.indexOf(main_plan)] = main;

    // an alternative's count whose cycle the cycle plan refuses is listed with the reason: today its run fails the same way
    const alternative = (swings: number | null, listed_as: WindowCycleListing, is_fractional: boolean, make: () => PlannedCount): ListedCount => {
        try {
            return make();
        } catch (error) {
            return { swings, fractional: is_fractional, listed_as, refused: error instanceof Error ? error.message : String(error) };
        }
    };
    // the lists start from the counts the main run reports: its own where it planned at the first count, the counts of
    // the backoff where it backed off (generateClockWithSwingBackoff, terminalCountForAlternativePlanning)
    const item = { item: target.machine_production_rate.item, counts: target.counts };
    const listed_from = main_plan === first ? outputSwingsOf(main.cycle, registry, item) : main.swings;
    const planned_from = main_plan === first ? listed_from : first.swings;
    const { lower, higher } = swingCountsListed(listed_from, planned_from, forced, main.measure.main_window_cycle.toDecimal(), pass);
    const fractionalAt = (swings: Fraction, count_overrides: typeof overrides) => OutputCyclePlan.create(target, registry, config, swings,
        count_overrides, undefined, true);
    const toggled = alternative(null, "fractional", true, () => {
        const exact = maxSwings(true);
        try {
            return planned(fractionalAt(exact, overrides), "fractional", true, exact);
        } catch (error) {
            const lowered = loweredFractionalSwing(error, forced);
            if (lowered === null) throw error;
            // as the run backs off (generateClockWithSwingBackoff): the first whole count below that the cycle plan accepts
            for (let count = lowered.below ?? 0; count >= 1; count--) {
                let cycle: OutputCyclePlan;
                try {
                    cycle = fractionalAt(fraction(count), { ...overrides, terminal_swing_count: count });
                } catch (lower) {
                    if (lower instanceof FractionalSwingsRefusedError) continue;
                    throw lower;
                }
                if (!cycle.fractional_swings_enabled) throw fractionalSwingsWholeAt(lowered.refusal, count);
                return planned(cycle, "fractional", true, fraction(count));
            }
            throw lowered.refusal;
        }
    });
    const counts: ListedCount[] = [
        ...listed_tried,
        ...higher.map(count => alternative(count, "higher", false, () => atCount(count, "higher"))),
        ...lower.map(count => alternative(count, "lower", false, () => atCount(count, "lower"))),
        toggled,
    ];
    return { per_group: groups.map((_, at) => counts.map(count => choiceOf(count, at))), tried, main, can_back_off,
        listed_from: { swings: listed_from, planned: planned_from } };
}
