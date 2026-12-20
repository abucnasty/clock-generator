import { planningPeriodOf, withPlanningPeriod } from '../../config/planning-period';
import { composedPeriod } from '../../config/setpoint-rate';
import type { Config } from '../../config';
import type { OutputCyclePlan } from '../sequence/cycle/output-cycle';
import { OpenRange } from '../../data-types';
import { Entity, ReadableEntityRegistry } from '../../entities';
import { BlueprintGenerationResult, GenerateClockOptions, GuardedTaker, UnclockedRun, alwaysEnabledByConfig, checkedClock, clockBeltOf, clockOfPlan, fractionalSwingsOf, unclockedRun } from '../plan/unclocked-run';
import { checkTaktPlanningHands, checkedTaktClock, taktOutputHandsApply, TaktOutputHandsError } from '../plan/takt-output-hands';
import { alwaysEnabledInserters, byProductOnlyInserters, fuelOnlyInserters } from '../sequence/unplanned-inserter-clock';
import { disturbanceTrialVerdictOf, isWakeLessLongRunPeriod, runClockOnBuild } from '../trial';
import { dropTieBreak, type DropTieBreak } from '../../config/drop-spacing';
import type { TurnGroup } from '../installation';
import type { AlwaysOnReason } from '../enable-control-router';
import { sharedItemDeadlockRisks } from '../deadlock-risk';
import { rankingWindowCount } from '../search';
import { targetItemOf, targetMachinesOf } from '../sequence/cycle/target-ends';
import { offerCheckedGroupedPart, offerPart, partsWanted, wayEvent } from './coordinated-sources-parts';
import { CodedError, reasonOf, type MakerReason } from '../maker-log';
import { withTickPurpose } from '../tick-ledger';
import { DEFAULT_OPTIONS, FEEDER_OFFSETS_TICKS, MARGIN_SHIFT_TICKS, RoundRobinPollingNotApplicable, TurnWithoutRoom, refuse, roundRobinPollingCycles, roundRobinPollingPlan, roundRobinPollingStructure, shiftedWindows } from './round-robin-polling-plan';
import type { EntityTransferCountMap } from '../sequence/cycle/swing-counts';
import type { RoundRobinPollingOptions, RoundRobinPollingPlan } from './round-robin-polling-plan';

export { MARGIN_SHIFT_TICKS, RoundRobinPollingHandLimitError, RoundRobinPollingNotApplicable, TurnWithoutRoom, drillWindowTicks, heldAtTurn, roomAtTurn, roundRobinPollingCycles, roundRobinPollingPlan } from './round-robin-polling-plan';
export type { RoundRobinPollingComposition, RoundRobinPollingHandLimit, RoundRobinPollingOptions, RoundRobinPollingPlan } from './round-robin-polling-plan';

/**
 * Round-robin polling: each machine is kept below its ingredient block while its takers take turns.
 */
export function roundRobinPollingWindows(
    entity_registry: ReadableEntityRegistry,
    swing_counts: EntityTransferCountMap,
    recipe_lcm: number,
    window_cycle_ticks: number,
    options: RoundRobinPollingOptions = DEFAULT_OPTIONS,
    /** Where the output inserters stand on a shared belt: among groupings that serve the sources equally, the one whose hands fit on the belt */
    drop_tie_break: DropTieBreak | null = null,
): Map<string, OpenRange[]> {
    return roundRobinPollingPlan(entity_registry, swing_counts, recipe_lcm, window_cycle_ticks, options, drop_tie_break).windows;
}

/**
 * Whether the clock holds, and still holds when every group of windows (the inserters and drills that have the same
 * windows) is moved a tick either way with the others where they are: one run of the build on each, from the cold start.
 * A clock that holds at one placement and not next to it is not offered (working rule 3). The reason it is not, or null.
 */
export function holdsWithMargin(plan: UnclockedRun, windows: Map<string, OpenRange[]>, window_cycle_ticks: number): string | null {
    const failure = marginFailureOf(plan, windows, window_cycle_ticks);
    return failure === null ? null : marginText(failure);
}


