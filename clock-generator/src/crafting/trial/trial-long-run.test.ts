import fs from "fs";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile, parseConfig } from "../../config/loader";
import { itemRef } from "../../data/item-ref";
import { OpenRange } from "../../data-types";
import { judgeProvenCycle } from "../assessment/long-run";
import { quiet } from "../generate-blueprint-test-helpers";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import type { StockDetail } from "../wake-ups/machine-stock";
import { runOfOneCopyOf, withMakerLog } from "../run-log/maker-log";
import { runBuild } from "../plan/unclocked-run-build";
import { currentRunBackend } from "../plan/run-backend";
import type { RunOptions } from "../plan/unclocked-run-types";
import { runAsBuiltCheck, verifiedCheck } from "./trial-as-built";
import { FREE_RUNNING_CHECK_TICKS, longRunInputsOf, longRunOfFreeRunningBuild, stopOffOutputOf, targetOutputOf, withLongRunsEndedWhereTheyFail } from "./trial-long-run";
import type { InserterTimetableRecord } from "../run-log/timetable";
import { wakeUpsAndCountersOfStock } from "../wake-ups/inserter-counters";
import { longRunCounts, wakeCountOver } from "../wake-ups/wake-count";

interface JobRecord { selected: string; selected_windows: Record<string, string>; alternatives: { id: string; window_cycle_ticks: number }[] }

