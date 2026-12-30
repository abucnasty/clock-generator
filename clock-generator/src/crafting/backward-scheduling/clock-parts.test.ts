import { describe, expect, it } from "vitest";
import { itemRef } from "../../data/item-ref";
import type { PlannerNode } from "../../data-types/planner-facts";
import type { BuildModel, ModelInserter } from "./build-model";
import { answersOf, DistinctClocks, merged, transferGroupsOf, terminalsOf, wrap, type TickRange } from "./clock-parts";

describe("merged", () => {
    it("joins ranges that overlap or touch, in any order", () => {
        expect(merged([[20, 25], [0, 3], [4, 6], [22, 23], [8, 9]])).toEqual([[0, 6], [8, 9], [20, 25]]);
        expect(merged([])).toEqual([]);
    });
});

describe("the start that a hand answers", () => {
    const ticks = [10, 24, 43], answers = (...late: number[]) => answersOf(ticks, late.map((it, latched_start) => ({ latched_start, late: it })), 100);

    it("is the next one where every hand begins on it", () => {
        expect(answers(14, 19, 67)).toEqual([{ start: 1, late: 0 }, { start: 2, late: 0 }, { start: 0, late: 0 }]);
    });

    it("stays its own where one hand comes before the next one", () => {
        expect(answers(14, 18, 67)).toEqual([{ start: 0, late: 14 }, { start: 1, late: 18 }, { start: 2, late: 67 }]);
    });

    it("is the last start of the next hand that had come, where a hand has several", () => {
        const late = [{ latched_start: 0, late: 40 }, { latched_start: 2, late: 70 }];
        expect(answersOf(ticks, late, 100, new Set([2]))).toEqual([{ start: 2, late: 7 }, { start: 0, late: 3 }]);
    });
});

describe("wrap", () => {
    it("keeps a window inside the window cycle", () => {
        expect(wrap(10, 5, 60)).toEqual([[10, 14]]);
        expect(wrap(55, 5, 60)).toEqual([[55, 59]]);
    });

    it("cuts a window at the end of the window cycle", () => {
        expect(wrap(58, 5, 60)).toEqual([[58, 59], [0, 2]]);
        expect(wrap(-2, 5, 60)).toEqual([[58, 59], [0, 2]]);
    });

    it("opens the whole window cycle for a window that is as long", () => {
        expect(wrap(7, 60, 60)).toEqual([[0, 59]]);
    });
});

describe("DistinctClocks", () => {
    it("knows a clock again that repeats another, but not one that is moved by some ticks", () => {
        const distinct = new DistinctClocks();
        const add = (window_cycle_ticks: number, one: TickRange[], two: TickRange[]) => distinct.add({ window_cycle_ticks, windows: { one, two } });
        expect(add(60, [[2, 5]], [[30, 35]])).toBe(true);
        expect(add(120, [[2, 5], [62, 65]], [[30, 35], [90, 95]])).toBe(false);
        // 27 ticks later, so that the second window goes over the end of the window cycle
        expect(add(60, [[29, 32]], [[0, 2], [57, 59]])).toBe(true);
        // only one of the two is moved, and a window more in one of two periods
        expect(add(60, [[2, 5]], [[31, 36]])).toBe(true);
        expect(add(120, [[2, 5], [62, 65]], [[30, 35], [50, 50], [90, 95]])).toBe(true);
    });
});

describe("terminalsOf", () => {
    it("has the inserter that puts the output on a lane from which another one takes an ingredient", () => {
        const LANE = "belt:1/lane:1", machine = { key: "machine:1", kind: "machine" }, lane = { key: LANE, kind: "lane" };
        const inserters = [
            { id: "inserter:1", source: machine, sink: lane, items: [{ key: "production-science-pack|normal", from: machine.key, from_lanes: [], to: LANE }] },
            { id: "inserter:2", source: lane, sink: machine, items: [{ key: "electric-furnace|normal", from: LANE, from_lanes: [LANE], to: machine.key }] },
        ];
        const model = { facts: { target: { counts: "made" } }, inserters } as unknown as BuildModel;
        expect(terminalsOf(model, new Map([["inserter:1", 1], ["inserter:2", 1]])).map(it => it.id)).toEqual(["inserter:1"]);
    });
});

describe("transferGroupsOf", () => {
    const PLATE = "iron-plate|normal", GEAR = "iron-gear-wheel|normal";
    const inserter = (id: string, from: string, to: string, key: string, hand: number) =>
        ({ id, items: [{ key, hand, from, to }] }) as unknown as ModelInserter;
    /** A machine that makes a gear of two plates, and takes no more plates from `ingredients_blocked_at` gears on */
    const buildWith = (plates: number, gears: number, ingredients_blocked_at: number) => {
        const machine = {
            key: "machine:1", kind: "machine",
            production: { inputs: [{ item: itemRef("iron-plate"), per_craft: 2 }] },
            yield: { results: [{ item: itemRef("iron-gear-wheel"), main: true, expected_per_craft: 1 }] },
            output_block: { per_result: [{ item: itemRef("iron-gear-wheel"), ingredients_blocked_at }] },
        } as unknown as PlannerNode;
        return {
            model: {
                nodes: new Map([[machine.key, machine]]),
                inserters: [inserter("inserter:1", "chest:1", "machine:1", PLATE, plates), inserter("inserter:2", "machine:1", "chest:2", GEAR, gears)],
            },
            hands: new Map([["inserter:1", 1], ["inserter:2", 1]]),
        };
    };

    it("finds a rest that blocks the machine and fills no hand", () => {
        // three gears a hand leave 3, 2, 1 and 0 over after hands of four
        expect(transferGroupsOf(buildWith(6, 4, 2))).toEqual([{ machine: "machine:1", item: PLATE, feeders: ["inserter:1"], hands: 4 }]);
    });

    it("finds none where each hand of the ingredient fills a hand of the product", () => {
        expect(transferGroupsOf(buildWith(8, 4, 2))).toEqual([]);
    });

    it("finds none where the machine blocks only after a whole hand", () => {
        expect(transferGroupsOf(buildWith(6, 4, 4))).toEqual([]);
    });
});
