import fs from "fs";
import path from "path";
import zlib from "zlib";
import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { OpenRange } from "../../data-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { checkSelectedClock, lossFrom, lossGoesOn, startPlacesOf, type CheckedClock } from "./selected-clock-check";

interface KeptClock { build: keyof typeof config_paths; window_cycle_ticks: number; expected_output_items: number; terminal_swing_count: number; windows: Record<string, string> }

// the clocks as the search selected them before this check, kept apart from the record, whose clocks change with it
const { clocks } = JSON.parse(zlib.zstdDecompressSync(fs.readFileSync(path.resolve(__dirname,
    "../fixtures/selected-clocks-checked-longer.json.zst"))).toString()) as { clocks: Record<string, KeptClock> };

async function keptClock(name: string): Promise<CheckedClock> {
    const { build, windows, terminal_swing_count, window_cycle_ticks, expected_output_items } = clocks[name];
    const config = await loadConfigFromFile(config_paths[build]);
    return {
        config: { ...config, overrides: { ...config.overrides, terminal_swing_count } },
        windows: new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.split(",").map(range => {
            const [start, end] = range.split("-").map(Number);
            return OpenRange.from(start, end);
        })])),
        window_cycle_ticks, expected_output_items, counter: { ticks: window_cycle_ticks, scale: 1 }, swings: {},
    };
}

describe("the check of the selected clock over a longer run", () => {
    it("refuses the chest chain's clock, which falls 1% short, from the start it is judged from", async () => {
        const check = checkSelectedClock(await keptClock("chest_chain"), quiet);
        expect(check).toMatchObject({ answer: "falls_short", loss: { start: "judged", clock_tick: 0 } });
        if (check.answer !== "falls_short") return;
        // 80 of the 8,016 items of 501 window cycles
        expect(check.loss.output_items_per_window_cycle).toBeCloseTo(16 - 80 / 501, 9);
    });

    it("refuses the agricultural science clock, which holds from the start it is judged from, from a full build", async () => {
        const clock = await keptClock("agricultural_science");
        expect(lossFrom(clock, { build: "judged", place: 0 }, quiet)).toBeNull();
        const check = checkSelectedClock(clock, quiet);
        expect(check).toMatchObject({ answer: "falls_short", loss: { start: "full", clock_tick: 900 } });
        if (check.answer !== "falls_short") return;
        // 7,040 of the 90,400 items of 113 window cycles
        expect(check.loss.output_items_per_window_cycle).toBeCloseTo(800 - 7040 / 113, 9);
    });

    it("keeps an agricultural science clock that holds from every one of the starts", async () => {
        const tried: number[] = [];
        expect(checkSelectedClock(await keptClock("agricultural_science_that_holds"), quiet, done => tried.push(done))).toEqual({ answer: "holds" });
        expect(tried).toEqual(Array.from({ length: 17 }, (_, index) => index + 1));
    });

    it("keeps a clock with a dip that passes", async () => {
        const clock = await keptClock("processing_unit_with_a_passing_dip");
        const seen: string[] = [];
        expect(lossFrom(clock, { build: "full", place: 24 }, { ...quiet, log: message => seen.push(String(message)) })).toBeNull();
        // the run itself fell short, and only the second look keeps the clock
        expect(seen.filter(message => message.includes("does not go on"))).toHaveLength(1);
    });
});

describe("a loss that goes on", () => {
    const hand = 16;
    it.each([
        ["more than a hand, and as much again after it", 40, 80, true],
        ["a hand or less", 16, 32, false],
        ["a dip that has passed: nothing more is missing after it", 40, 40, false],
        ["a dip that is partly made up", 40, 24, false],
        ["more than the setpoint", -40, -80, false],
        ["half as much again, which a slow dip can still make up", 40, 60, false],
    ])("%s", (_, missing, missing_in_twice, goes_on) => {
        expect(lossGoesOn(missing, missing_in_twice, hand)).toBe(goes_on);
    });
});

describe("the places the clock starts at", () => {
    it("are 16, evenly over the window cycle", () => {
        expect(startPlacesOf(960)).toEqual(Array.from({ length: 16 }, (_, index) => index * 60));
        // no gap is more than a tick wider than another
        const places = startPlacesOf(1000);
        const gaps = places.map((place, index) => (places[index + 1] ?? 1000) - place);
        expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
    });
    it("are every tick of a window cycle of fewer than 16", () => {
        expect(startPlacesOf(12)).toEqual(Array.from({ length: 12 }, (_, index) => index));
    });
});
