import { describe, expect, it } from "vitest";
import { ConnectedComponents } from "./connected-components";

describe("ConnectedComponents", () => {
    it("gives the groups and their members in the order they were added, whatever the order of the joins", () => {
        const connected = new ConnectedComponents(["a", "b", "c", "d", "e", "f"]);
        connected.join("f", "d");
        connected.join("e", "b");
        connected.join("d", "b");
        expect(connected.groups()).toEqual([["a"], ["b", "d", "e", "f"], ["c"]]);
    });

    it("lets the member added first represent its group, also where the joins name it last", () => {
        const connected = new ConnectedComponents([3, 1, 2, 0]);
        connected.join(0, 2);
        connected.join(2, 1);
        expect([3, 1, 2, 0].map(member => connected.find(member))).toEqual([3, 1, 1, 1]);
        connected.join(1, 3);
        expect([3, 1, 2, 0].map(member => connected.find(member))).toEqual([3, 3, 3, 3]);
    });

    it("adds a member when it is first looked up or joined, and not when it is only asked for", () => {
        const connected = new ConnectedComponents<string>();
        expect(connected.has("a")).toBe(false);
        expect(connected.groups()).toEqual([]);
        expect(connected.find("a")).toBe("a");
        connected.join("c", "b");
        expect(["a", "b", "c"].map(member => connected.has(member))).toEqual([true, true, true]);
        expect(connected.groups()).toEqual([["a"], ["c", "b"]]);
    });

    it("changes nothing when members of one group are joined again, or a member with itself", () => {
        const connected = new ConnectedComponents(["a", "b", "c", "d"]);
        connected.join("a", "b");
        connected.join("b", "c");
        const before = connected.groups();
        connected.join("a", "b");
        connected.join("c", "a");
        connected.join("d", "d");
        expect(connected.groups()).toEqual(before);
        expect(before).toEqual([["a", "b", "c"], ["d"]]);
    });

    it("tells objects apart by identity", () => {
        const [first, same_text, last] = [{ id: 1 }, { id: 1 }, { id: 2 }];
        const connected = new ConnectedComponents([first, same_text, last]);
        connected.join(last, first);
        expect(connected.find(last)).toBe(first);
        expect(connected.find(same_text)).toBe(same_text);
        expect(connected.groups()).toEqual([[first, last], [same_text]]);
    });
});
