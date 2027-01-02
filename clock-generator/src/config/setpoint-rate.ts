import { AssertionError } from "../common/assert";
import { TICKS_PER_SECOND } from "../data-types/constants";
import Fraction, { fraction, gcdBigSigned } from "../data-types/fraction";
import { decimalOf, fractionOf, ratioOf, type Ratio } from "../entities/traits/ratio";
import { copiesValueIssue } from "./copies-value";

export type SetpointRate = number | Ratio;

export function isRatePair(value: unknown): value is Ratio {
    if (typeof value !== "object" || value === null || Object.keys(value).length !== 2
        || !Object.prototype.hasOwnProperty.call(value, "numerator") || !Object.prototype.hasOwnProperty.call(value, "denominator")) return false;
    const { numerator, denominator } = value as Ratio;
    return Number.isSafeInteger(numerator) && numerator > 0 && Number.isSafeInteger(denominator) && denominator > 0
        && gcdBigSigned(BigInt(numerator), BigInt(denominator)) === 1n;
}

export function isPositiveRate(value: unknown): value is SetpointRate {
    return typeof value === "number" ? Number.isFinite(value) && value > 0 : isRatePair(value);
}

export function rateText(rate: SetpointRate, { whole = false }: { whole?: boolean } = {}): string {
    if (typeof rate === "number") return String(rate);
    return whole && rate.denominator === 1 ? String(rate.numerator) : `${rate.numerator}/${rate.denominator}`;
}

/** Projection at a boundary that already measures or compares doubles. */
export const rateDecimal = (rate: SetpointRate): number => typeof rate === "number" ? rate : decimalOf(rate);

export function canonicalRate<T>(config: T): T {
    if (typeof config !== "object" || config === null || !("setpoint" in config)) return config;
    const setpoint = config.setpoint;
    if (typeof setpoint !== "object" || setpoint === null || !("items_per_second" in setpoint)) return config;
    const rate = setpoint.items_per_second;
    if (!isRatePair(rate) || Object.keys(rate)[0] === "numerator") return config;
    const { numerator, denominator } = rate;
    return { ...config, setpoint: { ...setpoint, items_per_second: { numerator, denominator } } };
}

export const RATE_PRECISION_ERROR = "This rate exceeds the supported precision. Change the rate or Copies.";

function reduce(n: bigint, d: bigint) {
    const factor = gcdBigSigned(n, d);
    return { n: n / factor, d: d / factor };
}

function checked(n: bigint, d: bigint, message: string): Fraction {
    const pair = reduce(n, d);
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    if (pair.n > max || pair.d > max) throw new AssertionError(message);
    return fraction(Number(pair.n), Number(pair.d));
}

export function exactRateUnits(rate: Ratio, copies: number) {
    if (!isRatePair(rate)) throw new RangeError("The rate must be a reduced positive fraction.");
    const c = fraction(copies);
    if (!(copies > 0) || c.get_denominator > 1000) throw new RangeError(RATE_PRECISION_ERROR);
    const n = BigInt(rate.numerator), d = BigInt(rate.denominator);
    const cn = BigInt(c.get_numerator), cd = BigInt(c.get_denominator);
    const ticks = BigInt(TICKS_PER_SECOND.get_numerator);
    return {
        total_second: fractionOf(rate),
        total_tick: checked(n, d * ticks, RATE_PRECISION_ERROR),
        copy_second: checked(n * cd, d * cn, RATE_PRECISION_ERROR),
        copy_tick: checked(n * cd, d * cn * ticks, RATE_PRECISION_ERROR),
    };
}

/** The rate of one copy, exact: the rate of all copies over `copies` */
export function perCopyRateOf(rate: SetpointRate, copies: number): Fraction {
    return typeof rate === "number" ? fraction(rate).divide(copies) : exactRateUnits(rate, copies).copy_second;
}

/** The largest denominator that `laneRateOf` gives a rate that is no short decimal */
const LANE_RATE_MAX_DENOMINATOR = 1_000_000;

/**
 * The exact rate that a lane's `consumption_per_second` stands for. The file holds a decimal, and a rate divided over
 * copies, belts and lanes is often none: 10/3 is written 3.3333333333333335, whose own fraction has a denominator near
 * 10^16 and makes a window cycle that no clock can have. So the simplest fraction that the decimal cannot be told from is
 * read, up to a denominator of a million. A decimal of six places or fewer is itself, as is one that no such fraction matches.
 * The core reads it the same way (`Fraction::of_lane_rate`).
 */
