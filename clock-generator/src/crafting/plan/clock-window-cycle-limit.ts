import { periodAtLimit } from "../../config/setpoint-rate";
import type Fraction from "../../data-types/fraction";
import { ratioOf, type Ratio } from "../../entities/traits/ratio";
import { SubtickWindowCycle, subtickClockForWindowCycle } from "../../common/subtick-window-cycle";

/**
 * The most ticks one simulated run goes on for: a simulator budget, not a proof. A guard, not a limit on test time: a
 * config that passes validation but deadlocks something in the simulator, or that it cannot simulate at all, must not
 * keep it running for ever. The P-limit rule of the window cycle planner prunes the window cycles that reach it; nothing about the
 * game makes a longer window cycle wrong.
 */
export const SIMULATION_BUDGET_TICKS = 500_000;

/** Time-Study Windows re-simulate the build hundreds of times; above this window cycle (a high LCM) that takes minutes */
export const MAX_OBSERVED_WINDOWS_WINDOW_CYCLE_TICKS = 2400;

/**
 * The whole counter a clock of this window cycle is checked over (p ticks, q window cycles), which one run must then hold: its p/q
 * where the window cycle is fractional and p is under SIMULATION_BUDGET_TICKS. Null for a whole-tick window cycle, and for a counter
 * one run cannot hold (`counterOverLimitOf`), whose clock keeps the sampled checks of one window cycle.
 */
export function wholeCounterOf(window_cycle_ticks: number, exact?: Ratio): SubtickWindowCycle | null {
    const counter = subtickClockForWindowCycle(window_cycle_ticks, exact);
    return counter !== null && counter.window_cycle_ticks < SIMULATION_BUDGET_TICKS ? counter : null;
}

/** The ticks of a fractional window cycle's counter where one run cannot hold it; else null */
export function counterOverLimitOf(window_cycle_ticks: number, exact?: Ratio): number | null {
    const counter = subtickClockForWindowCycle(window_cycle_ticks, exact);
    return counter !== null && counter.window_cycle_ticks >= SIMULATION_BUDGET_TICKS ? counter.window_cycle_ticks : null;
}

/** Whether a composed window cycle reaches the simulator's tick budget (P-limit). */
export function periodOverBudget(period: Fraction, exact?: Ratio): boolean {
    return periodAtLimit(period, SIMULATION_BUDGET_TICKS, exact !== undefined);
}

/** Why a composed window cycle exceeds the simulator's tick budget or whole-counter limit (P-limit), or null when it fits. */
export function periodLimitViolation(period: Fraction, exact?: Ratio): { kind: "period" } | { kind: "counter"; counter_ticks: number } | null {
    if (periodOverBudget(period, exact)) return { kind: "period" };
    const counter_ticks = counterOverLimitOf(period.toDecimal(), exact && ratioOf(period));
    return counter_ticks === null ? null : { kind: "counter", counter_ticks };
}

/** Arithmetic only: no inventories, controls, registry or other live simulation state. */
export interface WholeSwingArithmeticSnapshot {
    readonly config_json: string;
    readonly terminal_swing_count: number;
}

export interface SwingWindowCycleRejection {
    terminal_swing_count: number;
    base_cycle_ticks: number;
    computed_lcm: number;
    effective_lcm: number;
    window_cycle_ticks: number;
    limit_ticks: number;
}

/** Only a finite positive window cycle at or above the existing limit is retryable by automatic whole-swing planning. */
export class ClockWindowCycleLimitError extends Error {
    readonly rejection: Readonly<SwingWindowCycleRejection>;
    readonly arithmetic?: Readonly<WholeSwingArithmeticSnapshot>;

    constructor(rejection: SwingWindowCycleRejection, arithmetic?: WholeSwingArithmeticSnapshot) {
        if (!Number.isFinite(rejection.window_cycle_ticks) || rejection.window_cycle_ticks <= 0 || !Number.isFinite(rejection.limit_ticks)
            || rejection.limit_ticks <= 0 || rejection.window_cycle_ticks < rejection.limit_ticks) {
            throw new RangeError('A window cycle time limit refusal needs a positive finite window cycle time at or above its limit.');
        }
        super(`Window cycle time of ${rejection.window_cycle_ticks} ticks exceeds maximum allowed ${rejection.limit_ticks} ticks`);
        this.name = 'ClockPeriodLimitError';
        this.rejection = Object.freeze({ ...rejection });
        this.arithmetic = arithmetic === undefined ? undefined : Object.freeze({ ...arithmetic });
    }
}

/** Kept apart from simulated attempts: arithmetic rejection supplies no output or hold verdict. */
export interface SwingWindowCyclePruning {
    requested_terminal_swing_count: number;
    rejections: SwingWindowCycleRejection[];
}
