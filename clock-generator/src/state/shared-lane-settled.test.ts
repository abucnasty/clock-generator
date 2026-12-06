import { describe, expect, it } from "vitest";
import { BeltSpeed } from "../entities/belt";
import { BeltPickupStock } from "./belt-pickup-stock";
import { SharedLane, SharedLaneArgs } from "../crafting/lane-feeder";

/** A small seeded generator, so that a failure names its case */
function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 2 ** 32;
    };
}

/**
 * The lane as it moved before the settled head: every stack walked every tick. The same class with its settled head held
 * at 0 (a write to it is dropped), so the walk starts at the head each tick, as `move` did.
 */
function walkingEveryStack(args: SharedLaneArgs): SharedLane {
    const lane = new SharedLane(args);
    Object.defineProperty(lane, "settled", { get: () => 0, set: () => undefined });
    return lane;
}

const SPEEDS = [BeltSpeed.TRANSPORT_BELT, BeltSpeed.FAST_TRANSPORT_BELT, BeltSpeed.EXPRESS_TRANSPORT_BELT, BeltSpeed.TURBO_TRANSPORT_BELT];

/** A random lane: belt, stack size, rate, end, length, and feeders or lines on some */
function laneArgs(next: () => number): SharedLaneArgs {
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
    const length_tiles = 3 + Math.floor(next() * 10);
    const infinite = next() < 0.3;
    const stack_size = pick([1, 2, 3, 4]);
    const args: SharedLaneArgs = {
        belt_speed: pick(SPEEDS), stack_size, supply_rate: { numerator: pick([5, 15, 30, 45, 60, 90, 120, 240]), denominator: pick([1, 1, 3]) },
        lane_end: { kind: infinite ? "infinite" : "dead_end" }, length_tiles,
    };
    const shape = next();
    if (shape < 0.3) {
        const feeders = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, at) => ({
            spot_tiles: at * (0.5 + Math.floor(next() * 4) / 4), hand_items: pick([1, 4, 12, 16]), rotation_ticks: pick([0, 3, 7, 13]), pickup_ticks: pick([0, 1, 2]),
        }));
        return { ...args, feeders };
    }
    if (shape < 0.5 && !infinite && length_tiles > 4) return { ...args, lines: { cuts_tiles: [2, ...(length_tiles > 6 ? [5] : [])] } };
    return args;
}

/** Runs the two lanes on the same takes, closes and opens, tick by tick: the first tick whose lane differs, or null */
function firstDifference(seed: number, ticks: number, sparse: boolean): string | null {
    const next = random(seed);
    const args = laneArgs(next);
    const lanes = [new SharedLane(args), walkingEveryStack(args)];
    const reach_shapes = Array.from({ length: 1 + Math.floor(next() * 4) }, () => {
        const edge = 1 + Math.floor(next() * args.length_tiles);
        return { edge, length: Math.min(edge, 1 + Math.floor(next() * 2)), chance: 0.05 + next() * 0.9, capacity: 1 + Math.floor(next() * 16) };
    });
    const reaches: BeltPickupStock[][] = lanes.map(lane => reach_shapes.map(shape => lane.reachOf(shape.edge, shape.length)));
    let closed = false;
    for (let tick = 1; tick <= ticks; tick++) {
        const draws = reach_shapes.map(shape => next() < shape.chance);
        const toggle = next() < 0.01;
        lanes.forEach((lane, at) => {
            reach_shapes.forEach((shape, index) => {
                if (draws[index]) reaches[at][index].take(tick, shape.capacity);
                else if (!sparse) reaches[at][index].peek(tick);
            });
            if (toggle && closed) lane.openEntry(tick);
            else if (toggle) lane.closeEntry(tick);
        });
        if (toggle) closed = !closed;
        if (!sparse || tick % 37 === 0) {
            lanes.forEach(lane => lane.advanceTo(tick));
            const [a, b] = lanes.map(lane => `${lane.key()}|${lane.supplied}|${lane.drained}`);
            if (a !== b) return `seed ${seed}, tick ${tick}: ${a} against ${b}`;
        }
    }
    return null;
}

describe("a shared lane's settled head", () => {
    it("moves every stack as the walk of every stack does, tick by tick, over random lanes, takes and closes", () => {
        const differences = Array.from({ length: 300 }, (_, seed) => firstDifference(seed + 1, 1500, false)).filter(it => it !== null);
        expect(differences).toEqual([]);
    });

    it("does so where the lane catches up over several ticks at once (advanceTo)", () => {
        const differences = Array.from({ length: 150 }, (_, seed) => firstDifference(seed + 1001, 1500, true)).filter(it => it !== null);
        expect(differences).toEqual([]);
    });
});
