import path from "path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../../../src/config";
import { loadConfigFromFile } from "../../../src/config/loader";
import { withEveryLaneEnd } from "../../../src/entities/traits/lane-ends";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { askCorePart, type PartBuild, type PartHand, type PartStep, type PartStock } from "../core-part";

/**
 * src/simulation/components/belt-hand-pickup.test.ts asked of the core: the hand of inserter 2 taking from its belt
 * (`pickup`, world/inserter.rs `pickup_pickup` and `take_from_belt`: the preferred lane, then the other lane with the same item, a
 * stack a tick), the stocks it reaches (`pickup_stock`) and their lengths as built. The lane registry's count of pickups
 * (TypeScript's own bookkeeping) and the configs the game cannot have (lanes of different stack sizes, the first-lane
 * convention, the default geometry) stay with TypeScript.
 */
const INSERTER = "inserter:2";
let sample: Config;
beforeAll(async () => { sample = await loadConfigFromFile(game_fixture_paths.SAME_ITEM_CONFIG); });
const copy = () => structuredClone(sample);

interface Taken {
    /** What each pickup took */
    takes: number[];
    /** The hand after the last */
    hand: PartHand;
    build: PartBuild;
    /** Each lane's stock after the last pickup, read at `tick` */
    lanes: PartStock[];
}

/** Pickups of inserter 2 at the ticks, in order, then its lanes read at `read_at` (the last tick, else 0) */
function take(config: Config, ticks: number[], read_at = ticks.at(-1) ?? 0): Taken {
    const steps: PartStep[] = ticks.map(tick => ({ pickup: { inserter: INSERTER, tick } }));
    for (const lane of [0, 1]) steps.push({ pickup_stock: { inserter: INSERTER, lane, tick: read_at } });
    const { build, answers } = askCorePart(config, steps);
    const hands = answers.slice(0, ticks.length) as PartHand[];
    return {
        takes: hands.map((hand, k) => hand.quantity - (hands[k - 1]?.quantity ?? 0)),
        hand: hands.at(-1)!,
        build,
        lanes: answers.slice(ticks.length) as PartStock[],
    };
}
const ticksFrom = (start: number, count: number) => Array.from({ length: count }, (_, tick) => tick + start);
const held = (hand: PartHand) => ({ item_name: hand.item, quantity: hand.quantity });
const lengthsOf = (taken: Taken) => taken.build.inserters.find(i => i.id === INSERTER)!.belt_pickup!.lengths;
/** A moving lane's key holds a hole: a stack it took from whole, not yet passed (the `:0` of BeltPickupLane.stateKey) */
const hasHole = (stock: PartStock) => stock.kind === "moving" && stock.taken!.some(([, count]) => count === 0);

