import { describe, expect, it } from "vitest";
import { parseRecording } from "../verification/recording";
import { clockWindowCycles, outputInserters, outputPerWindowCycle } from "./recording-output";

const EMPTY_MACHINE_SAMPLES = { status: [], crafting_progress: [], bonus_progress: [], products_finished: [], inputs: {}, outputs: {} };

/** A gear machine feeding a circuit machine that is emptied into a chest, sampled once per clock value over window cycles of four ticks */
function recording(clock_values: number[]) {
    const samples = (held_count: number[]) => ({ held_count: held_count.slice(0, clock_values.length), held_item: [], status: [] });
    return parseRecording({
        format: "clock-generator-recording",
        version: 1,
        start_game_tick: 0,
        sample_count: clock_values.length,
        clock: { values: clock_values },
        config: { inserters: [], belts: [] },
        machines: [
            { id: 1, name: "assembling-machine-3", recipe: "iron-gear-wheel", samples: EMPTY_MACHINE_SAMPLES },
            { id: 2, name: "assembling-machine-3", recipe: "electronic-circuit", samples: EMPTY_MACHINE_SAMPLES },
        ],
        inserters: [
            // the output inserter drops two circuits in the first window cycle, none in the second, and two right on the third's first tick
            { id: 1, name: "fast-inserter", source: { type: "machine", id: 2 }, sink: { type: "chest", id: 1 }, stack_size: 2,
              samples: samples([2, 0, 0, 0, 2, 2, 2, 2, 0, 2, 2, 2]) },
            // gears between the machines are not output
            { id: 2, name: "fast-inserter", source: { type: "machine", id: 1 }, sink: { type: "machine", id: 2 }, stack_size: 3,
              samples: samples([3, 0, 0, 3, 0, 0, 3, 0, 0, 3, 0, 0]) },
            // the gear machine's own output onto a belt is a different recipe's
            { id: 3, name: "fast-inserter", source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 1,
              samples: samples([1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0]) },
        ],
    });
}

describe("clockWindowCycles", () => {
    it("starts a window cycle where the clock value falls, whatever the clock counts from", () => {
        expect(clockWindowCycles([0, 1, 2, 3, 0, 1, 2, 3])).toEqual([{ start: 0, end: 4 }, { start: 4, end: 8 }]);
        expect(clockWindowCycles([1, 2, 3, 4, 1, 2, 3, 4])).toEqual([{ start: 0, end: 4 }, { start: 4, end: 8 }]);
    });

    it("leaves out the ends of a recording that begins and ends in the middle of a window cycle", () => {
        expect(clockWindowCycles([2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1])).toEqual([{ start: 2, end: 6 }, { start: 6, end: 10 }]);
    });

    it("has no window cycles without clock values", () => {
        expect(clockWindowCycles([])).toEqual([]);
    });
});

describe("outputInserters", () => {
    it("picks the inserters that take the recipe's product out of its machines", () => {
        expect(outputInserters(recording([]), ["electronic-circuit"]).map(inserter => inserter.id)).toEqual([1]);
        expect(outputInserters(recording([]), ["iron-gear-wheel"]).map(inserter => inserter.id)).toEqual([3]);
    });
});

describe("outputInserters through a container", () => {
    const samples = { held_count: [], held_item: [], status: [] };
    const hub = (sink_chest: { type: string; id: number }) => parseRecording({
        format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 0,
        config: { inserters: [], belts: [], chests: [sink_chest, { type: "infinity-chest", id: 2 }] },
        machines: [{ id: 1, name: "electric-furnace", recipe: "steel-plate", samples: EMPTY_MACHINE_SAMPLES }],
        inserters: [
            // the furnace puts its steel into chest 1; inserter 2 takes it onto a belt, inserter 3 into the furnace
            { id: 1, name: "stack-inserter", source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16, samples },
            { id: 2, name: "stack-inserter", source: { type: "chest", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 16, samples },
            { id: 3, name: "stack-inserter", source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, samples },
        ],
    });

    it("picks the inserters that take the product out of the container its machine puts it into", () => {
        expect(outputInserters(hub({ type: "cargo-wagon", id: 1 }), ["steel-plate"]).map(inserter => inserter.id)).toEqual([2]);
    });

    it("keeps the machine's inserters where they put the product into an infinity chest", () => {
        expect(outputInserters(hub({ type: "infinity-chest", id: 1 }), ["steel-plate"]).map(inserter => inserter.id)).toEqual([1]);
    });

    it("picks the taker out of an empty infinity chest that a belt pickup also fills, a chest of the belt's item", () => {
        const recording = parseRecording({
            format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 0,
            config: {
                belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: "steel-plate", stack_size: 4 }] }],
                inserters: [{ id: 4, source: { type: "belt", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16 }],
                chests: [{ type: "infinity-chest", id: 1, item_filter: [] }],
            },
            machines: [{ id: 1, name: "electric-furnace", recipe: "steel-plate", samples: EMPTY_MACHINE_SAMPLES }],
            inserters: [
                { id: 1, name: "stack-inserter", source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16, samples },
                { id: 2, name: "stack-inserter", source: { type: "chest", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 16, samples },
            ],
        });
        expect(outputInserters(recording, ["steel-plate"]).map(inserter => inserter.id)).toEqual([2]);
    });
});

describe("outputPerWindowCycle", () => {
    it("sums the drops of the output inserters in each window cycle, counting a drop on the boundary in the window cycle that starts there", () => {
        expect(outputPerWindowCycle(recording([1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4]), ["electronic-circuit"])).toEqual([
            { start: 0, end: 4, items: 2 },
            { start: 4, end: 8, items: 0 },
            { start: 8, end: 12, items: 2 },
        ]);
    });

    it("leaves out a last window cycle the recording ends in the middle of", () => {
        expect(outputPerWindowCycle(recording([1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3]), ["electronic-circuit"]).map(window_cycle => window_cycle.items)).toEqual([2, 0]);
    });
});