/** Where a clock does not hold with its margin: as it stands, or with a group of windows moved a tick (the group's windows and the inserters that have them) */
export type MarginFailure = { check: "as_placed" } | { check: "shifted"; shift_ticks: number; windows: string; inserters: string[] };


/** The reason of a margin failure, as a code of the maker log */
export function marginReasonOf(failure: MarginFailure): MakerReason {
    return reasonOf("margin_check", { check: failure.check, shift_ticks: failure.check === "shifted" ? failure.shift_ticks : null,
        group_size: failure.check === "shifted" ? failure.inserters.length : null });
}


/** The sentence a margin failure has in a result */
export function marginText(failure: MarginFailure): string {
    return failure.check === "as_placed" ? "the enable windows do not hold"
        : `the enable windows ${failure.windows} (${failure.inserters.join(", ")}) do not hold ${failure.shift_ticks > 0 ? "+" : ""}${failure.shift_ticks} tick`;
}


/** `holdsWithMargin` with the failure as data: the first group moved a tick that does not hold, or the clock as it stands */
export function marginFailureOf(plan: UnclockedRun, windows: Map<string, OpenRange[]>, window_cycle_ticks: number): MarginFailure | null {
    const swings = fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks);
    const holdsOn = (on: Map<string, OpenRange[]>) =>
        withTickPurpose("margin_check", () => runClockOnBuild(plan.config, on, window_cycle_ticks, plan.logger, swings).stability_check.holds, { claim: true });
    if (!holdsOn(windows)) return { check: "as_placed" };
    const groups = new Map<string, string[]>();
    for (const [id, ranges] of windows) {
        const key = ranges.map(range => `${range.start_inclusive}-${range.end_inclusive}`).join(",");
        groups.set(key, [...(groups.get(key) ?? []), id]);
    }
    for (const [key, ids] of groups) {
        for (const ticks of [-MARGIN_SHIFT_TICKS, MARGIN_SHIFT_TICKS]) {
            const moved = new Map(windows);
            for (const id of ids) moved.set(id, shiftedWindows(windows.get(id)!, ticks, window_cycle_ticks));
            if (!holdsOn(moved)) {
                return { check: "shifted", shift_ticks: ticks, windows: key, inserters: ids };
            }
        }
    }
    return null;
}


/**
 * The ways the windows are placed: a window for every start the limit refuses, for the hands only where a surplus hand
 * would be kept, or for the hands only where a surplus hand would be kept and the extra start would leave the taker busy
 * all window cycle (the guard per taker); each with the feeders of a chain staged or compact. A tie in the ranking of their clocks
 * goes to the first in this order; a way that makes the same windows as one before it is not tried again.
 */
const SEPARATE_TRIES: RoundRobinPollingOptions[] = FEEDER_OFFSETS_TICKS.flatMap(feeder_offset => [
    { surplus_guard: false, feeder_offset, share_windows: false },
    { surplus_guard: true, feeder_offset, share_windows: false },
    { surplus_guard: false, per_taker_guard: true, feeder_offset, share_windows: false },
]);


/** The same ways with the windows of the takers that open together made one */
const SHARED_TRIES: RoundRobinPollingOptions[] = SEPARATE_TRIES.map(way => ({ ...way, share_windows: true }));


/** A way of placing the windows whose clock holds with its margin and from every start phase */
interface HoldingWay {
    way: RoundRobinPollingOptions;
    clock: BlueprintGenerationResult;
    /** The plan of the windows, and the takers left open with them: what the per-hand variant is made from */
    planned: RoundRobinPollingPlan;
    left_open: ReadonlyMap<string, AlwaysOnReason>;
}


/** What a grouped hands clock with guarded takers was made from, for its per-hand variant (`perHandWindowsClock`) */
interface PerHandSource {
    made: UnclockedRun;
    options: GenerateClockOptions;
    planned: RoundRobinPollingPlan;
    left_open: ReadonlyMap<string, AlwaysOnReason>;
}


/**
 * The clocks of the grouped hands with guarded takers, by the windows object of the result (spreads of a result keep it), and what
 * each was made from: the variant is made on the plan and with the options of its clock, not on a plan made again. No serialized field.
 */
