import { expect, test } from "vitest";
import { loadConfigFromFile } from "../../../src/config/loader";
import { config_paths } from "../../../src/config/config-paths";
import { DEFAULT_TAKER_ORDER, type TakerOrder } from "../../../src/crafting/trial/taker-order";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { askCorePart, type PartHand, type PartStep } from "../core-part";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * src/simulation/independent-takers.test.ts asked of the core: the build in the default taker order and in others
 * (the part request's `competing_takers_order`, built by `config::world_of_in` as a run builds it), the machines' measured
 * inventories and bars written (`set`, `progress`), then one `pickup` of each measured hand in the world's update order.
 * The core's allocation in one of the orders is the game's.
 */
interface NativeAllocation {
    period: number;
    observed_source_allocations: { source: number; item: string; stock_before: number; takes: Record<string, number> }[];
    machines_before: { id: number; input: Record<string, number>; output: Record<string, number>; progress: number; bonus: number }[];
    hands_before: { id: number; held: number }[];
}
const native = readCommittedJson<NativeAllocation>(game_fixture_paths.INDEPENDENT_SOURCE_ALLOCATIONS);

test("Mechanics: the core's taker orders cover the independently mixed native shared-source allocation", async () => {
    const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN);
    // the default, and one source at a time the other way round or with its takers turned by one or two places
    const orders: TakerOrder[] = [DEFAULT_TAKER_ORDER, ...[...new Set(native.observed_source_allocations.map(it => `machine:${it.source}`))]
        .flatMap(id => (["ascending", { rotation: 1 }, { rotation: 2 }] as const).map(order => ({ source_orders: { [id]: order } })))];
    const hands = native.hands_before.map(it => it.id).sort((a, b) => a - b);
    expect(native.hands_before.every(it => it.held === 0)).toBe(true);
    const expected = hands.map(id => native.observed_source_allocations.find(it => String(id) in it.takes)!.takes[id]);
    const writes: PartStep[] = native.machines_before.flatMap(measured => [
        ...Object.entries({ ...measured.input, ...measured.output }).map(([name, quantity]) => ({ set: { machine: `machine:${measured.id}`, item: { name, quality: "normal" as const }, quantity } })),
        { progress: { machine: `machine:${measured.id}`, progress: measured.progress, bonus: measured.bonus } },
    ]);
    const allocations = orders.map(order => {
        // the World's order of the inserters in this taker order (`World.of`), which the hands' pickups follow
        const listed = askCorePart(config, [], { competing_takers_order: order }).build.world_order;
        const taking = listed.filter(id => hands.includes(Number(id.split(":")[1])));
        const { answers } = askCorePart(config, [...writes, ...taking.map(inserter => ({ pickup: { inserter, tick: 0 } }))], { competing_takers_order: order });
        const held = new Map(taking.map((id, k) => [Number(id.split(":")[1]), (answers[writes.length + k] as PartHand).quantity]));
        return hands.map(id => held.get(id) ?? 0);
    });
    expect(allocations).toContainEqual(expected);
});
