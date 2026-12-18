import { recordedPickupFrames } from "../../helpers/pickup-trace";
import {expect} from "vitest";
import {Config} from "../../../../src/config";
import {FixtureBeltSpeed} from "../../helpers/belt-speed-fixtures";
import {SameItemPickupProbe} from "./same-item-pickup-probe";

/**
 * Initial full stock is observed while gated. Only arm arrival/drop times come from later samples. `backed`: the input belt is
 * backed up, so no moving pickups are seeded.
 */
export function compareContinuousSimulator(config: Config, report: SameItemPickupProbe, speed: FixtureBeltSpeed, backed: boolean) {
    const seed_index = report.samples.findIndex(sample => sample.tick === 64);
    if (seed_index < 0 || report.samples[seed_index].held !== 0) throw new Error("Pickup comparison needs an empty-hand closed-gate seed at tick 64");
    const initial = report.samples[seed_index];
    const input = config.inserters.find(ins => ins.source.type === "belt")!;
    const belt = config.belts.find(it => it.id === input.source.id)!;
    const inserter = `inserter:${input.id}`;
    const seed = backed ? [] : initial.lanes.map((lane, index) => {
        const stacks = Object.values(lane.stacks);
        expect(stacks.length).toBe(initial.lanes[0].length * 4);
        const phase = ((Math.round(stacks[0].at * 32) + initial.tick * speed.units) % 8 + 8) % 8;
        return {seed_moving: {inserter, lane: index, phase, stack_size: 4}};
    });
    const samples = report.samples.slice(seed_index);
    const ingredient = belt.lanes[0].ingredient;
    if (!ingredient) throw new Error("The first pickup lane has no item");
    const {frames} = recordedPickupFrames(config, samples, ingredient.name, seed, "while-collecting", report.stack_size);
    const differences: {tick: number; actual: number; predicted: number; actual_item?: string; predicted_item?: string; lane_mismatches?: number}[] = [];
    for (const {index, hand, lanes} of frames) {
        const sample = samples[index];
        const lane_mismatches = sample.lanes.filter((lane, i) => {
            const actual = Object.values(lane.stacks).map(stack => [Math.round(stack.at * 256), stack.count, stack.item]);
            const expected = lanes[i].stacks.map(([position, count]) => [position, count, belt.lanes[i].ingredient?.name]);
            return JSON.stringify(actual) !== JSON.stringify(expected);
        }).length;
        const wrong_item = hand.item?.name !== sample.held_item;
        if (hand.quantity !== sample.held || wrong_item || lane_mismatches) differences.push({tick: sample.tick, actual: sample.held, predicted: hand.quantity,
            ...(wrong_item && {actual_item: sample.held_item, predicted_item: hand.item?.name}),
            ...(lane_mismatches > 0 && {lane_mismatches})});
    }
    return differences;
}
