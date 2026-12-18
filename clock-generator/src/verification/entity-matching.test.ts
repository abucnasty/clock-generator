import { describe, expect, test } from "vitest";
import { EntityMatch, matchRecordingToConfig, recordedMachineId } from "./entity-matching";
import { EntityId } from "../entities/entity-id";
import { parseRecording } from "./recording";
import { Config } from "../config";
import { itemRef } from "../data/item-ref";

describe("recorded machine id projection", () => {
    const match: EntityMatch = {
        machines: new Map([[7, 0], [0, 7], [9, 9]]), inserters: new Map([[2, 4]]),
        unmatched_recorded_machines: [12], unmatched_config_machines: [13],
        unmatched_recorded_inserters: [14], unmatched_config_inserters: [15],
    };

    test.each([
        { recorded: 0, match: undefined, expected: "machine:0" },
        { recorded: 7, match: undefined, expected: "machine:7" },
        { recorded: 7, match, expected: "machine:0" },
        { recorded: 0, match, expected: "machine:7" },
        { recorded: 9, match, expected: "machine:9" },
        { recorded: 12, match, expected: null },
    ])("projects recorded $recorded to $expected", ({ recorded, match, expected }) => {
        const before = structuredClone(match);
        expect(recordedMachineId(recorded, match)).toBe(expected);
        expect(match).toEqual(before);
    });

    test("uses the entity id projection for both recorded and mapped ids", () => {
        for (const id of [0, -0, -3, 17]) {
            expect(recordedMachineId(id)).toBe(EntityId.forMachine(id).id);
            expect(recordedMachineId(42, { ...match, machines: new Map([[42, id]]) })).toBe(EntityId.forMachine(id).id);
        }
    });
});

/** A build of one machine fed from a belt of two items and emptied onto a belt, as a recorder describes it */
function recordingOf(filters: string[] | undefined) {
    return parseRecording({
        format: "clock-generator-recording",
        version: 1,
        start_game_tick: 0,
        sample_count: 0,
        config: {
            machines: [{ id: 1, recipe: "automation-science-pack" }],
            inserters: [
                { source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, filters },
                { source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 16, filters },
            ],
            belts: [
                { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: "iron-gear-wheel", stack_size: 4 }, { ingredient: "copper-plate", stack_size: 4 }] },
                { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: "automation-science-pack", stack_size: 4 }] },
            ],
        },
        machines: [{ id: 1, name: "assembling-machine-3", recipe: "automation-science-pack", samples: { status: [], crafting_progress: [], bonus_progress: [], products_finished: [], inputs: {}, outputs: {} } }],
        inserters: [
            { id: 1, name: "stack-inserter", source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, samples: { held_count: [], held_item: [], status: [] } },
            { id: 2, name: "stack-inserter", source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 16, samples: { held_count: [], held_item: [], status: [] } },
        ],
    });
}

const config = {
    setpoint: { item: itemRef("automation-science-pack"), items_per_second: 240, copies: 9 },
    machines: [{ id: 1, recipe: { name: "automation-science-pack", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, type: "machine" }],
    inserters: [
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, filters: [itemRef("copper-plate"), itemRef("iron-gear-wheel")] },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 16, filters: [itemRef("automation-science-pack")] },
    ],
    belts: [
        { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("copper-plate"), stack_size: 4 }, { ingredient: itemRef("iron-gear-wheel"), stack_size: 4 }] },
        { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("automation-science-pack"), stack_size: 4 }] },
    ],
    chests: [],
} as unknown as Config;

describe("matching a build to a config whose inserters name their items", () => {
    test("a build inserter with the same filters is matched on them", () => {
        const match = matchRecordingToConfig(recordingOf(["copper-plate", "iron-gear-wheel"]), config);
        expect(match.inserters.get(1)).toBe(1);
    });

    test("a build inserter without filters on the same endpoints is matched too", () => {
        const match = matchRecordingToConfig(recordingOf(undefined), config);
        expect(match.inserters.get(1)).toBe(1);
        expect(match.inserters.get(2)).toBe(2);
        expect(match.unmatched_config_inserters).toEqual([]);
    });
});

