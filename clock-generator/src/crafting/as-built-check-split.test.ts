import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { OpenRange } from "../data-types";
import { quiet } from "./generate-blueprint-test-helpers";
import * as planning from "./plan/unclocked-run";
import { AS_BUILT_START_PHASES, completedAsBuiltCheck, FREE_RUNNING_CHECK_TICKS, runAsBuiltCheck } from "./trial";

// Clocks the per-branch clock composed on the processing unit sample (24 ticks; inserter: windows "start-end"), whose takers of one
// product compete: one that holds from every start, two that hold up to their long run and fail at a start phase
const CLOCKS: [string, Record<string, string>][] = [
    ["holds from every start", { "16": "0-0", "17": "0-0", "23": "0-0", "24": "0-0", "5": "5-5 13-13 21-21", "6": "6-6 14-14 22-22", "13": "5-5 13-13 21-21", "14": "5-5 13-13 21-21", "15": "5-5 13-13 21-21", "18": "6-6 14-14 22-22", "19": "6-6 14-14 22-22", "20": "6-6 14-14 22-22", "2": "20-23 0-5", "3": "4-4 12-12 20-20", "4": "4-4 12-12 20-20", "7": "4-4 12-12 20-20", "8": "4-4 12-12 20-20", "9": "20-23 0-5", "1": "21-23 0-13", "11": "21-23 0-6", "12": "21-23 0-6", "10": "21-23 0-13", "21": "21-23 0-6", "22": "21-23 0-6" }],
    ["fails at the start phase of tick 10", { "16": "0-0", "17": "0-0", "23": "0-0", "24": "0-0", "5": "4-4 12-12 20-20", "6": "4-4 12-12 20-20", "13": "4-4 12-12 20-20", "14": "4-4 12-12 20-20", "15": "4-4 12-12 20-20", "18": "4-4 12-12 20-20", "19": "4-4 12-12 20-20", "20": "4-4 12-12 20-20", "2": "20-23 0-13", "3": "4-4 12-12 20-20", "4": "4-4 12-12 20-20", "7": "4-4 12-12 20-20", "8": "4-4 12-12 20-20", "9": "20-23 0-13", "1": "12-23 0-5", "11": "12-23 0-5", "12": "12-23 0-5", "10": "12-23 0-5", "21": "12-23 0-5", "22": "12-23 0-5" }],
    ["fails at the start phase of tick 2", { "23": "0-0", "24": "0-0", "12": "12-21", "16": "0-0", "17": "0-0", "21": "12-21", "5": "5-5 13-13 21-21", "6": "6-6 14-14 22-22", "2": "20-23 0-5", "9": "4-13", "11": "12-21", "13": "4-4 12-12 20-20", "14": "4-4 12-12 20-20", "15": "4-4 12-12 20-20", "18": "4-4 12-12 20-20", "19": "4-4 12-12 20-20", "20": "4-4 12-12 20-20", "22": "12-21", "1": "12-23 0-4", "10": "12-23 0-4" }],
];

const windowsOf = (clock: Record<string, string>) => new Map(Object.entries(clock).map(([id, ranges]) => [`inserter:${id}`,
    ranges.split(" ").map(range => { const [start, end] = range.split("-").map(Number); return OpenRange.from(start, end); })]));

it.each(CLOCKS)("a clock-only check stopped after its long run and finished gives the check run through: %s", async (_, clock) => {
    const loaded = await loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    const config = { ...loaded, overrides: { ...loaded.overrides, derive_clock_windows: false, terminal_swing_count: 1, lcm: 1 } };
    const windows = windowsOf(clock);
    const through = runAsBuiltCheck(config, windows, 24, quiet);
    const to_long_run = runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, false,
        "loop-windows", {}, "long-run");
    // up to the long run it holds, with its wakeups counted and no start phase or other taker order run
    expect(to_long_run.check).toMatchObject({ holds: true, start_phases_checked: 1 });
    expect(to_long_run.check.taker_orders_checked).toBeUndefined();
    expect(to_long_run.check.wake_ups).toEqual(through.check.wake_ups);
    const finished = completedAsBuiltCheck(config, windows, 24, quiet, to_long_run);
    expect(finished.check).toEqual(through.check);
    expect(finished.check.taker_orders_checked).toBeGreaterThan(1);
    // the check it finished is left as it was
    expect(to_long_run.check.start_phases_checked).toBe(1);
}, 120_000);

