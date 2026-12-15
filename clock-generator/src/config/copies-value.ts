import { fraction } from "../data-types/fraction";

/** The most the denominator of `copies` may be once it is read as a reduced fraction: 5.5 is 11/2, 2.25 is 9/4 */
const MAX_COPIES_DENOMINATOR = 1000;

/** Whether a number reads as an exact fraction with a small denominator, as a whole number or a short decimal does */
export function isShortDecimalCopies(value: number): boolean {
    try {
        return fraction(value).getDenominator <= MAX_COPIES_DENOMINATOR;
    } catch {
        return false;
    }
}

/** The Copies count after a split, where its exact value is representable as a number. */
export function multipliedCopies(copies: number, split: number): number | undefined {
    if (!Number.isFinite(copies) || copies <= 0 || !Number.isSafeInteger(split) || split < 1) return undefined;
    const source = fraction(copies), exact = source.multiply(split);
    const safe = (value: typeof source): boolean => Number.isSafeInteger(value.getNumerator) && Number.isSafeInteger(value.getDenominator);
    if (!safe(source) || !safe(exact)
        || BigInt(exact.getNumerator) * BigInt(source.getDenominator)
            !== BigInt(source.getNumerator) * BigInt(split) * BigInt(exact.getDenominator)) return undefined;
    const value = exact.toDecimal();
    if (!Number.isFinite(value) || value <= 0) return undefined;
    const roundtrip = fraction(value);
    if (!safe(roundtrip) || BigInt(roundtrip.getNumerator) * BigInt(exact.getDenominator)
        !== BigInt(exact.getNumerator) * BigInt(roundtrip.getDenominator)) return undefined;
    return value;
}

/** The schema refinement message also identifies this editable form-value problem at the worker boundary. */
export const COPIES_DECIMAL_ERROR = "copies must be a whole number or a short decimal such as 5.5";
