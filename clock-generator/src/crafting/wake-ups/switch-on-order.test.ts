import { expect, test } from "vitest";
import { switchedOnFirst } from "./switch-on-order";

test("of two on one decider the other counts as updated first, also in a tick that is not sorted by the deciders", () => {
    const one = { decider_build_order: 1, scheduler_place: 0 }, two = { decider_build_order: 1, scheduler_place: 1 };
    for (const unsorted of [false, true]) {
        expect(switchedOnFirst(one, two, unsorted)).toBe(false);
        expect(switchedOnFirst(two, one, unsorted)).toBe(false);
    }
});
