import { beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { quiet } from "../generate-blueprint-test-helpers";
import { simulateClockOnly } from "../trial/trial-long-run";
import { modelOf, type BuildModel } from "./build-model";
import { walk } from "./build-walk";
import type { TickRange } from "./clock-parts";

type Windows = Record<string, TickRange[]>;
type Starts = Record<string, number[]>;

const loadBuild = async (path: string): Promise<Config> => withoutOutsideSupply(await loadConfigFromFile(path));

/**
 * The ticks on which each inserter of the walk starts a hand, from empty machines, with a hand planned for each window. A
 * window opens a tick after its signal. The walk ends where its state comes back, and its last cycles then go on as they were.
 */
function startsInWalk(model: BuildModel, windows: Windows, cycle_ticks: number, cycles: number): Starts {
    const ids = Object.keys(windows).filter(id => id.startsWith("inserter"));
    const opened = new Map(ids.map(id => {
        const open = new Uint8Array(cycle_ticks);
        for (const [first, last] of windows[id]) for (let tick = first; tick <= last; tick++) open[(tick + 1) % cycle_ticks] = 1;
        return [id, open];
    }));
    const hands = new Map(ids.map(id => [id, windows[id].length]));
    const { record, repeat } = walk(model, { cycle_ticks, hands, dues: new Map(), slack: 0 },
        { cold: true, cycles, windows: opened }, { walks: 0, ticks: 0 });
    const whole = [...record];
    while (repeat > 0 && whole.length < cycles) whole.push(whole[whole.length - repeat]);
    return Object.fromEntries(ids.map(id =>
        [id, whole.flatMap((made, cycle) => made.get(id)!.map(hand => cycle * cycle_ticks + hand.start))]));
}

/** The same ticks in the simulator: those on which the hand is not empty any more */
function startsInSimulator(config: Config, windows: Windows, cycle_ticks: number, cycles: number): Starts {
    const clock = Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(([start, end]) => ({ start, end }))]));
    const stock = simulateClockOnly(config, clock, cycle_ticks, cycles, quiet, { cold_start: true, warmup_window_cycles: 0 });
    return Object.fromEntries(stock.inserters.map(({ inserter_id, held }) =>
        [inserter_id, held.flatMap((amount, tick) => amount > 0 && !(tick > 0 && held[tick - 1] > 0) ? [tick] : [])]));
}

const countsOf = (starts: Starts) => Object.fromEntries(Object.entries(starts).map(([id, ticks]) => [id, ticks.length]));

describe("a walk with windows starts each hand on the tick of the simulator", () => {
    it.each([
        {
            build: "from a chest", path: config_paths.IRON_PLATE_80_CAR_CHEST, cycle_ticks: 72, cycles: 30,
            windows: {
                "inserter:1": [[2, 2], [26, 26]], "inserter:2": [[14, 14], [38, 38]],
                "inserter:3": [[6, 6], [31, 31], [56, 56]], "inserter:4": [[18, 18], [43, 43], [68, 68]],
                "drill:1": [[0, 71]],
            } as Windows,
            hands: { "inserter:1": 60, "inserter:2": 60, "inserter:3": 89, "inserter:4": 89 },
        },
        {
            build: "from a belt", path: config_paths.COPPER_CABLE_FAST, cycle_ticks: 120, cycles: 20,
            windows: { "inserter:1": [[2, 7]], "inserter:2": [[55, 60], [103, 108]] } as Windows,
            hands: { "inserter:1": 20, "inserter:2": 40 },
        },
    ])("$build", async ({ path, windows, cycle_ticks, cycles, hands }) => {
        const config = await loadBuild(path);
        const walked = startsInWalk(modelOf(config), windows, cycle_ticks, cycles);
        expect(countsOf(walked)).toEqual(hands);
        expect(walked).toEqual(startsInSimulator(config, windows, cycle_ticks, cycles));
    });

    it("over a long stop of the output inserter", async () => {
        const cycles = 30, ticks = 360 * cycles;
        const repeated = (...ranges: TickRange[]) => Array.from({ length: cycles }, (_, cycle) =>
            ranges.map(([first, last]): TickRange => [first + cycle * 360, last + cycle * 360])).flat();
        const windows = {
            "inserter:1": repeated([2, 9], [76, 83]),
            "inserter:2": repeated([297, 302]).filter(([first, last]) => last < 1800 || first > 5400),
        };
        const config = await loadBuild(config_paths.IRON_GEAR_WHEEL_BULK);
        const walked = startsInWalk(modelOf(config), windows, ticks, 1);
        expect(countsOf(walked)).toEqual({ "inserter:1": 40, "inserter:2": 20 });
        const planned = { ...config, overrides: { ...config.overrides, terminal_swing_count: cycles } };
        expect(walked).toEqual(startsInSimulator(planned, windows, ticks, 1));
    });
});

describe("a walk without windows", () => {
    let model: BuildModel;
    const plan = { cycle_ticks: 120, hands: new Map([["inserter:1", 1], ["inserter:2", 2]]), dues: new Map([["inserter:2", 0]]), slack: 2 };

    beforeAll(async () => {
        model = modelOf(await loadBuild(config_paths.COPPER_CABLE_FAST));
    });

    it("gives the same answer twice, leaves the model as it was and counts itself", () => {
        const before = structuredClone(model);
        const count = { walks: 0, ticks: 0 };
        const first = walk(model, plan, { cold: true, cycles: 6 }, count);
        expect(first.record.some(hands => hands.get("inserter:2")!.length > 0)).toBe(true);
        expect(walk(model, plan, { cold: true, cycles: 6 }, count)).toEqual(first);
        expect(model).toEqual(before);
        expect(count).toEqual({ walks: 2, ticks: 2 * first.cycles * plan.cycle_ticks });
    });

    it("says which latched start a hand answers", () => {
        const starts = new Map([["inserter:1", [10]], ["inserter:2", [60, 100]]]);
        const { record } = walk(model, plan, { cold: true, cycles: 6, starts }, { walks: 0, ticks: 0 });
        expect(record[0].get("inserter:1")![0]).toMatchObject({ start: 10, latched_start: 0, late: 0 });
    });
});
