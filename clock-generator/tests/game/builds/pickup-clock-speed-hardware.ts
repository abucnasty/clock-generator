import zlib from "zlib";
import {expect} from "vitest";
import {Config} from "../../../src/config";
import {Recording} from "../../../src/verification/recording";
import {recordedMachines} from "../helpers/recorded-machines";

/** Audit retained native setup separately from throughput; numeric belt ids are local to each export. */
export function assertPickupClockHardware(recording: Recording, config: Config, blueprint: string): void {
    const expected_machine = config.machines[0];
    const machines = recordedMachines(recording);
    expect(machines).toHaveLength(1);
    const machine = machines[0];
    expect(machine).toMatchObject({recipe: expected_machine.recipe, crafting_speed: expected_machine.crafting_speed,
        productivity: expected_machine.productivity});
    expect(recording.machines).toHaveLength(1);
    expect(recording.machines[0]).toMatchObject({id: machine.id, recipe: expected_machine.recipe.name});
    const expected_input = config.inserters.find(inserter => inserter.source.type === "belt" && inserter.sink.type === "machine")!;
    if (expected_input.source.type !== "belt") throw new Error("Expected belt input");
    const expected_output = config.inserters.find(inserter => inserter.source.type === "machine")!;
    const input = recording.inserters.filter(inserter => inserter.source.type === "belt" && inserter.sink.type === "machine");
    const output = recording.inserters.filter(inserter => inserter.source.type === "machine");
    expect(input).toHaveLength(1);
    expect(output).toHaveLength(1);
    expect(input[0]).toMatchObject({sink: {id: machine.id}, stack_size: expected_input.stack_size});
    expect(input[0].source).toMatchObject({near_lane: expected_input.source.near_lane,
        pickup_length: expected_input.source.pickup_length});
    expect(output[0]).toMatchObject({source: {id: machine.id}, sink: {type: expected_output.sink.type},
        stack_size: expected_output.stack_size});
    for (const actual of [input[0], output[0]]) {
        const captured = recording.config.inserters.find(inserter => inserter.source.type === actual.source.type
            && inserter.sink.type === actual.sink.type && (inserter.source.type === "machine"
                ? inserter.source.id === machine.id : inserter.sink.id === machine.id));
        expect(captured).toMatchObject({source: actual.source, sink: actual.sink, stack_size: actual.stack_size});
    }
    const expected_belt = config.belts.find(belt => belt.id === expected_input.source.id)!;
    const input_belt = recording.config.belts.find(belt => belt.id === input[0].source.id);
    expect(input_belt).toMatchObject({type: expected_belt.type,
        lanes: expected_belt.lanes.map(lane => ({...lane, ingredient: lane.ingredient?.name ?? ""}))});
    const held_items = output[0].samples.held_item.map(([, item]) => item).filter(Boolean);
    expect(held_items.every(item => item === config.setpoint.item.name)).toBe(true);
    if (expected_output.sink.type === "belt") {
        const output_belt = config.belts.find(belt => belt.id === expected_output.sink.id)!;
        expect(output[0].drop_lane).toEqual({index: 1, length: 1});
        const counts = output[0].samples.held_count;
        const drops = counts.slice(1).map((count, index) => counts[index] - count).filter(count => count > 0);
        expect(drops.every(count => count === output_belt.lanes[0].stack_size)).toBe(true);
        // Empty output belts are omitted by Sidecar; their sink id falls back to 1 and can alias the input.
        // Sidecar reports lane ends for pickup belts. An output-only belt reports the items and stack sizes.
        const native_output = recording.config.belts.find(belt => belt.id === output[0].sink.id
            && belt.lanes.some(lane => lane.ingredient === config.setpoint.item.name));
        if (native_output) {
            const lanes = output_belt.lanes.map(({ingredient, stack_size}) => ({ingredient: ingredient?.name ?? "", stack_size}));
            expect(native_output).toMatchObject({type: output_belt.type, lanes});
        }
    }
    const entities = (JSON.parse(zlib.inflateSync(Buffer.from(blueprint.trim().slice(1), "base64")).toString()) as
        {blueprint: {entities: {name: string}[]}}).blueprint.entities;
    const transport = entities.map(entity => /^(turbo-|express-|fast-)?(transport-belt|underground-belt|loader|splitter)$/.exec(entity.name))
        .filter((match): match is RegExpExecArray => match !== null);
    expect(transport.length).toBeGreaterThan(0);
    expect(transport.every(match => `${match[1] ?? ""}transport-belt` === expected_belt.type)).toBe(true);
}