describe("physical belt lane fallback on the core", () => {
    it.each([1, 2] as const)("front underground exit with the same item on both backed-up lanes: preferred=%i", async preferred => {
        const config = await loadConfigFromFile(path.join(game_fixture_paths.FRONT_UNDERGROUND_EXIT, "config.json"));
        for (const lane of config.belts.find(belt => belt.id === 2)!.lanes) lane.ingredient = { name: "accumulator", quality: "normal" };
        const source = config.inserters[1].source;
        if (source.type !== "belt") throw new Error("expected belt input");
        source.near_lane = preferred;
        const input = take(config, [0, 1, 2, 3]);
        expect(input.lanes.every(lane => lane.kind === "backpressure")).toBe(true);
        expect(input.takes).toEqual([4, 4, 4, 4]);
        expect(held(input.hand)).toEqual({ item_name: { name: "accumulator", quality: "normal" }, quantity: 16 });
    });

    it.each([1, 2] as const)("front underground entrance with the same item on both backed-up lanes: preferred=%i", async preferred => {
        const config = withEveryLaneEnd(await loadConfigFromFile(game_fixture_paths.FRONT_UNDERGROUND_ENTRANCE_SAME_ITEM_CONFIG), "dead_end");
        const source = config.inserters[1].source;
        if (source.type !== "belt") throw new Error("expected belt input");
        source.near_lane = preferred;
        const input = take(config, [0, 1, 2, 3]);
        expect(input.lanes.every(lane => lane.kind === "backpressure")).toBe(true);
        expect(lengthsOf(input)).toEqual([128, 128]);
        expect(input.takes).toEqual([4, 4, 4, 4]);
        expect(held(input.hand)).toEqual({ item_name: { name: "accumulator", quality: "normal" }, quantity: 16 });
    });

    for (const preferred of [1, 2] as const) it.each([{ start: 0, travel: 0 }, { start: 1, travel: 1 }])(`front underground entrance with the same item on both moving lanes: preferred=${preferred}, phase start=$start`, async ({ start, travel }) => {
        const config = await loadConfigFromFile(game_fixture_paths.FRONT_UNDERGROUND_ENTRANCE_SAME_ITEM_CONFIG);
        const source = config.inserters[1].source;
        if (source.type !== "belt") throw new Error("expected belt input");
        source.near_lane = preferred;
        const input = take(config, ticksFrom(start, 4 + travel));
        expect(input.takes).toEqual([...Array<number>(travel).fill(0), 4, 4, 4, 4]);
        expect(held(input.hand)).toEqual({ item_name: { name: "accumulator", quality: "normal" }, quantity: 16 });
        expect(hasHole(input.lanes[2 - preferred])).toBe(true);

        // A different item on the fallback lane cannot finish the accumulator hand.
        config.belts.find(belt => belt.id === 2)!.lanes[2 - preferred]!.ingredient = { name: "supercapacitor", quality: "normal" };
        const mixed = take(config, ticksFrom(start, 4 + travel));
        expect(held(mixed.hand)).toEqual({ item_name: { name: "accumulator", quality: "normal" }, quantity: 12 });
    });

    for (const { mirrored, preferred, item } of [
        { mirrored: false, preferred: 1, item: "accumulator" },
        { mirrored: true, preferred: 2, item: "supercapacitor" },
    ] as const) it.each([
        { backedUp: false, start: 0, travel: 0, grabs: [0, 1, 3, 5] },
        { backedUp: false, start: 1, travel: 1, grabs: [0, 1, 3, 5] },
        { backedUp: true, start: 0, travel: 0, grabs: [0, 1, 2, 3] },
    ])(`front underground entrance: mirrored=${mirrored}, lane ${preferred}, backedUp=$backedUp, phase start=$start`, async ({ backedUp, start, travel, grabs }) => {
        const config = withEveryLaneEnd(await loadConfigFromFile(path.join(game_fixture_paths.FRONT_UNDERGROUND_ENTRANCE, "config.json")), backedUp ? "dead_end" : "infinite");
        const source = config.inserters[1].source;
        if (source.type !== "belt") throw new Error("expected belt input");
        source.near_lane = preferred;
        const input = take(config, ticksFrom(start, travel + grabs.at(-1)! + 1));
        expect(input.takes.flatMap((taken, tick) => taken ? [tick - travel] : [])).toEqual(grabs);
        expect(held(input.hand)).toEqual({ item_name: { name: item, quality: "normal" }, quantity: 16 });
        // Recipe order stays fixed across both mirroring states; it disagrees with the unmirrored lane 1.
        delete source.near_lane;
        expect(held(take(config, ticksFrom(start, travel + 1)).hand)).toEqual({ item_name: { name: "supercapacitor", quality: "normal" }, quantity: 4 });
    });

    it.each([
        { label: "original lanes", swapped: false, preferred: 2, item: "supercapacitor" },
        { label: "swapped lanes", swapped: true, preferred: 2, item: "accumulator" },
        { label: "flipped inserter, swapped lanes", swapped: true, preferred: 1, item: "supercapacitor" },
    ] as const)("matches the front underground exit's measured first hand: $label", async ({ swapped, preferred, item }) => {
        const config = await loadConfigFromFile(path.join(game_fixture_paths.FRONT_UNDERGROUND_EXIT, "config.json"));
        if (swapped) config.belts.find(belt => belt.id === 2)!.lanes.reverse();
        const source = config.inserters[1].source;
        if (source.type !== "belt") throw new Error("expected belt input");
        source.near_lane = preferred;
        // Factorio: mirrored selects lane 2; flipping with swapped ingredients selects lane 1.
        const input = take(config, [0, 1, 2, 3]);
        expect(input.takes).toEqual([4, 4, 4, 4]);
        expect(held(input.hand)).toEqual({ item_name: { name: item, quality: "normal" }, quantity: 16 });

        // The same recipe order selects supercapacitors in all cases if lane preference is omitted.
        delete source.near_lane;
        expect(held(take(config, [0]).hand)).toEqual({ item_name: { name: "supercapacitor", quality: "normal" }, quantity: 4 });
    });

    for (const near of [1, 2] as const) for (const type of ["turbo-transport-belt", "express-transport-belt"] as const) {
        it(`fills an underground hand in four consecutive grabs: ${type}, near lane ${near}`, () => {
            const config = copy();
            config.belts[0].type = type;
            config.inserters[1].source = { type: "belt", id: 1, near_lane: near, pickup_length: 0.5, pickup_layout: "side-entrance" };
            const input = take(config, [0, 1, 2, 3]);
            expect(input.takes).toEqual([4, 4, 4, 4]);
            expect(input.hand.quantity).toBe(16);
            // The other lane supplied a grab: its holes are part of the persistent pickup state too.
            expect(hasHole(input.lanes[2 - near])).toBe(true);
        });
    }

    it("does not take a different item from the far lane while filling the current hand", () => {
        const config = copy();
        config.belts[0].lanes[1]!.ingredient = { name: "copper-plate", quality: "normal" };
        const input = take(config, [0, 1, 2, 3]);
        expect(input.takes).toEqual([4, 4, 0, 4]);
        expect(input.hand.item).toEqual({ name: "iron-plate", quality: "normal" });
    });

    it("does not use fallback for a second grab in the same tick", () => {
        expect(take(copy(), [0, 0, 1]).takes).toEqual([4, 0, 4]);
    });

    it("retains geometry while explicitly backed-up supply allows consecutive grabs", () => {
        for (const length of [1, 0.5] as const) {
            const config = withEveryLaneEnd(copy(), "dead_end");
            config.inserters[1].source = { type: "belt", id: 1, near_lane: 1, pickup_length: length, pickup_layout: length === 1 ? "side-straight" : "side-entrance" };
            const input = take(config, [0, 1, 2, 3]);
            expect(lengthsOf(input)[0]).toBe(length * 256);
            expect(input.lanes.every(lane => lane.kind === "backpressure")).toBe(true);
            expect(input.takes).toEqual([4, 4, 4, 4]);
        }
    });
});
