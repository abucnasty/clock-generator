import { planningPeriodOf, type PlanningConfig } from "../../config/planning-period";
import { sameItem } from "../../data/item-ref";
import assert from "../../common/assert";
import { default_logger } from "../../common/logger";
import type { Config } from "../../config";
import { OpenRange } from "../../data-types";
import { Entity } from "../../entities";
import type { AlwaysOnReason } from "../enable-control-router";
import { reasonOfError } from "../maker-log";
import { ClockWindowCycleLimitError } from "../plan/clock-window-cycle-limit";
import { withRoomForRandomAmounts } from "../plan/unclocked-run";
import { unclockedRun } from "../plan/unclocked-run-build";
import { withInserterClocks } from "../plan/unclocked-run-helpers";
import { type BlueprintGenerationResult, type GenerateClockOptions } from "../plan/unclocked-run-types";
import { primitive_recovery_rows, type PrimitiveRoundRobinPollingAttemptReport, type PrimitiveRoundRobinPollingPolicy } from "../round-robin-polling-primitive-policy";
import { plannedTerminalSwingCount } from "../sequence/cycle/output-cycle";
import { EntityTransferCountMap, outputPathOf } from "../sequence/cycle/swing-counts";
import { unplannedInserterClocks } from "../sequence/unplanned-inserter-clock";
import { CLOCK_STARTS } from "../start-dependence";
import { TargetProductionRate } from "../target-production-rate";
import { disturbanceTrialVerdictOf, clockVerificationSignature, startDependenceVerdictOf } from "../trial";
import { canonicalVerificationJson } from "../verification-signature";
import { finishedClock, roundRobinPollingClockRank, holdsWithMargin, offerWay } from "./round-robin-polling";
import { roundRobinPollingPlan, RoundRobinPollingNotApplicable, type RoundRobinPollingHandLimit } from "./round-robin-polling-plan";
import { constructPrimitiveRoundRobinPolling } from "./round-robin-polling-primitive";

export interface VerifiedPrimitiveRoundRobinPollingResult {
    clock: BlueprintGenerationResult | null;
    report: PrimitiveRoundRobinPollingAttemptReport;
    hand_limit?: RoundRobinPollingHandLimit;
}

/** Only the reviewed default policy: explicit caller alternatives keep their established semantics. */
export function primitiveRoundRobinPollingOptionsSupported(config: Config, options: GenerateClockOptions): boolean {
    return options.verify_as_built === true && options.shared_windows !== true
        && options.lane_hand_room !== "never" && options.fuel_hand_room !== true
        && config.overrides?.derive_clock_windows !== true && planningPeriodOf(config) === undefined
        && config.overrides?.terminal_swing_count === undefined && options.fractional_swings !== true
        && config.setpoint.counts !== "destroyed";
}

/**
 * Assess a pure AUTO construction using an authentic derived UnclockedRun. No user config or accepted physical controls
 * are inferred from that planning run. Failure is evidence for fallback, never a fabricated simulation verdict.
 */
