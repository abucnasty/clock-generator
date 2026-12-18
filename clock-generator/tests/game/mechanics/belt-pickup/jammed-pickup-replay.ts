import { itemRef as fixtureItem, sameItem } from '../../../../src/data/item-ref';
import type { Config } from "../../../../src/config";
import { recordedPickupFrames } from "../../helpers/pickup-trace";
interface ObservedStack {at: number; count: number; item: string}
interface ObservedLane {length: number; stacks: ObservedStack[] | Record<string, never>}
interface JammedSample {tick: number; held: number; held_item?: string; lanes: ObservedLane[]}
export interface JammedPickupReport {
    item: string; belt_speed: number; stack_size: number; samples: JammedSample[];
}

/**
 * Seed two fully jammed trains once at the closed gate. Advance them continuously, including between hands.
 * Native arm arrival/drop boundaries are inputs; later stock and held quantities are independently predicted.
 * Uses the production bounded queue; no later observed stock is fed back into that queue.
 */
export function replayJammedPickups(config: Config, report: JammedPickupReport, seed_tick = 64, preferred_lane: 1 | 2 = 1) {
    const samples = report.samples.filter(sample => sample.tick >= seed_tick);
    if (!samples.length || samples[0].tick !== seed_tick) throw new Error("Missing closed-gate seed sample");
    if (samples[0].held) throw new Error("Closed-gate seed must have an empty hand");
    const copy = structuredClone(config);
    const input = copy.inserters.find(ins => ins.source.type === "belt")!;
    if (input.source.type !== "belt") throw new Error("Expected belt pickup");
    input.source.near_lane = preferred_lane;
    input.filters = [fixtureItem(report.item)];
    const belt = copy.belts.find(it => it.id === input.source.id)!;
    const lane_items = samples[0].lanes.map((lane, i) => {
        const stock = Array.isArray(lane.stacks) ? lane.stacks : [];
        const expected = Array.from({length: lane.length * 4}, (_, index) => index * 64);
        if (JSON.stringify(stock.map(stack => Math.round(stack.at * 256))) !== JSON.stringify(expected)) {
            throw new Error("Seed must be a fully compressed ordinary exposed lane");
        }
        if (!stock.length || stock.some(stack => stack.count !== 4 || stack.item !== stock[0].item)) {
            throw new Error("Replay assumes one item per lane in full four-item stacks");
        }
        if (!sameItem(fixtureItem(stock[0].item), belt.lanes[i].ingredient)) throw new Error("Seed item differs from configured lane");
        return stock[0].item;
    });
    const {starts, frames} = recordedPickupFrames(copy, samples, report.item, [], "all-ticks", report.stack_size);
    const differences: {tick: number; actual: number; predicted: number; lane_mismatches: number}[] = [];
    for (const {index, hand, lanes} of frames) {
        const current = samples[index];
        const lane_mismatches = current.lanes.filter((observed, lane) => {
            const actual = Object.values(observed.stacks).map(stack => [Math.round(stack.at * 256), stack.count, stack.item]);
            const predicted = lanes[lane].stacks.map(([position, count]) => [position, count, lane_items[lane]]);
            return JSON.stringify(predicted) !== JSON.stringify(actual);
        }).length;
        if (hand.quantity !== current.held || lane_mismatches) differences.push({tick: current.tick, actual: current.held,
            predicted: hand.quantity, lane_mismatches});
    }
    return {hands: starts, samples: samples.length - 1, differences};
}
