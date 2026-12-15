import { describe, expect, it } from "vitest";
import { aloneReadOf, copiesTakesOf, stockOf } from "./core-result";

const plate = { name: "iron-plate", quality: "uncommon" } as const;
const arm = "inserter:1";
const at = (tick: number, item: object | string | null, items: number) => ({ tick, item, items });

describe("item-bearing drop and copy responses", () => {
    it("decodes held items and empty hands and finds a hand size by value", () => {
        const hands = [at(0, plate, 4), at(8, null, 0)];
        const read = aloneReadOf({
            drops: [{ id: arm, hands, pickups: [hands[0]], last_tick: 10, hand_ends: [8], hand_sizes: [[plate, 4]] }],
        }, [arm], [arm]);
        expect(read.recorders.get(arm)?.hands).toEqual(hands);
        expect(read.handOf(arm, { ...plate } as never)).toBe(4);
    });

    it("refuses a legacy item string and names the bad field", () => {
        expect(() => aloneReadOf({
            drops: [{ id: arm, hands: [at(0, "iron-plate", 4)], pickups: [], last_tick: 10, hand_ends: [], hand_sizes: [] }],
        }, [arm], [arm])).toThrow(/drops.*hands.*item/);
    });

    it("preserves copy take and stop items and finds pickup ticks by value", () => {
        const hands = [at(4, plate, 4), at(8, null, 0)];
        const read = copiesTakesOf({
            takes: [{ belt_id: 1, lane: 1, item: plate, copy: 0, inserter_id: arm, hands }],
            made: [],
            last_tick: 10,
            stops: [{ copy: 0, inserter_id: arm, stopped: [{ tick: 6, item: plate, stop: true }], pickups: [[plate, [4]]] }],
            taker_hands: [[arm, hands]],
        });
        expect(read.takes[0]).toMatchObject({ item: plate, hands });
        expect(read.taker_hands.get(arm)).toEqual(hands);
        const stop = read.stops[0] as { stopped: unknown[]; pickups: { get(item: object): unknown } };
        expect(stop.stopped[0]).toMatchObject({ item: plate });
        expect(stop.pickups.get({ ...plate })).toEqual([4]);
    });
});

it("decodes qualified machine stock in runs and periods to the same value", () => {
    const machine = { machine_id: "machine:1", recipe: "iron-gear-wheel", outputs: [] };
    const runs = {
        form: "runs", ticks: 2,
        machines: [{ ...machine, inputs: [{ item: plate, series: [4, 2] }] }], inserters: [],
    };
    const periods = {
        form: "periods", ticks: 2, names: [], items: [],
        machines: [{ ...machine, inputs: [{ item: plate, series: [[4, 2], [], 0, 0, []] }] }], inserters: [],
    };
    const expected = {
        ticks: 2, machines: [{ ...machine, inputs: [{ item: plate, series: [4, 4] }] }], inserters: [],
    };
    expect(stockOf(runs)).toEqual(expected);
    expect(stockOf(periods)).toEqual(expected);
});
