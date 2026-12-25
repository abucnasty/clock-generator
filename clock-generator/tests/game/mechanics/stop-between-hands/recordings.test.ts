import {expect, test} from "vitest";
import {simulateClockOnly} from "../../../../src/crafting/trial/trial-long-run";
import {CYCLES, GEARS, GEARS_A_CYCLE, PREDICTION, STOPS, WINDOWS, WINDOW_CYCLE} from "./cases";
import {gearsByCycle, loadRecording, rowsOf} from "./recording";

/** The recording of stop-between-hands.game.test.ts, read offline, and the simulator on the same clock and stops. See README.md */
const recording = loadRecording();
const rows = rowsOf(recording);
const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};
const mean = (counts: number[]) => counts.reduce((sum, count) => sum + count, 0) / counts.length;

test("the game version, the machine and the hands", () => {
    expect(recording.info).toEqual({version: "2.1.24", speed: 2.85, quality: "epic", capacities: {plates: 16, gears: 16}});
    expect(recording.finished).toBe(true);
});

test("the gears of every window cycle are those predicted before the run", () => {
    expect(PREDICTION).toHaveLength(CYCLES);
    expect(gearsByCycle(recording, CYCLES)).toEqual(PREDICTION);
});

test("a stop of both hands costs one window cycle, a stop between them half the rate until the next such stop", () => {
    const gears = gearsByCycle(recording, CYCLES);
    expect(gears.slice(21, 24)).toEqual([GEARS_A_CYCLE, 0, GEARS_A_CYCLE]);
    expect(mean(gears.slice(46, 100))).toBe(GEARS_A_CYCLE / 2);
    expect(gears.slice(101).every(count => count === GEARS_A_CYCLE)).toBe(true);
});

test("the cause: 8 gears stay in the machine and keep both hands of plates out of the next window cycle", () => {
    const at = (cycle: number, clock: number) => rows.filter(row => row.cycle < cycle || row.cycle === cycle && row.clock <= clock).at(-1)!;
    const end = WINDOW_CYCLE - 1;
    // after the stop: one hand of plates made 8 gears, which wait in the gear hand
    expect(at(46, 10)).toMatchObject({gears: 0, gear_hand: 8});
    // the next two hands make 16: 8 fill the gear hand, 8 stay
    expect(at(47, 10)).toMatchObject({gears: 8, gear_hand: 0});
    // with these 8 in the machine, a window cycle takes no plates
    const crafts = [48, 49, 50, 51].map(cycle => at(cycle, end).crafts - at(cycle - 1, end).crafts);
    expect(crafts).toEqual([GEARS_A_CYCLE, 0, GEARS_A_CYCLE, 0]);
});

test("the simulator gives the same gears in every window cycle", () => {
    const stops = STOPS.map(stop => ({start: stop.from_cycle * WINDOW_CYCLE + stop.from_clock, end: stop.to_cycle * WINDOW_CYCLE + stop.to_clock - 1}));
    const repeated = (windows: {start: number; end: number}[]) => Array.from({length: CYCLES}, (_, cycle) =>
        windows.map(({start, end}) => ({start: start + cycle * WINDOW_CYCLE, end: end + cycle * WINDOW_CYCLE}))).flat();
    // an empty chest is a plate inserter without its window
    const plates = stops.reduce((windows, stop) => windows.flatMap(window => window.end < stop.start || window.start > stop.end ? [window]
        : [{start: window.start, end: stop.start - 1}, {start: stop.end + 1, end: window.end}].filter(it => it.start <= it.end)), repeated(WINDOWS["inserter:1"]));
    const windows = {"inserter:1": plates, "inserter:2": repeated(WINDOWS["inserter:2"])};
    const run = simulateClockOnly({...GEARS, overrides: {terminal_swing_count: CYCLES}}, windows, WINDOW_CYCLE * CYCLES, 1, quiet, {cold_start: true, warmup_window_cycles: 0});
    const held = run.inserters.find(it => it.inserter_id === "inserter:2")!.held;
    const gears = Array<number>(CYCLES).fill(0);
    held.forEach((count, tick) => {if (tick > 0 && count < held[tick - 1]) gears[Math.floor(tick / WINDOW_CYCLE)] += held[tick - 1] - count;});
    expect(gears).toEqual(gearsByCycle(recording, CYCLES));
});
