import { grabPattern, pickupHands, pickupTicks } from "../../helpers/pickup-trace";
import { askCorePart } from "../../../core/core-part";
import { inputLanesAreDeadEnds } from "../../helpers/fixture-mechanics";
import path from "path";
import { expect } from "vitest";
import { itemRef } from "../../../../src/data/item-ref";
import { Config } from "../../../../src/config";
import { loadConfigFromFile } from "../../../../src/config/loader";
import { withEveryLaneEnd } from "../../../../src/entities/traits/lane-ends";
import { game_fixture_paths } from "../../helpers/fixture-paths";

export const BACKED_UP_GEOMETRIES = ["straight-belt", "underground-entrance", "underground-exit"] as const;
export const BACKED_UP_ITEMS = ["accumulator", "supercapacitor"] as const;
export type BackedUpGeometry = typeof BACKED_UP_GEOMETRIES[number];

/** The different-items fixture with its input belt backed up, laid out as `geometry` and taking only `item` */
export async function backedUpPickupConfig(geometry: BackedUpGeometry, item: string): Promise<Config> {
    const config = withEveryLaneEnd(await loadConfigFromFile(path.join(game_fixture_paths.DIFFERENT_ITEMS, "config.json")), "dead_end");
    const input = config.inserters.find(inserter => inserter.source.type === "belt")!;
    if (input.source.type !== "belt") throw new Error("expected belt input");
    input.source.pickup_length = geometry === "straight-belt" ? 1 : 0.5;
    input.source.pickup_layout = geometry === "straight-belt" ? "side-straight" : geometry === "underground-entrance" ? "side-entrance" : "side-exit";
    input.filters = [itemRef(item)];
    return config;
}

/** The ticks, counted from the first, on which the simulated input inserter takes stacks until its hand is full */
export function simulatedHand(config: Config): string {
    const input = config.inserters.find(ins => ins.source.type === "belt")!;
    if (input.source.type !== "belt") throw new Error("expected belt input");
    const id = `inserter:${input.id}`;
    const parts = askCorePart(config, []).build.inserters.filter(ins => ins.id === id && ins.belt_pickup);
    expect(parts).toHaveLength(1);
    expect(parts[0].belt_pickup!.lengths).toEqual(Array(2).fill(input.source.pickup_length! * 256));
    expect(inputLanesAreDeadEnds(config)).toBe(true);
    const hands = pickupHands(config, id, pickupTicks(0, 20));
    expect(hands.at(-1)!.quantity).toBe(16);
    return grabPattern(hands);
}
