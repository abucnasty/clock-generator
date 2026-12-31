/**
 * Exact BigInt rational arithmetic for Prism rate aggregation, pricing, and tie comparison.
 * Preserves mathematically equal sums without introducing a tolerance band.
 */

const TICKS_PER_MINUTE = 3600;
const TICKS_PER_MINUTE_BIG = 3600n;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

export interface Rational {
    readonly num: bigint;
    readonly den: bigint;
}

/** Plain JSON- and structuredClone-safe `[numerator, denominator]` representation of an exact rational. */
export type ExactRationalTuple = readonly [string, string];

export function toRationalTuple({ num, den }: Rational): ExactRationalTuple {
    return [num.toString(), den.toString()];
}

export function fromRationalTuple(tuple: ExactRationalTuple | undefined): Rational | null {
    if (!Array.isArray(tuple) || tuple.length !== 2) return null;
    const [num_str, den_str] = tuple;
    if (typeof num_str !== "string" || typeof den_str !== "string") return null;
    if (!/^-?\d+$/.test(num_str) || !/^[1-9]\d*$/.test(den_str)) return null;
    return makeRational(BigInt(num_str), BigInt(den_str));
}

const ZERO_RATIONAL: Rational = Object.freeze({ num: 0n, den: 1n });

function gcdBigInt(a: bigint, b: bigint): bigint {
    let x = a < 0n ? -a : a;
    let y = b < 0n ? -b : b;
    while (y !== 0n) {
        const rem = x % y;
        x = y;
        y = rem;
    }
    return x === 0n ? 1n : x;
}

export function makeRational(num: bigint, den = 1n): Rational {
    if (num === 0n) return ZERO_RATIONAL;
    const signed_num = den < 0n ? -num : num;
    const positive_den = den < 0n ? -den : den;
    const divisor = gcdBigInt(signed_num, positive_den);
    return { num: signed_num / divisor, den: positive_den / divisor };
}

function addRational(a: Rational, b: Rational): Rational {
    if (a.num === 0n) return b;
    if (b.num === 0n) return a;
    if (a.den === b.den) return makeRational(a.num + b.num, a.den);
    return makeRational(a.num * b.den + b.num * a.den, a.den * b.den);
}

export function subRational(a: Rational, b: Rational): Rational {
    if (b.num === 0n) return a;
    if (a.num === 0n) return { num: -b.num, den: b.den };
    if (a.den === b.den) return makeRational(a.num - b.num, a.den);
    return makeRational(a.num * b.den - b.num * a.den, a.den * b.den);
}

export function mulRational(a: Rational, b: Rational): Rational {
    if (a.num === 0n || b.num === 0n) return ZERO_RATIONAL;
    return makeRational(a.num * b.num, a.den * b.den);
}

export function divRationalInt(a: Rational, divisor: number): Rational {
    if (a.num === 0n) return ZERO_RATIONAL;
    return makeRational(a.num, a.den * BigInt(divisor));
}

export function sumRationals(values: readonly Rational[]): Rational {
    let total = ZERO_RATIONAL;
    for (const value of values) total = addRational(total, value);
    return total;
}

export function compareRational(a: Rational, b: Rational): number {
    if (a.den === b.den) return a.num < b.num ? -1 : a.num > b.num ? 1 : 0;
    const diff = a.num * b.den - b.num * a.den;
    return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}

/** Exact rational from a finite JavaScript number using its shortest round-trip decimal representation. */
export function decimalToRational(value: number): Rational {
    if (value === 0) return ZERO_RATIONAL;
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
        return { num: BigInt(value), den: 1n };
    }
    const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value.toString());
    if (!match) return { num: BigInt(Math.round(value)), den: 1n };
    const [, sign, whole, frac = "", exp_str = "0"] = match;
    const digits = BigInt((sign === "-" ? "-" : "") + whole + frac);
    const exp = Number(exp_str) - frac.length;
    if (exp >= 0) return { num: digits * (10n ** BigInt(exp)), den: 1n };
    return makeRational(digits, 10n ** BigInt(-exp));
}

/** Recover the exact rational `events * 3600 / ticks` when a per-minute rate came from an integer count over `ticks`. */
export function rateToRational(rate_per_minute: number, ticks: number): Rational {
    if (rate_per_minute === 0) return ZERO_RATIONAL;
    if (Number.isInteger(ticks) && ticks > 0) {
        const events = Math.round(rate_per_minute * ticks / TICKS_PER_MINUTE);
        if (events >= 0 && Number.isSafeInteger(events) && events * TICKS_PER_MINUTE / ticks === rate_per_minute) {
            return makeRational(BigInt(events) * TICKS_PER_MINUTE_BIG, BigInt(ticks));
        }
    }
    return decimalToRational(rate_per_minute);
}

function bitLength(value: bigint): number {
    return value === 0n ? 0 : value.toString(2).length;
}

/** Convert an exact rational to an IEEE-754 float64 without overflowing on large BigInt numerators or denominators. */
export function rationalToNumber({ num, den }: Rational): number {
    if (num === 0n) return 0;
    const sign = num < 0n ? -1 : 1;
    const a = num < 0n ? -num : num;
    if (a <= MAX_SAFE_BIG && den <= MAX_SAFE_BIG) {
        return sign * (Number(a) / Number(den));
    }
    const shift = 60 + bitLength(den) - bitLength(a);
    const scaled = shift >= 0 ? (a << BigInt(shift)) / den : a / (den << BigInt(-shift));
    return sign * Number(scaled) * Math.pow(2, -shift);
}
