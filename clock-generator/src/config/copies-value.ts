import { fraction } from "../data-types/fraction";

/** The most the denominator of `copies` may be once it is read as a reduced fraction: 5.5 is 11/2, 2.25 is 9/4 */
const MAX_COPIES_DENOMINATOR = 1000;

/** Whether a number reads as an exact fraction with a small denominator, as a whole number or a short decimal does */
export function isShortDecimalCopies(value: number): boolean {
    try {
        return fraction(value).get_denominator <= MAX_COPIES_DENOMINATOR;
    } catch {
        return false;
    }
}

/** Why a Copies value is not accepted: not a finite count above 0, or above 0 but not a short decimal. */
type CopiesValueIssue = "not-positive" | "not-short-decimal";

/** The one value rule for Copies, which the schema and the editable form both apply; null when the value is accepted. */
export function copiesValueIssue(copies: number): CopiesValueIssue | null {
    if (!Number.isFinite(copies) || copies <= 0) return "not-positive";
    return isShortDecimalCopies(copies) ? null : "not-short-decimal";
}

/** The Copies count after a split, where its exact value is representable as a number. */
export function multipliedCopies(copies: number, split: number): number | undefined {
    if (!Number.isFinite(copies) || copies <= 0 || !Number.isSafeInteger(split) || split < 1) return undefined;
    const source = fraction(copies), exact = source.multiply(split);
    const safe = (value: typeof source): boolean => Number.isSafeInteger(value.get_numerator) && Number.isSafeInteger(value.get_denominator);
    if (!safe(source) || !safe(exact)
        || BigInt(exact.get_numerator) * BigInt(source.get_denominator)
            !== BigInt(source.get_numerator) * BigInt(split) * BigInt(exact.get_denominator)) return undefined;
    const value = exact.toDecimal();
    if (!Number.isFinite(value) || value <= 0) return undefined;
    const roundtrip = fraction(value);
    if (!safe(roundtrip) || BigInt(roundtrip.get_numerator) * BigInt(exact.get_denominator)
        !== BigInt(exact.get_numerator) * BigInt(roundtrip.get_denominator)) return undefined;
    return value;
}

/** The schema refinement message also identifies this editable form-value problem at the worker boundary. */
export const COPIES_DECIMAL_ERROR = "copies must be a whole number or a short decimal such as 5.5";
