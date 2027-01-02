import { describe, expect, it } from "vitest";
import { TargetProductionRateConfigSchema } from "./schema-entities";
import { AssertionError } from "../common/assert";
import { compareRateToCapacity, exactCycleLcm, exceedsRatePrecision, isAboveCapacity, laneRateOf } from "./setpoint-rate";
import { copiesValueIssue } from "./copies-value";

describe("exact cycle multipliers", () => {
    const rate = { numerator: 1, denominator: 1 };
    const message = "The number of output cycles at 1/1 items/s exceeds exact precision.";

    it("keeps a maximum safe multiplier and refuses an inexact product", () => {
        expect(exactCycleLcm(Number.MAX_SAFE_INTEGER, 1, rate)).toBe(Number.MAX_SAFE_INTEGER);
        expect(() => exactCycleLcm(Number.MAX_SAFE_INTEGER, 2, rate)).toThrowError(new AssertionError(message));
    });

    it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])("refuses either invalid operand %s", invalid => {
        for (const [a, b] of [[invalid, 1], [1, invalid]]) {
            expect(() => exactCycleLcm(a, b, rate)).toThrowError(AssertionError);
            expect(() => exactCycleLcm(a, b, rate)).toThrowError(message);
        }
    });
});

const parse = (items_per_second: unknown, copies = 1) =>
    TargetProductionRateConfigSchema.safeParse({ item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second, copies });

describe("the total rate on the wire", () => {
    it.each([2, 2.5])("preserves the numeric payload %s", rate => {
        expect(parse(rate).data?.items_per_second).toBe(rate);
    });

    it("accepts and orders a reduced pair, including an explicit whole fraction", () => {
        for (const denominator of [7, 1]) {
            expect(JSON.stringify(parse({ denominator, numerator: 16 }).data?.items_per_second))
                .toBe(JSON.stringify({ numerator: 16, denominator }));
        }
    });

    it.each([0, -1, NaN, Infinity, "", "16/7", {}, { numerator: 1 }, { numerator: 1, denominator: 0 },
        { numerator: -1, denominator: 3 }, { numerator: 1.5, denominator: 2 }, { numerator: 1, denominator: 2 ** 53 },
        { numerator: 32, denominator: 14 }, { numerator: 16, denominator: 7, extra: true }])("rejects malformed rates", rate => {
        expect(parse(rate).success).toBe(false);
    });

    it("reports exact unit conversion precision at the rate field", () => {
        const pair = { numerator: 1, denominator: 100_000_000_000_000 };
        expect(parse(pair).success).toBe(true);
        for (const result of [parse(pair, 2), parse({ numerator: 1, denominator: Number.MAX_SAFE_INTEGER })]) {
            expect(result.error?.issues).toContainEqual(expect.objectContaining({ code: "custom", path: ["items_per_second"] }));
        }
    });
});

describe("the shared Copies and rate precision rules", () => {
    it("reads Copies as the schema does", () => {
        for (const accepted of [1, 0.5, 2.25, 5.5, 1 / 512]) expect(copiesValueIssue(accepted)).toBeNull();
        for (const below of [0, -1, -2.5, NaN, Infinity, -Infinity]) expect(copiesValueIssue(below)).toBe("not-positive");
        expect(copiesValueIssue(1 / 3)).toBe("not-short-decimal");
    });

    it("judges precision only for an exact rate at accepted Copies", () => {
        // a tick's share of 1/(2^53 - 1) items/s needs a denominator past the safe range
        const huge = { numerator: 1, denominator: Number.MAX_SAFE_INTEGER };
        expect(exceedsRatePrecision(huge, 1)).toBe(true);
        expect(exceedsRatePrecision({ numerator: 1, denominator: 1 }, 1)).toBe(false);
        expect(exceedsRatePrecision(Number.MAX_SAFE_INTEGER, 1)).toBe(false);
        expect(exceedsRatePrecision(huge, 0)).toBe(false);
        expect(exceedsRatePrecision(huge, 1 / 3)).toBe(false);
        // not a reduced pair: exactRateUnits refuses it, as the browser read it before
        expect(exceedsRatePrecision({ numerator: 2, denominator: 2 }, 1)).toBe(true);
    });
});

describe("a rate against a capacity", () => {
    const capacity = { numerator: 7, denominator: 6 };
    it.each([
        ["the capacity", 0, { above: false, below: false, equal: true }],
        ["half a billionth over it", 0.5, { above: false, below: false, equal: false }],
        ["a billionth over it", 1, { above: false, below: false, equal: false }],
        ["two billionths over it", 2, { above: true, below: false, equal: false }],
        ["half a billionth under it", -0.5, { above: false, below: true, equal: false }],
    ])("says the same of a fraction and of a decimal: %s", (_name, billionths, expected) => {
        const rate = { numerator: 7 * (2e9 + 2 * billionths), denominator: 12e9 };
        for (const copies of [1, 2.25]) {
            const total = { numerator: rate.numerator * copies * 4, denominator: rate.denominator * 4 };
            expect(compareRateToCapacity(total, [{ numerator: 2, denominator: 3 }, { numerator: 1, denominator: 2 }], copies)).toMatchObject(expected);
        }
        if (billionths !== 1) expect(isAboveCapacity(rate.numerator / rate.denominator, capacity.numerator / capacity.denominator)).toBe(expected.above);
    });
});

describe("the rate that a lane states", () => {
    it.each([
        ["a third", 10 / 3, "10/3"],
        ["a share of a third", 10 / 3 / 2 / 7, "5/21"],
        ["a whole number", 40, "40"],
        ["a short decimal", 7.25, "29/4"],
        ["six places", 0.123457, "123457/1000000"],
        ["more places than a simple fraction has", 0.12345678, "6172839/50000000"],
    ])("is the simplest fraction that the decimal stands for: %s", (_name, rate, expected) => {
        expect(laneRateOf(rate).toString()).toBe(expected);
    });
});
