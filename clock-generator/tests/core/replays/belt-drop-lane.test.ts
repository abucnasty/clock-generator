import { itemRef } from '../../../src/data/item-ref';
import { describe, expect, test } from "vitest";
import { askCorePart, handOf } from "../core-part";

/**
 * The two lane choices of tests/game/mechanics/belt-drop-lane/recordings.test.ts, asked of the core: where a belt's drop
 * has no named spot, the drop goes on the lane naming the item, else on the lane of the larger belt stack (the first when
 * they are equal), and the hand is cut to whole belt stacks of that lane. The checks of the recordings stay in that file.
 */
const INSERTER = "inserter:1";

/** A machine that makes gears, dropping onto a belt of two lanes with no drop spot named; the lanes name the given items */
function configOf(lanes: [string, string], stack_sizes: [number, number] = [4, 4]) {
    return {
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: lanes.map((name, index) => ({ ingredient: name === '' ? null : itemRef(name), stack_size: stack_sizes[index] })) }],
        inserters: [{ id: 1, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 16, filters: [{ name: "iron-gear-wheel", quality: "normal" }] }],
    };
}

/** The lanes (1, 2) the core's drop leaves stacks on, for a hand of 16 gears */
function dropLanes(lanes: [string, string], stack_sizes: [number, number] = [4, 4]): number[] {
    const { answers } = askCorePart(configOf(lanes, stack_sizes), [
        { hold: { inserter: INSERTER, item: { name: "iron-gear-wheel", quality: "normal" }, quantity: 16 } },
        { drop: { inserter: INSERTER, tick: 0 } },
        { drop_lanes: { inserter: INSERTER } },
    ]);
    return (answers[2] as number[]).flatMap((stacks, index) => stacks > 0 ? [index + 1] : []);
}

const handFor = (lanes: [string, string], stack_sizes: [number, number]) => handOf(askCorePart(configOf(lanes, stack_sizes), []).build, INSERTER, { name: "iron-gear-wheel", quality: "normal" });

describe("the two lane choices of the core", () => {
    test("the item named on a lane goes on that lane, the geometry of the inserter not asked", () => {
        expect(dropLanes(["iron-gear-wheel", "copper-plate"])).toEqual([1]);
        expect(dropLanes(["copper-plate", "iron-gear-wheel"])).toEqual([2]);
    });

    test("an item no lane names goes on the lane with the larger stack, the first when they are equal", () => {
        expect(dropLanes(["copper-plate", "iron-plate"])).toEqual([1]);
        expect(dropLanes(["", "iron-plate"])).toEqual([1]);
        expect(dropLanes(["copper-plate", "iron-plate"], [2, 4])).toEqual([2]);
    });

    test("the hand size of an item no lane names is cut to the belt stacks of the same lane choice: 16 in stacks of 4, 15 in stacks of 3", () => {
        // the lanes' stacks differ only here: the game has one belt stack size for all of a force's belts
        expect(handFor(["copper-plate", "iron-plate"], [3, 4])).toBe(16);
        expect(handFor(["copper-plate", "iron-plate"], [4, 3])).toBe(16);
        expect(handFor(["copper-plate", "iron-plate"], [2, 3])).toBe(15);
        // an item a lane names takes that lane's stack
        expect(handFor(["iron-gear-wheel", "iron-plate"], [3, 4])).toBe(15);
    });
});
