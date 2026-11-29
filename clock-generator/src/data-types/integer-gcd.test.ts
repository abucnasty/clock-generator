import { describe, expect, it } from "vitest";
import { gcdBig, gcdBigSigned, gcdNumberSigned } from "./fraction";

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
