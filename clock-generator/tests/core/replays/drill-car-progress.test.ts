import { describe, expect, it } from "vitest";
import { askCorePart, type PartDrill, type PartStep } from "../core-part";

/** The car's recorded takes precede the drill update in the same tick. */
function carRows(productivity: number, speed_bonus: number, filtered: number, ticks: number, take: (tick: number) => number = () => 0) {
    const config = {
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }], belts: [], inserters: [],
        drills: { configs: [{ id: 1, type: "big-mining-drill", mined_item_name: { name: "iron-ore", quality: "normal" }, speed_bonus, productivity, target: { type: "chest", id: 1 } }] },
        chests: [{ type: "car", id: 1, slot_filters: Array.from({ length: filtered }, (_, index) => ({ slot: index + 1, item: { name: "copper-plate", quality: "normal" } })) }],
    };
    // the drill moves no bar in its first tick, the row before the recorded first
    const steps: PartStep[] = [{ drill_tick: { drill: "drill:1", enabled: true, tick: 1, bonus_progress: true } }];
    const offsets: number[] = [];
    for (let tick = 1; tick <= ticks; tick++) {
        const quantity = take(tick);
        if (quantity > 0) steps.push({ container_take: { container: "chest:1", item: { name: "iron-ore", quality: "normal" }, quantity } });
        offsets.push(steps.length);
        steps.push({ drill_tick: { drill: "drill:1", enabled: true, tick: tick + 1, bonus_progress: true } },
            { container: { container: "chest:1", item: { name: "iron-ore", quality: "normal" } } });
    }
    const { answers } = askCorePart(config, steps);
    return offsets.map(i => ({ ...(answers[i] as PartDrill & { bonus: number }), stock: answers[i + 1] as number }));
}

describe("the mining bars and held ore of the recorded big drill and car", () => {
    it("wraps its mining bar at ticks 4 and 8 and its bonus bar at tick 6", () => {
        const rows = carRows(70, 5, 78, 8);
        expect(rows.map((row, i) => row.held + row.stock - (i === 0 ? 0 : rows[i - 1].held + rows[i - 1].stock)))
            .toEqual([0, 0, 0, 1, 0, 1, 0, 1]);
        expect(rows[7].progress).toBe(0);
        expect(rows[7].bonus).toBeCloseTo(0.4, 12);
    });

    it("wraps at tick 97 on three speed modules", () => {
        const rows = carRows(0, 3.75, 0, 97);
        expect(rows[95].held + rows[95].stock).toBe(18);
        expect(rows[95].progress).toBeCloseTo(0.9999999999999986, 15);
        expect(rows[95].progress).toBeLessThan(1);
        expect(rows[96].held + rows[96].stock).toBe(19);
        expect(rows[96].progress).toBeCloseTo(0.1979166666666654, 12);
    });

    // car-l8: 0.425 a tick into a car with 100 ore of room, a yellow inserter taking 2, then 4 a swing
    const takes = new Map([[8, 2], [78, 4], [148, 4], [218, 4], [288, 4]]);
    const counts_to_44 = [0, 0, 0, 0, 0, 1, 1, 2, 0, 1, 1, 1, 1, 3, 3, 3, 3, 4, 4, 5, 5, 6, 6, 6, 7, 8, 8, 8, 8, 9, 10, 10, 10, 11,
        11, 11, 12, 13, 13, 13, 13, 15, 15, 15, 15];
    const bonus_to_44 = [0, 0.175, 0.35, 0.525, 0.7, 0.875, 0.05, 0.225, 0.4, 0.575, 0.75, 0.925, 0.1, 0.275, 0.45, 0.625, 0.8,
        0.975, 0.15, 0.325, 0.5, 0.675, 0.85, 0.025, 0.2, 0.375, 0.55, 0.725, 0.9, 0.075, 0.25, 0.425, 0.6, 0.775, 0.95, 0.125, 0.3,
        0.475, 0.65, 0.825, 0, 0.175, 0.35, 0.525, 0.7];
    // the car full from tick 270: the drill mines on until its bar wraps (272), then holds that item and waits, its bars
    // still, until the inserter takes 4 (288): it drops the item in that tick and mines again
    const counts_262_to_291 = [96, 96, 97, 98, 98, 98, 98, 99, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100,
        100, 100, 100, 100, 97, 97, 97, 98];
    const mining_262_to_291 = [0.5, 0.75, 0, 0.25, 0.5, 0.75, 0, 0.25, 0.5, 0.75, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0.25, 0.5, 0.75, 0];
    const bonus_262_to_291 = [0.85, 0.025, 0.2, 0.375, 0.55, 0.725, 0.9, 0.075, 0.25, 0.425, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6,
        0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.775, 0.95, 0.125, 0.3];

    it("drops a tick later and waits with the full car until its next take", () => {
        const rows = carRows(70, 5, 78, 291, tick => takes.get(tick) ?? 0);
        for (const [index, row] of rows.entries()) {
            const tick = index + 1;
            if (tick <= 44) {
                expect(row.stock, `count at ${tick}`).toBe(counts_to_44[tick]);
                expect(row.progress, `mining bar at ${tick}`).toBe([0, 0.25, 0.5, 0.75][tick % 4]);
                expect(row.bonus, `bonus bar at ${tick}`).toBeCloseTo(bonus_to_44[tick], 9);
            }
            if (tick >= 262) {
                expect(row.stock, `count at ${tick}`).toBe(counts_262_to_291[tick - 262]);
                expect(row.progress, `mining bar at ${tick}`).toBe(mining_262_to_291[tick - 262]);
                expect(row.bonus, `bonus bar at ${tick}`).toBeCloseTo(bonus_262_to_291[tick - 262], 9);
            }
            if (tick >= 272 && tick < 288) expect(row.held, `held at ${tick}`).toBe(1);
        }
    });

    it("places 5, mines 201, then places 11 when the full car gets room", () => {
        const totals = [0, 0, 199, 383, 583, 784, 984, 1184, 1384, 1585, 1785, 1969, 2169, 2370, 2570, 2770, 2970, 3171, 3371, 3555,
            3750, 3750, 3750, 3750, 3750, 3750, 3750, 3739, 3750, 3750, 3750, 3750, 3750, 3750];
        const mining = [0, 0.25, 0.5, 0.75, 0, 0.25, 0.5, 0.75, 0, 0.25, 0.5, 0.75, 0, 0.25, 0.5, 0.75, 0, 0.25, 0.5, 0.75, 0.75,
            0.75, 0.75, 0.75, 0.75, 0.75, 0.75, 0, 0, 0, 0, 0, 0, 0];
        const rows = carRows(79990, 5, 5, totals.length - 1, tick => (tick - 3) % 8 === 0 ? 16 : 0);
        for (const [index, row] of rows.entries()) {
            const tick = index + 1;
            expect(row.stock, `total at ${tick}`).toBe(totals[tick]);
            expect(row.progress, `mining bar at ${tick}`).toBe(mining[tick]);
            if (tick === 27) expect(row.held).toBe(201);
            if (tick === 28) expect(row.held).toBe(190);
        }
    });
});