const per_hand_sources = new WeakMap<object, PerHandSource>();


/**
 * Of the clocks of the ways that hold, the one the selection ranks first (`combineClockAlternativeRuns`): one that gets
 * back from every backpressure loss, then one whose losses could not be tried, then the others; among those the fewest
 * wake-ups a minute, then the fewest windows, then the first tried. The losses are tried in that order, and only until
 * one gets back. On a build with a deadlock risk they do not decide (`rankingOf`) and are not tried. Shared windows are
 * kept only where they get back or could not be tried: null where none is.
 */
export function roundRobinPollingClockRank(entity_registry: Pick<ReadableEntityRegistry, "getAll">, clock: BlueprintGenerationResult): [number, number] {
    const wake_ups = clock.stability_check.as_built?.wake_ups?.wake_ups_per_minute;
    const windows = entity_registry.getAll().filter(Entity.isInserter)
        .reduce((sum, inserter) => sum + (clock.clock_windows[inserter.entity_id.id]?.length ?? 0), 0);
    // to a thousandth, as the selection counts them
    return [wake_ups === undefined ? Number.MAX_SAFE_INTEGER : Math.round(wake_ups * 1000), rankingWindowCount(windows, clock.clock_windows, clock.loop_windows)];
}


function bestHolding(made: UnclockedRun, holding: HoldingWay[], shared: boolean): HoldingWay | null {
    const entity_registry = made.run.entity_registry;
    const ranked = holding.map((held, index) => ({ held, index, rank: roundRobinPollingClockRank(entity_registry, held.clock) }))
        .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.index - b.index)
        .map(it => it.held);
    if (!shared && sharedItemDeadlockRisks(entity_registry).length > 0) return ranked[0] ?? null;
    let untried: HoldingWay | null = null;
    for (const held of ranked) {
        const { disturbance_trial } = disturbanceTrialVerdictOf(made.config, held.clock, made.logger);
        if (disturbance_trial?.survives === true) return held;
        wayEvent(`${wayName(held.way)}${held.way.share_windows ? ", shared" : ""}`, held.clock.simulation_duration.ticks, "dropped",
            reasonOf("loss_trial_one_copy", { tried: disturbance_trial !== null }));
        if (disturbance_trial === null) untried ??= held;
    }
    return untried ?? (shared ? null : ranked[0] ?? null);
}


/**
 * Offers the clock of a way to the per-branch clock as a part (coordinated-sources-parts.ts), whether it holds or not, and the per-hand
 * shape of its windows where it guards takers of more than one hand (`perHandWindows`), whose own count the composition makes.
 * Nothing where no part is wanted.
 */
export function offerWay(name: string, clock: BlueprintGenerationResult, guarded: readonly GuardedTaker[], checked_grouped_replan = false): void {
    if (!partsWanted()) return;
    const window_cycle_ticks = clock.simulation_duration.ticks;
    const always_on = clock.always_on_reasons;
    const offer = checked_grouped_replan ? offerCheckedGroupedPart : offerPart;
    offer({ name, window_cycle_ticks, windows: clock.clock_windows, counted: clock.stability_check.as_built?.wake_ups !== undefined,
        ...(always_on !== undefined && { always_on }) });
    const split = guarded.filter(taker => taker.hands > 1 && clock.clock_windows[taker.inserter_id] !== undefined);
    if (split.length === 0) return;
    const windows = { ...clock.clock_windows };
    for (const taker of split) {
        windows[taker.inserter_id] = Array.from({ length: taker.hands }, (_, j) => (taker.start + j * taker.cycle_ticks) % window_cycle_ticks)
            .sort((a, b) => a - b).map(tick => ({ start: tick, end: tick }));
    }
    offerPart({ name: `${name}, per hand`, window_cycle_ticks, windows, ...(always_on !== undefined && { always_on }) });
}


