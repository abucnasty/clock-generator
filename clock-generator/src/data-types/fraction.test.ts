import { describe, expect, it } from "vitest";
// Expected tables match the original fractionability library, which reads decimals digit by digit. A later release
// reads the nearest simple fraction (68.89999866485596 as 72246885/1048576), and the generator would calculate with other numbers.
import Fraction, { fraction } from "./fraction";

const NOISY_SPEEDS = [68.89999866485596, 40.312498807907104, 191.49999618530273, 180.79999923706055];

type FractionParts = [number, number];

const PARSE_CASES: Array<[[number | string] | [number, number], FractionParts]> = [
    [[0], [0, 1]],
    [[1], [1, 1]],
    [[7], [7, 1]],
    [[0.5], [1, 2]],
    [[1.75], [7, 4]],
    [[100.0625], [1601, 16]],
    [[68.89999866485596], [1377999973297119, 20000000000000]],
    [[40.312498807907104], [403124988079071, 10000000000000]],
    [[191.49999618530273], [4787499904632569, 25000000000000]],
    [["3/4"], [3, 4]],
    [["6/8"], [3, 4]],
    [[1, 60], [1, 60]],
    [[-5], [-5, 1]],
    [[-2.5], [-5, 2]],
    [["12"], [12, 1]],
    [[6, -4], [-3, 2]],
];

function parts(value: Fraction) {
    return [value.get_numerator, value.get_denominator];
}

