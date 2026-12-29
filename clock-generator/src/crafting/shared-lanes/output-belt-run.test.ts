import { expect, it } from "vitest";
import { freeSpanOf } from "./output-belt-run";
import { outputBeltOf } from "../plan/core-result";

// The run of the lithium plate build is in tests/core/replays/output-belt-run.test.ts

it("classifies the four-stack hand by the span of a free drop", () => {
    const belt = outputBeltOf({hands: []});
    expect(belt.held({ arrival: 1, last: 5, stacks: 4 })).toBe(false);
    expect(belt.held({ arrival: 1, last: 7, stacks: 4 })).toBe(true);
});

it("judges a hand that carries its free span by that span", () => {
    const stated = { hands: [[1, [{ arrival: 1, free_span: 5, last: 6, stacks: 4 }, { arrival: 11, free_span: 5, last: 17, stacks: 4 }, { arrival: 21, last: 26, stacks: 4 }]]] };
    const belt = outputBeltOf(stated), hands = belt.hands.get(1)!;
    expect(hands).toStrictEqual(stated.hands[0][1]);
    expect(hands.map(hand => belt.held(hand))).toEqual([false, true, true]);
});

// recorded: a hand of 4 stacks goes down at +0, +1, +2 and +4 on an empty lane (tests/game/mechanics/belt-drop-timing); each further
// stack needs the lane to move a quarter tile, two ticks of a turbo belt
it("gives a hand of any size the ticks that a free lane takes for it", () => {
    expect(Array.from({ length: 16 }, (_, index) => freeSpanOf(index + 1))).toEqual([0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28]);
});
