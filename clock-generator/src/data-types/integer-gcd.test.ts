import { describe, expect, it } from "vitest";
import { gcdBig, gcdBigSigned, gcdNumberSigned, lcm, mod } from "./fraction";

describe("signed number GCD", () => {
    it.each([
        [0, 0, 0], [-0, 0, -0], [0, -0, 0], [-0, -0, -0],
        [0, 6, 6], [6, 0, 6], [0, -6, -6], [-6, 0, -6],
        [6, 6, 6], [-6, -6, -6], [7, 13, 1], [13, 7, 1],
        [6, 4, 2], [4, 6, 2], [-6, 4, -2], [4, -6, -2],
        [-4, 6, 2], [6, -4, 2], [-6, -4, -2], [-4, -6, -2],
        [Number.MAX_SAFE_INTEGER, 1, 1], [1, Number.MAX_SAFE_INTEGER, 1],
        [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
        [-Number.MAX_SAFE_INTEGER, 0, -Number.MAX_SAFE_INTEGER],
    ])("reduces (%s, %s) to %s without normalizing its sign", (a, b, expected) => {
        expect(Object.is(gcdNumberSigned(a, b), expected)).toBe(true);
    });
});

describe("least common multiple", () => {
    it.each([
        [1, 7, 7], [4, 6, 12], [6, 4, 12], [5, 5, 5], [3, 9, 9],
        [0, 6, 0], [6, 0, 0], [-4, 6, -12], [4, -6, 12],
        [1.5, 1, 3], [0.5, 0.75, 1.5],
        // the product of the two is past the safe integers
        [2 ** 40, 3 * 2 ** 39, 3 * 2 ** 40],
    ])("of (%s, %s) is %s", (a, b, expected) => {
        expect(lcm(a, b)).toBe(expected);
    });
});

describe("place in a cycle", () => {
    it.each([
        [0, 10, 0], [-0, 10, 0], [3, 10, 3], [10, 10, 0], [23, 10, 3],
        [-1, 10, 9], [-10, 10, 0], [-25, 10, 5],
        [-0.5, 10, 9.5], [12.25, 2.5, 2.25], [-3, 2.5, 2],
    ])("of %s in a cycle of %s is %s", (x, n, expected) => {
        expect(mod(x, n)).toBe(expected);
    });
});

describe("BigInt GCD contracts", () => {
    const huge = 2n ** 100n + 1n;
    it.each([
        [0n, 0n, 0n], [0n, 6n, 6n], [6n, 0n, 6n], [0n, -6n, -6n], [-6n, 0n, -6n],
        [6n, 6n, 6n], [-6n, -6n, -6n], [7n, 13n, 1n], [13n, 7n, 1n],
        [-6n, 4n, -2n], [4n, -6n, -2n], [-4n, 6n, 2n], [6n, -4n, 2n],
        [-6n, -4n, -2n], [-4n, -6n, -2n],
        [huge * 7n, huge * 13n, huge], [huge * 13n, huge * 7n, huge],
        [-huge * 7n, -huge * 13n, -huge],
    ])("preserves signed remainders for (%s, %s) and normalizes only on request", (a, b, expected) => {
        expect(gcdBigSigned(a, b)).toBe(expected);
        expect(gcdBig(a, b)).toBe(expected < 0n ? -expected : expected);
    });
});
