import { beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { quiet } from "../generate-blueprint-test-helpers";
import { simulateClockOnly } from "../trial/trial-long-run";
import { modelOf } from "./build-model";
import { walk } from "./build-walk";
import { transferGroupsOf, type TickRange } from "./clock-parts";

const PERIOD_TICKS = 360, PERIODS = 30, LAST_PERIODS = 10;
const ALL_TICKS = PERIOD_TICKS * PERIODS;

let gears: Config;
beforeAll(async () => {
    gears = withoutOutsideSupply(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK));
});

/** A machine that makes a gear of two plates and takes no more plates from four gears on. Its output inserter waits for a full hand. */
const buildWith = (plate_hand: number, gear_hand: number): Config => ({
    ...gears,
    inserters: gears.inserters.map((it, index) => index === 0 ? { ...it, stack_size: plate_hand } : { ...it, prototype: "stack-inserter", stack_size: gear_hand }),
});

/**
 * The hands of plates that go in over the last periods, in the walk and in the simulator. Each period has the plates of one hand of
 * gears and then a window for that hand; in the fifth period the first hand of plates is left out.
 */
function plateHandsAfterLostHand(config: Config, hands_in_period: number) {
    const windowsAt = (ticks: number[], length: number) => Array.from({ length: PERIODS }, (_, period) =>
        ticks.map((tick): TickRange => [period * PERIOD_TICKS + tick, period * PERIOD_TICKS + tick + length - 1])).flat();
    const windows: Record<string, TickRange[]> = {
        "inserter:1": windowsAt([2, 72].slice(0, hands_in_period), 8).filter((_, index) => index !== 4 * hands_in_period),
        "inserter:2": windowsAt([340], 6),
    };
    const from = ALL_TICKS - LAST_PERIODS * PERIOD_TICKS;

    const opened = new Map(Object.entries(windows).map(([id, ranges]) => {
        const open = new Uint8Array(ALL_TICKS);
        for (const [first, last] of ranges) open.fill(1, first + 1, last + 2);
        return [id, open];
    }));
    const { record } = walk(modelOf(config), { cycle_ticks: ALL_TICKS, hands: new Map(Object.entries(windows).map(([id, { length }]) => [id, length])), dues: new Map(), slack: 0 },
        { cold: true, cycles: 1, windows: opened }, { walks: 0, ticks: 0 });

    const clock = Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(([start, end]) => ({ start, end }))]));
    const { inserters } = simulateClockOnly({ ...config, overrides: { ...config.overrides, terminal_swing_count: PERIODS } }, clock, ALL_TICKS, 1, quiet,
        { cold_start: true, warmup_window_cycles: 0 });
    const { held } = inserters.find(it => it.inserter_id === "inserter:1")!;
    return {
        walk: record[0].get("inserter:1")!.filter(({ start }) => start >= from).length,
        simulator: held.filter((amount, tick) => tick >= from && amount > 0 && !(held[tick - 1] > 0)).length,
    };
}

describe("a machine that lost one hand of plates", () => {
    it.each([
        { plate_hand: 12, gear_hand: 12, rest: "6 gears" },
        { plate_hand: 10, gear_hand: 10, rest: "5 gears" },
        { plate_hand: 8, gear_hand: 8, rest: "4 gears" },
    ])("locks at half the rate where one hand leaves $rest and the machine blocks at 4", ({ plate_hand, gear_hand }) => {
        const config = buildWith(plate_hand, gear_hand), hands = new Map([["inserter:1", 2], ["inserter:2", 1]]);
        expect(transferGroupsOf({ model: modelOf(config), hands })).toMatchObject([{ machine: "machine:1", feeders: ["inserter:1"], hands: 2 }]);
        expect(plateHandsAfterLostHand(config, 2)).toEqual({ walk: LAST_PERIODS, simulator: LAST_PERIODS });
    });

    it.each([
        { plate_hand: 6, gear_hand: 6, hands_in_period: 2, reason: "one hand leaves 3 gears, which do not block it" },
        { plate_hand: 4, gear_hand: 4, hands_in_period: 2, reason: "one hand leaves 2 gears, which do not block it" },
        { plate_hand: 12, gear_hand: 6, hands_in_period: 1, reason: "each hand makes a whole hand of 6 gears" },
        { plate_hand: 8, gear_hand: 4, hands_in_period: 1, reason: "each hand makes a whole hand of 4 gears" },
    ])("goes on where $reason", ({ plate_hand, gear_hand, hands_in_period }) => {
        const config = buildWith(plate_hand, gear_hand), hands = new Map([["inserter:1", hands_in_period], ["inserter:2", 1]]);
        expect(transferGroupsOf({ model: modelOf(config), hands })).toEqual([]);
        const all = LAST_PERIODS * hands_in_period;
        expect(plateHandsAfterLostHand(config, hands_in_period)).toEqual({ walk: all, simulator: all });
    });
});
