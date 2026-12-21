import { expect, it } from "vitest";
import { stockOf } from "./core-result-stock";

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
