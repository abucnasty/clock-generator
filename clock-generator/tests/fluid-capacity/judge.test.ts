import { createRequire } from "node:module";
import { expect, it } from "vitest";

const { resolveCapacities } = createRequire(__filename)("../../scripts/fluid-capacity/judge.cjs");

const point = (x: number, y: number) => ({ x, y });
const reference = {
    game_version: "2.1.24",
    game_build: 87808,
    settled_after: 120,
    chains: [{
        name: "example",
        fluid: "molten-iron",
        machines: [{
            entity_number: 10, prototype: "foundry", position: point(0.5, 0.5), direction: 0, mirror: false,
            recipe: "iron-ore-melting", quality: "normal", recipe_quality: "normal", crafting_speed: 4, productivity: 50,
            box: { index: 1, role: "output", ports: [
                { position: point(-0.5, -1.5), direction: 0, connected_to: 20 },
                { position: point(1.5, -1.5), direction: 0, connected_to: null },
            ] },
        }],
        segment: {
            id: "segment:20:1", system: "system:10:1", volume: 200,
            storage: [20, 21].map((entity_number, i) => ({
                entity_number, prototype: "pipe", quality: "normal", position: point(-0.5, -2.5 - i), direction: 0,
                index: 1, volume: 100,
            })),
            links: [[10, 20, "surface"], [20, 21, "surface"]],
        },
    }],
    control: { entity_number: 99, prototype: "pipe", quality: "normal", position: point(0.5, 16.5), index: 1, volume: 100 },
};

function storage(entity_number: number, unit: number, id: number, position: ReturnType<typeof point>, targets: number[]) {
    return {
        entity_number, unit, prototype: "pipe", quality: "normal", position, direction: 0,
        boxes: [{
            index: 1, capacity: 100, segment_id: id, segment_capacity: entity_number === 99 ? 100 : 200,
            ports: targets.map(target => ({ kind: "surface", target, target_index: 1 })),
            neighbours: targets.map(target => ({ entity_number: target, index: 1 })),
        }],
    };
}

function capture() {
    return {
        mods: { base: "2.1.24", "space-age": "2.1.24", quality: "2.1.24" },
        game_build: 87808,
        snapshots: [0, 120].map(offset => ({
            offset, tick: 1000 + offset, chains: [{
                name: "example",
                entities: [
                    {
                        ...reference.chains[0].machines[0], unit: 51, solids: 0, raw_productivity: 0.5,
                        boxes: [{
                            index: 1, capacity: 777, segment_id: null, segment_capacity: null,
                            ports: [
                                { position: point(-0.5, -1.5), target_position: point(-0.5, -2.5), flow: "output",
                                    kind: "surface", target: 20, target_index: 1, segment_id: 1, segment_capacity: 200 },
                                { position: point(1.5, -1.5), target_position: point(1.5, -2.5), flow: "output", kind: "surface", target: null },
                            ],
                            neighbours: [{ entity_number: 20, index: 1 }],
                        }],
                    },
                    storage(20, 52, 1, point(-0.5, -2.5), [10, 21]),
                    storage(21, 53, 1, point(-0.5, -3.5), [20]),
                    storage(99, 54, 2, point(0.5, 16.5), []),
                ],
            }],
        })),
    };
}

it("rejects a missing capacity on the configured recipe box", () => {
    const observed = capture();
    Reflect.deleteProperty(observed.snapshots[1].chains[0].entities[0].boxes[0], "capacity");
    expect(() => resolveCapacities(reference, observed)).toThrow(/example.*10:1.*missing box capacity/i);
});

it("rejects a repeated segment capacity added in for a second endpoint", () => {
    const observed = capture();
    for (const snapshot of observed.snapshots) {
        for (const pipe of snapshot.chains[0].entities.slice(1, 3)) pipe.boxes[0].segment_capacity = 400;
    }
    expect(() => resolveCapacities(reference, observed)).toThrow(/example.*segment:20:1.*expected 200.*400/i);
});

it("rejects a capacity reported for a different recipe profile", () => {
    const observed = capture();
    Object.assign(observed.snapshots[1].chains[0].entities[0], { recipe: "casting-iron" });
    expect(() => resolveCapacities(reference, observed)).toThrow(/example.*#10.*recipe.*iron-ore-melting.*casting-iron/i);
});

it.each([
    { field: "position", changed: point(0.5, -3.5) },
    { field: "direction", changed: 4 },
])("rejects a storage member with a different $field", ({ field, changed }) => {
    const observed = capture();
    Object.assign(observed.snapshots[1].chains[0].entities[2], { [field]: changed });
    expect(() => resolveCapacities(reference, observed)).toThrow(new RegExp(`example at \\+120 ticks #21 ${field}`));
});

it("retains a stable local box and one segment capacity after duplicate endpoint reads", () => {
    const fixture = resolveCapacities(reference, capture());
    expect(fixture.chains[0].machines[0].box.volume).toBe(777);
    expect(fixture.chains[0].segment.volume).toBe(200);
    expect(fixture.chains[0].segment.storage.map((member: { entity_number: number }) => member.entity_number)).toEqual([20, 21]);
});

it("records raw game productivity and the two observations for each box volume", () => {
    const fixture = resolveCapacities(reference, capture());
    const [machine] = fixture.chains[0].machines;
    const [first_pipe, second_pipe] = fixture.chains[0].segment.storage;
    expect(machine.productivity).toBe(50);
    expect(machine.raw_productivity).toBe(0.5);
    expect(machine.box.provenance).toEqual({ unit_number: 51, read_ticks: [1000, 1120] });
    expect(first_pipe.provenance).toEqual({ unit_number: 52, read_ticks: [1000, 1120] });
    expect(second_pipe.provenance).toEqual({ unit_number: 53, read_ticks: [1000, 1120] });
    expect(fixture.control.provenance_by_chain).toEqual({ example: { unit_number: 54, read_ticks: [1000, 1120] } });
});

it("rejects an otherwise matching profile when the local capacity changes during settling", () => {
    const observed = capture();
    observed.snapshots[1].chains[0].entities[0].boxes[0].capacity = 778;
    expect(() => resolveCapacities(reference, observed)).toThrow(/iron-ore-melting.*10:1.*settled box capacity.*777.*778/i);
});

it("requires the disconnected control to be outside the measured segment", () => {
    const observed = capture();
    observed.snapshots[0].chains[0].entities[3].boxes[0].segment_id = 1;
    expect(() => resolveCapacities(reference, observed)).toThrow(/distinct chain and control segments/i);
});
