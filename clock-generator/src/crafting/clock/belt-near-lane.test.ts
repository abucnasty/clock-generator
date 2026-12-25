import { describe, it, expect } from "vitest";
import { simulateClockOnly } from "../trial/trial-long-run";
import { type SerializableClockWindows } from "./clock";
import { loadConfigFromFile } from "../../config/loader";
import { ItemSet, itemRef } from "../../data/item-ref";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config/schema";
import { simulatedWakeUpsByStart } from "../../verification/simulated-recording";

// Utility science: inserter 1 takes flying robot frames and low density structures off belt 1, inserter 2 takes
// processing units and low density structures off belt 2, inserter 3 takes the packs away. Recorded in Factorio
// under the clock below, 36,000 ticks each: with the low density structures of belt 2 on the lane
// nearest to inserter 2 it takes them first, and a window cycle moves 64 items through inserter 1 and 128 through inserter
// 2; with the lanes of belt 2 swapped it takes the processing units first and each moves 96. The filters of the
// inserter were the same in both.
describe("an inserter that picks up from a belt with two items", () => {
    const WINDOW_CYCLE = 672;
    const input_windows = [{ start: 37, end: 64 }, { start: 181, end: 197 }, { start: 361, end: 388 }, { start: 517, end: 533 }];
    const windows: SerializableClockWindows = {
        "inserter:3": [{ start: 1, end: 49 }, { start: 169, end: 215 }, { start: 337, end: 373 }, { start: 505, end: 541 }],
        "inserter:1": input_windows,
        "inserter:2": input_windows,
    };

    /** The sample with belt 2 as given and inserter 2 nearest to the lane given, or not told which */
    const build = async (belt_2_lanes: [string, string], near_lane?: 1 | 2): Promise<Config> => {
        const config: Config = structuredClone(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120));
        config.belts[1].lanes = belt_2_lanes.map(name => ({ ingredient: itemRef(name), stack_size: 4, lane_end: { kind: "infinite" } })) as typeof config.belts[1]["lanes"];
        config.inserters[1].filters = [{ name: "processing-unit", quality: "normal" }, { name: "low-density-structure", quality: "normal" }];
        config.inserters[1].source = { type: "belt", id: 2, ...(near_lane === undefined ? {} : { near_lane }) };
        return config;
    };

    /** What inserter 2 takes first in each window cycle, and what the two input inserters move in the last window cycle run */
    const run = (config: Config) => {
        const window_cycles = 12;
        const stock = simulateClockOnly(config, windows, WINDOW_CYCLE, window_cycles);
        const series = (id: number) => stock.inserters.find(s => s.inserter_id === `inserter:${id}`)!;
        const moved = (id: number) => {
            const held = series(id).held;
            let items = 0;
            for (let tick = (window_cycles - 1) * WINDOW_CYCLE + 1; tick < window_cycles * WINDOW_CYCLE; tick++) {
                items += Math.max(0, held[tick - 1] - held[tick]);
            }
            return items;
        };
        const first_items = new ItemSet();
        const { held, held_item } = series(2);
        for (let window_cycle_ticks = 1; window_cycle_ticks < window_cycles; window_cycle_ticks++) {
            for (let tick = window_cycle_ticks * WINDOW_CYCLE; tick < (window_cycle_ticks + 1) * WINDOW_CYCLE; tick++) {
                const item = held_item[tick];
                if (held[tick] > 0 && item !== null) {
                    first_items.add(item);
                    break;
                }
            }
        }
        return { first_items: Array.from(first_items), inserter_1: moved(1), inserter_2: moved(2) };
    };

    it("takes from the lane nearest to it first, whatever the order of its filters", async () => {
        const config = await build(["low-density-structure", "processing-unit"], 1);
        expect(run(config)).toEqual({ first_items: [itemRef("low-density-structure")], inserter_1: 64, inserter_2: 128 });
    });

    it("takes the other item first when the lanes are the other way round", async () => {
        const config = await build(["processing-unit", "low-density-structure"], 1);
        expect(run(config)).toEqual({ first_items: [itemRef("processing-unit")], inserter_1: 96, inserter_2: 96 });
    });

    it("counts the lanes from the left of the belt: 2 is the right lane", async () => {
        const config = await build(["low-density-structure", "processing-unit"], 2);
        expect(run(config).first_items).toEqual([itemRef("processing-unit")]);
    });

    it("takes its items in the order of its filters when it is not told which lane is nearest", async () => {
        const config = await build(["low-density-structure", "processing-unit"]);
        expect(run(config).first_items).toEqual([itemRef("processing-unit")]);
    });
});

// Takt Batches with belt pickup slack on the utility science sample, the clock selected for it. Recorded in
// Factorio: 192 packs in each of 53 window cycles at 26.8 wake-ups a minute. The generator's long run,
// which starts the clock at its beginning on the empty build of the scaffold's staged start, counted the game's 26.8
// under the old wake-up rule; the rule "kept-lists" counts more.
describe("a clock with more than one steady state", () => {
    const windows: SerializableClockWindows = {
        "inserter:3": [{ start: 1, end: 49 }, { start: 169, end: 193 }, { start: 337, end: 385 }, { start: 505, end: 529 }],
        "inserter:1": [{ start: 37, end: 53 }, { start: 181, end: 197 }, { start: 373, end: 389 }, { start: 517, end: 533 }],
        "inserter:2": [{ start: 37, end: 64 }, { start: 181, end: 208 }, { start: 373, end: 400 }, { start: 517, end: 544 }],
    };

    it("counts the wake-ups of each, by where in its period the clock starts", async () => {
        const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120);
        const figures = simulatedWakeUpsByStart(config, windows, 672, 24).map(figure => figure.toFixed(1));
        // from the staged start, counted by the rule "kept-lists" of the new dispatch
        expect(figures[0]).toBe("107.1");
        expect(Array.from(new Set(figures)).sort()).toEqual(["107.1", "128.6"]);
    });

    it("has none for a period that is not a whole number of ticks", async () => {
        const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120);
        expect(simulatedWakeUpsByStart(config, windows, 672.5, 24)).toEqual([]);
    });
});
