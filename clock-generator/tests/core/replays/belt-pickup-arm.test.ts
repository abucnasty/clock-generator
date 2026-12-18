import path from "path";
import { beforeAll, expect, test } from "vitest";
import type { Config } from "../../../src/config";
import { loadConfigFromFile } from "../../../src/config/loader";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { askCorePart, type PartHand, type PartStep, type PartStock } from "../core-part";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * The arm travel clips of src/state/belt-pickup-arm.test.ts asked of the core: the legendary stack inserter 2 takes
 * accumulators at a side entrance from two moving lanes (`seed_moving`: stacks of 4 at the seed frame's phase), from
 * its first grab while its hand holds under 16 (`pickup`), and the stocks of both lanes (`pickup_stock`) each frame. The
 * arm's waits for its travel are watched (`watch_arm`, `arm_waits`): one two ticks after the first grab where the
 * release came before the fourth tick, else none. The native hand coordinates stay in the fixture as evidence; the
 * recording gives only the first grab and the full stock of the seed frame. Where the core's hand differs from the
 * recording the comparison stops: the hand gates the next pickup.
 */
type Frame = [tick: number, held: number, handX: number, handY: number,
    near: [id: number, position: number, count: number][], far: [id: number, position: number, count: number][]];
const fixture = readCommittedJson(path.join(game_fixture_paths.DIFFERENT_ITEMS, "arm-travel-clips.json.zst")) as {
    clips: { release_delay: number; first_grab: number; frames: Frame[] }[];
};
const HAND = 16;
let config: Config;
beforeAll(async () => { config = await loadConfigFromFile(path.join(game_fixture_paths.DIFFERENT_ITEMS, "config.json")); });

for (const clip of fixture.clips) test(`the core's pickup and stock match the normal entrance phase ${clip.release_delay}`, () => {
    const copy = structuredClone(config);
    const input = copy.inserters[1];
    if (input.source.type !== "belt") throw Error("Expected belt");
    input.source.pickup_layout = "side-entrance";
    input.filters = [{ name: "accumulator", quality: "normal" }];
    const belt = copy.belts.find(belt => belt.id === input.source.id)!;
    belt.type = "transport-belt";
    belt.lanes.forEach(lane => { lane.ingredient = { name: "accumulator", quality: "normal" }; });
    const inserter = `inserter:${input.id}`;

    const seed = clip.frames[0];
    const steps: PartStep[] = [{ watch_arm: {} }];
    seed.slice(4).forEach((stock, lane) => {
        const phase = (((stock as Frame[4])[0][1] / 8 + seed[0]) % 8 + 8) % 8;
        steps.push({ seed_moving: { inserter, lane, phase, stack_size: 4 } });
    });
    const at: number[] = [];
    clip.frames.forEach(([tick], k) => {
        // the hand before this tick: the recording's, so far as the core's matched it (the comparison stops at the first
        // frame it does not)
        const before = k === 0 ? 0 : clip.frames[k - 1][1];
        at.push(steps.length);
        steps.push(tick >= clip.first_grab && before < HAND ? { pickup: { inserter, tick } } : { hand: { inserter } },
            { pickup_stock: { inserter, lane: 0, tick } }, { pickup_stock: { inserter, lane: 1, tick } });
    });
    steps.push({ arm_waits: { inserter } });
    const { build, answers } = askCorePart(copy, steps);
    expect(build.inserters.find(i => i.id === inserter)!.belt_pickup!.lengths, "the lanes the stream spans").toEqual([128, 128]);

    let first_difference: number | null = null;
    clip.frames.forEach(([tick, held, , , near, far], k) => {
        if (first_difference !== null) return;
        const hand = answers[at[k]] as PartHand;
        const stocks = [near, far].map(stock => stock.map(([, position, count]) => [position, count]));
        const core = [answers[at[k] + 1], answers[at[k] + 2]].map(stock => (stock as PartStock).stacks);
        if (hand.quantity !== held || JSON.stringify(core) !== JSON.stringify(stocks)) first_difference = tick;
    });
    expect(first_difference, "the first tick the core differs from the recording").toBeNull();
    expect(answers.at(-1), "the arm's travel waits").toEqual(clip.release_delay < 4 ? [clip.first_grab + 2] : []);
});
