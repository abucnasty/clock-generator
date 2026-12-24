import { expect, it } from "vitest";
import { aloneReadOf, copiesTakesOf } from "./core-result";
import { outputLinesEvidenceOf, queuedHandsOf } from "./core-output-lines";

it("reads the same deliveries and queues at every cut of compact output hands", () => {
    const terminal = { line: "out", belt: 2, lane: 1 };
    const join = { kind: "side_load", sender: "in", receiver: "out" };
    const common = { window: [0, 40], statuses: [{ inserter: 4, copy: 1, status: "graph" }] };
    const plain = { ...common, hands: [
        { inserter: 4, copy: 1, line: "in", arrival: 1, last: 1, crossed: 5, stacks: [{ put: 1, merged: 5, terminal }] },
        { inserter: 4, copy: 1, line: "in", arrival: 6, last: 10, queued: 7, held: 12, crossed: 20, join,
            stacks: [{ put: 6, merged: 15, terminal }, { put: 10, merged: 20, terminal }] },
        { inserter: 4, copy: 1, line: "in", arrival: 30, last: null, queued: 32, held: null, crossed: null, join,
            stacks: [{ put: 30, merged: null, terminal: null }] },
    ] };
    const compact = { ...common, terminals: [{ line: "in" }, terminal], events: [
        [4, 1, 0, 1, 1, null, null, 5, null, 1, 5, 1],
        [4, 1, 0, 6, 10, 7, 12, 20, join, 6, 15, 1, 10, 20, 1],
        [4, 1, 0, 30, null, 32, null, null, join, 30, null, null],
    ] };
    for (let to = 1; to <= 40; to++) {
        expect(outputLinesEvidenceOf(compact, [0, to])).toEqual(outputLinesEvidenceOf(plain, [0, to]));
        expect(queuedHandsOf(compact, to)).toEqual(queuedHandsOf(plain, to));
    }
    expect(() => queuedHandsOf({ ...compact, events: [[4, 1, 0, 1, 1, null, null, 5, null, 1, 5, 9]] }, 40)).toThrow();
});

it("reads flat production counts in the same order as the ordinary copies member", () => {
    const common = { takes: [], last_tick: 15, stops: [], taker_hands: [] };
    const row = { copy: 2, kind: "output_inserter", id: 5 };
    const made = [{ ...row, counts: [{ tick: 7, amount: 4 }, { tick: 12, amount: 0.5 }] }];
    expect(copiesTakesOf({ ...common, made_flat: [{ ...row, counts: [7, 4, 12, 0.5] }] })).toEqual(copiesTakesOf({ ...common, made }));
    expect(() => copiesTakesOf({ ...common, made_flat: [{ ...row, counts: [7] }] })).toThrow();
});

it("reads drops and pickups with null hands and different item qualities in the named recorders", () => {
    const item = { name: "iron-plate", quality: "rare" } as const;
    const row = { id: "inserter:1", hand_sizes: [[item, 7]], hand_ends: [12], last_tick: 15 };
    const plain = { drops: [{ ...row, hands: [{ tick: 4, item: null, items: 2 }, { tick: 12, item, items: 7 }],
        pickups: [{ tick: 8, item, items: 7 }] }] };
    const compact = (code: number) => ({ drops: { items: [{ ...item, quality: "normal" }, item],
        rows: [{ ...row, hands: [4, null, 2, 12, code, 7], pickups: [8, code, 7] }] } });
    const read = (answer: unknown) => aloneReadOf(answer, [row.id], [row.id]);
    expect(read(compact(1)).recorders).toEqual(read(plain).recorders);
    expect(read(compact(1)).handOf(row.id, item)).toBe(7);
    expect(() => read(compact(2))).toThrow();
});

it("uses the indicated taker recorder and keeps only the requested item and quality", () => {
    const item = { name: "iron-plate", quality: "normal" };
    const rare = { ...item, quality: "rare" };
    const recorder = { copy: 1, inserter_id: "inserter:9" };
    const row = { ...recorder, belt_id: 4, lane: 1, item: rare };
    const entry = { ...recorder, pickups: [[rare, [5]]] };
    const common = { last_tick: 8, made_flat: [] };
    const plain = { ...common, takes: [{ ...row, hands: [{ tick: 8, item: rare, items: 2 }] }],
        taker_hands: [["other", []], ["1|inserter:9", [{ tick: 4, item, items: 3 }, { tick: 8, item: rare, items: 2 }]]],
        stops: [{ ...entry, stopped: [{ tick: 3, item, stop: "lane_empty" }] }] };
    const compact = { ...common, items: [item, rare], takes: [{ ...row, hands: 1 }],
        taker_hands: [["other", []], ["1|inserter:9", [4, 0, 3, 8, 1, 2]]],
        stops: [{ ...entry, stopped: [3, 0, "lane_empty"] }] };
    expect(copiesTakesOf(compact)).toEqual(copiesTakesOf(plain));
    expect(() => copiesTakesOf({ ...compact, takes: [{ ...row, hands: 2 }] })).toThrow();
    expect(() => copiesTakesOf({ ...compact, stops: [{ ...entry, stopped: [3, 0, "unknown"] }] })).toThrow();
});
