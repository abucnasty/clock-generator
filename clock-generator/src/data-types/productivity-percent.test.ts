import { describe, expect, it } from "vitest";
import { productivityFactorOf, productivityRatioOf } from "./productivity-percent";

describe("a productivity in percent", () => {
    it.each([
        { percent: 0, ratio: 0, factor: "1" },
        { percent: 50, ratio: 0.5, factor: "3/2" },
        { percent: 300, ratio: 3, factor: "4" },
        { percent: 79990, ratio: 799.9, factor: "8009/10" },
        // The record holds this one. The ratio is the double nearest to the percent (itself a double) over 100
        { percent: 80010.00000001132, ratio: 800.1000000001133, factor: "2002750000000283/2500000000000" },
    ])("$percent gives the ratio $ratio and the exact factor $factor", ({ percent, ratio, factor }) => {
        expect(productivityRatioOf(percent)).toBe(ratio);
        expect(productivityFactorOf(percent).toString()).toBe(factor);
    });
});
