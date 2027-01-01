import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { OpenRange } from "../../data-types";
import { quiet } from "../generate-blueprint-test-helpers";
import * as planning from "../plan/unclocked-run-build";
import { clock_run_proof } from "../assessment";
import * as pickupStarts from "./moving-pickup-phase-starts";
import { AS_BUILT_START_PHASES, withStartPhaseProof } from "./trial-core";
import { completedAsBuiltCheck, runAsBuiltCheck } from "./trial-as-built";
import { FREE_RUNNING_CHECK_TICKS } from "./trial-long-run";

// Clocks the per-branch clock composed on the processing unit sample (24 ticks; inserter: windows "start-end"), whose takers of one
// product compete: one that holds from every start, two that hold up to their long run and fail at a start phase
const CLOCKS: [string, Record<string, string>][] = [
    ["holds from every start", { "16": "0-0", "17": "0-0", "23": "0-0", "24": "0-0", "5": "5-5 13-13 21-21", "6": "6-6 14-14 22-22", "13": "5-5 13-13 21-21", "14": "5-5 13-13 21-21", "15": "5-5 13-13 21-21", "18": "6-6 14-14 22-22", "19": "6-6 14-14 22-22", "20": "6-6 14-14 22-22", "2": "20-23 0-5", "3": "4-4 12-12 20-20", "4": "4-4 12-12 20-20", "7": "4-4 12-12 20-20", "8": "4-4 12-12 20-20", "9": "20-23 0-5", "1": "21-23 0-13", "11": "21-23 0-6", "12": "21-23 0-6", "10": "21-23 0-13", "21": "21-23 0-6", "22": "21-23 0-6" }],
    ["fails at the start phase of tick 10", { "16": "0-0", "17": "0-0", "23": "0-0", "24": "0-0", "5": "4-4 12-12 20-20", "6": "4-4 12-12 20-20", "13": "4-4 12-12 20-20", "14": "4-4 12-12 20-20", "15": "4-4 12-12 20-20", "18": "4-4 12-12 20-20", "19": "4-4 12-12 20-20", "20": "4-4 12-12 20-20", "2": "20-23 0-13", "3": "4-4 12-12 20-20", "4": "4-4 12-12 20-20", "7": "4-4 12-12 20-20", "8": "4-4 12-12 20-20", "9": "20-23 0-13", "1": "12-23 0-5", "11": "12-23 0-5", "12": "12-23 0-5", "10": "12-23 0-5", "21": "12-23 0-5", "22": "12-23 0-5" }],
    ["fails at the start phase of tick 2", { "23": "0-0", "24": "0-0", "12": "12-21", "16": "0-0", "17": "0-0", "21": "12-21", "5": "5-5 13-13 21-21", "6": "6-6 14-14 22-22", "2": "20-23 0-5", "9": "4-13", "11": "12-21", "13": "4-4 12-12 20-20", "14": "4-4 12-12 20-20", "15": "4-4 12-12 20-20", "18": "4-4 12-12 20-20", "19": "4-4 12-12 20-20", "20": "4-4 12-12 20-20", "22": "12-21", "1": "12-23 0-4", "10": "12-23 0-4" }],
];

const windowsOf = (clock: Record<string, string>) => new Map(Object.entries(clock).map(([id, ranges]) => [`inserter:${id}`,
    ranges.split(" ").map(range => { const [start, end] = range.split("-").map(Number); return OpenRange.from(start, end); })]));

/** `CLOCKS[0]` with two more takers on the decider of tick 0: it fails its long run where that decider's inserters are wired from the highest id down */
const failingLongRun = () => new Map([...windowsOf({ ...CLOCKS[0][1], "2": "0-0", "9": "0-0" })].reverse());

it.each(CLOCKS)("a clock-only check stopped after its long run and finished gives the check run through: %s", async (_, clock) => {
    const config = await processingUnit();
    const windows = windowsOf(clock);
    const through = runAsBuiltCheck(config, windows, 24, quiet);
    const to_long_run = runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, false,
        "loop-windows", {}, "long-run");
    // up to the long run it holds, with its wakeups counted and no start phase run
    expect(to_long_run.check).toMatchObject({ holds: true, start_phases_checked: 1 });
    expect(to_long_run.check.wake_ups).toEqual(through.check.wake_ups);
    const finished = completedAsBuiltCheck(config, windows, 24, quiet, to_long_run);
    expect(finished.check).toEqual(through.check);
    // the check it finished is left as it was
    expect(to_long_run.check.start_phases_checked).toBe(1);
}, 120_000);

