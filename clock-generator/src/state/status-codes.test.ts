import { describe, expect, it } from "vitest";
import { CraftingStatus, DrillStatusCode, InserterPhase } from "../../tests/state/phase-codes";

/** The codes of a table are 0, 1, 2, ... in the order of its keys */
function expectDense(codes: Record<string, number>): void {
    expect(Object.values(codes)).toEqual(Object.values(codes).map((_, index) => index));
}

describe("status codes", () => {
    it("number the crafting statuses densely", () => {
        expectDense(CraftingStatus);
    });

    it("number the drill statuses densely", () => {
        expectDense(DrillStatusCode);
    });

    it("number the inserter phases densely", () => {
        expectDense(InserterPhase);
    });
});
