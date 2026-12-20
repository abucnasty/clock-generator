import { describe, expect, it } from "vitest";
import { TargetProductionRateConfigSchema } from "./schema-entities";
import { AssertionError } from "../common/assert";
import { exactCycleLcm } from "./setpoint-rate";

describe("exact cycle multipliers", () => {
    const rate = { numerator: 1, denominator: 1 };
    const message = "The cycle multiplier at 1/1 items/s exceeds exact precision.";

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
