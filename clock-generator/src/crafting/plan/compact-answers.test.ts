import { expect, it } from "vitest";
import { aloneReadOf, copiesTakesOf, outputLinesEvidenceOf, queuedHandsOf } from "./core-result";

const terminal = { line: "out", belt: 2, lane: 1 };
const join = { kind: "side_load", sender: "in", receiver: "out" };
const lines = [{ line: "in" }, terminal];
const common = { window: [0, 40], statuses: [{ inserter: 4, copy: 1, status: "graph" }] };

/** Reads both forms of the output lines over every window of the 40 ticks: all that is read has to be the same */
function expectSameLines(events: unknown[][], hands: object[]) {
    const [compact, whole] = [{ ...common, lines, events }, { ...common, hands }];
    for (let to = 1; to <= 40; to++) {
        expect(queuedHandsOf(compact, to)).toStrictEqual(queuedHandsOf(whole, to));
        for (const from of [0, 5, 6, 7, 20, 31]) {
            const reading = { infer_misses_from_waits: true, rateOf: () => ({ items_per_second: 60, hand: 8 }) };
            expect(outputLinesEvidenceOf(compact, [from, to], reading)).toStrictEqual(outputLinesEvidenceOf(whole, [from, to], reading));
        }
    }
}

const free = { row: [4, 1, 0, 1, 1, null, null, 5, null, 1, 5, 1],
    hand: { inserter: 4, copy: 1, line: "in", arrival: 1, last: 1, queued: null, held: null, crossed: 5, join: null, stacks: [{ put: 1, merged: 5, terminal }] } };

it.each([
    ["no hand", [], []],
    ["one hand that met no queue", [free.row], [free.hand]],
    // what an answer leaves out reads as null: a hand with none of its later events, and no stack down
    ["one hand with no event but its start", [[4, 1, 0, 3, null, null, null, null, null]], [{ inserter: 4, copy: 1, line: "in", arrival: 3 }]],
    ["hands held in a queue, over the start and over the end of the window", [
        free.row,
        [4, 1, 0, 6, 10, 7, 12, 20, join, 6, 15, 1, 10, 20, 1],
        [4, 1, 0, 30, null, 32, null, null, join, 30, null, null],
    ], [
        free.hand,
        { inserter: 4, copy: 1, line: "in", arrival: 6, last: 10, queued: 7, held: 12, crossed: 20, join,
            stacks: [{ put: 6, merged: 15, terminal }, { put: 10, merged: 20, terminal }] },
        { inserter: 4, copy: 1, line: "in", arrival: 30, last: null, queued: 32, held: null, crossed: null, join,
            stacks: [{ put: 30, merged: null, terminal: null }] },
    ]],
    // two stacks that merge in one tick onto two lines: the later stack's line is the hand's
    ["a hand whose stacks reach two lines", [[4, 1, 0, 2, 4, null, null, 9, null, 2, 9, 1, 4, 9, 0]],
        [{ inserter: 4, copy: 1, line: "in", arrival: 2, last: 4, crossed: 9, stacks: [{ put: 2, merged: 9, terminal }, { put: 4, merged: 9, terminal: { line: "in" } }] }]],
] satisfies [string, unknown[][], object[]][])("reads the same deliveries, waits and queues from compact output lines: %s", (_name, events, hands) => {
    expectSameLines(events, hands);
});

it("refuses compact output lines that it cannot read", () => {
    const read = (row: unknown) => () => queuedHandsOf({ ...common, lines, events: [row] }, 40);
    expect(read([4, 1, 0, 1, 1, null, null, 5, null, 1, 5, 9])).toThrow("the core's output_lines name no line 9");
    expect(read([4, 1, 0, 1, 1, null, null, 5, null, 1, 5])).toThrow("the core's output_lines give a hand that is no row");
    expect(read([4, 1, 0, 1, "1", null, null, 5, null, 1, 5, 1])).toThrow("the core's output_lines give 1 where a number belongs");
    expect(() => queuedHandsOf({ ...common, lines, events: {} }, 40)).toThrow("the core's output_lines give no list of hands");
});

it("reads what the copies made from flat pairs as from whole counts, a count of none and of a fraction included", () => {
    const rest = { takes: [], last_tick: 15, stops: [], taker_hands: [] };
    const [machine, inserter] = [{ copy: 1, kind: "machine", id: 3 }, { copy: 2, kind: "output_inserter", id: 5 }];
    const whole = { ...rest, made: [{ ...machine, counts: [] }, { ...inserter, counts: [{ tick: 7, amount: 4 }, { tick: 12, amount: 0.5 }] }] };
    const compact = { ...rest, items: [], made_flat: [{ ...machine, counts: [] }, { ...inserter, counts: [7, 4, 12, 0.5] }] };
    expect(copiesTakesOf(compact)).toStrictEqual(copiesTakesOf(whole));
    expect(copiesTakesOf({ ...rest, items: [], made_flat: [] })).toStrictEqual(copiesTakesOf({ ...rest, made: [] }));
    expect(() => copiesTakesOf({ ...rest, items: [], made_flat: [{ ...machine, counts: [7] }] })).toThrow("counts are no flat pairs");
});