describe("matching machines that stand alike in the structure", () => {
    const samples = { status: [], crafting_progress: [], bonus_progress: [], products_finished: [], inputs: {}, outputs: {} };
    const held = { held_count: [], held_item: [], status: [] };
    const belts = [
        { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: "copper-plate", stack_size: 4 }] },
        { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("automation-science-pack"), stack_size: 4 }] },
    ];
    /** Two machines that each take from belt 1 and give to belt 2; machine `i` of the list stands at the place given */
    const unit = (places: { x: number; y: number }[]) => [1, 2].flatMap(id => [
        { id: 2 * id - 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id }, stack_size: 16, position: places[id - 1] },
        { id: 2 * id, source: { type: "machine", id }, sink: { type: "belt", id: 2 }, stack_size: 16, position: places[id - 1] },
    ]);
    const machinesAt = (places: { x: number; y: number }[]) => [1, 2].map(id => ({ id, recipe: { name: "automation-science-pack", quality: "normal" as const }, position: places[id - 1] }));

    test("the order that keeps the layout is taken, whatever the shift of the build", () => {
        const built = [{ x: 410, y: 0 }, { x: 410, y: 5 }];
        const recording = parseRecording({
            format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 0,
            config: { machines: machinesAt(built), inserters: unit(built), belts },
            machines: [1, 2].map(id => ({ id, name: "assembling-machine-3", recipe: "automation-science-pack", samples })),
            inserters: unit(built).map(inserter => ({ ...inserter, name: "stack-inserter", samples: held })),
        });
        // the config lists the machine that stands south first: in id order the build's machines would be matched crosswise
        const placed = [{ x: -3, y: 5 }, { x: -3, y: 0 }];
        const laid = { ...config, machines: machinesAt(placed).map(machine => ({ ...config.machines[0], ...machine })), inserters: unit(placed), belts } as unknown as Config;
        const match = matchRecordingToConfig(recording, laid);
        expect(match.machines.get(1)).toBe(2);
        expect(match.machines.get(2)).toBe(1);
        expect(match.inserters.get(2)).toBe(4);
        // without places the first order that matches every inserter is kept
        const bare = { ...laid, machines: laid.machines.map(({ position: _p, ...machine }) => machine) } as unknown as Config;
        expect(matchRecordingToConfig(recording, bare).machines.get(1)).toBe(1);
    });
});

describe("matching inserters that take from chests of different types into one machine", () => {
    // the ore voider's recycler cell: two inserters bring ore back from a car, four bring it in from infinity chests, all
    // into the recycler; in the config all six name iron ore, in the build only the four do
    const samples = { status: [], crafting_progress: [], bonus_progress: [], products_finished: [], inputs: {}, outputs: {} };
    const held = { held_count: [], held_item: [], status: [] };
    const recycler = { id: 1, recipe: "iron-ore-recycling" };
    const built_inserters = [
        { source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16 },
        { source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16 },
        ...[2, 3, 4, 5].map(id => ({ source: { type: "chest", id }, sink: { type: "machine", id: 1 }, stack_size: 16, filters: [itemRef("iron-ore")] })),
    ];
    const recording = parseRecording({
        format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 0,
        config: { machines: [recycler], inserters: built_inserters, belts: [],
            chests: [{ type: "car", id: 1 }, ...[2, 3, 4, 5].map(id => ({ type: "infinity-chest", id }))] },
        machines: [{ ...recycler, name: "recycler", samples }],
        inserters: built_inserters.map((inserter, index) => ({ ...inserter, id: index + 1, name: "stack-inserter", samples: held })),
    });
    const voider = {
        setpoint: { item: itemRef("iron-ore"), items_per_second: 400, copies: 1, counts: "destroyed" },
        machines: [{ ...recycler, recipe: { name: recycler.recipe, quality: "normal" }, productivity: 0, crafting_speed: 16.875, prototype: "recycler", result_target: { type: "chest", id: 1 } }],
        inserters: [1, 2, 3, 4, 5, 6].map(id => ({ id, source: { type: "chest", id: id <= 2 ? 1 : 2 }, sink: { type: "machine", id: 1 }, stack_size: 16, filters: [itemRef("iron-ore")] })),
        belts: [],
        chests: [{ type: "car", id: 1 }, { type: "infinity-chest", id: 2, item_filter: [{ item_name: itemRef("iron-ore"), request_count: 1000 }] }],
    } as unknown as Config;

    test("an inserter from the car is the config's inserter from the car, filters or not", () => {
        const match = matchRecordingToConfig(recording, voider);
        expect([1, 2].map(id => match.inserters.get(id)).sort()).toEqual([1, 2]);
        expect([3, 4, 5, 6].map(id => match.inserters.get(id)).sort()).toEqual([3, 4, 5, 6]);
    });

    test("chests the recording names no type of are any chest, as before", () => {
        const untyped = parseRecording({ ...JSON.parse(JSON.stringify(recording)), config: { ...recording.config, chests: undefined } });
        expect(matchRecordingToConfig(untyped, voider).inserters.size).toBe(6);
    });
});

