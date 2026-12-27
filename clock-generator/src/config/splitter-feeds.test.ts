import { describe, expect, it } from "vitest";
import { itemRef } from "../data/item-ref";
import { splitterFeedCounts } from "./splitter-feeds";

const copper = itemRef("copper-plate");
const feed = (lane: 1 | 2) => ({ inserter: 4, belt: 2, lane, item: copper });

describe("splitterFeedCounts, as the core reads a splitter feed", () => {
    it("counts a feed to lane 1 when lane 1 of the source belt carries the item", () => {
        expect(splitterFeedCounts(feed(1), 1, [copper, null], "belt:2")).toBe(true);
    });

    it("does not count a feed to lane 2 when lane 2 of the source belt is empty", () => {
        expect(splitterFeedCounts(feed(2), 1, [copper, null], "belt:2")).toBe(false);
    });

    it("does not count a feed to lane 1 when lane 1 carries another item", () => {
        expect(splitterFeedCounts(feed(1), 1, [itemRef("iron-plate"), copper], "belt:2")).toBe(false);
    });

    it("does not count a feed whose feeder drops onto another belt than the one it names", () => {
        expect(splitterFeedCounts(feed(1), 1, [copper, null], "belt:3")).toBe(false);
    });
});
