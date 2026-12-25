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

it("unpacks a series at its first read only, and gives the same values at the second", () => {
    // longer than a list can be: unpacking it throws, so nothing has unpacked it while nothing has thrown
    const too_long = [[], [0, 1], 2 ** 32, 0, []];
    const short = [[1, 1], [2, 1], 2, 0, []];
    const { machines: [machine], inserters: [inserter] } = verifiedStockOf({
        form: "periods", ticks: 3, names: ["working"], items: [null],
        machines: [{
            machine_id: "machine:1", recipe: "iron-gear-wheel", status: [[], [0, 1], 3, 0, []],
            inputs: [{ item: { name: "iron-plate", quality: "normal" }, series: too_long }], outputs: [{ item: { name: "iron-gear-wheel", quality: "normal" }, series: short }],
            products_finished: too_long, crafting_progress: short,
        }],
        inserters: [{ inserter_id: "inserter:1", held: short, held_item: too_long, status: too_long, factorio_state: too_long }],
    });
    for (const read of [() => machine.crafting_progress, () => machine.outputs[0].series, () => inserter.held]) {
        const first = read();
        expect(first).toEqual([1, 2, 2]);
        expect(read()).toBe(first);
    }
    expect(machine.status).toEqual(["working", "working", "working"]);
    for (const read of [() => machine.products_finished, () => machine.inputs[0].series, () => inserter.held_item, () => inserter.status]) {
        expect(read).toThrow(RangeError);
    }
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

const textsOf = (machine: Record<string, unknown>, held: unknown) => ({
    form: "periods", ticks: 3, names: ["working"], items: [null],
    machines: [{ machine_id: "machine:1", recipe: "iron-gear-wheel", inputs: [], outputs: [], ...machine }],
    inserters: [{ inserter_id: "inserter:1", held }],
});

it("reads a series given as a text only where it is used, and refuses a broken one there with the message it had before", () => {
    const good = [[1, 1], [2, 1], 2, 0, []];
    const broken: [unknown, string][] = [
        [[[1, 1], [2, 1], 2, 0], "is a series of 4 parts"],
        [[[1, 1, 2], [], 0, 0, []], "prelude is not a run list"],
        [[[1, 0], [], 0, 0, []], "prelude has a run count 0"],
        [[[], [], 2, 0, []], "repeats an empty period"],
        [[[], [1, 1], 1.5, 0, []], "has a repeat 1.5"],
        [[[], [1, 1], 1, null, []], "has a step null"],
        [[[{ a: 1 }, 1], [], 0, 0, []], "a series value"],
    ];
    const messageOf = (read: () => unknown): string => {
        try { read(); } catch (error) { return (error as Error).message; }
        throw new Error("nothing was refused");
    };
    for (const [series, message] of broken) {
        const text = JSON.stringify(series);
        const { machines: [machine], inserters: [inserter] } = verifiedStockOf(textsOf({ crafts_started: text, products_finished: JSON.stringify(good),
            outputs: [{ item: { name: "iron-gear-wheel", quality: "normal" }, series: text }] }, JSON.stringify(good)));
        // the other series are read as they are
        expect(machine.products_finished).toEqual([1, 2, 2]);
        expect(inserter.held).toEqual([1, 2, 2]);
        const at_once = messageOf(() => verifiedStockOf(textsOf({ crafts_started: series }, good)));
        expect(at_once).toContain(message);
        for (let read = 0; read < 2; read++) {
            expect(messageOf(() => machine.crafts_started)).toBe(at_once);
            expect(messageOf(() => machine.outputs[0].series)).toContain(message);
        }
    }
    // a text cut short
    const { inserters: [cut] } = verifiedStockOf(textsOf({}, "[[1,1],[2,"));
    expect(() => cut.held).toThrow("the core's stock: inserters[0].held is not a series");
    // a code past the names
    const { machines: [coded] } = verifiedStockOf(textsOf({ status: "[[7,3],[],0,0,[]]" }, "[]"));
    expect(() => coded.status).toThrow("machines[0].status has a code 7 of 1 names");
});

it("never takes a recipe or an ID for a series, whatever it begins with", () => {
    const stock = textsOf({ machine_id: "[[1,1],[],0,0,[]]", recipe: "[]" }, "[]");
    const { machines: [machine], inserters: [inserter] } = verifiedStockOf({ ...stock, inserters: [{ inserter_id: "[1]", held: "[]" }] });
    expect(machine.machine_id).toBe("[[1,1],[],0,0,[]]");
    expect(machine.recipe).toBe("[]");
    expect(inserter.inserter_id).toBe("[1]");
    expect(inserter.held).toEqual([]);
});
