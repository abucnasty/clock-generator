import { describe, expect, it } from "vitest";
import { itemRef } from "../data/item-ref";
import { isActiveRequestSection, requestRowStanding, slotFilterRowStanding } from "./chest-filters";

describe("chest-filters shared rules", () => {
    const items = new Set(["iron-plate", "copper-plate", "calcite", "iron-ore"]);

    it("classifies logistic request rows identically to the import", () => {
        expect(isActiveRequestSection({})).toBe(true);
        expect(isActiveRequestSection({ active: false })).toBe(false);
        expect(isActiveRequestSection({ multiplier: 0 })).toBe(false);

        expect(requestRowStanding({ item: "iron-plate", count: 50 }, {}, items)).toEqual({ kind: "counts", item: itemRef("iron-plate") });
        expect(requestRowStanding({ item: "iron-plate", count: 0 }, {}, items)).toEqual({ kind: "ignored" });
        expect(requestRowStanding({ item: "iron-plate", count: 50 }, { active: false }, items)).toEqual({ kind: "ignored" });
        expect(requestRowStanding({ item: "iron-plate", count: 50 }, { multiplier: 0 }, items)).toEqual({ kind: "ignored" });

        expect(requestRowStanding({ item: "calcite", count: 50, comparator: ">=" }, {}, items)).toEqual({ kind: "blocks", reason: "inexact" });
        expect(requestRowStanding({ item: "iron-plate", count: 50, quality: "quality-unknown" }, {}, items)).toEqual({ kind: "blocks", reason: "inexact" });
        expect(requestRowStanding({ item: "iron-plate", count: 50, type: "fluid" }, {}, items)).toEqual({ kind: "blocks", reason: "inexact" });
        expect(requestRowStanding({ item: "unknown-mod-item", count: 50 }, {}, items)).toEqual({ kind: "blocks", reason: "inexact" });
        expect(requestRowStanding({ item: "", count: 50 }, {}, items)).toEqual({ kind: "blocks", reason: "inexact" });
        expect(requestRowStanding({ item: "copper-plate", count: 50, quality: "rare" }, {}, items)).toEqual({
            kind: "blocks", reason: "quality", item: "copper-plate", quality: "rare",
        });
    });

    it("classifies vehicle slot filter rows identically to the import", () => {
        expect(slotFilterRowStanding({ item: "iron-ore" })).toEqual({ kind: "counts", item: itemRef("iron-ore") });
        expect(slotFilterRowStanding({ item: "iron-ore", quality: "rare", comparator: "=" })).toEqual({ kind: "counts", item: itemRef("iron-ore", "rare") });
        expect(slotFilterRowStanding({ item: "no-item" })).toEqual({ kind: "blocks" });
        expect(slotFilterRowStanding({ item: "deconstruction-planner" })).toEqual({ kind: "blocks" });
        expect(slotFilterRowStanding({ item: "iron-ore", quality: "rare", comparator: ">=" })).toEqual({ kind: "ignored" });
        expect(slotFilterRowStanding({ item: "iron-ore", quality: "quality-unknown", comparator: "=" })).toEqual({ kind: "ignored" });
        expect(slotFilterRowStanding({ item: "" })).toEqual({ kind: "ignored" });
        expect(slotFilterRowStanding({ item: "bad/name" })).toEqual({ kind: "ignored" });
    });
});