it("a clock-only check that fails before its long run is the same stopped there or run through", async () => {
    const config = await processingUnit();
    const windows = failingLongRun();
    const through = runAsBuiltCheck(config, windows, 24, quiet);
    const to_long_run = runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, false,
        "loop-windows", {}, "long-run");
    expect(through.check).toMatchObject({ holds: false, failed_start_offset: 0 });
    expect(to_long_run.check).toEqual(through.check);
    expect(completedAsBuiltCheck(config, windows, 24, quiet, to_long_run)).toBe(to_long_run);
}, 120_000);

// The fields a check names, and those it holds as undefined: what the blast digest leaves out (it drops undefined members) and
// what toEqual cannot tell apart, so the failure writers are pinned by their own keys
const keysOf = (check: object) => Object.keys(check).sort();
const undefinedKeysOf = (check: object) => Object.entries(check).filter(([, value]) => value === undefined).map(([key]) => key).sort();
/** A value of a field the check copies from a run, known by identity */
const sentinel = <T>(name: string) => ({ sentinel: name }) as unknown as T;

async function processingUnit() {
    const loaded = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    return { ...loaded, overrides: { ...loaded.overrides, derive_clock_windows: false, terminal_swing_count: 1, lcm: 1 } };
}
type ProcessingUnit = Awaited<ReturnType<typeof processingUnit>>;
/** The check of `CLOCKS[0]` stopped after its long run, or handed `passed` */
const toLongRun = (config: ProcessingUnit, passed?: Parameters<typeof runAsBuiltCheck>[7]) =>
    runAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, passed, false,
        "loop-windows", {}, "long-run");

