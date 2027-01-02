import { describe, expect, it } from "vitest";
import { fraction } from "../../data-types/fraction";
import { cappedShares } from "./balance-capacity";

// the core's `capped_shares` has the same cases (planning/capped_shares.rs)
describe("items shared among the fillers of an export belt", () => {
    it.each([
        ["the slower one makes what it can", 56, [16, 16], [40, 20], ["5/2", "1"]],
        ["two full, the third takes the rest", 90, [10, 10, 10], [20, 15, 60], ["2", "1", "6"]],
        ["at all that they can make", 60, [16, 16], [40, 20], ["5/2", "5/4"]],
        ["hands of two sizes", 48, [8, 16], [16, 64], ["2", "2"]],
        ["an even share that fits stays", 40, [16, 16], [40, 20], null],
        ["more than all can make", 61, [16, 16], [40, 20], null],
    ])("%s", (_name, items, hands, capacities, expected) => {
        expect(cappedShares(fraction(items), hands, capacities.map(it => fraction(it)))?.map(String) ?? null).toEqual(expected);
    });
});
