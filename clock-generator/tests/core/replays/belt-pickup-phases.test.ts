import fs from "fs";
import path from "path";
import {afterEach, expect, test, vi} from "vitest";
import {OpenRange} from "../../../src/data-types";
import { clock_run_proof } from "../../../src/crafting/assessment";
import { FREE_RUNNING_CHECK_TICKS, withLongRunsEndedWhereTheyFail } from "../../../src/crafting/trial/trial-long-run";
import { observedAsBuiltCheck, observedCompletedAsBuiltCheck, runAsBuiltCheck } from "../../../src/crafting/trial/trial-as-built";
import { AS_BUILT_START_PHASES, runClockOnBuild, withStartPhaseProof } from "../../../src/crafting/trial/trial-core";
import { movingPickupPhaseStarts } from "../../../src/crafting/trial/moving-pickup-phase-starts";
import { ordinaryPlan, startDiagnostics } from "../../../src/crafting/search/verification/ordinary-plan";
import * as planning from "../../../src/crafting/plan/unclocked-run-build";
import { timeStudyWindowsClock } from "../../../src/crafting/candidates/time-study-windows";
import { importBlueprint, layoutBuildOfPaste, readLayoutBuild } from "../../../src/browser/index";
import {SerializableClockWindows} from "../../../src/crafting/clock/clock";
import {configOfLanePhaseControl, readControls, type LanePhaseConfig} from "../../game/builds/clock-controls";
import {frontClockConfig, frontEntranceClockCases} from "../../game/builds/front-clock-fixtures";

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

