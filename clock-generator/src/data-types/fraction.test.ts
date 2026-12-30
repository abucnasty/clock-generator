import { describe, expect, it } from "vitest";
// The version is pinned: Fraction reads a decimal digit by digit as this one does. A later one reads the nearest simple
// fraction (68.89999866485596 as 72246885/1048576), and the generator would calculate with other numbers.
import * as Library from "fractionability";
import Fraction, { fraction } from "./fraction";

const NOISY_SPEEDS = [68.89999866485596, 40.312498807907104, 191.49999618530273, 180.79999923706055];

const PARSE_INPUTS: Array<[number | string] | [number, number]> = [
    [0],
    [1],
    [7],
    [0.5],
    [1.75],
    [100.0625],
    [68.89999866485596],
    [40.312498807907104],
    [191.49999618530273],
    ["3/4"],
    ["6/8"],
    [1, 60],
    [-5],
    [-2.5],
    ["12"],
    [6, -4],
];

function parts(value: Fraction) {
    return [value.get_numerator, value.get_denominator];
}

function libraryParts(value: Library.default) {
    return [value.getNumerator, value.getDenominator];
}

describe("Fraction parsing", () => {
    it.each(PARSE_INPUTS)("parses %s like the library does", (...args) => {
        const ours = new Fraction(...(args as [number, number?]));
        const theirs = new Library.default(...(args as [number, number?]));
        expect(parts(ours)).toEqual(libraryParts(theirs));
    });

    it("builds fraction(1, 60) as 1/60", () => {
        expect(parts(fraction(1, 60))).toEqual([1, 60]);
    });

    it("keeps the denominator positive", () => {
        expect(parts(fraction(6, -4))).toEqual([-3, 2]);
    });

    it("normalizes negative zero with either denominator sign", () => {
        expect(Object.is(fraction(-0, -4).get_numerator, 0)).toBe(true);
        expect(Object.is(fraction(-0, 4).get_numerator, 0)).toBe(true);
    });

    it("rejects a zero denominator and non-integer parts", () => {
        expect(() => fraction(1, 0)).toThrow("Denominator cannot be zero");
        expect(() => fraction(1.5, 2)).toThrow("Numerator and denominator must be integers");
    });
});

describe("Fraction arithmetic against the library where the library is exact", () => {
    const operands: Array<number | string> = [0, 1, 7, 0.5, 1.75, 100.0625, "3/4", "6/8", 0.1, 2.5];

    it("add, subtract, multiply and divide agree for small operands", () => {
        for (const a of operands) {
            for (const b of operands) {
                const ours = fraction(a as number);
                const theirs = Library.fraction(a as number);
                expect(parts(ours.add(fraction(b as number)))).toEqual(libraryParts(theirs.add(Library.fraction(b as number))));
                expect(parts(ours.multiply(fraction(b as number)))).toEqual(
                    libraryParts(theirs.multiply(Library.fraction(b as number))),
                );
                expect(parts(ours.subtract(fraction(b as number)))).toEqual(
                    libraryParts(theirs.subtract(Library.fraction(b as number))),
                );
                if (b !== 0) {
                    expect(parts(ours.divide(fraction(b as number)))).toEqual(
                        libraryParts(theirs.divide(Library.fraction(b as number))),
                    );
                }
            }
        }
    });

    it("takes a plain number as an operand", () => {
        expect(parts(fraction(3, 4).multiply(0.5))).toEqual([3, 8]);
        expect(parts(fraction(3, 4).add(1))).toEqual([7, 4]);
        expect(parts(fraction(3, 4).subtract(1))).toEqual([-1, 4]);
        expect(parts(fraction(3, 4).divide(3))).toEqual([1, 4]);
    });

    it("divides by a negative fraction, which the library cannot", () => {
        expect(parts(fraction(3, 4).divide(fraction(-3, 2)))).toEqual([-1, 2]);
    });

    it("rejects division by zero", () => {
        expect(() => fraction(3).divide(0)).toThrow();
    });
});

