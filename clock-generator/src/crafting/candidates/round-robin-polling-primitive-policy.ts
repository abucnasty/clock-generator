import type { RecoveryProof } from "../assessment";
import { planningPeriodOf, type PlanningConfig } from "../../config/planning-period";
import type { DisturbanceTrialVerdict } from "../trial/disturbance-trial";
import type { StartDependence } from "../trial/start-dependence";
import type { Config } from "../../config";
import { plannedTerminalSwingCount } from "../sequence/cycle/output-cycle";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";

/** Only the actual primitive primary may seed this internal, serializable secondary count policy. */
export interface SecondaryPlanningCount {
    source: "primitive-primary";
    terminal_swing_count: number;
}

/** Each secondary retains its own final plan's count and LCM, never the primitive's completed verification. */
export interface SecondaryPlanningProvenance extends Omit<SecondaryPlanningCount, "source"> {
    /** `doubled-period`: a clock planned on twice the window cycle of its hands (doubled-period.ts), whose checks need that period too */
    source: SecondaryPlanningCount["source"] | "doubled-period";
    effective_lcm: number;
}

/** A newly introduced provenance bug is not an ordinary unsupported candidate. */
export class SecondaryPlanningInvariantError extends Error {
    constructor(message: string) { super(message); this.name = "SecondaryPlanningInvariantError"; }
}

export function secondaryPlanningCountOf(config: Config, context: { secondary_planning?: SecondaryPlanningCount }): SecondaryPlanningCount | undefined {
    // A stale context cannot replace an explicit caller policy. Internal family overrides are applied afterwards.
    const policy = config.overrides?.terminal_swing_count === undefined && planningPeriodOf(config) === undefined
        && config.setpoint.counts !== "destroyed"
        ? context.secondary_planning : undefined;
    if (policy !== undefined && (policy.source !== "primitive-primary" || !Number.isFinite(policy.terminal_swing_count) || policy.terminal_swing_count <= 0)) {
        throw new SecondaryPlanningInvariantError("secondary context has no valid derived count");
    }
    return policy;
}

export function withSecondaryPlanningProvenance<T extends BlueprintGenerationResult>(result: T, source: SecondaryPlanningProvenance["source"] = "primitive-primary"): T {
    const count = plannedTerminalSwingCount(result.output_cycle_plan);
    if (count === undefined || !Number.isFinite(count) || count <= 0) throw new SecondaryPlanningInvariantError("secondary result has no actual planner count");
    if (!Number.isFinite(result.used_lcm) || result.used_lcm <= 0) throw new SecondaryPlanningInvariantError("secondary result has no actual LCM");
    if (result.primitive_round_robin_polling !== undefined) throw new SecondaryPlanningInvariantError("a secondary result cannot borrow primitive verification");
    return { ...result, secondary_planning: { source, terminal_swing_count: count, effective_lcm: result.used_lcm } };
}

/** Recovery observations travel with the verification without changing its serialized verdict. */
export const primitive_recovery_rows = Symbol("primitive recovery rows");

/** Derived scheduling policy, distinct from user overrides and legacy final-taker aggregate counts. */
export interface PrimitiveRoundRobinPollingPolicy {
    strategy: "primitive-grouped";
    /** Tried because the first plan's window cycle is too long, or because no planned count held */
    trigger: "initial-period-limit" | "no-count-holds";
    requested_terminal_swing_count: number;
    terminal_swing_count: number;
    grouped_cycles: number;
    construction_key: string;
    options: { share_windows: false; feeder_offset: number; surplus_guard: boolean; output_room?: boolean };
    /** Optional loop refinement cannot change a composition after its margin gate. */
    loop_refinement: false;
    /** Only the exact assessed composition may reuse these completed checks. */
    verification?: {
        signature: string;
        disturbance_trial: DisturbanceTrialVerdict;
        start_dependence: StartDependence | null;
        [primitive_recovery_rows]?: readonly RecoveryProof[];
    };
}

export interface PrimitiveRoundRobinPollingAttemptReport {
    strategy: "primitive-grouped";
    eligibility: "separate-windows-only";
    outcome: "accepted" | "inapplicable" | "failed";
    reason?: string;
    attempts: { construction_key: string; stage: "margin" | "as-built" | "recovery" | "starts" | "accepted"; reason?: string }[];
}

/** Preserve the historical reporting alias; only the new policy supplies a different verification unit. */
interface VerificationPlanningResult {
    used_terminal_swing_count: number;
    output_cycle_plan?: BlueprintGenerationResult["output_cycle_plan"];
    primitive_round_robin_polling?: PrimitiveRoundRobinPollingPolicy;
    secondary_planning?: SecondaryPlanningProvenance;
}

export function verificationTerminalCountOf(result: VerificationPlanningResult): number {
    return result.primitive_round_robin_polling?.terminal_swing_count ?? result.secondary_planning?.terminal_swing_count ?? result.used_terminal_swing_count;
}

/**
 * The output swings that a check of a clock sets, for its overrides: `count`, or nothing where the clock was planned on a count that
 * is not whole (Euclidean Swings), of which `count` is the rounding. The plan of the check finds that count again, so the check has
 * to plan with fractional swings (`fractionalSwingsOf`). The decimal number would be another fraction.
 */
export function checkedSwingsOf(result: VerificationPlanningResult, count = verificationTerminalCountOf(result)): { terminal_swing_count?: number } {
    const planned = result.output_cycle_plan && plannedTerminalSwingCount(result.output_cycle_plan);
    return [count, planned ?? count].every(Number.isInteger) ? { terminal_swing_count: count } : {};
}

export function verificationPlanningConfigOf(config: Config, result: VerificationPlanningResult): PlanningConfig {
    if (result.output_cycle_plan?.fluid_per_cycle !== undefined) return config;
    const cycles = result.primitive_round_robin_polling?.grouped_cycles ?? result.secondary_planning?.effective_lcm;
    return { ...config, overrides: { ...config.overrides, ...checkedSwingsOf(result),
        ...(cycles === undefined ? {} : { lcm: cycles }) } };
}
