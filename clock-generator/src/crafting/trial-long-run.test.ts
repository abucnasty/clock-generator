import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { OpenRange } from "../data-types";
import { quiet } from "./generate-blueprint-test-helpers";
import type { StockDetail } from "./machine-stock";
import { runOfOneCopyOf, withMakerLog } from "./maker-log";
import { runBuild } from "./plan/unclocked-run-build";
import { runAsBuiltCheck } from "./trial-as-built";
import { FREE_RUNNING_CHECK_TICKS, longRunInputsOf, longRunOfFreeRunningBuild } from "./trial-long-run";
import type { InserterTimetableRecord } from "./timetable";
import { wakeUpsAndCountersOfStock } from "./inserter-counters";

interface JobRecord { selected: string; selected_windows: Record<string, string>; alternatives: { id: string; window_cycle_ticks: number }[] }

/** The selected clock of a job of the record */
function recordedClock(name: string) {
    const record = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../record/config-${name}.json`), "utf8")) as JobRecord;
    const windows = new Map(Object.entries(record.selected_windows).map(([id, ranges]) => [id, ranges.split(",").map(range => {
        const [start, end] = range.split("-").map(Number);
        return OpenRange.from(start, end);
    })]));
    return { windows, period: record.alternatives.find(clock => clock.id === record.selected)!.window_cycle_ticks };
}

describe("the rates and wake-ups of a long run that repeats", () => {
    it.each<[keyof typeof config_paths, StockDetail]>([
        ["AUTOMATION_SCIENCE_240", "full"],
        ["INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK", "loop-windows"],
        ["ELECTRONIC_CIRCUIT_2_BELT_CHEST", "wake-ups"],
    ])("are those of the build run again from tick 0: %s, %s", async (name, detail) => {
        const config = await loadConfigFromFile(config_paths[name]);
        const { windows, period } = recordedClock(name);
        const timetables: InserterTimetableRecord[][] = [];
        const long_run = longRunOfFreeRunningBuild(config, windows, period, 1, quiet, FREE_RUNNING_CHECK_TICKS, {}, detail, records => timetables.push(records))!;
        expect(long_run.proven).toBe(true);
        const { built, first, optionsOf } = longRunInputsOf(config, windows, period, quiet, FREE_RUNNING_CHECK_TICKS, {}, detail, true)!;
        const observed = long_run.rateObservation();
        const again = runBuild(built, optionsOf(first.simulate_window_cycles!, observed.to_tick + 1));

        expect(observed.stock).toEqual(again.machine_stock);
        expect(wakeUpsAndCountersOfStock(observed.stock, config, observed.from_tick, observed.to_tick))
            .toEqual(wakeUpsAndCountersOfStock(again.machine_stock!, config, observed.from_tick, observed.to_tick));
        // one run, whose timetable reaches the last tick of the stock the wake-ups are counted on
        expect(timetables).toHaveLength(1);
        for (const [index, record] of timetables[0].entries()) {
            const other = again.timetable![index];
            expect([record.inserter_id, record.first_tick]).toEqual([other.inserter_id, other.first_tick]);
            expect(record.last_tick - record.first_tick).toBeGreaterThanOrEqual(observed.to_tick);
            for (let tick = record.first_tick; tick <= record.last_tick; tick++) {
                if (record.heldAt(tick) !== other.heldAt(tick)) expect.fail(`${record.inserter_id} at ${tick}: ${record.heldAt(tick)}, ${other.heldAt(tick)}`);
            }
        }
        // the stock the long run is judged on ends at its repeat, as without the next one
        const { record_next_repeat, ...without } = first;
        expect(record_next_repeat).toBe(true);
        expect(long_run.stock).toEqual(runBuild(built, without).machine_stock);
    });

    it("leave the stock of a run that finds no repeat whole, where its span ends within a tick", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const { windows, period } = recordedClock("AUTOMATION_SCIENCE_240");
        const { built, first } = longRunInputsOf(config, windows, period, quiet, FREE_RUNNING_CHECK_TICKS, {}, "full")!;
        const span = { ...first, simulate_window_cycles: 1 + 0.5 / period };
        const { record_next_repeat, ...without } = span;
        expect(record_next_repeat).toBe(true);
        const run = runBuild(built, span);
        expect(run.state_repeat).toBeUndefined();
        expect(run.recorded_duration.ticks % 1).not.toBe(0);
        expect(run.next_repeat_stock).toBeUndefined();
        expect(run.machine_stock).toEqual(runBuild(built, without).machine_stock);
    });

    // a repeat that closes on the span's last tick, where the window cycle times the count is just under that whole tick
    it.each<[keyof typeof config_paths, number, number, number, number, number, number]>([
        ["AUTOMATION_SCIENCE_240", 363, 5, 45, 3267, 2904, 1280],
        ["INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK", 495, 7, 28, 1980, 1485, 1344],
    ])("judge every tick of the span where its length rounds down: %s, %i/%i ticks", async (name, numerator, denominator, window_cycles, closing, repeat, items) => {
        const config = await loadConfigFromFile(config_paths[name]);
        const { windows } = recordedClock(name);
        const period = numerator / denominator;
        expect(period * window_cycles).toBeLessThan(closing);
        // the plan's window cycle is another one: the run is told this one
        const start = { window_cycle_ticks: period };
        const long_run = longRunOfFreeRunningBuild(config, windows, period, 1, quiet, period * window_cycles - 1, start, "wake-ups")!;
        expect(long_run.proven).toBe(true);
        const { built, first } = longRunInputsOf(config, windows, period, quiet, period * window_cycles - 1, start, "wake-ups")!;
        expect(first.simulate_window_cycles).toBe(window_cycles);
        expect.soft(long_run.stock.ticks).toBe(closing);
        expect.soft(long_run.stock.inserters.map(it => it.held.length)).toEqual(long_run.stock.inserters.map(() => closing));
        expect.soft(long_run.judged.reduce((sum, count) => sum + count, 0)).toBe(items);
        const { record_next_repeat, ...without } = first;
        expect(record_next_repeat).toBe(true);
        expect.soft(long_run.stock).toEqual(runBuild(built, without).machine_stock);
        const observed = long_run.rateObservation();
        expect([observed.from_tick, observed.to_tick, observed.stock.ticks]).toEqual([closing, closing + repeat, closing + repeat + 1]);
    });

    it("are not recorded where the caller counts none", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const { windows, period } = recordedClock("AUTOMATION_SCIENCE_240");
        expect(longRunInputsOf(config, windows, period, quiet, FREE_RUNNING_CHECK_TICKS, {}, "hands")!.first.record_next_repeat).toBeUndefined();
    });

    it("have a timetable in the maker log that starts where the recording of the run does", async () => {
        const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
        // its hands repeat twice a window cycle, so they fit the timetable at more places than one
        const { windows, period } = recordedClock("ACCUMULATOR_320");
        const timetables: InserterTimetableRecord[][] = [];
        const long_run = longRunOfFreeRunningBuild(config, windows, period, 1, quiet, FREE_RUNNING_CHECK_TICKS, {}, "loop-windows", records => timetables.push(records))!;
        expect(long_run.proven).toBe(true);
        const kept = withMakerLog(() => {}, () => runOfOneCopyOf(
            runAsBuiltCheck(config, windows, period, quiet, 1, undefined, FREE_RUNNING_CHECK_TICKS, undefined, false, "loop-windows", undefined, "long-run")!.check.wake_ups!))!;
        expect(kept.errors).toEqual([]);
        const starts = timetables[0][0].last_tick - (long_run.rateObservation().stock.ticks - 1);
        expect(kept.ticks_before_stock).toBe(starts);
        const { from_tick, to_tick } = long_run.rateObservation();
        expect(kept.timetable).toMatchObject({ from_tick: from_tick + starts, to_tick: to_tick + starts });
    });
});