describe.each([{ orbit: false }, { orbit: true }])("the fields a clock-only check writes, orbit judging $orbit", ({ orbit }) => {
    const stub = () => vi.stubEnv("CLOCK_ORBIT_JUDGING", orbit ? "1" : "0");
    beforeEach(stub);
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
    // the long run of CLOCKS[0], which holds: read by the tests and never changed
    let config: ProcessingUnit, passed: ReturnType<typeof toLongRun>;
    beforeAll(async () => {
        stub();
        config = await processingUnit();
        passed = toLongRun(config);
        vi.unstubAllEnvs();
    }, 120_000);
    // the long run's fields: orbit judging proves this one's repeat, which names its cycle and its start-up shortfall
    const LONG_RUN = ["actual_output_items", "clock_tick_at_first_judged", "counters", "first_judged_tick", "holds", "long_run_proven",
        "repeat_output_items", "repeat_window_cycles", "start_phases_checked", "wake_ups", ...orbit ? ["long_run_cycle_window_cycles", "start_up_shortfall"] : []].sort();

    it("a check that holds over its long run", () => {
        const { check } = passed;
        expect(keysOf(check)).toEqual(LONG_RUN);
        expect(undefinedKeysOf(check)).toEqual(["repeat_output_items", "repeat_window_cycles"]);
        expect(check).toMatchObject({ holds: true, start_phases_checked: 1, long_run_proven: orbit });
    }, 120_000);

    it("a check handed a long run that held takes its fields over, its results taken out not", () => {
        const results_taken = sentinel<NonNullable<typeof passed.check.results_taken>>("results taken");
        const handed = toLongRun(config, { run: { ...passed, check: { ...passed.check, results_taken } }, long_run_ticks: FREE_RUNNING_CHECK_TICKS });
        // the cycle of the long run is written as it is, undefined where the long run proved none
        expect(handed.check).toStrictEqual({ ...passed.check, long_run_cycle_window_cycles: passed.check.long_run_cycle_window_cycles });
        expect(keysOf(handed.check)).toEqual([...new Set([...LONG_RUN, "long_run_cycle_window_cycles"])].sort());
        expect(undefinedKeysOf(handed.check)).toEqual([...orbit ? [] : ["long_run_cycle_window_cycles"], "repeat_output_items", "repeat_window_cycles"]);
    }, 120_000);

    it("a check handed a long run without its stock takes its proof only under orbit judging, and its limit", () => {
        const handed = toLongRun(config, { run: { ...passed, stock: undefined, check: { ...passed.check, long_run_proven: true, long_run_limit: "budget_cap" } },
            long_run_ticks: FREE_RUNNING_CHECK_TICKS });
        // the start-up shortfall is the long run's, with its stock or without
        expect(keysOf(handed.check)).toEqual(["actual_output_items", "holds", "long_run_limit", ...orbit ? ["long_run_proven"] : [],
            "repeat_output_items", "repeat_window_cycles", "start_phases_checked", ...orbit ? ["start_up_shortfall"] : []]);
        expect(handed.check).toMatchObject({ long_run_limit: "budget_cap", ...orbit && { long_run_proven: true } });
    }, 120_000);

    it("a check that fails from another start drops the repeat it had", () => {
        // the repeat of the run that failed is written as it is, undefined where that run found none
        const repeated = { ...passed, check: { ...passed.check, repeat_window_cycles: 2, repeat_output_items: 64 } };
        const shifted = completedAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet, repeated).check;
        expect(shifted).toMatchObject({ holds: false, failed_start_offset: 18 });
        expect(keysOf(shifted)).toEqual(expect.arrayContaining(["repeat_output_items", "repeat_window_cycles"]));
        expect(undefinedKeysOf(shifted)).toEqual(["repeat_output_items", "repeat_window_cycles"]);
    }, 120_000);

    it("a check that fails its first span", () => {
        const zero = Object.fromEntries(Object.keys(CLOCKS[0][1]).map(id => [id, "0-0"]));
        const { check } = runAsBuiltCheck(config, windowsOf(zero), 24, quiet);
        expect(keysOf(check)).toEqual(["actual_output_items", "failed_start_offset", "first_check_failed", "holds", "repeat_output_items",
            "repeat_window_cycles", "start_phases_checked"]);
        expect(check).toMatchObject({ holds: false, first_check_failed: true, actual_output_items: 0, failed_start_offset: 0 });
    }, 120_000);

    it("a check that fails its first span keeps the full chests and shortfalls of that span", () => {
        const full_output_chests = sentinel<[]>("full chests"), export_shortfalls = sentinel<[]>("shortfalls");
        const original = planning.runBuild;
        vi.spyOn(planning, "runBuild").mockImplementation((prepared, options) => {
            const run = original(prepared, options);
            return { ...run, stability_check: { ...run.stability_check, full_output_chests, export_shortfalls } };
        });
        const zero = Object.fromEntries(Object.keys(CLOCKS[0][1]).map(id => [id, "0-0"]));
        const { check } = runAsBuiltCheck(config, windowsOf(zero), 24, quiet);
        expect(check.full_output_chests).toBe(full_output_chests);
        expect(check.export_shortfalls).toBe(export_shortfalls);
    }, 120_000);

    it("a check that fails its long run keeps what the long run judged", () => {
        const { check } = runAsBuiltCheck(config, failingLongRun(), 24, quiet);
        expect(keysOf(check)).toEqual(["actual_output_items", "clock_tick_at_first_judged", "counters", ...orbit ? ["export_shortfalls"] : [],
            "failed_start_offset", "first_judged_tick", "holds", ...orbit ? ["long_run_limit"] : [], "long_run_proven", "output_basis",
            "repeat_output_items", "repeat_window_cycles", "start_phases_checked", "target_production", "wake_ups"]);
        expect(undefinedKeysOf(check)).toEqual(["repeat_output_items", "repeat_window_cycles"]);
        expect(check).toMatchObject({ holds: false, failed_start_offset: 0, long_run_proven: false, output_basis: "long-run mean",
            target_production: { valid: false }, ...orbit && { long_run_limit: "no_repeat" } });
    }, 120_000);

    it("a check that fails at a start phase drops what its long run judged", () => {
        expect(passed.check).toMatchObject({ holds: true, long_run_proven: orbit });
        const { check } = runAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet);
        expect(keysOf(check)).toEqual(["actual_output_items", "counters", "failed_start_offset", "holds", "output_basis",
            "repeat_output_items", "repeat_window_cycles", "start_phases_checked", "target_production", "wake_ups"]);
        expect(undefinedKeysOf(check)).toEqual(["repeat_output_items", "repeat_window_cycles"]);
        expect(check).toMatchObject({ holds: false, failed_start_offset: 18, start_phases_checked: 10, output_basis: "one period",
            target_production: { valid: false, shortfall: 4 } });
    }, 120_000);

    it("a check that fails at a start phase takes the fluid balance, full chests and shortfalls of that start", () => {
        const fluid_balance = sentinel<never>("fluid balance"), full_output_chests = sentinel<[]>("full chests"), export_shortfalls = sentinel<[]>("shortfalls");
        // what follows the long run: the start phases' runs
        const original = planning.runBuild;
        vi.spyOn(planning, "runBuild").mockImplementation((prepared, options) => {
            const run = original(prepared, options);
            return { ...run, stability_check: { ...run.stability_check, fluid_balance, full_output_chests, export_shortfalls } };
        });
        const { check } = completedAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet, passed);
        expect(check).toMatchObject({ holds: false, failed_start_offset: 18 });
        expect(check.fluid_balance).toBe(fluid_balance);
        expect(check.full_output_chests).toBe(full_output_chests);
        expect(check.export_shortfalls).toBe(export_shortfalls);
    }, 120_000);
});

