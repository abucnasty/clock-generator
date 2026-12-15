import { exactRateUnits, RATE_PRECISION_ERROR, type SetpointRate } from 'clock-generator/light';
import { copiesProblem } from './copiesProblem';

/**
 * The precision problem of an exact rate at a number of copies: a tick's share would need a denominator past the exact
 * limit. Null for a decimal rate, and for a bad count, which Copies explains.
 */
export function ratePrecisionProblem(value: SetpointRate, copies: number): string | null {
    if (typeof value === 'number' || copiesProblem(copies)) return null;
    try { exactRateUnits(value, copies); return null; } catch { return RATE_PRECISION_ERROR; }
}