export function laneRateOf(rate: number): Fraction {
    const tolerance = rate * 4 * Number.EPSILON;
    let [h2, h1, k2, k1] = [0, 1, 1, 0];
    for (let rest = rate; ; ) {
        const whole = Math.floor(rest);
        [h2, h1, k2, k1] = [h1, whole * h1 + h2, k1, whole * k1 + k2];
        if (k1 > LANE_RATE_MAX_DENOMINATOR || !Number.isSafeInteger(h1)) return fraction(rate);
        if (Math.abs(h1 / k1 - rate) <= tolerance) return fraction(h1, k1);
        rest = 1 / (rest - whole);
    }
}

/**
 * Whether an exact rate at this Copies value leaves the exact range (`RATE_PRECISION_ERROR`). A decimal rate has no exact
 * limit, and a Copies value that is not accepted is a problem of Copies, not of the rate: both are false.
 */
export function exceedsRatePrecision(rate: SetpointRate, copies: number): boolean {
    if (typeof rate === "number" || copiesValueIssue(copies) !== null) return false;
    try {
        exactRateUnits(rate, copies);
        return false;
    } catch {
        return true;
    }
}

/** Narrow only the complete product needed by the caller. */
export function exactPeriod(rate: Ratio, numerators: readonly number[], denominators: readonly number[], name: string): Fraction {
    const message = `The length of ${name} at ${rateText(rate)} items/s exceeds exact precision.`;
    const product = (factors: readonly number[]) => factors.reduce((n, factor) => {
        if (!Number.isSafeInteger(factor) || factor <= 0) throw new AssertionError(message);
        return n * BigInt(factor);
    }, 1n);
    return checked(product(numerators), product(denominators), message);
}

export function composedPeriod(base: Fraction, cycles: number, rate?: Ratio): Fraction {
    return rate ? exactPeriod(rate, [base.get_numerator, cycles], [base.get_denominator], "the period") : base.multiply(cycles);
}

export function periodAtLimit(period: Fraction, limit: number, exact: boolean): boolean {
    return exact ? BigInt(period.get_numerator) >= BigInt(period.get_denominator) * BigInt(limit) : period.toDecimal() >= limit;
}

export function exactCycleLcm(a: number, b: number, rate: Ratio): number {
    const message = `The number of output cycles at ${rateText(rate)} items/s exceeds exact precision.`;
    if (![a, b].every(value => Number.isSafeInteger(value) && value > 0)) throw new AssertionError(message);
    const x = BigInt(a), y = BigInt(b);
    return checked(x / gcdBigSigned(x, y) * y, 1n, message).get_numerator;
}

/**
 * Source of truth: how far a target may be over the most a build makes and still count as that most, as one part in this
 * many. A capacity comes from doubles (the game's crafting speed, a recipe's yield), whose noise is some 1e-16 of it: a
 * target typed as the exact decimal may be that much over. The planner's checks, the feasibility pass (checks.ts) and
 * the page's limit all read it.
 */
export const CAPACITY_ROUNDING_PARTS = 1_000_000_000;

/** Whether a rate is above a capacity by more than the rounding of the capacity (CAPACITY_ROUNDING_PARTS) */
export const isAboveCapacity = (rate: number, capacity: number): boolean => rate > capacity * (1 + 1 / CAPACITY_ROUNDING_PARTS);

/** Compare to the sum of per-copy capacities without narrowing the sum. `above` is by more than the capacity's rounding, as isAboveCapacity's; `below` and `equal` are exact. */
export function compareRateToCapacity(rate: Ratio, parts: readonly Ratio[], copies: number) {
    let sum = { n: 0n, d: 1n };
    for (const part of parts) {
        const n = BigInt(part.numerator), d = BigInt(part.denominator);
        sum = reduce(sum.n * d + n * sum.d, sum.d * d);
    }
    const c = ratioOf(fraction(copies));
    const total = reduce(sum.n * BigInt(c.numerator), sum.d * BigInt(c.denominator));
    const difference = BigInt(rate.numerator) * total.d - BigInt(rate.denominator) * total.n;
    const rounding = BigInt(rate.denominator) * total.n;
    return { above: difference * BigInt(CAPACITY_ROUNDING_PARTS) > rounding, below: difference < 0n, equal: difference === 0n,
        bound: total.d === 1n ? String(total.n) : `${total.n}/${total.d}` };
}