describe("deferred moving pickup phase starts", () => {
    afterEach(() => vi.restoreAllMocks());

    it("defers moving pickup starts past long-run / discard and clears long-run fields on pickup failure", async () => {
        const config = await processingUnit();
        const windows = windowsOf(CLOCKS[0][1]);
        const phase = new Map([["inserter:1", [2, 0] as const]]);
        const pickups = vi.spyOn(pickupStarts, "movingPickupPhaseStarts").mockImplementation(function* () {
            yield phase;
        });

        let fail_pickup = false;
        const original = planning.runBuild;
        vi.spyOn(planning, "runBuild").mockImplementation((prepared, options) => {
            if (options?.moving_pickup_phases !== undefined) {
                const run = original(prepared, { ...options, moving_pickup_phases: undefined });
                return fail_pickup ? { ...run, stability_check: { ...run.stability_check, holds: false, actual_output_items: 0 } } : run;
            }
            return original(prepared, options);
        });

        // Ordinary `through: "long-run"` still runs moving pickup starts before stopping.
        const eager = runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, false,
            "loop-windows", {}, "long-run");
        expect(eager.check.holds).toBe(true);
        expect(pickups).toHaveBeenCalledTimes(1);
        pickups.mockClear();

        // Stopped at long-run before pickups: moving pickup starts are not run yet.
        const to_long = runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, false,
            "loop-windows", {}, "long-run-before-pickups");
        expect(to_long.check.holds).toBe(true);
        expect(pickups).not.toHaveBeenCalled();

        // Discarded after long-run: moving pickup starts are not run.
        const discarded = runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, false,
            "loop-windows", {}, () => true);
        expect(discarded).toBeNull();
        expect(pickups).not.toHaveBeenCalled();

        // When pickups pass on completion, deferred shifted starts run and report progress through `report`.
        const reported_pass: [number, number][] = [];
        const completed_pass = completedAsBuiltCheck(config, windows, 24, quiet, to_long, 2, FREE_RUNNING_CHECK_TICKS, {}, false,
            (checked, total) => reported_pass.push([checked, total]));
        expect(pickups).toHaveBeenCalledTimes(1);
        expect(reported_pass).toEqual([[2, 2]]);
        expect(completed_pass.check.holds).toBe(true);
        pickups.mockClear();

        // When a moving pickup start fails on completion, it runs before shifted starts (none run) and restores the pre-long-run snapshot.
        fail_pickup = true;
        const reported_fail: [number, number][] = [];
        const failed = completedAsBuiltCheck(config, windows, 24, quiet, to_long, 2, FREE_RUNNING_CHECK_TICKS, {}, false,
            (checked, total) => reported_fail.push([checked, total]));
        expect(pickups).toHaveBeenCalledTimes(1);
        expect(reported_fail).toEqual([]);
        expect(failed.stock).toBeUndefined();
        expect(failed.check).toMatchObject({
            holds: false,
            failed_pickup_phases: { "inserter:1": [2, 0] },
            failed_start_offset: 0,
            start_phases_checked: 1,
            pickup_phase_starts_checked: 1,
        });
        expect(failed.check.wake_ups).toBeUndefined();
        expect(failed.check.counters).toBeUndefined();
        expect(failed.check.results_taken).toBeUndefined();
        expect(failed.check[clock_run_proof]?.part).toBe("first_span");
        expect(failed.check.start_phases_proven).toBeUndefined();
        expect(failed.check.unresolved_start_phases).toBeUndefined();

        // Pickup failure before exhaustive start proof also restores pre-long-run check state with no stock.
        const proved_failed = withStartPhaseProof(true, () => completedAsBuiltCheck(config, windows, 24, quiet, to_long, 1));
        expect(proved_failed.stock).toBeUndefined();
        expect(proved_failed.check).toMatchObject({ holds: false, start_phases_checked: 1, failed_start_offset: 0, failed_pickup_phases: { "inserter:1": [2, 0] } });
        expect(proved_failed.check.start_phases_proven).toBeUndefined();
        expect(proved_failed.check.unresolved_start_phases).toBeUndefined();
    }, 120_000);
});
