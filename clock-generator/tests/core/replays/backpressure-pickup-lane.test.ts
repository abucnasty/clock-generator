import path from "path";
import { beforeAll, expect, test } from "vitest";
import type { Config } from "../../../src/config";
import { loadConfigFromFile } from "../../../src/config/loader";
import { withEveryLaneEnd } from "../../../src/entities/traits/lane-ends";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { askCorePart, type PartHand, type PartStep } from "../core-part";

/**
 * src/state/backpressure-pickup-lane.test.ts asked of the core: a lane under backpressure (`stock`, world/belts/mod.rs
 * `Stock::Backpressure`) and the first hands a stack inserter takes from such lanes at rest (`pickup` of inserter 2 of the
 * different-items config, every lane a dead end: world/inserter.rs `take_from_belt`, the preferred lane, then the other lane with
 * the same item). The native clips of that file are in belt-pickup-clips.test.ts; the length of the lane's key, and the
 * guards of TypeScript's own helper, stay with TypeScript.
 */
test("refill after a long pause is equivalent to advancing each tick, and a far tick holds the full train", () => {
    // two lanes alike (a transport belt, half a tile, stacks of 4): the first read once at 100, the second each tick to it
    const lane = { stock: { speed: 8, length: 128, stack_size: 4, head_offset: 0 } };
    const takes = (stock: number): PartStep[] => [0, 1, 2, 3].map(tick => ({ take: { stock, tick, capacity: 4 } }));
    const steps: PartStep[] = [lane, lane, ...takes(0), ...takes(1)];
    for (let tick = 4; tick < 100; tick++) steps.push({ snapshot: { stock: 1, tick } });
    steps.push({ snapshot: { stock: 0, tick: 100 } }, { snapshot: { stock: 1, tick: 100 } }, { snapshot: { stock: 0, tick: 1_000_000_000 } });
    const { answers } = askCorePart(null, steps);
    expect(answers.slice(2, 10)).toEqual([4, 4, 4, 0, 4, 4, 4, 0]);
    expect(answers.at(-3)).toEqual(answers.at(-2));
    expect(answers.at(-1)).toEqual([[0, 4], [64, 4]]);
});

test("partial stacks remain until consumed and one lane cannot give two stacks in the same tick", () => {
    // a transport belt (8 a tick), half a tile, stacks of 4
    const steps: PartStep[] = [
        { stock: { speed: 8, length: 128, stack_size: 4, head_offset: 0 } },
        { take: { stock: 0, tick: 0, capacity: 2 } },
        { snapshot: { stock: 0, tick: 0 } },
        { take: { stock: 0, tick: 0, capacity: 4 } },
        { take: { stock: 0, tick: 1, capacity: 4 } },
        { take: { stock: 0, tick: 2, capacity: 4 } },
    ];
    expect(askCorePart(null, steps).answers.slice(1)).toEqual([2, [[0, 4], [64, 2]], 0, 2, 4]);
    expect(() => askCorePart(null, [...steps, { snapshot: { stock: 0, tick: 1 } }])).toThrow("behind");
});

// The first hands recorded from lanes under backpressure at rest in Factorio 2.1.21, 16-item hands on four-item belt stacks
// (docs/belt-pickup/experiments.md, tick-pattern matrix): a stack a tick while the pickup exposes enough of them, then as
// fast as the belt brings them into reach.
const TIERS = [["turbo", "turbo-transport-belt"], ["express", "express-transport-belt"], ["fast", "fast-transport-belt"], ["normal", "transport-belt"]] as const;
const INSERTER = "inserter:2";
let config: Config;
beforeAll(async () => { config = await loadConfigFromFile(path.join(game_fixture_paths.DIFFERENT_ITEMS, "config.json")); });

/** The ticks the core's hand grabs a stack in, from the first grab: accumulators from lanes at rest of the tier */
function grabTicks(type: string, length: 0.5 | 1, same_item: boolean): number[] {
    const copy = withEveryLaneEnd(structuredClone(config), "dead_end");
    const input = copy.inserters.find(i => i.source.type === "belt")!;
    if (input.source.type !== "belt") throw Error("Expected a belt source");
    input.source.pickup_length = length;
    input.source.pickup_layout = length === 1 ? "side-straight" : "side-entrance";
    input.source.near_lane = 1;
    input.filters = [{ name: "accumulator", quality: "normal" }];
    const belt = copy.belts.find(b => b.id === input.source.id)!;
    belt.type = type as typeof belt.type;
    belt.lanes.forEach((lane, index) => { lane.ingredient = same_item || index === 0 ? { name: "accumulator", quality: "normal" } : { name: "supercapacitor", quality: "normal" }; lane.stack_size = 4; });
    // a stack spacing is 64 units, and every belt moves at least one unit a tick: 5 x 64 ticks hold a hand of four stacks
    const steps: PartStep[] = Array.from({ length: 5 * 64 }, (_, tick) => ({ pickup: { inserter: INSERTER, tick } }));
    const hands = askCorePart(copy, steps).answers as PartHand[];
    expect(hands.at(-1)!.quantity, "the hand fills").toBe(16);
    const grabs = hands.flatMap((hand, tick) => hand.quantity > (hands[tick - 1]?.quantity ?? 0) ? [tick] : []);
    return grabs.map(tick => tick - grabs[0]);
}

test.each(TIERS)("a hand fills from a straight belt at rest a stack a tick at %s", (_, type) => {
    expect(grabTicks(type, 1, false)).toEqual([0, 1, 2, 3]);
});
test.each(TIERS.map(([name, type]) => [name, type, { turbo: [0, 1, 2, 3], express: [0, 1, 2, 3], fast: [0, 1, 2, 5], normal: [0, 1, 2, 9] }[name]] as const))(
    "a hand fills from the half tile of an underground end at rest, the item on one lane, at %s", (_, type, grabs) => {
        expect(grabTicks(type, 0.5, false)).toEqual(grabs);
    });
test.each(TIERS)("the other lane with the same item fills the hand a stack a tick at %s", (_, type) => {
    expect(grabTicks(type, 0.5, true)).toEqual([0, 1, 2, 3]);
});
