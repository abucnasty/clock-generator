import { describe, expect, it } from "vitest";
import { compareEntityKeys, EntityId } from "./entity-id";

describe("the order of entities", () => {
    it("goes by kind, then by number and not by the text of the number", () => {
        expect(["machine:2", "inserter:10", "drill:11", "inserter:9", "machine:10"].sort(compareEntityKeys))
            .toEqual(["drill:11", "inserter:9", "inserter:10", "machine:2", "machine:10"]);
        expect(EntityId.forInserter(9).compareTo(EntityId.forInserter(10))).toBeLessThan(0);
    });
});