test("a deferred moving-pickup failure reproduces the complete pre-long-run check object field for field across three failing builds", () => {
    const toWindows = (serializable: SerializableClockWindows) => new Map(Object.entries(serializable).map(([id, ranges]) =>
        [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    const assertWholeCheck = (
        run: ReturnType<typeof runAsBuiltCheck>,
        expected_check: Record<string, unknown>,
    ) => {
        expect(run.stock).toBeUndefined();
        expect(Object.keys(run.check).sort()).toEqual(Object.keys(expected_check).sort());
        expect(run.check).toStrictEqual({
            ...expected_check,
            [clock_run_proof]: { part: "first_span", status: "sampled", window_cycles: 1 },
        });
    };

    // 1. over_hood_turbo_trace (belt-pickup-phases native control)
    const native_config = { ...configOfLanePhaseControl(native.config), overrides: { ...native.config.overrides, terminal_swing_count: native.terminal_swings } };
    const native_run = runAsBuiltCheck(native_config, toWindows(native.clock_windows), native.period, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS);
    assertWholeCheck(native_run, {
        holds: false,
        actual_output_items: 60.8,
        start_phases_checked: 1,
        repeat_window_cycles: 5,
        repeat_output_items: 304,
        pickup_phase_starts_checked: 1,
        target_production: { valid: false, shortfall: 16, output_items_per_window_cycle: 60.8, evidence: "repeating-cycle" },
        output_basis: "long-run mean",
        failed_pickup_phases: { "inserter:2": [0, 4] },
        failed_start_offset: 0,
    });

    // 2. front-entrance-turbo-mirrored-moving-different-items (backward_scheduling_2 windows)
    const front_variant = frontEntranceClockCases("different-items").find(it => it.name === "front-entrance-turbo-mirrored-moving-different-items")!;
    const front_base = frontClockConfig(front_variant);
    if (front_base instanceof Promise) throw new Error("Expected synchronous entrance config");
    const front_config = { ...front_base, overrides: { ...front_base.overrides, terminal_swing_count: 1 } };
    const front_windows = toWindows({ "inserter:1": [{ start: 52, end: 52 }], "inserter:2": [{ start: 2, end: 43 }] });
    const front_run = runAsBuiltCheck(front_config, front_windows, 160, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS);
    assertWholeCheck(front_run, {
        holds: false,
        actual_output_items: 0,
        start_phases_checked: 1,
        repeat_window_cycles: undefined,
        repeat_output_items: undefined,
        pickup_phase_starts_checked: 1,
        target_production: { valid: false, shortfall: 16, output_items_per_window_cycle: 0, evidence: "sample" },
        output_basis: "one period",
        failed_pickup_phases: { "inserter:2": [0, 4] },
        failed_start_offset: 0,
    });

    // 3. military-science Layout build (time_study_windows)
    const resources = path.resolve(__dirname, "../../../resources");
    const data = JSON.parse(fs.readFileSync(path.join(resources, "data-filtered.json"), "utf8"));
    const stem = path.join(resources, "config-samples/science/military/military-240");
    const blueprint_text = fs.readFileSync(`${stem}-build.blueprint`, "utf8").trim();
    const answers = JSON.parse(fs.readFileSync(`${stem}-build.answers`, "utf8"));
    const pasted = importBlueprint(blueprint_text, answers, data);
    if (pasted.kind !== "build") throw new Error(`Expected military layout build: ${pasted.problem}`);
    const layout = layoutBuildOfPaste(blueprint_text, answers, pasted, data, { items_per_second: answers.setpoint.items_per_second });
    if ("kind" in layout) throw new Error(`Expected military layout paste: ${layout.problem}`);
    const read = readLayoutBuild(layout, data);
    if (read.kind !== "read" || read.status !== "ready") throw new Error(`Expected ready military layout: ${read.kind}`);
    const time_study = timeStudyWindowsClock(read.config, { logger: quiet, verify_as_built: true });
    const military_run = runAsBuiltCheck(read.config, toWindows(time_study.clock_windows), time_study.simulation_duration.ticks,
        quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, true);
    assertWholeCheck(military_run, {
        holds: false,
        actual_output_items: 320,
        start_phases_checked: 1,
        repeat_window_cycles: 4,
        repeat_output_items: 1280,
        pickup_phase_starts_checked: 1,
        target_production: { valid: false, shortfall: 1280, output_items_per_window_cycle: 320, evidence: "repeating-cycle" },
        output_basis: "long-run mean",
        failed_pickup_phases: { "inserter:1": [0, 4] },
        failed_start_offset: 0,
    });
});

test.each([
    {
        label: "strict pickup + shifted start",
        windows: { "inserter:1": [{ start: 59, end: 59 }], "inserter:2": [{ start: 9, end: 49 }] } as SerializableClockWindows,
        ticks: FREE_RUNNING_CHECK_TICKS,
        prove_phases: false,
        expected_pickup: [4, 0] as const,
        expected_items: 0,
    },
    {
        label: "strict pickup + exhaustive start proof",
        windows: { "inserter:1": [{ start: 59, end: 59 }], "inserter:2": [{ start: 9, end: 49 }] } as SerializableClockWindows,
        ticks: FREE_RUNNING_CHECK_TICKS,
        prove_phases: true,
        expected_pickup: [4, 0] as const,
        expected_items: 0,
    },
    {
        label: "quick pickup + shifted start",
        windows: { "inserter:1": [{ start: 52, end: 52 }], "inserter:2": [{ start: 2, end: 42 }] } as SerializableClockWindows,
        ticks: 0,
        prove_phases: false,
        expected_pickup: [0, 4] as const,
        expected_items: 0,
    },
])("two checks failing together always report the first failure in base order and match verifier traces: $label", ({
    windows, ticks, prove_phases, expected_pickup, expected_items,
}) => {
    const front_variant = frontEntranceClockCases("different-items").find(it => it.name === "front-entrance-turbo-mirrored-moving-different-items")!;
    const front_base = frontClockConfig(front_variant);
    if (front_base instanceof Promise) throw new Error("Expected synchronous entrance config");
    const config = { ...front_base, overrides: { ...front_base.overrides, terminal_swing_count: 1 } };
    const map = new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(r => OpenRange.from(r.start, r.end))]));
    const request = { prove_start_phases: prove_phases, prove_selected_clock: false, search_for_fewer_wake_ups: false, confirmation_cut: false };
    const proposal = { cycle: 160, pickup_phase_cycles: false, pickups: () => movingPickupPhaseStarts(config) };

    const assertPickupFailure = (run: ReturnType<typeof runAsBuiltCheck>, coverage: string) => {
        expect(coverage).toBe("failed");
        expect(run.stock).toBeUndefined();
        expect(run.check).toMatchObject({
            holds: false,
            failed_pickup_phases: { "inserter:2": [...expected_pickup] },
            failed_start_offset: 0,
            actual_output_items: expected_items,
            start_phases_checked: 1,
        });
        expect(run.check.wake_ups).toBeUndefined();
        expect(run.check[clock_run_proof]).toEqual({ part: "first_span", status: "sampled", window_cycles: 1 });
    };

    withStartPhaseProof(prove_phases, () => {
        // 1. Uninterrupted `through: "starts"`
        const starts_plan = ordinaryPlan(request, "full", ticks > 0 ? { kind: "check", phases: AS_BUILT_START_PHASES, ticks } : { kind: "quick" }, proposal);
        const starts_obs = observedAsBuiltCheck(config, map, 160, quiet, AS_BUILT_START_PHASES, undefined, ticks);
        assertPickupFailure(starts_obs.run, startDiagnostics(starts_plan, { plan: starts_plan, trace: starts_obs.trace, run: starts_obs.run }).coverage);

        if (ticks === 0) return;

        // 2. Eager `through: "long-run"` capture (must set `trace.exhaustive_requested` so verifier reports "failed", not "different")
        const capture_plan = ordinaryPlan(request, "full", { kind: "capture", phases: AS_BUILT_START_PHASES, ticks }, proposal);
        const capture_obs = observedAsBuiltCheck(config, map, 160, quiet, AS_BUILT_START_PHASES, undefined, ticks, undefined, false, "loop-windows", {}, "long-run");
        expect(capture_obs.trace.exhaustive_requested).toBe(prove_phases);
        assertPickupFailure(capture_obs.run, startDiagnostics(capture_plan, { plan: capture_plan, trace: capture_obs.trace, run: capture_obs.run }).coverage);
        expect(capture_obs.run.check).toStrictEqual(starts_obs.run.check);

        // 3. Deferred `through: "long-run-before-pickups"` completed by `completedAsBuiltCheck`
        const deferred_plan = ordinaryPlan(request, "full", { kind: "check", phases: AS_BUILT_START_PHASES, ticks }, proposal);
        const deferred_obs = observedAsBuiltCheck(config, map, 160, quiet, AS_BUILT_START_PHASES, undefined, ticks, undefined, false, "loop-windows", {}, "long-run-before-pickups");
        const completed_obs = deferred_obs.run.check.holds
            ? observedCompletedAsBuiltCheck(deferred_obs, config, map, 160, quiet, deferred_obs.run, AS_BUILT_START_PHASES, ticks)
            : deferred_obs;
        const completed_plan = deferred_obs.run.check.holds
            ? ordinaryPlan(request, "full", { kind: "continue", phases: AS_BUILT_START_PHASES, ticks }, proposal,
                { plan: deferred_plan, trace: deferred_obs.trace, run: deferred_obs.run })
            : deferred_plan;
        assertPickupFailure(completed_obs.run, startDiagnostics(completed_plan,
            { plan: completed_plan, trace: completed_obs.trace, run: completed_obs.run, ...(deferred_obs.run.check.holds && { reused: deferred_obs.run }) }).coverage);
        expect(completed_obs.run.check).toStrictEqual(starts_obs.run.check);

        // 4. Non-discarding callback (`through: () => false`) and screen wrapper (`withLongRunsEndedWhereTheyFail`)
        const discard_plan = ordinaryPlan(request, "full", { kind: "screen", phases: AS_BUILT_START_PHASES, ticks, discard_after_long_run: true }, proposal);
        const discard_obs = withLongRunsEndedWhereTheyFail(() =>
            observedAsBuiltCheck(config, map, 160, quiet, AS_BUILT_START_PHASES, undefined, ticks, undefined, false, "loop-windows", {}, () => false));
        expect(discard_obs.run).not.toBeNull();
        assertPickupFailure(discard_obs.run!, startDiagnostics(discard_plan, { plan: discard_plan, trace: discard_obs.trace, run: discard_obs.run }).coverage);
        expect(discard_obs.run!.check).toStrictEqual(starts_obs.run.check);
    });
});