/** How a way is named in the planning log */
function wayName(way: RoundRobinPollingOptions): string {
    const guard = way.surplus_guard ? " with the surplus guard"
        : way.per_taker_guard !== true ? ""
        : ` with the surplus guard per taker${way.unguarded_sinks === undefined ? "" : ", the takers into the target machines unguarded"}`;
    return `${way.feeder_offset === FEEDER_OFFSETS_TICKS[0] ? "staged" : "compact"}${guard}`;
}


/**
 * The clock of the windows as the generator exports it, checked as a clock with windows of its own is (the clock-only runs
 * from the start phases and the long run): it holds when that check does
 */
export function finishedClock(
    made: UnclockedRun,
    windows: Map<string, OpenRange[]>,
    turns: TurnGroup[],
    options: GenerateClockOptions,
    /** The takers busy the whole window cycle, which the windows leave out */
    left_open: ReadonlyMap<string, AlwaysOnReason>,
    /** A constructed schedule's margins belong to its windows, never to the planning history's windows. */
    constructed?: Pick<BlueprintGenerationResult, "random_margins">,
    /** How far the clock-only check goes, and who is given it (see checkedClock); the whole check by default */
    check: Pick<NonNullable<Parameters<typeof checkedClock>[4]>, "through" | "onAsBuilt"> & { takt_hands?: boolean } = {},
): BlueprintGenerationResult {
    // the windows carry the room for one hand themselves (see roundRobinPollingWindows); the clock names the belt they are made for
    const exported = clockOfPlan(made, { ...options, lane_hand_room: "always" });
    const belt = clockBeltOf(made.config, made.run.entity_registry, windows);
    const named = { ...exported, ...(constructed === undefined ? {} : { random_margins: constructed.random_margins }), belt, turns };
    const { takt_hands, ...extras } = check;
    const finish = takt_hands === true ? checkedTaktClock : checkedClock;
    const result = finish(made, named, windows, { ...options, verify_as_built: true }, { left_open, ...extras });
    // the check of the plan's run is the same object for every clock made from the plan, and the next clock's check
    // overwrites it: this clock keeps a copy of its own
    return { ...result, stability_check: { ...result.stability_check, holds: result.stability_check.as_built?.holds ?? false } };
}


/**
 * The refusals of `roundRobinPollingClock` that come before it checks anything, in its order: inserters outside the plan,
 * then a fractional window cycle of the plan its windows are made on. Returns that plan (made again for the cycles of
 * `roundRobinPollingCycles` where those are not the plan's own and the config does not set them); throws
 * RoundRobinPollingNotApplicable where the rule refuses the build.
 */
function roundRobinPollingPlanRun(plan: UnclockedRun, options: GenerateClockOptions): UnclockedRun {
    if (plan.run.always_enabled_by_config.size > 0 || plan.run.inserter_clocks.size > 0 || alwaysEnabledInserters(plan.run.entity_registry).length > 0) {
        refuse("the build has inserters outside the plan");
    }
    let made = plan;
    const cycles = roundRobinPollingCycles(plan.run.entity_registry, plan.run.swing_counts, undefined, plan.run.output_cycle_plan.production_rate.exact_setpoint);
    if (cycles !== null && planningPeriodOf(plan.config) === undefined && cycles !== plan.run.recipe_lcm) {
        try {
            const replanned = withPlanningPeriod(plan.config, cycles);
            made = unclockedRun(replanned, options);
        } catch (error) {
            // This repeat belongs to the grouped windows. Other makers can still use the original plan.
            if (!(error instanceof CodedError) || error.reason.code !== "output_share_limit") throw error;
            refuse(error.message);
        }
    }
    const { duration } = made.run;
    if (duration.exact_ticks && duration.exact_ticks.denominator !== 1) refuse(`not offered on a fractional window cycle (${duration.ticks} ticks)`);
    return made;
}


/**
 * Whether the build has inserters the plan of Round-Robin Polling leaves out, so that `roundRobinPollingPlanRun` refuses it:
 * those the config sets always enabled, those that are always enabled by what they do, and those that get a clock of their own
 * outside the plan (fuel only, a by-product only: `unplannedInserterClocks` gives every one of them a clock where the config
 * sets none always enabled). Arithmetic on the entities only.
 */
