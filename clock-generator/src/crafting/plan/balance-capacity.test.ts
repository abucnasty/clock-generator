import { describe, expect, it } from "vitest";
import { fraction } from "../../data-types/fraction";
import { cappedShares } from "./balance-capacity";

// the core's `capped_shares` has the same cases (planning/capped_shares.rs)
describe("items shared among the fillers of an export belt", () => {
    it.each([
        ["the slower one makes less, and neither all it can", 56, [16, 16], [40, 20], ["7/3", "7/6"]],
        ["two slower ones, the third takes the rest", 60, [10, 10, 10], [15, 15, 60], ["1", "1", "4"]],
        ["at all that they can make", 60, [16, 16], [40, 20], ["5/2", "5/4"]],
        ["hands of two sizes", 48, [8, 16], [20, 64], ["2", "2"]],
        ["an even share that fits stays", 40, [16, 16], [40, 20], "even"],
        ["more than all can make", 61, [16, 16], [40, 20], null],
    ])("%s", (_name, items, hands, capacities, expected) => {
        const shares = cappedShares(fraction(items), hands, capacities.map(it => fraction(it)));
        expect(Array.isArray(shares) ? shares.map(String) : shares).toEqual(expected);
    });
});
