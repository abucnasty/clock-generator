import { itemRef as fixtureItem } from '../../../src/data/item-ref';
import { replayJammedPickups } from "../../game/mechanics/belt-pickup/jammed-pickup-replay";
import fs from "node:fs";
import path from "path";
import { beforeAll, expect, test } from "vitest";
import type { Config } from "../../../src/config";
import { loadConfigFromFile } from "../../../src/config/loader";
import { withEveryLaneEnd } from "../../../src/entities/traits/lane-ends";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { askCorePart, askPartsOfConfig, handOf, type PartHand, type PartStep, type PartStock } from "../core-part";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * The pickup of a hand from a backed-up belt, clip by clip against the game, asked of the core: the hand of inserter 2
 * of the different-items config (`pickup`, world/inserter.rs `pickup_pickup` through `take_from_belt`) and the stock of each lane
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
const read = (name: string) => readCommittedJson<Clips>(path.join(game_fixture_paths.DIFFERENT_ITEMS, name));
const jammed = read("jammed-pickup-clips.json.zst");
const ends = read("front-pickup-end-clips.json.zst");
const INSERTER = "inserter:2";
const BELT_TYPES = { "0.125": "turbo-transport-belt", "0.09375": "express-transport-belt", "0.0625": "fast-transport-belt", "0.03125": "transport-belt" } as const;

let config: Config;
beforeAll(async () => { config = await loadConfigFromFile(path.join(game_fixture_paths.DIFFERENT_ITEMS, "config.json")); });

/** Each frame of the clip on the core: the hand after the tick's pickup, and each lane's stacks */
function onCore(copy: Config, clip: Clip, seed_tick: number): { hands: PartHand[]; lanes: [number, number][][][] } {
    const steps: PartStep[] = [];
    const reads: ("hand" | "lane")[] = [];
    let collecting = false;
    for (let index = 0; index < clip.frames.length; index++) {
        const tick = seed_tick + index;
        const actual = clip.frames[index][0], previous = clip.frames[index - 1]?.[0] ?? 0;
        if (actual < previous) {
            steps.push({ hold: { inserter: INSERTER, item: fixtureItem(clip.item), quantity: 0 } });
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
    // Send front clips straight to Rust so the replay exercises its layout contract independently of ConfigSchema.
    const { build, answers } = clip.layout?.startsWith("front")
        ? askPartsOfConfig(copy, steps)
        : askCorePart(copy, steps);
    expect(handOf(build, INSERTER, fixtureItem(clip.item)), "the hand the clip fills").toBe(clip.stack_size);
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
    input.filters = [fixtureItem(clip.item)];
    const belt = copy.belts.find(b => b.id === input.source.id)!;
    belt.type = BELT_TYPES[String(clip.belt_speed) as keyof typeof BELT_TYPES];
    belt.lanes.forEach((lane, index) => { lane.ingredient = fixtureItem(clip.lane_items[index]); });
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
    const config = jammedConfig(clip);
    const samples = clip.frames.map(([held, ...stock], index) => ({tick: jammed.seed_tick + index, held,
        lanes: stock.map((stacks, i) => ({length: clip.lane_length,
            stacks: stacks.map(([position, count]) => ({at: position / 256, count, item: clip.lane_items[i]}))}))}));
    const {hands: starts, differences} = replayJammedPickups(config, {...clip, samples}, jammed.seed_tick);
    expect(clip.frames.length - 1).toBe(jammed.last_tick - jammed.seed_tick);
    expect(starts).toBeGreaterThanOrEqual(4);
    expect(differences).toEqual([]);
});

function frontConfig(clip: Clip, filters?: string[]): Config {
    const copy = jammedConfig(clip);
    const input = copy.inserters.find(i => i.source.type === "belt")!;
    if (input.source.type !== "belt") throw Error("Expected a belt source");
    input.source.near_lane = clip.near_lane;
    if (clip.layout?.startsWith("front")) {
        input.source.pickup_layout = "front-straight-end";
        input.source.front_end_supply = "kept_fed";
    }
    if (filters) input.filters = filters.map(name => fixtureItem(name)); else delete input.filters;
    return copy;
}

test.each([1, 2] as const)("front pickup with preferred lane %i uses the scaffold reach and the exit lane order", near_lane => {
    const clip = ends.clips.find(clip => clip.near_lane === near_lane && clip.lane_items[0] !== clip.lane_items[1])!;
    const straight = frontConfig(clip);
    const exit = jammedConfig(clip);
    const input = exit.inserters.find(i => i.source.type === "belt")!;
    if (input.source.type !== "belt") throw Error("Expected a belt source");
    input.source.pickup_layout = "front-exit";
    input.source.pickup_length = 0.5;
    input.source.near_lane = near_lane;
    delete input.filters;
    const compare = (config: Config) => askPartsOfConfig(config, [{ pickup: { inserter: INSERTER, tick: 0 } }]);
    const end = compare(straight);
    const underground = compare(exit);
    const end_pickup = end.build.inserters.find(i => i.id === INSERTER)!.belt_pickup!;
    const exit_pickup = underground.build.inserters.find(i => i.id === INSERTER)!.belt_pickup!;
    expect(end_pickup.lengths).toEqual([256, 256]);
    expect(exit_pickup.lengths).toEqual([128, 128]);
    for (const lane of [0, 1]) {
        expect(end_pickup.radius[lane].slice(0, 128)).toEqual(exit_pickup.radius[lane]);
        // The pivot is 1 tile past the last tile center. The belt ends half a tile past that center.
        const pivot = { x: 256, y: 0 };
        const grab = { x: 128 - 224, y: lane === 0 ? 60 : -60 };
        expect(end_pickup.radius[lane][224]).toBeCloseTo(Math.hypot(pivot.x - grab.x, pivot.y - grab.y));
    }
    expect((end.answers[0] as PartHand).item).toEqual(fixtureItem(clip.item));
    expect((underground.answers[0] as PartHand).item).toEqual(fixtureItem(clip.item));
});

// The backed-up native clips use the actual straight approach. Mixed items run with and without the native filter.
const cases = ends.clips.flatMap(clip => clip.lane_items[0] === clip.lane_items[1]
    ? [{ clip, filters: [clip.item] as string[] | undefined }]
    : [{ clip, filters: [clip.item] as string[] | undefined }, { clip, filters: undefined }]);
for (const { clip, filters } of cases) test(`the core's pickup at a belt end matches native clip: ${clip.name} (${clip.layout}${filters ? "" : ", no filter"})`, () => {
    const copy = frontConfig(clip, filters);
    const { hands, lanes } = onCore(copy, clip, ends.seed_tick);
    clip.frames.forEach(([actual, ...stock], index) => {
        const tick = ends.seed_tick + index;
        expect(hands[index].quantity, `held at ${tick}`).toBe(actual);
        if (actual > 0) expect(hands[index].item, `item at ${tick}`).toEqual(fixtureItem(clip.item));
        stock.forEach((expected, lane) => expect(lanes[index][lane], `lane ${lane + 1} at ${tick}`).toEqual(expected));
    });
});

test.each([
    ["moving", "A front pickup from an under-fed belt lane is unsupported."],
    ["drained", "A front pickup from a drained belt lane is unsupported."],
])("direct core build refuses %s supply before creating its pickup stock", (supply, message) => {
    const { format: _format, ...sample } = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json"), "utf8"));
    sample.inserters[0].source.front_end_supply = supply;
    expect(() => askPartsOfConfig(sample, [{ pickup_stock: { inserter: "inserter:1", lane: 0, tick: 0 } }]))
        .toThrow(`Inserter 1, Belt 1. ${message}`);
});
