import { decimalOf, type Ratio } from "../entities/traits/ratio";

/** A window cycle in ticks; a plan from a rational setpoint supplies its verified pair. */
export type WindowCycle = number | Ratio;

export const windowCycleTicks = (cycle: WindowCycle): number => typeof cycle === "number" ? cycle : decimalOf(cycle);

/** A fractional window cycle as p/q ticks with small integers: the count of a subtick clock and the units of its position */
export interface SubtickWindowCycle {
    /** p: the whole ticks the subtick clock counts, q window cycles */
    window_cycle_ticks: number;
    /** q: how many units of the clock's position make one tick */
    scale: number;
}

const MAX_SUBTICK_SCALE = 1000;

/** A fractional window cycle as p/q ticks with small integers (e.g. 550.9565... = 12672/23), or null */
export function subtickClockForWindowCycle(window_cycle_ticks: number, exact?: Ratio): SubtickWindowCycle | null {
    if (exact) {
        const { numerator, denominator } = exact;
        return denominator >= 2 && denominator <= MAX_SUBTICK_SCALE && BigInt(numerator) * BigInt(denominator) < 2n ** 31n
            ? { window_cycle_ticks: numerator, scale: denominator } : null;
    }
    if (Number.isInteger(window_cycle_ticks)) {
        return null;
    }
    for (let q = 2; q <= MAX_SUBTICK_SCALE; q++) {
        const p = Math.round(window_cycle_ticks * q);
        // the multiply combinator outputs up to p * q, which must fit a 32-bit signal
        if (Math.abs(p / q - window_cycle_ticks) < 1e-6 && p * q < 2 ** 31) {
            return { window_cycle_ticks: p, scale: q };
        }
    }
    return null;
}

/** The window cycle that a blueprint with no subtick clock counts: rounded down to whole ticks */
export function roundedDownWindowCycleTicks(window_cycle_ticks: number, exact?: Ratio): number {
    return exact ? Number(BigInt(exact.numerator) / BigInt(exact.denominator)) : Math.floor(window_cycle_ticks);
}

/** The window cycle that the blueprint of a clock counts: the clock's own, or, of a fractional one with no subtick clock, that rounded down */
export function countedWindowCycleTicks(window_cycle_ticks: number, exact?: Ratio): number {
    return subtickClockForWindowCycle(window_cycle_ticks, exact) !== null ? window_cycle_ticks : roundedDownWindowCycleTicks(window_cycle_ticks, exact);
}

/**
 * The whole values a decider is open for, of a window with these bounds: a fractional bound (from a fractional
 * window cycle's wrap) is rounded inward, as the exported deciders' constants are. Null when no whole value is inside.
 */
export function wholeBounds(start: number, end: number): [number, number] | null {
    const whole_start = Math.ceil(start - 1e-9);
    const whole_end = Math.floor(end + 1e-9);
    return whole_start <= whole_end ? [whole_start, whole_end] : null;
}
