import path from "path";
import { expect, test } from "vitest";
import { askCorePart, type PartBuild, type PartHand, type PartStep, type PartStock } from "../core-part";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * src/state/bend-pickup.test.ts asked of the core: the right-bend pickup's lane lengths and arm radius as the core builds
 * them (the part answer's `belt_pickup`), and the native hands from the observed full stock (`seed_stock`, a backpressure
 * stock with its head at the recorded offset) or the observed lane phase (`seed_phase`), each taken by `pickup`. The
 * restart of moving phases (TypeScript's own context method) stays with TypeScript.
 */
type Clip = { game_tick: number; item: string; lane: number; stock: [number, number][][];
    frames: { tick: number; held: number; hand: [number, number] }[] };
const BEND = path.join(__dirname, "../../game/mechanics/belt-bend");
const native = readCommittedJson(path.join(BEND, "right-upstream-hands.json.zst")) as { line_lengths: number[]; clips: Clip[] };
const INSERTER = "inserter:1";

function config(item: string) {
    return {
        setpoint: { item: "supercapacitor", items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: "supercapacitor", crafting_speed: 89.625, productivity: 175 }],
        inserters: [{ id: 1, prototype: "stack-inserter", quality: "legendary", stack_size: 16,
            source: { type: "belt", id: 1, pickup_layout: "bend-right-upstream", near_lane: 1 },
            sink: { type: "machine", id: 1 }, filters: [item] }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [
            { ingredient: "superconductor", stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: "holmium-plate", stack_size: 4, lane_end: { kind: "infinite" } }] }],
    };
}
const pickupOf = (build: PartBuild) => build.inserters.find(i => i.id === INSERTER)!.belt_pickup!;

test("the core's right-bend lane lengths and arm radius match the two recorded native arcs", () => {
    const { build } = askCorePart(config("superconductor"), []);
    const { lengths, radius } = pickupOf(build);
    expect(lengths.map(length => length / 256)).toEqual(native.line_lengths);
    expect(radius[0][0]).toBeCloseTo(Math.hypot(60, 384));
    expect(radius[1][0]).toBeCloseTo(Math.hypot(-60, 384));
});

/** A clip's frames on the core after the seed steps: the hand each frame, checking the arm's radius where it grabbed */
function replay(clip: Clip, seed: PartStep[], tolerance: number, label: string) {
    const steps: PartStep[] = [...seed];
    for (const frame of clip.frames) {
        if (frame.tick > 0) {
            steps.push({ pickup_stock: { inserter: INSERTER, lane: clip.lane - 1, tick: frame.tick } });
            steps.push({ pickup: { inserter: INSERTER, tick: frame.tick } });
        } else steps.push({ hand: { inserter: INSERTER } });
    }
    const { build, answers } = askCorePart(config(clip.item), steps);
    const radius = pickupOf(build).radius;
    let k = seed.length, before = 0;
    for (const frame of clip.frames) {
        let hand: PartHand;
        if (frame.tick > 0) {
            const stack = (answers[k++] as PartStock).peek;
            hand = answers[k++] as PartHand;
            if (hand.quantity > before) {
                const observedRadius = Math.hypot(frame.hand[0], frame.hand[1] + 256);
                const modeledRadius = radius[clip.lane - 1][stack![0]];
                expect(Math.abs(modeledRadius - observedRadius), `native hand radius at ${clip.game_tick}/${frame.tick}`).toBeLessThan(tolerance);
            }
        } else hand = answers[k++] as PartHand;
        expect(hand.quantity, `${label}${clip.item} at native ${clip.game_tick}, collection tick ${frame.tick}`).toBe(frame.held);
        before = hand.quantity;
    }
}

test("the core's curved pickup matches all 170 native hands from observed full stock and first arm arrival", () => {
    expect(native.clips).toHaveLength(170);
    const durations: Record<string, number[]> = {};
    for (const clip of native.clips) {
        replay(clip, clip.stock.map((stock, lane) => ({ seed_stock: { inserter: INSERTER, lane, head_offset: stock[0][0] } })), 1, "");
        (durations[clip.item] ??= []).push(clip.frames.at(-1)!.tick);
    }
    expect(new Set(durations.superconductor)).toEqual(new Set([4]));
    expect(new Set(durations["holmium-plate"])).toEqual(new Set([5]));
});

test("the core's curved pickup matches 1,039 full-moving native hands with their observed initial phases", () => {
    const moving = readCommittedJson(path.join(BEND, "right-upstream-moving-hands.json.zst")) as {
        clips: (Clip & { occurrences: number })[]; motion: Record<string, { moving_stack_ticks: number; stationary_stack_ticks: number }>;
    };
    expect(moving.clips.reduce((count, clip) => count + clip.occurrences, 0)).toBe(1039);
    expect(Object.values(moving.motion).every(value => value.moving_stack_ticks > 0 && value.stationary_stack_ticks === 0)).toBe(true);
    const durations: Record<string, number[]> = {};
    for (const clip of moving.clips) {
        replay(clip, clip.stock.map((stock, lane) => ({ seed_phase: { inserter: INSERTER, lane, phase: (stock[0][0] % 64) / 8 } })), 2, "moving ");
        (durations[clip.item] ??= []).push(clip.frames.at(-1)!.tick);
    }
    expect(new Set(durations.superconductor)).toEqual(new Set([4]));
    expect(new Set(durations["holmium-plate"])).toEqual(new Set([7]));
});
