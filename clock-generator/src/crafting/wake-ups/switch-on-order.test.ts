import { expect, test } from "vitest";
import { switchedOnFirst } from "./switch-on-order";

test("of two with one place in the wiring order the one with the later place in the update list is updated first", () => {
    const one = { decider_build_order: 1, scheduler_place: 0 }, two = { decider_build_order: 1, scheduler_place: 1 };
    for (const unsorted of [false, true]) {
        expect(switchedOnFirst(one, two, unsorted)).toBe(false);
        expect(switchedOnFirst(two, one, unsorted)).toBe(true);
    }
});
