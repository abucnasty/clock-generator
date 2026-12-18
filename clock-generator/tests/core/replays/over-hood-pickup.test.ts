import path from "path";
import { itemRef, sameItem, type ItemRef } from "../../../src/data/item-ref";
import { beforeAll, expect, test } from "vitest";
import type { Config } from "../../../src/config";
import { loadConfigFromFile } from "../../../src/config/loader";
import { withEveryLaneEnd } from "../../../src/entities/traits/lane-ends";
import { BELT_SPEEDS, configAtSpeed } from "../../game/helpers/belt-speed-fixtures";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { askCorePart, type PartHand, type PartStep, type PartStock } from "../core-part";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * The clips of the over-the-hood pickup at an underground exit asked of the core: the pickup of inserter 2 (`pickup`,
 * world/inserter.rs `pickup_pickup`) and the stocks of its lanes (`pickup_stock`), each tick of a hand, as
 * tests/game/mechanics/belt-pickup/ordinary-pickup-comparison.ts compares them: the native hand starts and drops are
 * inputs. A backed-up clip's lanes stand under backpressure; a moving clip's lanes are seeded (`seed_moving`) as a full
 * stream of stacks of 4 at the phase of the seed frame's first stack, and its stacks are the moving stock's
 * (BeltPickupLane.snapshot).
 */
interface Clip {
    name: string; belt_speed: number; near_lane: 1 | 2; backed: boolean; recipe: string; crafting_speed: number;
    item: string; lane_items: string[]; frames: [held: number, lane1: [number, number][], lane2: [number, number][]][];
}
const fixture = readCommittedJson(path.join(game_fixture_paths.OVER_THE_HOOD_UNDERGROUND_EXIT, "pickup-clips.json.zst")) as { seed_tick: number; clips: Clip[] };
const INSERTER = "inserter:2";
/** The moving clips' stream: stacks of 4, a lane half a tile long (the recording's) */
const MOVING_STACK = 4;
const LANE_LENGTH = 0.5 * 256;
let base: Config;
beforeAll(async () => { base = await loadConfigFromFile(path.join(game_fixture_paths.FRONT_UNDERGROUND_EXIT, "config.json")); });

for (const clip of fixture.clips) test(`the core's over-the-hood pickup matches native clip: ${clip.name}`, () => {
    const config = withEveryLaneEnd(structuredClone(base), clip.backed ? "dead_end" : "infinite");
    const speed = BELT_SPEEDS.find(speed => speed.units / 32 === clip.belt_speed)!;
    configAtSpeed(config, speed);
    const clip_item = itemRef(clip.item);
    const product = itemRef(clip.recipe);
    config.setpoint.item = product;
    config.machines[0] = { ...config.machines[0], recipe: { name: clip.recipe, quality: 'normal' as const }, crafting_speed: clip.crafting_speed, productivity: 0 };
    config.belts.find(belt => belt.id === 1)!.lanes[0].ingredient = product;
    const input = config.inserters.find(inserter => inserter.source.type === "belt")!;
    if (input.source.type !== "belt") throw Error("Expected belt");
    input.source.pickup_layout = "over-hood-exit";
    input.source.near_lane = clip.near_lane;
    input.source.pickup_capture = { status: "supported", model: "belt", model_version: 2, entity_type: "underground-belt" };
    config.belts.find(belt => belt.id === input.source.id)!.lanes.forEach((lane, index) => { const name = clip.lane_items[index]; lane.ingredient = name ? itemRef(name) : null; });

    // the seed: the frame at tick 64, an empty hand behind a closed gate
    expect(fixture.seed_tick).toBe(64);
    expect(clip.frames[0][0]).toBe(0);
    const steps: PartStep[] = [];
    if (!clip.backed) {
        // seedPickups: each lane a full stream of the seed frame's phase (ordinary-pickup-comparison.ts 23-28)
        clip.frames[0].slice(1).forEach((stock, lane) => {
            const stacks = stock as [number, number][];
            expect(stacks.length, "a full stream on the seed frame").toBe(LANE_LENGTH / 256 * MOVING_STACK);
            const phase = ((Math.round(stacks[0][0] / 8) + fixture.seed_tick * speed.units) % 8 + 8) % 8;
            steps.push({ seed_moving: { inserter: INSERTER, lane, phase, stack_size: MOVING_STACK } });
        });
    }
    const compared: { tick: number; at: number; held: number; lanes: [number, number][][] }[] = [];
    let collecting = false;
    for (let index = 1; index < clip.frames.length; index++) {
        const tick = fixture.seed_tick + index;
        const [held, ...lanes] = clip.frames[index], previous = clip.frames[index - 1][0];
        if (held < previous || held === 0) {
            steps.push({ hold: { inserter: INSERTER, item: clip_item, quantity: 0 } });
            collecting = false;
        }
        if (held > previous && previous === 0) collecting = true;
        if (!collecting) continue;
        compared.push({ tick, at: steps.length, held, lanes });
        steps.push({ pickup: { inserter: INSERTER, tick } }, ...lanes.map((_, lane) => ({ pickup_stock: { inserter: INSERTER, lane, tick } })));
    }
    const { build, answers } = askCorePart(config, steps);
    if (!clip.backed) expect(build.inserters.find(i => i.id === INSERTER)!.belt_pickup!.lengths, "the lanes the stream spans").toEqual([LANE_LENGTH, LANE_LENGTH]);
    const differences: { tick: number; actual: number; predicted: number; actual_item?: string; predicted_item?: ItemRef | null; lane_mismatches?: number }[] = [];
    for (const { tick, at, held, lanes } of compared) {
        const hand = answers[at] as PartHand;
        const lane_mismatches = lanes.filter((stock, lane) => {
            const core = answers[at + 1 + lane] as PartStock;
            expect(core.kind).toBe(clip.backed ? "backpressure" : "moving");
            return JSON.stringify(core.stacks) !== JSON.stringify(stock);
        }).length;
        const wrong_item = !sameItem(hand.quantity > 0 ? hand.item : null, held ? clip_item : null);
        if (hand.quantity !== held || wrong_item || lane_mismatches) differences.push({ tick, actual: held, predicted: hand.quantity,
            ...(wrong_item && { actual_item: clip.item, predicted_item: hand.item }), ...(lane_mismatches > 0 && { lane_mismatches }) });
    }
    expect(compared.length).toBeGreaterThan(0);
    expect(differences).toEqual([]);
});