export function hasInsertersOutsideRoundRobinPlan(config: Config, entity_registry: ReadableEntityRegistry): boolean {
    return alwaysEnabledByConfig(config).size > 0 || alwaysEnabledInserters(entity_registry).length > 0
        || fuelOnlyInserters(entity_registry).length > 0 || byProductOnlyInserters(entity_registry).length > 0;
}


/**
 * Whether Round-Robin Polling could make this cycle on a shorter whole window cycle than `effective_lcm` cycles give: the
 * cycles of `roundRobinPollingCycles` where the config sets no lcm, on a whole window cycle the long run counts wake-ups of,
 * on a build whose sources, sinks and hands it does not refuse (`roundRobinPollingStructure`, without the hand limit, which
 * the windows it would make decide). False where it refuses before that; arithmetic only, nothing is planned or run.
 * Throws what the arithmetic throws, other than a refusal of the rule.
 */
export function canRoundRobinPollingShorten(config: Config, entity_registry: ReadableEntityRegistry, cycle: OutputCyclePlan, effective_lcm: number): boolean {
    if (planningPeriodOf(config) !== undefined || hasInsertersOutsideRoundRobinPlan(config, entity_registry)) return false;
    const exact = cycle.production_rate.exact_setpoint;
    const rr_cycles = roundRobinPollingCycles(entity_registry, cycle.entity_transfer_map, undefined, exact);
    if (rr_cycles === null || rr_cycles === effective_lcm) return false;
    const rr_period = composedPeriod(cycle.total_duration_ticks, rr_cycles, exact);
    if (rr_period.get_denominator !== 1 || isWakeLessLongRunPeriod(rr_period.toDecimal())) return false;
    const transfers = new Map(Array.from(cycle.entity_transfer_map.entries(), ([entity_id, transfer]) => [entity_id.id, transfer] as const));
    const entities = entity_registry.getAll();
    const drills = entities.filter(Entity.isDrill);
    let chained: boolean;
    try {
        ({ chained } = roundRobinPollingStructure(entity_registry, transfers, rr_cycles, entities.filter(Entity.isInserter), drills, undefined, false));
    } catch (error) {
        if (error instanceof RoundRobinPollingNotApplicable) return false;
        throw error;
    }
    // a chain of machines with drills, and a drill outside the plan's hands, are refused when the windows are made
    if (chained && drills.length > 0) return false;
    if (!chained && drills.some(drill => !transfers.has(drill.entity_id.id))) return false;
    return true;
}


/**
 * Whether `roundRobinPollingClock` refuses the plan before it checks any clock (`roundRobinPollingPlanRun`), so that it
 * returns null. Runs at most the planning run of the refusal, never a check, and logs nothing of its own.
 */
export function roundRobinPollingRefusedBeforeAnyCheck(plan: UnclockedRun, options: GenerateClockOptions = {}): boolean {
    try {
        roundRobinPollingPlanRun(plan, options);
        return false;
    } catch (error) {
        if (error instanceof RoundRobinPollingNotApplicable) return true;
        throw error;
    }
}


/**
 * The clock of a plan with the windows of roundRobinPollingWindows, checked as a clock with windows of its own is: by the
 * clock-only runs from the start phases and the long run, and by the margin of `holdsWithMargin`. The plan is made again
 * for the cycles of `roundRobinPollingCycles` where those are not its own and the config does not set them. The windows are
 * made in every way of SEPARATE_TRIES, or of SHARED_TRIES where `options.shared_windows` asks for the windows to be
 * shared (those that make the same windows are one; a way with the guard per taker that holds and does not get back from a
 * loss is made once more, next, with the takers into the machines the target is counted at unguarded), and of those that hold
 * with their margin and from every start
 * phase the clock is the one `bestHolding` ranks first; where none holds from every start, the first that holds with its
 * margin. Null where the rule does not apply to the build. The Takt fallback checks its planning reference and the
 * final grouped windows against the item allowance. The final grouped windows have their own hold check.
 */