/** The selected clock of a job of the record */
function recordedClock(name: string) {
    const record = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../record/config-${name}.json`), "utf8")) as JobRecord;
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
        // the core counts them as they are counted here, each to the last bit
        expect(wakeCountOver(long_run.wake_count?.count, observed)).toBeDefined();
        expect(longRunCounts(observed, config, long_run.wake_count)).toStrictEqual(longRunCounts(observed, config, undefined));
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
        // furnaces 2 and 3 alone feed machine 1 and are too slow for 2688/11 a second: they get the speed of furnaces 5 and 6
        const { crafting_speed } = sample.machines.find(machine => machine.id === 5)!;
        const config = { ...sample, setpoint: { ...sample.setpoint, items_per_second: rate },
            machines: sample.machines.map(machine => machine.id === 2 || machine.id === 3 ? { ...machine, crafting_speed } : machine) };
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
    /** The clock of the sample with the windows of its input inserter `ticks` shorter; one output hand of 16, and 32 items a window cycle */
    const clockOf = async (ticks: number) => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const { windows, period } = recordedClock("AUTOMATION_SCIENCE_240");
        const clock = new Map([...windows, ["inserter:1", windows.get("inserter:1")!.map(it => OpenRange.from(it.start_inclusive, it.end_inclusive - ticks))]]);
        return { config, clock, period };
    };
    type Clock = Awaited<ReturnType<typeof clockOf>>;
    const longRunOf = ({ config, clock, period }: Clock, check_ticks?: number) =>
        longRunOfFreeRunningBuild(config, clock, period, 32, quiet, check_ticks, {}, "full", undefined, true)!;
    /** The options of every run that `work` asks the core for */
    const optionsAskedBy = (work: () => void): RunOptions[] => {
        const run = vi.spyOn(currentRunBackend()!.core!, "run");
        try {
            work();
            return run.mock.calls.map(([request]) => JSON.parse((JSON.parse(request) as { options: string }).options) as RunOptions);
        } finally { run.mockRestore(); }
    };

    it("is the whole long run where the clock keeps up", async () => {
        const clock = await clockOf(0);
        const whole = longRunOf(clock), screened = withLongRunsEndedWhereTheyFail(() => longRunOf(clock));
        expect([screened.keeps_up, screened.ended_early, screened.proven]).toEqual([true, false, true]);
        for (const figure of ["judged", "stock", "first_judged_tick", "target_production", "cycle_window_cycles"] as const) {
            expect(screened[figure], figure).toEqual(whole[figure]);
        }
        expect(screened.wake_count!.count).toEqual(whole.wake_count!.count);
        expect(screened.rateObservation()).toEqual(whole.rateObservation());
    });

    it("ends after its first judged window cycle where that is short, and fails as the whole run does", async () => {
        // three window cycles, which give 32, 0 and 32 items: the first settles, and the other two are judged
        const clock = await clockOf(10);
        const check_ticks = 3 * clock.period;
        const whole = longRunOf(clock, check_ticks), screened = withLongRunsEndedWhereTheyFail(() => longRunOf(clock, check_ticks));
        expect([whole.keeps_up, whole.ended_early, screened.keeps_up, screened.ended_early]).toEqual([false, false, false, true]);
        expect([whole.stock.ticks, screened.stock.ticks]).toEqual([216, 144]);
    });

    it("ends at the first bin off by more than a hand, and not before", async () => {
        const ticksOf = async (ticks: number, stops: boolean) => {
            const { config, clock, period } = await clockOf(ticks);
            const { built, first } = longRunInputsOf(config, clock, period, quiet, FREE_RUNNING_CHECK_TICKS, {}, "full")!;
            return runBuild(built, { ...first, ...(stops && { stop_off_output: { from_tick: 0, bin_ticks: period, expected: 32, tolerance: 16 } }) }).machine_stock!.ticks;
        };
        expect(await ticksOf(0, true)).toBe(await ticksOf(0, false));
        // its window cycles give 32, 0, 32 and 32 items
        expect([await ticksOf(10, false), await ticksOf(10, true)]).toEqual([288, 144]);
    });

    it("is judged from tick 0 where it has two window cycles, and is asked for so", async () => {
        const { config, clock, period } = await clockOf(0);
        // two window cycles of 18,000 ticks or more, as the standard check makes of a long one
        const times = Math.ceil(18_000 / period), long_period = times * period;
        const clockFrom = (short: number) => new Map([...clock].map(([id, ranges]) => [id, Array.from({ length: times }, (_, n) =>
            ranges.map(it => OpenRange.from(it.start_inclusive + n * period, it.end_inclusive - (id === "inserter:1" ? short : 0) + n * period))).flat()]));
        const runOf = (short: number) => longRunOfFreeRunningBuild(config, clockFrom(short), long_period, 32 * times, quiet)!;
        for (const short of [0, 13]) {
            const whole = runOf(short);
            let screened: ReturnType<typeof runOf> | undefined;
            const asked = optionsAskedBy(() => { screened = withLongRunsEndedWhereTheyFail(() => runOf(short)); });
            expect(asked[0].simulate_window_cycles).toBe(2);
            expect(asked[0].stop_off_output).toEqual({ from_tick: 0, bin_ticks: long_period, expected: 32 * times, tolerance: 16 });
            expect(screened!.keeps_up).toBe(whole.keeps_up);
            expect(whole.keeps_up).toBe(short === 0);
        }
    });

    it.each([
        ["two window cycles", 2, 18_000, null, { from_tick: 0, bin_ticks: 18_000, expected: 5, tolerance: 2 }],
        ["a whole window cycle", 120, 200, null, { from_tick: 8_000, bin_ticks: 200, expected: 5, tolerance: 2 }],
        ["a fractional window cycle, by its repeat", 120, 640 / 3, { window_cycle_ticks: 640, scale: 3 }, { from_tick: 8_534, bin_ticks: 640, expected: 15, tolerance: 2 }],
        ["a fractional window cycle without a repeat", 120, 200.123, null, undefined],
    ])("ends only at the bins that a whole run is judged in: %s", (_what, window_cycles, period, repeat, bins) => {
        const asked = stopOffOutputOf(window_cycles, period, repeat, 5, 2);
        expect(asked).toStrictEqual(bins);
        // the core refuses -0
        expect(Object.is(asked?.from_tick, -0)).toBe(false);
    });

    it("gives a failed screen no figure of the run that ended, and every other check makes its long run whole", async () => {
        // it passes its first span, and its long run falls off
        const name = "INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK";
        const config = await loadConfigFromFile(config_paths[name]);
        const { windows, period } = recordedClock(name);
        windows.set("inserter:1", windows.get("inserter:1")!.map(it => OpenRange.from(it.start_inclusive, it.end_inclusive - 2)));
        const checkOf = (kind: "screen" | "check") => verifiedCheck(kind, config, windows, period, quiet, 1, undefined, 3 * period, undefined, false, "wake-ups");
        let screen: ReturnType<typeof checkOf> | undefined, check: ReturnType<typeof checkOf> | undefined;
        const asked = optionsAskedBy(() => { screen = checkOf("screen"); });
        expect(asked.filter(it => it.stop_off_output !== undefined)).toHaveLength(1);
        expect(optionsAskedBy(() => { check = checkOf("check"); }).some(it => it.stop_off_output !== undefined)).toBe(false);
        expect(check!.stock).toBeDefined();
        expect([screen!.check.holds, screen!.check.failed_start_offset]).toEqual([check!.check.holds, check!.check.failed_start_offset]);
        expect(screen!.check.holds).toBe(false);
        expect(screen!.stock).toBeUndefined();
        for (const figure of ["wake_ups", "counters", "long_run_proven", "first_judged_tick", "target_production", "output_reason"] as const) {
            expect(screen!.check[figure], figure).toBeUndefined();
        }
    });

    it("gives no run that ended early to a check that asks for the whole one, and none the other way round", async () => {
        const clock = await clockOf(10);
        const whole = () => longRunOf(clock, 3 * clock.period), screened = () => withLongRunsEndedWhereTheyFail(whole);
        const seen = (runs: (() => ReturnType<typeof whole>)[]) => runs.map(run => run()).map(it => [it.ended_early, it.stock.ticks]);
        const [first, second] = seen([whole, screened]);
        expect([first[0], second[0]]).toEqual([false, true]);
        expect(seen([screened, whole, screened, whole])).toEqual([second, first, second, first]);
    });
});

it("the output may be off by a hand of the target, not by the stack size of the inserter that puts it out", async () => {
    const barrel = itemRef("barrel"), lane = { ingredient: barrel, stack_size: 4 };
    const config = await parseConfig(JSON.stringify({
        setpoint: { item: barrel, items_per_second: 6, copies: 1 },
        machines: [{ id: 1, recipe: barrel, productivity: 0, crafting_speed: 20, prototype: "assembling-machine-3" }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane, lane] }],
        chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: itemRef("steel-plate"), request_count: 100 }] }],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16 },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, prototype: "stack-inserter", stack_size: 16 },
        ],
    }));
    const { hand } = targetOutputOf({ item: barrel, counts: "made" }, createEntityRegistryFromConfig(config));
    // 12 are expected in each window cycle of 120 ticks, and three hands of 8 are dropped in every second one
    const held = Array.from({ length: 240 }, (_, t) => (t < 60 && t % 20 >= 10 ? 8 : 0));
    const verdict = judgeProvenCycle([held], 240, { bin_ticks: 120, window_cycles_per_bin: 1, from_bin: 0, cycle_bins: 2 }, 12, hand);
    expect([verdict.judged, verdict.keeps_up]).toEqual([[24, 0], false]);
});