describe("Fraction on a chain that overflows the library", () => {
    const factors = [...NOISY_SPEEDS, 1.75, 4, ...NOISY_SPEEDS, 1.75];

    it("reproduces the library's failure on the same chain", () => {
        let thrown: unknown;
        try {
            let value = Library.fraction(1);
            for (const factor of factors) value = value.multiply(factor);
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBeDefined();
        expect((thrown as Error).name).toBe("FractionError");
        expect((thrown as Error).message).toMatch(/^Invalid input format: .*e\+/);
    });

    it("multiplies the chain and divides back, finite and within 1e-9 of the floating-point product", () => {
        let value = fraction(1);
        let expected = 1;
        for (const factor of factors) {
            value = value.multiply(factor);
            expected *= factor;
            expect(Number.isFinite(value.toDecimal())).toBe(true);
            expect(Math.abs(value.toDecimal() - expected) / expected).toBeLessThan(1e-9);
        }
        for (const divisor of [0.5, 0.5, 4, 1.75]) {
            value = value.divide(divisor);
            expected /= divisor;
            expect(Math.abs(value.toDecimal() - expected) / expected).toBeLessThan(1e-9);
        }
        expect(Number.isFinite(value.get_numerator)).toBe(true);
        expect(value.get_denominator).toBeLessThanOrEqual(2 ** 40);
    });

    it("divides the chain back to one with a bounded denominator and a safe numerator", () => {
        let value = fraction(1);
        for (const factor of factors) value = value.multiply(factor);
        for (const factor of factors) value = value.divide(factor);
        expect(Math.abs(value.toDecimal() - 1)).toBeLessThan(1e-9);
        expect(Number.isSafeInteger(value.get_numerator)).toBe(true);
        expect(Number.isSafeInteger(value.get_denominator)).toBe(true);
        expect(value.get_denominator).toBeLessThanOrEqual(2 ** 40);
    });

    it("adds and subtracts operands whose cross products pass 2^53", () => {
        const a = fraction(NOISY_SPEEDS[1]);
        const b = fraction(NOISY_SPEEDS[2]);
        const sum = a.add(b).toDecimal();
        const difference = a.subtract(b).toDecimal();
        expect(Math.abs(sum - (NOISY_SPEEDS[1] + NOISY_SPEEDS[2])) / sum).toBeLessThan(1e-12);
        expect(Math.abs(difference - (NOISY_SPEEDS[1] - NOISY_SPEEDS[2])) / Math.abs(difference)).toBeLessThan(1e-12);
    });

    it("is exact for a product whose reduced result fits safe integers, even when the plain product does not", () => {
        const big = fraction(2 ** 40 + 1, 3);
        const result = big.multiply(fraction(3 * 2 ** 20, 2 ** 40 + 1));
        expect(parts(result)).toEqual([2 ** 20, 1]);
    });

    it("keeps the sign when it bounds a negative result", () => {
        let value = fraction(-1);
        for (const factor of factors) value = value.multiply(factor);
        expect(value.toDecimal()).toBeLessThan(0);
        expect(Number.isSafeInteger(value.get_denominator)).toBe(true);
    });
});

describe("Fraction formats", () => {
    it("prints like the library", () => {
        for (const [n, d] of [
            [3, 4],
            [-3, 4],
            [3, -4],
            [6, 3],
            [-6, 3],
            [5, 5],
            [-5, 5],
            [0, 7],
            [1, 60],
        ]) {
            expect(fraction(n, d).toString()).toBe(Library.fraction(n, d).toString());
        }
        expect(fraction(3, 4).toString()).toBe("3/4");
        expect(fraction(6, 3).toString()).toBe("2");
        expect(fraction(5, 5).toString()).toBe("1");
        expect(fraction(-3, 4).toString()).toBe("-3/4");
        expect(fraction(-6, 3).toString()).toBe("-2");
    });

    it("converts to a decimal", () => {
        expect(fraction(3, 4).toDecimal()).toBe(0.75);
        expect(fraction(-1, 4).toDecimal()).toBe(-0.25);
        expect(fraction(1, 60).toDecimal()).toBe(1 / 60);
    });
});

describe("Fraction comparing and rounding", () => {
    it("is exact where the decimals of two values are equal", () => {
        const most = Number.MAX_SAFE_INTEGER, less = fraction(most - 1, most), more = fraction(most - 2, most - 1);
        expect(less.toDecimal()).toBe(more.toDecimal());
        expect(less.compare(more)).toBeGreaterThan(0);
        expect(more.compare(less)).toBeLessThan(0);
        expect(less.compare(less)).toBe(0);
        expect([less.max(more), less.min(more)]).toEqual([less, more]);
    });

    it("rounds to the nearest whole number where the decimal is a half", () => {
        // 3002399751580330 and a third
        const third = fraction(Number.MAX_SAFE_INTEGER, 3);
        expect(third.toDecimal()).toBe(3002399751580330.5);
        expect([third.floor(), third.ceil(), third.round()]).toEqual([3002399751580330, 3002399751580331, 3002399751580330]);
        expect(fraction(-Number.MAX_SAFE_INTEGER, 3).round()).toBe(-3002399751580330);
    });

    it("rounds as Math does", () => {
        for (const value of [-2.75, -2.5, -2.25, -2, 0, 2, 2.25, 2.5, 2.75]) {
            const it = fraction(value);
            expect([it.floor(), it.ceil(), it.round()].map(whole => whole + 0)).toEqual([Math.floor(value), Math.ceil(value), Math.round(value)]);
        }
    });

    it("compares with a value that has no limit", () => {
        const value = fraction(7, 3);
        expect(value.compare(Infinity)).toBeLessThan(0);
        expect(value.compare(-Infinity)).toBeGreaterThan(0);
        expect(value.min(Infinity)).toBe(value);
    });
});

describe("the review's cases (0.14.0)", () => {
    it("bounds a value under 1 whose exact result needs BigInt, instead of dividing by zero", () => {
        // 2^-60 has no fraction with a denominator of 2^40 or less nearer than 0 itself (1/2^40 is 2^-40 off), so the
        // bound gives 0: the resolution of the bound, documented in the class comment, not a failure
        const small = new Fraction(1, 2 ** 30).multiply(new Fraction(1, 2 ** 30));
        expect(Math.abs(small.toDecimal() - 2 ** -60)).toBeLessThanOrEqual(2 ** -40);
        expect(small.get_denominator).toBeLessThanOrEqual(2 ** 40);
        const negative = new Fraction(-1, 2 ** 30).multiply(new Fraction(1, 2 ** 30));
        expect(Math.abs(negative.toDecimal() + 2 ** -60)).toBeLessThanOrEqual(2 ** -40);
        // a value under 1 whose exact result fits safe integers is exact, with no bound on its denominator
        const held = new Fraction(1, 3).divide(new Fraction(2 ** 30 + 1, 1)).multiply(new Fraction(1, 2 ** 20 + 1));
        expect(held.get_numerator).toBe(1);
        expect(held.get_denominator).toBe(3 * (2 ** 30 + 1) * (2 ** 20 + 1));
        // one that does not fit is bounded and kept to the bound's precision
        const bounded = new Fraction(1, 2 ** 30 + 1).multiply(new Fraction(1, 2 ** 30 - 1));
        expect(Math.abs(bounded.toDecimal() - 1 / ((2 ** 30 + 1) * (2 ** 30 - 1)))).toBeLessThanOrEqual(2 ** -40);
        expect(bounded.get_denominator).toBeLessThanOrEqual(2 ** 40);
    });

    it("refuses a number it cannot read as a fraction instead of hanging", () => {
        expect(() => new Fraction(Infinity)).toThrow("Invalid input format");
        expect(() => new Fraction(NaN)).toThrow();
        expect(() => new Fraction(1e-300)).toThrow("too many decimal places");
        expect(() => fraction(1e-300)).toThrow("too many decimal places");
    });
});
