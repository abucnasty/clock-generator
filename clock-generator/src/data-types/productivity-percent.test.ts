import { describe, expect, it } from "vitest";
import { amountPerCraftOf } from "../entities/machine/machine";
import { ProductivityPercent } from "./productivity-percent";

describe("ProductivityPercent", () => {
    it.each([
        { percent: 0, ratio: 0, factor: "1" },
        { percent: 50, ratio: 0.5, factor: "3/2" },
        { percent: 82.7, ratio: 0.8270000000000001, factor: "1827/1000" },
        { percent: 300, ratio: 3, factor: "4" },
        { percent: 79990, ratio: 799.9, factor: "8009/10" },
        { percent: -10, ratio: -0.1, factor: "9/10" },
    ])("$percent has the ratio $ratio and the factor $factor", ({ percent, ratio, factor }) => {
        expect(ProductivityPercent.of(percent).ratio).toBe(ratio);
        expect(ProductivityPercent.of(percent).factor.toString()).toBe(factor);
    });

    it("takes the sum of a drill's modules and research, which is not a round number", () => {
        const productivity = ProductivityPercent.of(80010.00000001132);

        expect(productivity.ratio).toBeCloseTo(800.10000000011, 11);
        expect(productivity.factor.toDecimal()).toBeCloseTo(801.10000000011, 11);
    });

    it.each([NaN, Infinity, -Infinity])("refuses %s", percent => {
        expect(() => ProductivityPercent.of(percent)).toThrow(`Invalid productivity percent: ${percent}`);
    });

    it("cannot be taken for a ratio, nor a ratio for it", () => {
        // held by the type check, which fails on a directive that no longer hides an error; nothing here is called
        const productivity = ProductivityPercent.of(50);
        const barAfter = (ratio: number) => ratio;
        const refused = [
            // @ts-expect-error a ratio is no percent
            () => amountPerCraftOf({ type: "item", name: "iron-plate", amount: 1 }, productivity.ratio),
            // @ts-expect-error a percent is no ratio
            () => barAfter(productivity),
            // @ts-expect-error a percent is not calculated with
            () => 2 * productivity,
        ];

        expect(refused).toHaveLength(3);
    });
});