export function roundRobinPollingClock(
    plan: UnclockedRun,
    options: GenerateClockOptions = {},
    rejected_reference?: TaktOutputHandsError,
): BlueprintGenerationResult | null {
    let made = plan;
    let finished: BlueprintGenerationResult | null = null;
    let kept: HoldingWay | null = null;
    const holding: HoldingWay[] = [];
    const reasons: string[] = [];
    try {
        made = roundRobinPollingPlanRun(plan, options);
        const takt_hands = options.takt_window_room !== undefined && taktOutputHandsApply(made);
        if (takt_hands) {
            if (made === plan && rejected_reference !== undefined) throw rejected_reference;
            checkTaktPlanningHands(made);
        }
        const { entity_registry, swing_counts, recipe_lcm, duration } = made.run;
        const tried = new Set<string>();
        const drops = dropTieBreak(made.config, duration.ticks);
        const losses_decide = options.shared_windows === true || sharedItemDeadlockRisks(entity_registry).length === 0;
        const target_machines = new Set(targetMachinesOf(targetItemOf(made.config.setpoint), entity_registry)
            .map(machine => machine.entity_id.id));
        const ways = [...(options.shared_windows === true ? SHARED_TRIES : SEPARATE_TRIES)];
        for (let index = 0; index < ways.length; index++) {
            const way = ways[index];
            let planned: RoundRobinPollingPlan;
            try {
                planned = roundRobinPollingPlan(entity_registry, swing_counts, recipe_lcm, duration.ticks,
                    way, drops, undefined, line => plan.logger.log(`Round-Robin Polling: ${line}`));
            } catch (error) {
                // a turn without room is this way's: another way may place the turns with room
                if (!(error instanceof TurnWithoutRoom)) throw error;
                reasons.push(error.message);
                continue;
            }
            const { windows, turns, busy } = planned;
            const left_open = new Map<string, AlwaysOnReason>(busy.map(id => [id, { kind: "full-duty-cycle", window_cycle_ticks: duration.ticks }]));
            const key = JSON.stringify(Array.from(windows, ([id, ranges]) => [id, ranges.map(range => [range.start_inclusive, range.end_inclusive])]));
            if (tried.has(key)) continue;
            tried.add(key);
            const unmoved = marginFailureOf(made, windows, duration.ticks);
            if (unmoved !== null) {
                wayEvent(`${wayName(way)}${way.share_windows ? ", shared" : ""}`, duration.ticks, "refused", marginReasonOf(unmoved));
                reasons.push(marginText(unmoved));
                continue;
            }
            // the margin runs start from the cold start only: the clock has to hold from the other start phases too
            let clock_of_windows: BlueprintGenerationResult;
            try {
                clock_of_windows = finishedClock(made, windows, turns, options, left_open, undefined, { takt_hands });
            } catch (error) {
                if (!(error instanceof TaktOutputHandsError)) throw error;
                wayEvent(wayName(way), duration.ticks, "refused", error.reason);
                reasons.push(error.message);
                continue;
            }
            offerWay(`${wayName(way)}${way.share_windows ? ", shared" : ""}`, clock_of_windows, planned.guarded, takt_hands && made !== plan);
            if (clock_of_windows.stability_check.holds) {
                holding.push({ way, clock: clock_of_windows, planned, left_open });
                // the guard per taker that holds and does not get back from a loss is remade once, right after it, with the takers into
                // the machines the target is counted at enabled as before; no other remake and no search (DESIGN 3.1, R-busy)
                if (way.per_taker_guard === true && way.unguarded_sinks === undefined && losses_decide
                    && disturbanceTrialVerdictOf(made.config, clock_of_windows, made.logger).disturbance_trial?.survives === false) {
                    ways.splice(index + 1, 0, { ...way, unguarded_sinks: target_machines });
                }
                continue;
            }
            reasons.push(`the ${way.share_windows ? "shared " : ""}enable windows ${key} do not hold from every start`);
            // shared windows are kept only if they hold
            if (!way.share_windows) finished ??= clock_of_windows;
        }
        if (holding.length > 0) {
            const best = bestHolding(made, holding, options.shared_windows === true);
            plan.logger.log(`Round-Robin Polling: ${holding.map(it => `${wayName(it.way)} holds at ${it.clock.stability_check.as_built?.wake_ups?.wake_ups_per_minute ?? "?"} wakeups a minute`).join(", ")}; `
                + (best === null ? "none goes back to its rate by itself after every supply stop and output blockage" : `kept ${wayName(best.way)}`));
            kept = best;
            finished = best?.clock ?? finished;
            if (finished === null) reasons.push("no shared enable windows that hold let the clock go back to its rate by itself after every supply stop and output blockage");
        }
        if (finished === null) refuse(reasons.join("; "));
    } catch (error) {
        if (error instanceof RoundRobinPollingNotApplicable) {
            plan.logger.log(`Round-Robin Polling does not apply: ${error.message}`);
            return null;
        }
        throw error;
    }
    const guarded_takers = options.shared_windows === true ? [] : kept?.planned.guarded ?? [];
    const result: BlueprintGenerationResult = { ...finished!, round_robin_polling: { shared_windows: options.shared_windows === true,
        ...(kept?.planned.hands_rounded_up === true && { harmonic_window_cycle: true as const }),
        ...(guarded_takers.length > 0 && { guarded_takers }) } };
    if (guarded_takers.length > 0) per_hand_sources.set(result.clock_windows, { made, options, planned: kept!.planned, left_open: kept!.left_open });
    return result;
}