describe("matching an inserter whose belt holds more or fewer items than the config says", () => {
    /** A machine fed from a belt that carries the given items, as read at one moment of the build */
    function recordingWithBelt(items: string[], dropped: string[] = ["iron-gear-wheel"]) {
        return parseRecording({
            format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 0,
            config: {
                machines: [{ id: 1, recipe: "automation-science-pack" }],
                inserters: [{ source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16 },
                    { source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 16, filters: dropped }],
                belts: [{ id: 1, type: "turbo-transport-belt", lanes: items.map(ingredient => ({ ingredient, stack_size: 4 })) }],
            },
            machines: [{ id: 1, name: "assembling-machine-3", recipe: "automation-science-pack", samples: { status: [], crafting_progress: [], bonus_progress: [], products_finished: [], inputs: {}, outputs: {} } }],
            inserters: [{ id: 1, name: "stack-inserter", source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, samples: { held_count: [], held_item: [], status: [] } },
                { id: 2, name: "stack-inserter", source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 16, samples: { held_count: [], held_item: [], status: [] } }],
        });
    }
    const configWithBelt = (items: string[]) => ({
        ...config,
        inserters: [{ id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: items.map(name => ({ ingredient: itemRef(name), stack_size: 4 })) }],
    }) as unknown as Config;

    test("a belt read before its by-product reached it is the config's belt that carries it", () => {
        const match = matchRecordingToConfig(recordingWithBelt(["copper-plate"]), configWithBelt(["copper-plate", "iron-gear-wheel"]));
        expect(match.inserters.get(1)).toBe(1);
    });

    test("a belt read after its by-product reached it is the config's belt that does not name it", () => {
        const match = matchRecordingToConfig(recordingWithBelt(["copper-plate", "iron-gear-wheel"]), configWithBelt(["copper-plate"]));
        expect(match.inserters.get(1)).toBe(1);
    });

    test("a lane that is empty because the build has not filled it yet is not the config's belt", () => {
        const match = matchRecordingToConfig(recordingWithBelt(["copper-plate"], ["automation-science-pack"]), configWithBelt(["copper-plate", "iron-gear-wheel"]));
        expect(match.inserters.has(1)).toBe(false);
    });

    test("a belt of other items is not the config's belt", () => {
        const match = matchRecordingToConfig(recordingWithBelt(["iron-plate"]), configWithBelt(["copper-plate", "iron-gear-wheel"]));
        expect(match.inserters.size).toBe(0);
    });
});

describe("matching a large group of identical recipes", () => {
    const recipe = "electromagnetic-science-pack";
    const machines = Array.from({ length: 16 }, (_, index) => ({
        ...config.machines[0], id: index + 1, recipe: { name: recipe, quality: "normal" as const },
        position: { x: 9 * Math.floor(index / 2), y: 11 * (index % 2) },
    }));
    const shift = { x: 410, y: -300 };
    const built = [...machines].reverse().map(({ position, ...machine }, index) => ({
        ...machine, id: index + 101, position: { x: position.x + shift.x, y: position.y + shift.y },
    }));
    const laid = { ...config, machines, inserters: [], belts: [] };
    const recordingWith = (placed = built) => parseRecording({
        format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 0,
        config: { machines: placed, inserters: [], belts: [] },
        machines: placed.map(machine => ({
            id: machine.id, recipe, name: "electromagnetic-plant",
            samples: { status: [], crafting_progress: [], bonus_progress: [], products_finished: [], inputs: {}, outputs: {} },
        })),
        inserters: [],
    });

    test("matches 16 shifted machines by position", () => {
        const match = matchRecordingToConfig(recordingWith(), laid);
        expect(match.machines.size).toBe(16);
        const layout_error = built.reduce((sum, recorded) => {
            const configured = machines.find(machine => machine.id === match.machines.get(recorded.id))!;
            return sum + (recorded.position.x - configured.position.x - shift.x) ** 2
                + (recorded.position.y - configured.position.y - shift.y) ** 2;
        }, 0);
        expect(layout_error).toBe(0);
    });

    test("uses index order when the group sizes differ", () => {
        const match = matchRecordingToConfig(recordingWith(built.slice(0, -1)), laid);
        expect([...match.machines]).toEqual(built.slice(0, -1).map((machine, index) => [machine.id, machines[index].id]));
        expect(match.unmatched_config_machines).toEqual([16]);
    });

    test("uses index order when a position is missing", () => {
        const missing = { ...laid, machines: machines.map((machine, index) => index === 4 ? { ...machine, position: undefined } : machine) };
        expect([...matchRecordingToConfig(recordingWith(), missing).machines]).toEqual(
            built.map((machine, index) => [machine.id, machines[index].id]),
        );
    });
});
