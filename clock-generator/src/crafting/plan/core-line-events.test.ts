import { expect, it } from "vitest";
import { copiesTakesOf } from "./core-result";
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
