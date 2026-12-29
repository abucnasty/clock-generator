import {afterEach, expect, test, vi} from "vitest";
import {OpenRange} from "../../../src/data-types";
import { FREE_RUNNING_CHECK_TICKS } from "../../../src/crafting/trial/trial-long-run";
import { runAsBuiltCheck } from "../../../src/crafting/trial/trial-as-built";
import { runClockOnBuild } from "../../../src/crafting/trial/trial-core";
import * as planning from "../../../src/crafting/plan/unclocked-run-build";
import {SerializableClockWindows} from "../../../src/crafting/clock/clock";
import {configOfLanePhaseControl, readControls, type LanePhaseConfig} from "../../game/builds/clock-controls";

interface NativeControl {
    config: LanePhaseConfig;
    period: number;
    terminal_swings: number;
    expected: number;
    baseline: number[];
    recovery: {recovered: number[]}[];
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

test("aligned moving lanes reproduce the native over-the-hood clock baseline", () => {
    expect(outputWithPhases(native.windows[0])).toEqual(native.baseline.slice(0, 10));
});

test("independent moving lanes reproduce the native recovery shortfall", () => {
    const output = outputWithPhases(native.windows[1]);
    // Only lane phase is supplied, not the post-interruption machine inventory or hand state. Compare
    // the steady five-period cycle without claiming the same rotation or the interruption transient.
    const cycle = native.recovery[0].recovered.slice(0, 5).sort((a, b) => a - b);
    expect(cycle.some(count => count < native.expected)).toBe(true);
    expect(output.slice(0, 5).sort((a, b) => a - b)).toEqual(cycle);
    expect(output.slice(5).sort((a, b) => a - b)).toEqual(cycle);
});

test("clock verification rejects the native false-stable clock without a pickup timing penalty", () => {
    const check = nativeCheck(0);
    expect(check.holds).toBe(false);
    expect(check.pickup_phase_starts_checked).toBeGreaterThan(0);
    expect(check.failed_pickup_phases?.["inserter:2"]).toBeDefined();
    const [first, second] = check.failed_pickup_phases!["inserter:2"];
    expect(first).not.toBe(second);
    // the failing lane start's repeat, with nothing of a long run judged
    expect(Object.keys(check).sort()).toEqual(["actual_output_items", "failed_pickup_phases", "failed_start_offset", "holds",
        "pickup_phase_starts_checked", "repeat_output_items", "repeat_window_cycles", "start_phases_checked"]);
    expect(check).toMatchObject({failed_pickup_phases: {"inserter:2": [0, 4]}, failed_start_offset: 0, pickup_phase_starts_checked: 1,
        repeat_window_cycles: 5, repeat_output_items: 304});
});

afterEach(() => vi.restoreAllMocks());

/** The clock-only check of the native clock from one start phase, its lane starts judged over their cycle with `pickup_phase_cycles` */
function nativeCheck(long_run_ticks: number, pickup_phase_cycles = false) {
    const config = {...configOfLanePhaseControl(native.config), overrides: {...native.config.overrides, terminal_swing_count: native.terminal_swings}};
    const windows = new Map(Object.entries(native.clock_windows).map(([id, ranges]) =>
        [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    return runAsBuiltCheck(config, windows, native.period, quiet, 1, undefined, long_run_ticks, undefined, pickup_phase_cycles).check;
}

test("a final check that fails at a lane start reports that start's repeat under the strict amount", () => {
    const check = nativeCheck(FREE_RUNNING_CHECK_TICKS);
    expect(Object.keys(check).sort()).toEqual(["actual_output_items", "failed_pickup_phases", "failed_start_offset", "holds", "output_basis",
        "pickup_phase_starts_checked", "repeat_output_items", "repeat_window_cycles", "start_phases_checked", "target_production"]);
    // measured over the lane start's repeat of five window cycles: 304 / 5
    expect(check).toMatchObject({holds: false, failed_pickup_phases: {"inserter:2": [0, 4]}, actual_output_items: 304 / 5,
        output_basis: "long-run mean", repeat_window_cycles: 5, repeat_output_items: 304, target_production: {valid: false}});
});

type Chests = NonNullable<ReturnType<typeof nativeCheck>["full_output_chests"]>;
type Shortfalls = NonNullable<ReturnType<typeof nativeCheck>["export_shortfalls"]>;
type Fields = {holds?: boolean; full_output_chests?: Chests; export_shortfalls?: Shortfalls};
/** The first span's run and the lane start's given full chests and shortfalls, known by identity, and the lane start's `lane_run` */
function withFields(first: Fields, lane: Fields, lane_run: object = {}) {
    const original = planning.runBuild;
    vi.spyOn(planning, "runBuild").mockImplementation((prepared, options) => {
        const run = original(prepared, options);
        const moving = options?.moving_pickup_phases !== undefined;
        return {...run, ...(moving ? lane_run : {}), stability_check: {...run.stability_check, ...(moving ? lane : first)}};
    });
}
const sentinel = <T>(name: string) => ({sentinel: name}) as unknown as T;

test("a lane start that fails keeps the first span's shortfalls where it has none, and not the full chests of a span that held", () => {
    const export_shortfalls = sentinel<Shortfalls>("first shortfalls");
    withFields({full_output_chests: sentinel<Chests>("first full chests"), export_shortfalls}, {});
    const check = nativeCheck(0);
    expect(check.failed_pickup_phases).toBeDefined();
    expect(check.export_shortfalls).toBe(export_shortfalls);
    expect(Object.keys(check)).not.toContain("full_output_chests");
});

test("a lane start that fails gives its own full chests and shortfalls", () => {
    const full_output_chests = sentinel<Chests>("lane full chests"), export_shortfalls = sentinel<Shortfalls>("lane shortfalls");
    withFields({export_shortfalls: sentinel<Shortfalls>("first shortfalls")}, {full_output_chests, export_shortfalls});
    const check = nativeCheck(0);
    expect(check.failed_pickup_phases).toBeDefined();
    expect(check.full_output_chests).toBe(full_output_chests);
    expect(check.export_shortfalls).toBe(export_shortfalls);
});

// A lane start that holds its first window cycle and is not recovered in its cycle (`overItsCycle`): its own shortfalls stand
// before those of its cycle
test.each([{own: true}, {own: false}])("a lane start that fails over its cycle gives its own shortfalls before its cycle's: own $own", ({own}) => {
    const lane = sentinel<Shortfalls>("lane shortfalls"), cycle = sentinel<Shortfalls>("cycle shortfalls");
    withFields({}, {holds: true, ...(own && {export_shortfalls: lane})},
        {disturbance_trial: {recovers: false, trials: [{ends_in: [60], export_shortfalls: cycle}]}});
    const check = nativeCheck(0, true);
    // its output and repeat are those of the cycle that ends in 60
    expect(check).toMatchObject({holds: false, failed_pickup_phases: expect.any(Object), actual_output_items: 60, repeat_window_cycles: 1});
    expect(check.export_shortfalls).toBe(own ? lane : cycle);
});