it("reads flat drops as whole ones: empty hands, one item in two qualities, and an inserter that dropped nothing", () => {
    const [plain, rare] = [{ name: "iron-plate", quality: "normal" }, { name: "iron-plate", quality: "rare" }] as const;
    const ids = ["inserter:1", "inserter:2"];
    const [busy, idle] = ids.map(id => ({ id, hand_sizes: [[plain, 7], [rare, 5]], hand_ends: [12], last_tick: 15 }));
    const whole = { drops: [
        { ...busy, hands: [{ tick: 4, item: null, items: 2 }, { tick: 12, item: rare, items: 7 }], pickups: [{ tick: 8, item: plain, items: 7 }] },
        { ...idle, hands: [], pickups: [] },
    ] };
    const compact = (place: unknown) => ({ drops: { items: [plain, rare], rows: [
        { ...busy, hands: [4, null, 2, 12, place, 7], pickups: [8, 0, 7] },
        { ...idle, hands: [], pickups: [] },
    ] } });
    for (const named of [ids, ["inserter:2"], []]) {
        const [read, was] = [compact(1), whole].map(answer => aloneReadOf(answer, named, named));
        expect(read.recorders).toStrictEqual(was.recorders);
        expect(read.last_tick).toBe(was.last_tick);
        for (const id of named) for (const item of [plain, rare]) expect(read.handOf(id, item)).toBe(was.handOf(id, item));
    }
    expect(() => aloneReadOf(compact(2), ids, ids)).toThrow("the core's hands give no hand in [12,2,7]");
    expect(() => aloneReadOf({ drops: { items: [], rows: [{ ...busy, hands: [4, null], pickups: [] }] } }, ids, ids)).toThrow("no flat triples");
});

it("reads the takes, hands and stops of compact copies as those of whole ones, by the item and quality of each take", () => {
    const [plain, rare] = [{ name: "iron-plate", quality: "normal" }, { name: "iron-plate", quality: "rare" }] as const;
    const taker = { copy: 2, inserter_id: "inserter:9" };
    const row = { ...taker, belt_id: 4, lane: 1 };
    const stop = { ...taker, pickups: [[rare, [5]]] };
    const hands = [{ tick: 4, item: plain, items: 3 }, { tick: 6, item: null, items: 1 }, { tick: 8, item: rare, items: 2 }];
    const whole = { last_tick: 8, made: [], taker_hands: [["1|inserter:9", []], ["2|inserter:9", hands]],
        takes: [{ ...row, item: rare, hands: [hands[2]] }, { ...row, item: plain, hands: [hands[0]] }, { ...row, copy: 1, item: plain, hands: [] }],
        stops: [{ ...stop, stopped: [{ tick: 3, item: plain, stop: "lane_empty" }, { tick: 7, item: rare, stop: "machine_full" }] }, { ...stop, copy: 1, pickups: [], stopped: [] }] };
    const compact = { last_tick: 8, items: [plain, rare], made_flat: [], taker_hands: [["1|inserter:9", []], ["2|inserter:9", [4, 0, 3, 6, null, 1, 8, 1, 2]]],
        takes: [{ ...row, item: rare, hands: 1 }, { ...row, item: plain, hands: 1 }, { ...row, copy: 1, item: plain, hands: 0 }],
        stops: [{ ...stop, stopped: [3, 0, "lane_empty", 7, 1, "machine_full"] }, { ...stop, copy: 1, pickups: [], stopped: [] }] };
    expect(copiesTakesOf(compact)).toStrictEqual(copiesTakesOf(whole));
    const output_belt = { hands: [[1, [{ arrival: 1, last: 3, stacks: 2 }, { arrival: 9, free_span: 5, last: 14, stacks: 4 }]]] };
    expect(copiesTakesOf({ ...compact, output_belt }).output_belt?.hands).toStrictEqual(copiesTakesOf({ ...whole, output_belt }).output_belt?.hands);
    expect([...copiesTakesOf({ ...compact, output_belt }).output_belt!.hands]).toStrictEqual(output_belt.hands);
    expect(() => copiesTakesOf({ ...compact, takes: [{ ...row, item: rare, hands: 2 }] })).toThrow("the core's copies give no taker at 2");
    expect(() => copiesTakesOf({ ...compact, stops: [{ ...stop, stopped: [3, 0, "unknown"] }] })).toThrow("the core's stops give no stop in [3,0,");
});