it("a clock-only check that fails before its long run is the same stopped there or run through", async () => {
    const loaded = await loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    const config = { ...loaded, overrides: { ...loaded.overrides, derive_clock_windows: false, terminal_swing_count: 1, lcm: 1 } };
    const windows = windowsOf({ ...CLOCKS[0][1], "2": "0-0", "9": "0-0" });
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
/** What the unshifted long run judged (`clearJudgedClock`), which a failure from another start or taker order drops */
const JUDGED_CLOCK = ["clock_tick_at_first_judged", "first_judged_tick", "long_run_cycle_window_cycles", "long_run_limit", "long_run_proven", "start_up_shortfall"];
/** A value of a field the check copies from a run, known by identity */
const sentinel = <T>(name: string) => ({ sentinel: name }) as unknown as T;

async function processingUnit() {
    const loaded = await loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    return { ...loaded, overrides: { ...loaded.overrides, derive_clock_windows: false, terminal_swing_count: 1, lcm: 1 } };
}
const toLongRun = (config: Awaited<ReturnType<typeof processingUnit>>, clock: Record<string, string>) =>
    runAsBuiltCheck(config, windowsOf(clock), 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, false,
        "loop-windows", {}, "long-run");

describe.each([{ orbit: false }, { orbit: true }])("the fields a clock-only check writes, orbit judging $orbit", ({ orbit }) => {
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
    const stub = () => vi.stubEnv("CLOCK_ORBIT_JUDGING", orbit ? "1" : "0");
    // the long run's fields: orbit judging proves this one's repeat, which names its cycle and its start-up shortfall
    const LONG_RUN = ["actual_output_items", "clock_tick_at_first_judged", "counters", "first_judged_tick", "holds", "long_run_proven",
        "repeat_output_items", "repeat_window_cycles", "start_phases_checked", "wake_ups", ...orbit ? ["long_run_cycle_window_cycles", "start_up_shortfall"] : []].sort();

    it("a check that holds over its long run", async () => {
        stub();
        const { check } = toLongRun(await processingUnit(), CLOCKS[0][1]);
        expect(keysOf(check)).toEqual(LONG_RUN);
        expect(undefinedKeysOf(check)).toEqual(["repeat_output_items", "repeat_window_cycles"]);
        expect(check).toMatchObject({ holds: true, start_phases_checked: 1, long_run_proven: orbit });
    }, 120_000);

    it("a check handed a long run that held takes its fields over, its results taken out not", async () => {
        stub();
        const config = await processingUnit();
        const passed = toLongRun(config, CLOCKS[0][1]);
        const results_taken = sentinel<NonNullable<typeof passed.check.results_taken>>("results taken");
        const handed = runAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS,
            { run: { ...passed, check: { ...passed.check, results_taken } }, long_run_ticks: FREE_RUNNING_CHECK_TICKS }, false, "loop-windows", {}, "long-run");
        // the cycle of the long run is written as it is, undefined where the long run proved none
        expect(handed.check).toStrictEqual({ ...passed.check, long_run_cycle_window_cycles: passed.check.long_run_cycle_window_cycles });
        expect(keysOf(handed.check)).toEqual([...new Set([...LONG_RUN, "long_run_cycle_window_cycles"])].sort());
        expect(undefinedKeysOf(handed.check)).toEqual([...orbit ? [] : ["long_run_cycle_window_cycles"], "repeat_output_items", "repeat_window_cycles"]);
    }, 120_000);

    it("a check handed a long run without its stock takes its proof only under orbit judging, and its limit", async () => {
        stub();
        const config = await processingUnit();
        const passed = toLongRun(config, CLOCKS[0][1]);
        const handed = runAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS,
            { run: { ...passed, stock: undefined, check: { ...passed.check, long_run_proven: true, long_run_limit: "budget_cap" } },
                long_run_ticks: FREE_RUNNING_CHECK_TICKS }, false, "loop-windows", {}, "long-run");
        // the start-up shortfall is the long run's, with its stock or without
        expect(keysOf(handed.check)).toEqual(["actual_output_items", "holds", "long_run_limit", ...orbit ? ["long_run_proven"] : [],
            "repeat_output_items", "repeat_window_cycles", "start_phases_checked", ...orbit ? ["start_up_shortfall"] : []]);
        expect(handed.check).toMatchObject({ long_run_limit: "budget_cap", ...orbit && { long_run_proven: true } });
    }, 120_000);

    it("a check that fails from another start or taker order drops the repeat it had", async () => {
        stub();
        const config = await processingUnit();
        const to_long_run = toLongRun(config, CLOCKS[0][1]);
        // the repeat of the run that failed is written as it is, undefined where that run found none
        const repeated = { ...to_long_run, check: { ...to_long_run.check, repeat_window_cycles: 2, repeat_output_items: 64 } };
        const shifted = completedAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet, repeated).check;
        expect(shifted).toMatchObject({ holds: false, failed_start_offset: 18 });
        const original = planning.runBuild;
        vi.spyOn(planning, "runBuild").mockImplementation((prepared, options) => {
            const run = original(prepared, options);
            if (options?.competing_takers_order === undefined) return run;
            return { ...run, stability_check: { ...run.stability_check, holds: false, repeat_window_cycles: undefined, repeat_output_items: undefined } };
        });
        const ordered = completedAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet, repeated).check;
        expect(ordered.failed_taker_order).toBe("rotated by 1");
        for (const check of [shifted, ordered]) {
            expect(keysOf(check)).toEqual(expect.arrayContaining(["repeat_output_items", "repeat_window_cycles"]));
            expect(undefinedKeysOf(check)).toEqual(["repeat_output_items", "repeat_window_cycles"]);
        }
    }, 120_000);

    it("a check that fails its first span", async () => {
        stub();
        const zero = Object.fromEntries(Object.keys(CLOCKS[0][1]).map(id => [id, "0-0"]));
        const { check } = runAsBuiltCheck(await processingUnit(), windowsOf(zero), 24, quiet);
        expect(keysOf(check)).toEqual(["actual_output_items", "failed_start_offset", "first_check_failed", "holds", "repeat_output_items",
            "repeat_window_cycles", "start_phases_checked"]);
        expect(check).toMatchObject({ holds: false, first_check_failed: true, actual_output_items: 0, failed_start_offset: 0 });
    }, 120_000);

    it("a check that fails its first span keeps the full chests and shortfalls of that span", async () => {
        stub();
        const full_output_chests = sentinel<[]>("full chests"), export_shortfalls = sentinel<[]>("shortfalls");
        const original = planning.runBuild;
        vi.spyOn(planning, "runBuild").mockImplementation((prepared, options) => {
            const run = original(prepared, options);
            return { ...run, stability_check: { ...run.stability_check, full_output_chests, export_shortfalls } };
        });
        const zero = Object.fromEntries(Object.keys(CLOCKS[0][1]).map(id => [id, "0-0"]));
        const { check } = runAsBuiltCheck(await processingUnit(), windowsOf(zero), 24, quiet);
        expect(check.full_output_chests).toBe(full_output_chests);
        expect(check.export_shortfalls).toBe(export_shortfalls);
    }, 120_000);

    it("a check that fails its long run keeps what the long run judged", async () => {
        stub();
        const { check } = runAsBuiltCheck(await processingUnit(), windowsOf({ ...CLOCKS[0][1], "2": "0-0", "9": "0-0" }), 24, quiet);
        expect(keysOf(check)).toEqual(["actual_output_items", "clock_tick_at_first_judged", "counters", ...orbit ? ["export_shortfalls"] : [],
            "failed_start_offset", "first_judged_tick", "holds", ...orbit ? ["long_run_limit"] : [], "long_run_proven", "output_basis",
            "repeat_output_items", "repeat_window_cycles", "start_phases_checked", "target_production", "wake_ups"]);
        expect(undefinedKeysOf(check)).toEqual(["repeat_output_items", "repeat_window_cycles"]);
        expect(check).toMatchObject({ holds: false, failed_start_offset: 0, long_run_proven: false, output_basis: "long-run mean",
            target_production: { valid: false }, ...orbit && { long_run_limit: "no_repeat" } });
    }, 120_000);

    it("a check that fails at a start phase drops what its long run judged", async () => {
        stub();
        const config = await processingUnit();
        const to_long_run = toLongRun(config, CLOCKS[0][1]);
        expect(to_long_run.check).toMatchObject({ holds: true, long_run_proven: orbit });
        const { check } = runAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet);
        expect(keysOf(check)).toEqual(["actual_output_items", "competing_takers", "counters", "failed_start_offset", "holds", "output_basis",
            "repeat_output_items", "repeat_window_cycles", "start_phases_checked", "taker_orders_checked", "target_production", "wake_ups"]);
        expect(undefinedKeysOf(check)).toEqual(["repeat_output_items", "repeat_window_cycles"]);
        expect(check).toMatchObject({ holds: false, failed_start_offset: 18, start_phases_checked: 10, output_basis: "one period",
            target_production: { valid: false, shortfall: 4 } });
    }, 120_000);

    it("a check that fails at a start phase takes the fluid balance, full chests and shortfalls of that start", async () => {
        stub();
        const fluid_balance = sentinel<never>("fluid balance"), full_output_chests = sentinel<[]>("full chests"), export_shortfalls = sentinel<[]>("shortfalls");
        const config = await processingUnit();
        const to_long_run = toLongRun(config, CLOCKS[0][1]);
        // what follows the long run: the other taker orders' runs, which name their order, and the start phases' runs
        const original = planning.runBuild;
        vi.spyOn(planning, "runBuild").mockImplementation((prepared, options) => {
            const run = original(prepared, options);
            if (options?.competing_takers_order !== undefined) return run;
            return { ...run, stability_check: { ...run.stability_check, fluid_balance, full_output_chests, export_shortfalls } };
        });
        const { check } = completedAsBuiltCheck(config, windowsOf(CLOCKS[0][1]), 24, quiet, to_long_run);
        expect(check).toMatchObject({ holds: false, failed_start_offset: 18 });
        expect(check.fluid_balance).toBe(fluid_balance);
        expect(check.full_output_chests).toBe(full_output_chests);
        expect(check.export_shortfalls).toBe(export_shortfalls);
        expect(keysOf(check).filter(key => JUDGED_CLOCK.includes(key))).toEqual([]);
    }, 120_000);

    it("a check that fails under another taker order in its span drops what its long run judged and takes that span's fields", async () => {
        stub();
        const fluid_balance = sentinel<never>("fluid balance"), full_output_chests = sentinel<[]>("full chests"), export_shortfalls = sentinel<[]>("shortfalls");
        const original = planning.runBuild;
        vi.spyOn(planning, "runBuild").mockImplementation((prepared, options) => {
            const run = original(prepared, options);
            if (options?.competing_takers_order === undefined) return run;
            return { ...run, stability_check: { ...run.stability_check, holds: false, actual_output_items: 7, repeat_window_cycles: 3,
                repeat_output_items: 21, fluid_balance, full_output_chests, export_shortfalls } };
        });
        const { check } = runAsBuiltCheck(await processingUnit(), windowsOf(CLOCKS[0][1]), 24, quiet);
        // the fluid balance of the order's span is not the check's
        expect(keysOf(check)).toEqual(["actual_output_items", "competing_takers", "counters", "export_shortfalls", "failed_start_offset",
            "failed_taker_order", "full_output_chests", "holds", "repeat_output_items", "repeat_window_cycles", "start_phases_checked",
            "taker_orders_checked", "wake_ups"]);
        expect(check).toMatchObject({ holds: false, failed_taker_order: "rotated by 1", actual_output_items: 7, repeat_window_cycles: 3,
            repeat_output_items: 21, failed_start_offset: 0, taker_orders_checked: 2 });
        expect(check.full_output_chests).toBe(full_output_chests);
        expect(check.export_shortfalls).toBe(export_shortfalls);
    }, 120_000);

    it("a check that fails under another taker order in its long run drops its repeat", async () => {
        stub();
        const { check } = runAsBuiltCheck(await processingUnit(), windowsOf(CLOCKS[1][1]), 24, quiet);
        if (!orbit) {
            // without orbit judging this clock fails at a start phase before
            expect(check).toMatchObject({ holds: false, failed_start_offset: 4 });
            expect(check.failed_taker_order).toBeUndefined();
            return;
        }
        expect(keysOf(check)).toEqual(["actual_output_items", "competing_takers", "counters", "export_shortfalls", "failed_start_offset",
            "failed_taker_order", "holds", "output_basis", "repeat_output_items", "repeat_window_cycles", "start_phases_checked",
            "taker_orders_checked", "target_production", "wake_ups"]);
        expect(undefinedKeysOf(check)).toEqual(["repeat_output_items", "repeat_window_cycles"]);
        expect(check).toMatchObject({ holds: false, failed_taker_order: "rotated by 1", output_basis: "long-run mean", failed_start_offset: 0 });
    }, 120_000);
});
