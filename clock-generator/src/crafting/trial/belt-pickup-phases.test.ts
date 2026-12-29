import {expect, test} from "vitest";
import {OpenRange} from "../../data-types";
import { runClockOnBuild } from "./trial-core";
import { currentRunBackend } from "../plan/run-backend";
import {SerializableClockWindows} from "../clock/clock";
import {configOfLanePhaseControl, readControls, type LanePhaseConfig} from "../../../tests/game/builds/clock-controls";

interface NativeControl {
    config: LanePhaseConfig;
    period: number;
    terminal_swings: number;
    baseline: number[];
    clock_windows: SerializableClockWindows;
    windows: {phase_units_256: [number[], number[]]}[];
}
const {over_hood_turbo_trace: native} = readControls<{over_hood_turbo_trace: NativeControl}>("lane-phase-controls.json");
const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};

function outputWithPhases(window: NativeControl["windows"][number]): number[] {
    const phases = window.phase_units_256.map(values => {
        expect(values).toHaveLength(1);
        return values[0] / 8;
    }) as [number, number];
    const windows = new Map(Object.entries(native.clock_windows).map(([id, ranges]) =>
        [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    const run = runClockOnBuild({...configOfLanePhaseControl(native.config), overrides: {...native.config.overrides,
        terminal_swing_count: native.terminal_swings}}, windows, native.period, quiet, {
        cold_start: true, warmup_window_cycles: 10, simulate_window_cycles: 10, machine_stock: true, factorio_states: false,
        moving_pickup_phases: new Map([["inserter:2", phases]]),
    });
    expect(run.machine_stock!.ticks).toBe(native.period * 10);
    const held = run.machine_stock!.inserters.find(inserter => inserter.inserter_id === "inserter:1")!.held;
    const output = new Array<number>(10).fill(0);
    held.forEach((count, tick) => {
        output[Math.floor(tick / native.period)] += Math.max(0, (held[tick - 1] ?? 0) - count);
    });
    return output;
}

// The one run here is on the backend every entry point uses (`useNativeSimulator()`: stock by periods, and the proof cache). All
// cases of the lane phases, this baseline among them, run on the job of the core tests in tests/core/replays/belt-pickup-phases.test.ts
test("the default simulator backend reproduces the aligned moving lanes' native baseline", () => {
    expect(outputWithPhases(native.windows[0])).toEqual(native.baseline.slice(0, 10));
    // the core tests' backend (`openCoreForTests()`) does not set it
    expect(currentRunBackend()?.periodic_stock).toBe(true);
});
