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
import { FREE_RUNNING_CHECK_TICKS, longRunInputsOf, longRunOfFreeRunningBuild, longRunWindowCyclesOf, screenCheckTicksOf, withLongRunsEndedWhereTheyFail } from "./trial-long-run";
import type { InserterTimetableRecord } from "./timetable";
import { wakeUpsAndCountersOfStock } from "./inserter-counters";
import { longRunCounts, wakeCountOver } from "./wake-count";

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
        // the core counts them as they are counted here, each to the last bit, with the ledger of the fuller count
        expect(wakeCountOver(long_run.wake_count?.count, observed)).toBeDefined();
        const ledger = detail === "wake-ups" ? { period, clock_start: 3 - period } : undefined;
        expect(longRunCounts(observed, config, long_run.wake_count, ledger)).toStrictEqual(longRunCounts(observed, config, undefined, ledger));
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
    it.each([
        { rate: { numerator: 43200, denominator: 179 }, ticks: 358, scale: 5, window_cycles: 25, closing: 1790, repeat: 1074, items: 1344 },
        { rate: { numerator: 2688, denominator: 11 }, ticks: 495, scale: 7, window_cycles: 28, closing: 1980, repeat: 1485, items: 1344 },
    ])("judge every tick of the span where its length rounds down: $ticks/$scale ticks", async ({ rate, ticks, scale, window_cycles, closing, repeat, items }) => {
        const name = "INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK";
        const sample = await loadConfigFromFile(config_paths[name]);
        // the plan of this rate has the fractional window cycle, and the run takes it from the plan
        const config = { ...sample, setpoint: { ...sample.setpoint, items_per_second: rate } };
        const { windows } = recordedClock(name);
        const period = ticks / scale;
        const { built, first } = longRunInputsOf(config, windows, period, quiet, period * window_cycles - 1, {}, "wake-ups")!;
        expect(first.simulate_window_cycles).toBe(window_cycles);
        const { record_next_repeat, ...without } = first;
        expect(record_next_repeat).toBe(true);
        const plain = runBuild(built, without);
        expect(plain.duration.ticks).toBe(period);
        expect(plain.recorded_duration.ticks).toBe(period * window_cycles);
        expect(plain.recorded_duration.ticks).toBeLessThan(closing);

        const long_run = longRunOfFreeRunningBuild(config, windows, period, 1, quiet, period * window_cycles - 1, {}, "wake-ups")!;
        expect(long_run.proven).toBe(true);
        expect.soft(long_run.stock.ticks).toBe(closing);
        expect.soft(long_run.stock.inserters.map(it => it.held.length)).toEqual(long_run.stock.inserters.map(() => closing));
        expect.soft(long_run.judged.reduce((sum, count) => sum + count, 0)).toBe(items);
        expect.soft(long_run.stock).toEqual(plain.machine_stock);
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

describe("the long run of a clock that is only screened", () => {
    // one window cycle would leave the clock unchecked and its wake-ups uncounted, so that no clock of the search passes
    it.each([[200, 60, 120], [6000, 3, 6], [9600, 3, 4], [12000, 3, 3], [17000, 3, 3], [20000, 2, 2], [40000, 1, 1]])(
        "settles and is judged at a window cycle of %d ticks as the long run of a clock that is confirmed is", (period, screened, confirmed) => {
            expect(longRunWindowCyclesOf(period, screenCheckTicksOf(period))).toBe(screened);
            expect(longRunWindowCyclesOf(period)).toBe(confirmed);
        });

    it("runs where its two window cycles are judged from tick 0", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const { windows, period } = recordedClock("AUTOMATION_SCIENCE_240");
        const times = Math.ceil(18_000 / period);
        const repeated = new Map([...windows].map(([id, ranges]) => [id, Array.from({ length: times }, (_, n) =>
            ranges.map(it => OpenRange.from(it.start_inclusive + n * period, it.end_inclusive + n * period))).flat()]));
        const long_run = withLongRunsEndedWhereTheyFail(() => longRunOfFreeRunningBuild(config, repeated, times * period, 32 * times, quiet));
        expect(long_run?.keeps_up).toBe(true);
    });

    /** The clock of the sample with the windows of its input inserter `ticks` shorter; one output hand of 16, and 32 items a window cycle */
    const clockOf = async (ticks: number) => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const { windows, period } = recordedClock("AUTOMATION_SCIENCE_240");
        const clock = new Map([...windows, ["inserter:1", windows.get("inserter:1")!.map(it => OpenRange.from(it.start_inclusive, it.end_inclusive - ticks))]]);
        return { config, clock, period };
    };

    it("is the whole long run where the clock keeps up, and ends after its first window cycle where that is short", async () => {
        const runsOf = async (ticks: number) => {
            const { config, clock, period } = await clockOf(ticks);
            const run = () => longRunOfFreeRunningBuild(config, clock, period, 32, quiet)!;
            return { whole: run(), screened: withLongRunsEndedWhereTheyFail(run) };
        };
        const kept = await runsOf(0);
        expect([kept.whole.keeps_up, kept.screened.keeps_up, kept.screened.judged]).toEqual([true, true, kept.whole.judged]);
        expect(kept.screened.stock).toEqual(kept.whole.stock);
        const short = await runsOf(13);
        expect([short.whole.keeps_up, short.screened.keeps_up]).toEqual([false, false]);
        expect([short.whole.stock.ticks, short.screened.stock.ticks]).toEqual([144, 72]);
    });

    it("ends at the first bin off by more than a hand, and not before, where a later window cycle falls off", async () => {
        const ticksOf = async (ticks: number, stops: boolean) => {
            const { config, clock, period } = await clockOf(ticks);
            const { built, first } = longRunInputsOf(config, clock, period, quiet, FREE_RUNNING_CHECK_TICKS, {}, "full")!;
            return runBuild(built, { ...first, ...(stops && { stop_off_output: { from_tick: 0, bin_ticks: period, expected: 32, tolerance: 16 } }) }).machine_stock!.ticks;
        };
        expect(await ticksOf(0, true)).toBe(await ticksOf(0, false));
        // its window cycles give 32, 0, 32 and 32 items
        expect([await ticksOf(10, false), await ticksOf(10, true)]).toEqual([288, 144]);
    });
});
