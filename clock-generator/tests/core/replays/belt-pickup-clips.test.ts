import fs from "fs";
import path from "path";
import { beforeAll, expect, test } from "vitest";
import type { Config } from "../../../src/config";
import { loadConfigFromFile } from "../../../src/config/loader";
import { withEveryLaneEnd } from "../../../src/entities/traits/lane-ends";
import { GameFixturePaths } from "../../game/helpers/fixture-paths";
import { askCorePart, handOf, type PartHand, type PartStep, type PartStock } from "../core-part";

/**
 * The pickup of a hand from a backed-up belt, clip by clip against the game, asked of the core: the hand of inserter 2
 * of the different-items config (`pickup`, world.rs `pickup_pickup` through `take_from_belt`) and the stock of each lane
 * it reaches (`pickup_stock`, a backpressure stock). From src/state/backpressure-pickup-lane.test.ts (native clips),
 * tests/game/mechanics/belt-pickup/jammed-pickup-replay.test.ts (backed-up queue clips) and
 * src/state/front-pickup-belt-end.test.ts. The native hand starts and drops are inputs, as in those files: a drop
 * empties the hand, a rise from empty starts a hand. A pickup is asked in every tick of a hand: a full hand takes
 * nothing (`take_from_belt` with no room left), as the files' own loops ask none.
 */
interface Clip {
    name: string; item: string; belt_speed: number; stack_size: number; lane_length: number; near_lane?: 1 | 2; layout?: string;
    lane_items: string[]; frames: [number, [number, number][], [number, number][]][];
}
interface Clips { seed_tick: number; last_tick: number; clips: Clip[] }
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(GameFixturePaths.DIFFERENT_ITEMS, name), "utf8")) as Clips;
const jammed = read("jammed-pickup-clips.json");
const ends = read("front-pickup-end-clips.json");
const INSERTER = "inserter:2";
const BELT_TYPES = { "0.125": "turbo-transport-belt", "0.09375": "express-transport-belt", "0.0625": "fast-transport-belt", "0.03125": "transport-belt" } as const;

let config: Config;
beforeAll(async () => { config = await loadConfigFromFile(path.join(GameFixturePaths.DIFFERENT_ITEMS, "config.json")); });

/** Each frame of the clip on the core: the hand after the tick's pickup, and each lane's stacks */
function onCore(copy: Config, clip: Clip, seed_tick: number): { hands: PartHand[]; lanes: [number, number][][][] } {
    const steps: PartStep[] = [];
    const reads: ("hand" | "lane")[] = [];
    let collecting = false;
    for (let index = 0; index < clip.frames.length; index++) {
        const tick = seed_tick + index;
        const actual = clip.frames[index][0], previous = clip.frames[index - 1]?.[0] ?? 0;
        if (actual < previous) {
            steps.push({ hold: { inserter: INSERTER, item: clip.item, quantity: 0 } });
            reads.push("hand");
            collecting = false;
        }
        if (actual > previous && previous === 0) collecting = true;
        steps.push(collecting ? { pickup: { inserter: INSERTER, tick } } : { hand: { inserter: INSERTER } });
        reads.push("hand");
        for (let lane = 0; lane < clip.lane_items.length; lane++) {
            steps.push({ pickup_stock: { inserter: INSERTER, lane, tick } });
            reads.push("lane");
        }
    }
    const { build, answers } = askCorePart(copy, steps);
    expect(handOf(build, INSERTER, clip.item), "the hand the clip fills").toBe(clip.stack_size);
    const hands: PartHand[] = [];
    const lanes: [number, number][][][] = [];
    answers.forEach((answer, k) => {
        if (steps[k] && "hold" in steps[k]) return;
        if (reads[k] === "hand") hands.push(answer as PartHand);
        else {
            const stock = answer as PartStock;
            expect(stock.kind).toBe("backpressure");
            if (lanes.length < hands.length) lanes.push([]);
            lanes[hands.length - 1].push(stock.stacks);
        }
    });
    return { hands, lanes };
}

