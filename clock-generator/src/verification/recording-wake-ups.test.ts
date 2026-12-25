import { describe, expect, test } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import type { WakeListener } from "../crafting/wake-ups/wake-ups";
import type { EntityMatch } from "./entity-matching";
import { parseRecording } from "./recording";
import { wakeUpsOfRecording } from "./recording-wake-ups";

const recording = parseRecording({
    format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 8,
    config: { inserters: [], belts: [] },
    machines: [7, 0].map(id => ({
        id, name: "assembling-machine-3", recipe: "gear",
        samples: {
            status: [[0, "working"]], crafting_progress: [], bonus_progress: [], inputs: {},
            products_finished: id === 7 ? [0, 0, 0, 1, 1, 1, 1, 1] : [0, 0, 0, 0, 0, 0, 0, 0],
            crafts_started: id === 0 ? [0, 0, 0, 0, 0, 0, 1, 1] : [0, 0, 0, 0, 0, 0, 0, 0],
            outputs: id === 7 ? { gear: [0, 0, 0, 1, 1, 1, 1, 1] } : {},
        },
    })),
    inserters: [{
        id: 2, name: "fast-inserter", source: { type: "machine", id: 7 }, sink: { type: "machine", id: 0 }, stack_size: 2,
        samples: {
            held_count: [0, 0, 0, 0, 1, 1, 1, 1], held_item: [[0, ""], [4, "gear"]],
            status: [[0, "waiting_for_source_items"], [3, "working"], [5, "waiting_for_space_in_destination"], [6, "working"]],
        },
    }, {
        id: 99, name: "fast-inserter", source: { type: "chest", id: 7 }, sink: { type: "chest", id: 0 }, stack_size: 2,
        samples: { held_count: [0, 0, 0, 0, 0, 0, 0, 0], held_item: [], status: [[0, "disabled_by_control_behavior"]] },
    }],
});

const matchWith = (machines: [number, number][]): EntityMatch => ({
    machines: new Map(machines), inserters: new Map([[2, 0]]),
    unmatched_recorded_machines: [], unmatched_config_machines: [],
    unmatched_recorded_inserters: [99], unmatched_config_inserters: [],
});

describe("recorded machine bindings in wake-ups", () => {
    test.each([
        { name: "without a match, including recorded zero", match: undefined, ids: ["machine:7", "machine:0"], inserters: ["inserter:2", "inserter:99"], source: true, sink: true },
        { name: "renumbered, including mapped zero", match: matchWith([[7, 0], [0, 9]]), ids: ["machine:0", "machine:9"], inserters: ["inserter:0"], source: true, sink: true },
        { name: "identity mappings", match: matchWith([[7, 7], [0, 0]]), ids: ["machine:7", "machine:0"], inserters: ["inserter:0"], source: true, sink: true },
        { name: "missing source mapping", match: matchWith([[0, 9]]), ids: ["machine:9"], inserters: ["inserter:0"], source: false, sink: true },
        { name: "missing sink mapping", match: matchWith([[7, 0]]), ids: ["machine:0"], inserters: ["inserter:0"], source: true, sink: false },
        { name: "empty machine map", match: matchWith([]), ids: [], inserters: ["inserter:0"], source: false, sink: false },
    ])("$name", ({ match, ids, inserters, source, sink }) => {
        const events: Parameters<WakeListener>[] = [];
        const result = wakeUpsOfRecording(recording, match, 0, 8, undefined, (...event) => events.push(event));
        expect(result.machine_standings).toEqual(ids.map(machine_id => ({ machine_id, standing: "simulator" })));
        expect(result.true_starts_unknown).toEqual([]);
        expect(result.inserters.map(inserter => inserter.inserter_id)).toEqual(inserters);
        expect(events).toEqual([
            ...(source ? [[inserters[0], 3, "source", "machine"]] : []),
            ...(sink ? [[inserters[0], 6, "sink", "machine"]] : []),
        ]);
        expect(result.inserters[0].output_wake_ups_per_minute).toBe(source ? 3600 / 7 : 0);
        expect(result.inserters[0].input_wake_ups_per_minute).toBe(sink ? 3600 / 7 : 0);
        expect(result.wake_ups_per_minute).toBe(((source ? 1 : 0) + (sink ? 1 : 0)) * 3600 / 7);
    });
});

test("a part hand from a container is woken by the machine it puts into, one from an infinity chest is not", async () => {
    // inserter 1 takes from the car, inserter 3 from an infinity chest, both into the recycler
    const config = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_OVERBEACONED);
    const taker = (id: number, chest: number) => ({
        id, name: "stack-inserter", source: { type: "chest", id: chest }, sink: { type: "machine", id: 1 }, stack_size: 16,
        samples: { held_count: [0, 0, 5, 5, 5, 5], held_item: [[0, ""], [2, "iron-ore"]], status: [[0, "working"], [2, "waiting_for_more_items"]] },
    });
    const voider = parseRecording({
        format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 6, config: { inserters: [], belts: [] },
        machines: [{ id: 1, name: "recycler", recipe: "iron-ore-recycling", samples: {
            status: [[0, "working"]], crafting_progress: [], bonus_progress: [], inputs: {}, outputs: {}, products_finished: [0, 0, 0, 0, 0, 0], crafts_started: [0, 0, 0, 0, 1, 1],
        } }],
        inserters: [taker(1, 1), taker(3, 2)],
    });
    const match = { ...matchWith([[1, 1]]), inserters: new Map([[1, 1], [3, 3]]), unmatched_recorded_inserters: [], unmatched_config_inserters: [2, 4, 5, 6] };
    const events: Parameters<WakeListener>[] = [];
    wakeUpsOfRecording(voider, match, 0, 6, config, (...event) => events.push(event));
    expect(events).toEqual([["inserter:1", 4, "sink", "machine"]]);
});
