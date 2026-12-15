import { describe, expect, test, vi } from "vitest";
import type { EntityMatch } from "./entity-matching";
import { parseRecording } from "./recording";
import { ruleCountInputOfRecording } from "./recording-rule-count";

const recording = parseRecording({
    format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 3,
    config: { inserters: [], belts: [] },
    machines: [7, 0].map(id => ({
        id, name: "assembling-machine-3", recipe: `gear-${id}`,
        samples: {
            status: [[0, "working"], [2, "item_ingredient_shortage"]],
            crafting_progress: [0, 0, 0], bonus_progress: [0, 0, 0],
            products_finished: [0, 0, 1], inputs: {}, outputs: {},
        },
    })),
    inserters: [{
        id: 2, name: "fast-inserter", source: { type: "machine", id: 7 }, sink: { type: "machine", id: 0 }, stack_size: 2,
        samples: { held_count: [0, 1, 1], held_item: [[0, ""], [1, "gear"]], status: [[0, "waiting_for_source_items"], [1, "working"]] },
    }, {
        id: 99, name: "fast-inserter", source: { type: "chest", id: 7 }, sink: { type: "belt", id: 0 }, stack_size: 2,
        samples: { held_count: [0, 0, 0], held_item: [], status: [[0, "working"]] },
    }],
});

const matchWith = (machines: [number, number][]): EntityMatch => ({
    machines: new Map(machines), inserters: new Map([[2, 0]]),
    unmatched_recorded_machines: [], unmatched_config_machines: [],
    unmatched_recorded_inserters: [99], unmatched_config_inserters: [],
});

describe("recorded machine bindings in rule-count input", () => {
    test.each([
        { name: "without a match, including recorded zero", match: undefined, machines: [["machine:7", "gear-7"], ["machine:0", "gear-0"]], inserters: ["inserter:2", "inserter:99"], source: "machine:7", sink: "machine:0" },
        { name: "renumbered, including mapped zero", match: matchWith([[7, 0], [0, 9]]), machines: [["machine:0", "gear-7"], ["machine:9", "gear-0"]], inserters: ["inserter:0"], source: "machine:0", sink: "machine:9" },
        { name: "identity mappings", match: matchWith([[7, 7], [0, 0]]), machines: [["machine:7", "gear-7"], ["machine:0", "gear-0"]], inserters: ["inserter:0"], source: "machine:7", sink: "machine:0" },
        { name: "missing source mapping", match: matchWith([[0, 9]]), machines: [["machine:9", "gear-0"]], inserters: ["inserter:0"], source: null, sink: "machine:9" },
        { name: "missing sink mapping", match: matchWith([[7, 0]]), machines: [["machine:0", "gear-7"]], inserters: ["inserter:0"], source: "machine:0", sink: null },
        { name: "empty machine map", match: matchWith([]), machines: [], inserters: ["inserter:0"], source: null, sink: null },
    ])("$name", ({ match, machines, inserters, source, sink }) => {
        const wired = vi.fn((id: string) => id === inserters[0]);
        const input = ruleCountInputOfRecording(recording, wired, match);
        expect(input.machines).toEqual(machines.map(([machine_id, recipe]) => ({
            machine_id, recipe, products_finished: [0, 0, 1], working: [true, true, false],
        })));
        expect(input.inserters.map(inserter => inserter.inserter_id)).toEqual(inserters);
        expect(input.inserters[0]).toEqual({
            inserter_id: inserters[0], source_kind: "machine", sink_kind: "machine",
            source_machine_id: source, sink_machine_id: sink, items: [{ name: "gear", quality: "normal" }], wired: true,
            states: ["waiting_for_source_items", "working", "working"], held: [0, 1, 1],
        });
        if (match === undefined) {
            expect(input.inserters[1]).toMatchObject({ source_machine_id: null, sink_machine_id: null, wired: false });
        }
        expect(wired.mock.calls).toEqual(inserters.map(id => [id]));
    });
});