describe("Fraction parsing", () => {
    it.each(PARSE_CASES)("parses %s like the library does", (args, expected) => {
        const ours = new Fraction(...(args as [number, number?]));
        expect(parts(ours)).toEqual(expected);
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
    // Each row: [a, b, add, multiply, subtract, divide (null when b is 0)]
    const arithmetic_cases: Array<
        [number | string, number | string, FractionParts, FractionParts, FractionParts, FractionParts | null]
    > = [
        [0, 0, [0, 1], [0, 1], [0, 1], null],
        [0, 1, [1, 1], [0, 1], [-1, 1], [0, 1]],
        [0, 7, [7, 1], [0, 1], [-7, 1], [0, 1]],
        [0, 0.5, [1, 2], [0, 1], [-1, 2], [0, 1]],
        [0, 1.75, [7, 4], [0, 1], [-7, 4], [0, 1]],
        [0, 100.0625, [1601, 16], [0, 1], [-1601, 16], [0, 1]],
        [0, "3/4", [3, 4], [0, 1], [-3, 4], [0, 1]],
        [0, "6/8", [3, 4], [0, 1], [-3, 4], [0, 1]],
        [0, 0.1, [1, 10], [0, 1], [-1, 10], [0, 1]],
        [0, 2.5, [5, 2], [0, 1], [-5, 2], [0, 1]],
        [1, 0, [1, 1], [0, 1], [1, 1], null],
        [1, 1, [2, 1], [1, 1], [0, 1], [1, 1]],
        [1, 7, [8, 1], [7, 1], [-6, 1], [1, 7]],
        [1, 0.5, [3, 2], [1, 2], [1, 2], [2, 1]],
        [1, 1.75, [11, 4], [7, 4], [-3, 4], [4, 7]],
        [1, 100.0625, [1617, 16], [1601, 16], [-1585, 16], [16, 1601]],
        [1, "3/4", [7, 4], [3, 4], [1, 4], [4, 3]],
        [1, "6/8", [7, 4], [3, 4], [1, 4], [4, 3]],
        [1, 0.1, [11, 10], [1, 10], [9, 10], [10, 1]],
        [1, 2.5, [7, 2], [5, 2], [-3, 2], [2, 5]],
        [7, 0, [7, 1], [0, 1], [7, 1], null],
        [7, 1, [8, 1], [7, 1], [6, 1], [7, 1]],
        [7, 7, [14, 1], [49, 1], [0, 1], [1, 1]],
        [7, 0.5, [15, 2], [7, 2], [13, 2], [14, 1]],
        [7, 1.75, [35, 4], [49, 4], [21, 4], [4, 1]],
        [7, 100.0625, [1713, 16], [11207, 16], [-1489, 16], [112, 1601]],
        [7, "3/4", [31, 4], [21, 4], [25, 4], [28, 3]],
        [7, "6/8", [31, 4], [21, 4], [25, 4], [28, 3]],
        [7, 0.1, [71, 10], [7, 10], [69, 10], [70, 1]],
        [7, 2.5, [19, 2], [35, 2], [9, 2], [14, 5]],
        [0.5, 0, [1, 2], [0, 1], [1, 2], null],
        [0.5, 1, [3, 2], [1, 2], [-1, 2], [1, 2]],
        [0.5, 7, [15, 2], [7, 2], [-13, 2], [1, 14]],
        [0.5, 0.5, [1, 1], [1, 4], [0, 1], [1, 1]],
        [0.5, 1.75, [9, 4], [7, 8], [-5, 4], [2, 7]],
        [0.5, 100.0625, [1609, 16], [1601, 32], [-1593, 16], [8, 1601]],
        [0.5, "3/4", [5, 4], [3, 8], [-1, 4], [2, 3]],
        [0.5, "6/8", [5, 4], [3, 8], [-1, 4], [2, 3]],
        [0.5, 0.1, [3, 5], [1, 20], [2, 5], [5, 1]],
        [0.5, 2.5, [3, 1], [5, 4], [-2, 1], [1, 5]],
        [1.75, 0, [7, 4], [0, 1], [7, 4], null],
        [1.75, 1, [11, 4], [7, 4], [3, 4], [7, 4]],
        [1.75, 7, [35, 4], [49, 4], [-21, 4], [1, 4]],
        [1.75, 0.5, [9, 4], [7, 8], [5, 4], [7, 2]],
        [1.75, 1.75, [7, 2], [49, 16], [0, 1], [1, 1]],
        [1.75, 100.0625, [1629, 16], [11207, 64], [-1573, 16], [28, 1601]],
        [1.75, "3/4", [5, 2], [21, 16], [1, 1], [7, 3]],
        [1.75, "6/8", [5, 2], [21, 16], [1, 1], [7, 3]],
        [1.75, 0.1, [37, 20], [7, 40], [33, 20], [35, 2]],
        [1.75, 2.5, [17, 4], [35, 8], [-3, 4], [7, 10]],
        [100.0625, 0, [1601, 16], [0, 1], [1601, 16], null],
        [100.0625, 1, [1617, 16], [1601, 16], [1585, 16], [1601, 16]],
        [100.0625, 7, [1713, 16], [11207, 16], [1489, 16], [1601, 112]],
        [100.0625, 0.5, [1609, 16], [1601, 32], [1593, 16], [1601, 8]],
        [100.0625, 1.75, [1629, 16], [11207, 64], [1573, 16], [1601, 28]],
        [100.0625, 100.0625, [1601, 8], [2563201, 256], [0, 1], [1, 1]],
        [100.0625, "3/4", [1613, 16], [4803, 64], [1589, 16], [1601, 12]],
        [100.0625, "6/8", [1613, 16], [4803, 64], [1589, 16], [1601, 12]],
        [100.0625, 0.1, [8013, 80], [1601, 160], [7997, 80], [8005, 8]],
        [100.0625, 2.5, [1641, 16], [8005, 32], [1561, 16], [1601, 40]],
        ["3/4", 0, [3, 4], [0, 1], [3, 4], null],
        ["3/4", 1, [7, 4], [3, 4], [-1, 4], [3, 4]],
        ["3/4", 7, [31, 4], [21, 4], [-25, 4], [3, 28]],
        ["3/4", 0.5, [5, 4], [3, 8], [1, 4], [3, 2]],
        ["3/4", 1.75, [5, 2], [21, 16], [-1, 1], [3, 7]],
        ["3/4", 100.0625, [1613, 16], [4803, 64], [-1589, 16], [12, 1601]],
        ["3/4", "3/4", [3, 2], [9, 16], [0, 1], [1, 1]],
        ["3/4", "6/8", [3, 2], [9, 16], [0, 1], [1, 1]],
        ["3/4", 0.1, [17, 20], [3, 40], [13, 20], [15, 2]],
        ["3/4", 2.5, [13, 4], [15, 8], [-7, 4], [3, 10]],
        ["6/8", 0, [3, 4], [0, 1], [3, 4], null],
        ["6/8", 1, [7, 4], [3, 4], [-1, 4], [3, 4]],
        ["6/8", 7, [31, 4], [21, 4], [-25, 4], [3, 28]],
        ["6/8", 0.5, [5, 4], [3, 8], [1, 4], [3, 2]],
        ["6/8", 1.75, [5, 2], [21, 16], [-1, 1], [3, 7]],
        ["6/8", 100.0625, [1613, 16], [4803, 64], [-1589, 16], [12, 1601]],
        ["6/8", "3/4", [3, 2], [9, 16], [0, 1], [1, 1]],
        ["6/8", "6/8", [3, 2], [9, 16], [0, 1], [1, 1]],
        ["6/8", 0.1, [17, 20], [3, 40], [13, 20], [15, 2]],
        ["6/8", 2.5, [13, 4], [15, 8], [-7, 4], [3, 10]],
        [0.1, 0, [1, 10], [0, 1], [1, 10], null],
        [0.1, 1, [11, 10], [1, 10], [-9, 10], [1, 10]],
        [0.1, 7, [71, 10], [7, 10], [-69, 10], [1, 70]],
        [0.1, 0.5, [3, 5], [1, 20], [-2, 5], [1, 5]],
        [0.1, 1.75, [37, 20], [7, 40], [-33, 20], [2, 35]],
        [0.1, 100.0625, [8013, 80], [1601, 160], [-7997, 80], [8, 8005]],
        [0.1, "3/4", [17, 20], [3, 40], [-13, 20], [2, 15]],
        [0.1, "6/8", [17, 20], [3, 40], [-13, 20], [2, 15]],
        [0.1, 0.1, [1, 5], [1, 100], [0, 1], [1, 1]],
        [0.1, 2.5, [13, 5], [1, 4], [-12, 5], [1, 25]],
        [2.5, 0, [5, 2], [0, 1], [5, 2], null],
        [2.5, 1, [7, 2], [5, 2], [3, 2], [5, 2]],
        [2.5, 7, [19, 2], [35, 2], [-9, 2], [5, 14]],
        [2.5, 0.5, [3, 1], [5, 4], [2, 1], [5, 1]],
        [2.5, 1.75, [17, 4], [35, 8], [3, 4], [10, 7]],
        [2.5, 100.0625, [1641, 16], [8005, 32], [-1561, 16], [40, 1601]],
        [2.5, "3/4", [13, 4], [15, 8], [7, 4], [10, 3]],
        [2.5, "6/8", [13, 4], [15, 8], [7, 4], [10, 3]],
        [2.5, 0.1, [13, 5], [1, 4], [12, 5], [25, 1]],
        [2.5, 2.5, [5, 1], [25, 4], [0, 1], [1, 1]],
    ];

    it("add, subtract, multiply and divide agree for small operands", () => {
        for (const [a, b, expected_add, expected_mul, expected_sub, expected_div] of arithmetic_cases) {
            const ours = fraction(a as number);
            const other = fraction(b as number);
            expect(parts(ours.add(other))).toEqual(expected_add);
            expect(parts(ours.multiply(other))).toEqual(expected_mul);
            expect(parts(ours.subtract(other))).toEqual(expected_sub);
            if (expected_div !== null) {
                expect(parts(ours.divide(other))).toEqual(expected_div);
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
    // On this chain, the library threw FractionError: "Invalid input format: 5.555062228083612e+29/2e+26".
    const factors = [...NOISY_SPEEDS, 1.75, 4, ...NOISY_SPEEDS, 1.75];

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
    const format_cases: Array<[number, number, string]> = [
        [3, 4, "3/4"],
        [-3, 4, "-3/4"],
        [3, -4, "-3/4"],
        [6, 3, "2"],
        [-6, 3, "-2"],
        [5, 5, "1"],
        [-5, 5, "-1"],
        [0, 7, "0"],
        [1, 60, "1/60"],
    ];

    it("prints like the library", () => {
        for (const [n, d, expected] of format_cases) {
            expect(fraction(n, d).toString()).toBe(expected);
        }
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