/** The different-items config with the clip's belt, lanes, filter and pickup, every lane a dead end */
function jammedConfig(clip: Clip): Config {
    const copy = withEveryLaneEnd(structuredClone(config), "dead_end");
    const input = copy.inserters.find(i => i.source.type === "belt")!;
    if (input.source.type !== "belt") throw Error("Expected a belt source");
    input.source.pickup_length = clip.lane_length as 0.5 | 1;
    input.source.pickup_layout = clip.lane_length === 1 ? "side-straight" : clip.name.includes("entrance") ? "side-entrance" : "side-exit";
    input.filters = [clip.item];
    const belt = copy.belts.find(b => b.id === input.source.id)!;
    belt.type = BELT_TYPES[String(clip.belt_speed) as keyof typeof BELT_TYPES];
    belt.lanes.forEach((lane, index) => { lane.ingredient = clip.lane_items[index]; });
    return copy;
}

for (const clip of jammed.clips) test(`the core's backpressure stock matches native clip: ${clip.name}`, () => {
    const { hands, lanes } = onCore(jammedConfig(clip), clip, jammed.seed_tick);
    clip.frames.forEach(([actual, ...stock], index) => {
        const tick = jammed.seed_tick + index;
        expect(hands[index].quantity, `held at ${tick}`).toBe(actual);
        stock.forEach((expected, lane) => expect(lanes[index][lane], `lane ${lane + 1} at ${tick}`).toEqual(expected));
    });
});

for (const clip of jammed.clips) test(`the core's backed-up queue matches native stock and held counts: ${clip.name}`, () => {
    const { hands, lanes } = onCore(jammedConfig(clip), clip, jammed.seed_tick);
    // jammed-pickup-replay.ts: every sample after the seed, the hands begun in them, and the ticks the core differs in
    let starts = 0;
    const differences: { tick: number; actual: number; predicted: number; lane_mismatches: number }[] = [];
    for (let index = 1; index < clip.frames.length; index++) {
        const [actual, ...stock] = clip.frames[index];
        if (actual > clip.frames[index - 1][0] && clip.frames[index - 1][0] === 0) starts++;
        const lane_mismatches = stock.filter((expected, lane) => JSON.stringify(lanes[index][lane]) !== JSON.stringify(expected)).length;
        if (hands[index].quantity !== actual || lane_mismatches) differences.push({ tick: jammed.seed_tick + index, actual, predicted: hands[index].quantity, lane_mismatches });
    }
    expect(clip.frames.length - 1).toBe(jammed.last_tick - jammed.seed_tick);
    expect(starts).toBeGreaterThanOrEqual(4);
    expect(differences).toEqual([]);
});

// Recorded in Factorio 2.1.24: a legendary stack inserter at the dead end of a full turbo belt kept fed, in line with the
// belt (front) or beside the end tile; the front pickup stands in as side-straight. A clip with two items runs with the
// filter of its item and with none (front-pickup-belt-end.test.ts).
const cases = ends.clips.flatMap(clip => clip.lane_items[0] === clip.lane_items[1]
    ? [{ clip, filters: [clip.item] as string[] | undefined }]
    : [{ clip, filters: [clip.item] as string[] | undefined }, { clip, filters: undefined }]);
for (const { clip, filters } of cases) test(`the core's pickup at a belt end matches native clip: ${clip.name} (${clip.layout}${filters ? "" : ", no filter"})`, () => {
    const copy = withEveryLaneEnd(structuredClone(config), "dead_end");
    const input = copy.inserters.find(i => i.source.type === "belt")!;
    if (input.source.type !== "belt") throw Error("Expected a belt source");
    input.source.pickup_length = 1;
    input.source.pickup_layout = "side-straight";
    input.source.near_lane = clip.near_lane;
    if (filters) input.filters = filters; else delete input.filters;
    const belt = copy.belts.find(b => b.id === input.source.id)!;
    belt.type = "turbo-transport-belt";
    belt.lanes.forEach((lane, index) => { lane.ingredient = clip.lane_items[index]; });
    const { hands, lanes } = onCore(copy, clip, ends.seed_tick);
    clip.frames.forEach(([actual, ...stock], index) => {
        const tick = ends.seed_tick + index;
        expect(hands[index].quantity, `held at ${tick}`).toBe(actual);
        if (actual > 0) expect(hands[index].item, `item at ${tick}`).toBe(clip.item);
        stock.forEach((expected, lane) => expect(lanes[index][lane], `lane ${lane + 1} at ${tick}`).toEqual(expected));
    });
});
