import { expect, it } from "vitest";
import { stockOf, verifiedStockOf } from "./core-result-stock";

it("expands run lengths and detects a changed value or count", () => {
    const decode = (runs: number[]) => stockOf({ form: "runs", machines: [{ progress: runs }] });
    const expected = { machines: [{ progress: [3, 3, 4] }] };
    expect(decode([3, 2, 4, 1])).toEqual(expected);
    expect(decode([3, 3, 4, 1])).not.toEqual(expected);
    expect(decode([4, 2, 4, 1])).not.toEqual(expected);
    expect(() => decode([3, 2, 4])).toThrow("not a run list");
});

it("retains periodic repeats, prelude values and coded state names", () => {
    const decode = (repeat: number, prelude: number, code: number) => stockOf({ form: "periods", names: ["working", "waiting"], items: [null],
        machines: [{ progress: [[prelude, 1], [2, 1], repeat, 0, []] }], inserters: [{ factorio_state: [[code, 1], [], 0, 0, []] }] });
    const expected = { machines: [{ progress: [1, 2, 2] }], inserters: [{ factorio_state: ["waiting"] }] };
    expect(decode(2, 1, 1)).toEqual(expected);
    expect(decode(3, 1, 1)).not.toEqual(expected);
    expect(decode(2, 4, 1)).not.toEqual(expected);
    expect(decode(2, 1, 0)).not.toEqual(expected);
});

it("refuses to read a series that a recording of the hands alone leaves out", () => {
    const recorded = (detail: string) => verifiedStockOf({ form: "runs", ticks: 2, detail, machines: [], inserters: [{
        inserter_id: "inserter:1", held: [1, 2], held_item: [null, 2], status: [], factorio_state: [] }] }).inserters[0];
    const hand = recorded("hand-items");
    expect(hand.held).toEqual([1, 1]);
    expect(hand.held_item).toEqual([null, null]);
    for (const key of ["status", "factorio_state", "at_pickup", "drop_room"] as const) {
        expect(() => hand[key]).toThrow(`inserter:1.${key} is not recorded in "hand-items"`);
    }
    // the other details keep an unrecorded series empty or absent
    const wider = recorded("hands");
    expect(wider.status).toEqual([]);
    expect(wider.drop_room).toBeUndefined();
});
