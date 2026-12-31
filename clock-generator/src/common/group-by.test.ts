import { describe, expect, it } from "vitest";
import { groupBy, pushTo } from "./group-by";

describe("groupBy", () => {
    it("keeps the order of keys and rows, including when a key comes back later", () => {
        const rows = [
            { key: "b", id: 1 },
            { key: "a", id: 2 },
            { key: "b", id: 3 },
            { key: "c", id: 4 },
            { key: "a", id: 5 },
        ];
        const grouped = groupBy(rows, row => row.key);
        expect([...grouped.keys()]).toEqual(["b", "a", "c"]);
        expect([...grouped.values()]).toEqual([
            [{ key: "b", id: 1 }, { key: "b", id: 3 }],
            [{ key: "a", id: 2 }, { key: "a", id: 5 }],
            [{ key: "c", id: 4 }],
        ]);
    });

    it("keeps insertion order for integer-like keys", () => {
        const grouped = groupBy(["2:x", "1:y", "2:z"], row => row.split(":")[0]);
        expect([...grouped.keys()]).toEqual(["2", "1"]);
    });

    it("returns an empty map for empty input", () => {
        expect([...groupBy([], (row: string) => row)]).toEqual([]);
    });
});

describe("pushTo", () => {
    it("creates a list for a missing key and changes the list it finds in place", () => {
        const map = new Map<string, number[]>();
        pushTo(map, "b", 1);
        const list = map.get("b")!;
        pushTo(map, "a", 2);
        pushTo(map, "b", 3);
        expect(map.get("b")).toBe(list);
        expect([...map.entries()]).toEqual([["b", [1, 3]], ["a", [2]]]);
    });
});