/**
 * The windows of a grouped hands clock with each guarded taker's one span (`guarded_takers`) split into a window of one tick at
 * each pick, `start + j x cycle` for j = 0 to hands - 1 (DESIGN 3.1, R-busy, the per-hand shape); every other window as it is. A
 * taker of one hand has nothing to split: its window of two ticks stays.
 */
export function perHandWindows(windows: ReadonlyMap<string, OpenRange[]>, guarded: readonly GuardedTaker[], window_cycle_ticks: number): Map<string, OpenRange[]> {
    const split = new Map(windows);
    for (const taker of guarded.filter(it => it.hands > 1)) {
        const ticks = Array.from({ length: taker.hands }, (_, j) => (taker.start + j * taker.cycle_ticks) % window_cycle_ticks).sort((a, b) => a - b);
        split.set(taker.inserter_id, ticks.map(tick => OpenRange.from(tick, tick)));
    }
    return split;
}


/**
 * The per-hand variant of a grouped hands clock with guarded takers (`perHandWindows`), on the plan and with the options its clock
 * was made with, checked as the clock is: the margin of `holdsWithMargin`, then the clock-only runs from the start phases and the
 * long run. Null for a clock with no guarded taker of more than one hand, or not made by `roundRobinPollingClock` here; throws where the
 * windows do not hold with their margin.
 */
export function perHandWindowsClock(clock: BlueprintGenerationResult): BlueprintGenerationResult | null {
    const source = per_hand_sources.get(clock.clock_windows);
    const guarded = clock.round_robin_polling?.guarded_takers;
    if (source === undefined || guarded === undefined || !guarded.some(it => it.hands > 1)) return null;
    const { made, options, planned, left_open } = source;
    const window_cycle_ticks = made.run.duration.ticks;
    const windows = perHandWindows(planned.windows, guarded, window_cycle_ticks);
    const unmoved = holdsWithMargin(made, windows, window_cycle_ticks);
    if (unmoved !== null) throw new RoundRobinPollingNotApplicable(`the per-hand enable windows: ${unmoved}`);
    const per_hand = finishedClock(made, windows, planned.turns, options, left_open, undefined,
        { takt_hands: options.takt_window_room !== undefined && options.shared_windows !== true });
    made.logger.log(`Round-Robin Polling, one enable window a swing: ${per_hand.stability_check.holds ? "holds" : "does not hold"} at `
        + `${per_hand.stability_check.as_built?.wake_ups?.wake_ups_per_minute ?? "?"} wakeups a minute`);
    return { ...per_hand, round_robin_polling: { shared_windows: false, ...(planned.hands_rounded_up && { harmonic_window_cycle: true as const }) } };
}