export function verifiedPrimitiveRoundRobinPollingClock(
    config: Config, options: GenerateClockOptions, requested_terminal_swing_count: number,
    trigger: PrimitiveRoundRobinPollingPolicy["trigger"] = "initial-period-limit",
): VerifiedPrimitiveRoundRobinPollingResult {
    const report: PrimitiveRoundRobinPollingAttemptReport = { strategy: "primitive-grouped", eligibility: "separate-windows-only",
        outcome: "inapplicable", attempts: [] };
    const refused = (reason: string): VerifiedPrimitiveRoundRobinPollingResult => ({ clock: null, report: { ...report, reason } });
    if (!primitiveRoundRobinPollingOptionsSupported(config, options)) return refused("the caller's scheduling options are outside the primitive separate enable window policy");
    let construction;
    try { construction = constructPrimitiveRoundRobinPolling(config); }
    catch (error) {
        if (error instanceof RoundRobinPollingNotApplicable || error instanceof ClockWindowCycleLimitError
            || (error instanceof Error && reasonOfError(error).code === "output_share_limit")) return refused(error.message);
        throw error;
    }
    const separate = construction.attempts.filter(attempt => !attempt.options.share_windows);
    const ways = separate.filter(attempt => attempt.result.kind === "constructed");
    if (ways.length === 0) {
        const refusals = separate.map(attempt => attempt.result).filter(result => result.kind === "refused");
        const result = refused(refusals.map(refusal => refusal.reason).filter(Boolean).join("; ") || "no separate grouped construction applies");
        const hand_limit = refusals[0]?.hand_limit;
        if (hand_limit !== undefined && refusals.every(({ hand_limit: other }) => other?.inserter === hand_limit.inserter
            && other.machine === hand_limit.machine && other.hands_required === hand_limit.hands_required && other.hands_fit === hand_limit.hands_fit)) {
            return { ...result, hand_limit };
        }
        return result;
    }
    const logger = options.logger ?? default_logger;
    const detail = options.onProgressDetail;
    detail?.("Preparing primitive grouped verification context");
    // This derived policy is internal. Original AUTO intent and every physical field remain untouched.
    const derived: PlanningConfig = { ...config, overrides: { ...config.overrides,
        terminal_swing_count: construction.terminal_swing_count, lcm: construction.grouped_cycles } };
    let made;
    try { made = unclockedRun(derived, options); }
    catch (error) {
        if (error instanceof Error && reasonOfError(error).code === "output_share_limit") return refused(error.message);
        throw error;
    }
    const { run } = made;
    assert(plannedTerminalSwingCount(run.output_cycle_plan) === construction.terminal_swing_count, "primitive planner count changed");
    assert(run.duration.ticks === construction.window_cycle_ticks && run.recipe_lcm === construction.grouped_cycles, "primitive window cycle time/output cycles changed");
    const transfer_plan = EntityTransferCountMap.serialize(run.swing_counts, undefined, run.output_cycle_plan.production_rate.exact_setpoint);
    assert(canonicalVerificationJson(transfer_plan) === canonicalVerificationJson(construction.transfer_plan), "primitive transfer facts changed");
    const registry = run.entity_registry;
    const clocks = unplannedInserterClocks(registry, construction.window_cycle_ticks);
    const retained = Object.fromEntries([...clocks].map(([id, clock]) => [id, { kind: clock.kind, modulus: clock.modulus,
        own_clock: clock.own_clock === true, window: { start: clock.window.start_inclusive, end: clock.window.end_inclusive } }]));
    assert(canonicalVerificationJson(retained) === canonicalVerificationJson(construction.retained_clocks), "primitive by-product controls changed");
    const target = TargetProductionRate.fromConfig(config.setpoint);
    const output_paths = registry.getAll().filter(Entity.isMachine)
        .filter(machine => sameItem(machine.output.item_name, target.machine_production_rate.item)).map(machine => outputPathOf(machine, registry));
    const finals = [...new Set(output_paths.flatMap(path => path.container === null ? path.feeders : path.takers).map(it => it.entity_id.id))];
    assert(canonicalVerificationJson(finals) === canonicalVerificationJson(construction.final_output_inserter_ids), "primitive final-output identities changed");
    const direct_sources = new Map<string, string[]>();
    for (const edge of construction.direct_dependencies) direct_sources.set(edge.target, [...(direct_sources.get(edge.target) ?? []), edge.source]);
    const seen = new Set<string>();
    const holding: BlueprintGenerationResult[] = [];
    report.outcome = "failed";
    let held_without_room: number | undefined;
    for (const attempt of ways) {
        if (attempt.result.kind !== "constructed") continue;
        // the ways with room for one more output swing only where no other way holds
        if (attempt.options.output_room === true) {
            held_without_room ??= holding.length;
            if (held_without_room > 0) break;
        }
        const built = attempt.result;
        const grouped = roundRobinPollingPlan(registry, run.swing_counts, run.recipe_lcm, run.duration.ticks,
            attempt.options, null, { output_paths, direct_sources, retained_clocks: clocks });
        const serialize = (windows: Map<string, OpenRange[]>) => Object.fromEntries([...windows].map(([id, ranges]) =>
            [id, ranges.map(range => ({ start: range.start_inclusive, end: range.end_inclusive }))]));
        assert(canonicalVerificationJson(serialize(grouped.windows)) === canonicalVerificationJson(built.planned_windows), "primitive reconstructed enable windows changed");
        assert(canonicalVerificationJson(grouped.busy) === canonicalVerificationJson(built.busy), "primitive busy dispositions changed");
        const room = withRoomForRandomAmounts(made, grouped.windows);
        const windows = room.windows;
        const key = canonicalVerificationJson({ windows: serialize(windows), retained, busy: built.busy });
        if (seen.has(key)) continue;
        seen.add(key);
        const event: PrimitiveRoundRobinPollingAttemptReport["attempts"][number] = { construction_key: key, stage: "margin" };
        report.attempts.push(event);
        detail?.(`Checking primitive grouped margins ${report.attempts.length}`);
        const margin = holdsWithMargin(made, windows, construction.window_cycle_ticks);
        if (margin !== null) { event.reason = margin; continue; }
        event.stage = "as-built";
        const left_open = new Map<string, AlwaysOnReason>(built.busy.map(id => [id, { kind: "full-duty-cycle", window_cycle_ticks: construction.window_cycle_ticks }]));
        let result = finishedClock(made, windows, grouped.turns, { ...options, loop_windows: false }, left_open, room);
        offerWay(`primitive ${attempt.options.feeder_offset === 1 ? "compact" : "staged"}${attempt.options.surplus_guard === true ? " with the surplus guard" : ""}`, result, grouped.guarded);
        const policy: PrimitiveRoundRobinPollingPolicy = { strategy: "primitive-grouped", trigger,
            requested_terminal_swing_count, terminal_swing_count: construction.terminal_swing_count, grouped_cycles: construction.grouped_cycles,
            construction_key: key, options: { ...attempt.options, share_windows: false }, loop_refinement: false };
        result = { ...result, round_robin_polling: { shared_windows: false }, primitive_round_robin_polling: policy };
        assert(canonicalVerificationJson(result.clock_windows) === canonicalVerificationJson(serialize(withInserterClocks(windows, clocks, construction.window_cycle_ticks))), "primitive blueprint controls changed");
        assert(canonicalVerificationJson(result.unplanned_inserter_clocks ?? {}) === canonicalVerificationJson(construction.retained_clocks), "primitive blueprint by-product controls changed");
        for (const inserter of construction.inserters) assert(result.clock_windows[inserter.id]?.length
            || result.unplanned_inserter_clocks?.[inserter.id] !== undefined
            || (built.busy.includes(inserter.id) && result.always_on_reasons?.[inserter.id]?.kind === "full-duty-cycle"), `primitive control missing: ${inserter.id}`);
        for (const drill of registry.getAll().filter(Entity.isDrill)) assert(result.clock_windows[drill.entity_id.id]?.length
            || (built.busy.includes(drill.entity_id.id) && result.always_on_reasons?.[drill.entity_id.id]?.kind === "full-duty-cycle"), `primitive drill control missing: ${drill.entity_id.id}`);
        if (!result.stability_check.as_built?.holds || !result.stability_check.holds) { event.reason = "the as-built check did not hold"; continue; }
        if (result.stability_check.as_built.long_run_proven === undefined) { event.reason = "the as-built long-run check was unavailable"; continue; }
        event.stage = "recovery";
        detail?.(`Checking primitive grouped recovery ${report.attempts.length}`);
        const loss = disturbanceTrialVerdictOf(derived, result, logger, detail, "throw");
        if (loss.disturbance_trial?.survives !== true || (loss.disturbance_trial.not_tried?.length ?? 0) !== 0) {
            event.reason = loss.disturbance_trial_not_tried ?? "recovery was unsuccessful or incomplete"; continue;
        }
        event.stage = "starts";
        const starts = config.overrides?.check_start_dependence === true
            ? startDependenceVerdictOf(derived, result, true, logger, detail, "throw") : null;
        if (config.overrides?.check_start_dependence === true && (starts === null || starts.verdict !== "stable"
            || starts.starts.length !== CLOCK_STARTS.length || CLOCK_STARTS.some(start => !starts.starts.some(outcome => outcome.id === start.id && outcome.reaches_target)))) {
            event.reason = "the requested starts were unsuccessful or incomplete"; continue;
        }
        policy.verification = { signature: clockVerificationSignature(derived, result), disturbance_trial: loss.disturbance_trial, start_dependence: starts,
            [primitive_recovery_rows]: loss.recovery_proof_rows };
        event.stage = "accepted";
        holding.push(result);
    }
    // Same objective and stable-order tie break as ordinary grouped selection, within the eligible assessed set.
    const ordered = holding.map((clock, index) => ({ clock, index, rank: roundRobinPollingClockRank(registry, clock) }))
        .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.index - b.index);
    if (ordered.length === 0) return { clock: null, report };
    return { clock: ordered[0].clock, report: { ...report, outcome: "accepted" } };
}
