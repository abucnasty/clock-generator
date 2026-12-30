import { expect, it } from "vitest";
import { fraction } from "../../data-types/fraction";
import { placeHands, type HandPlan } from "./place-hands";

it("places a hand after the last take that it has a share for, also where the next take is a millionth part away", () => {
    // 1001 hands leave a chest and 1000 come in. The last one has 999 / 1000 of all before it, and take 1000 has 1000 / 1001: 0.000000999 more
    const group = { hand: 1, rotation_ticks: 4, swing_ticks: 10, pickup_ticks: 0 };
    const plan: HandPlan = {
        stations: new Map([["chest", { key: "chest", is_machine: false, ticks_per_craft: fraction(0), per_craft: fraction(1), blocked_at: Infinity, stack: Infinity, ingredients: new Map() }]]),
        groups: [
            { ...group, ids: ["out"], from: "chest", to: null, takes_target: true, hands: new Map([["plate", fraction(1001)]]) },
            { ...group, ids: ["in"], from: null, to: "chest", takes_target: false, hands: new Map([["plate", fraction(1000)]]) },
        ],
    };
    const placed = placeHands(plan, { period_ticks: 100_100, output_cycles: 1 }, false), last = placed.get("in")!.at(-1)!;
    expect(placed.get("out")!.slice(-2).map(it => it.tick)).toEqual([99_900, 100_000]);
    expect(last.tick).toBe(99_902);
});
