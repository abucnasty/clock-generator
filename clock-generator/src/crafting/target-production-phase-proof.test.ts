import {readFileSync} from "node:fs";
import path from "node:path";
import {afterEach, expect, test, vi} from "vitest";
import {parseConfig} from "../config/loader";
import {OpenRange} from "../data-types";
import * as phases from "./plan/phase-crossings";
import * as planning from "./plan/unclocked-run";
import {exhaustiveStartPhases, runAsBuiltCheck, type ExhaustiveStartPhasesOutcome} from "./trial";
import {quiet} from "./generate-blueprint-test-helpers";

const fixture = JSON.parse(readFileSync(path.join(__dirname, "fixtures/imp-sampled-output.json"), "utf8"));
/** The archived config with the infinite ends of its sulfur and coal lanes stated (belts 1 and 3); the file keeps its archived bytes */
function archivedConfig(): unknown {
    const config = structuredClone(fixture.config) as { belts: { id: number; lanes: { lane_end?: { kind: string } }[] }[] };
    for (const belt of config.belts) if (belt.id === 1 || belt.id === 3) belt.lanes[0].lane_end = { kind: "infinite" };
    return config;
}
const window_cycle_ticks = 96;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

// Native tests exercise output acceptance. These replies exercise the generator's use of the measurement.
async function measuredPhases(stride: number, outcome: ExhaustiveStartPhasesOutcome, asBuilt = false) {
    const sample = await parseConfig(JSON.stringify(archivedConfig()));
    const config = {...sample, overrides: {...sample.overrides, lcm: 1, terminal_swing_count: 1}};
    const windows = new Map<string, OpenRange[]>(Object.entries(fixture.clock_windows as Record<string, {start: number; end: number}[]>)
        .map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    vi.spyOn(planning, "provenRepeatBin").mockReturnValue({ticks: window_cycle_ticks * stride, window_cycles: stride});
    const merger = vi.spyOn(phases, "mergeStartPhases").mockReturnValue(outcome);
    if (asBuilt) {
        vi.stubEnv("CLOCK_PROOF_PHASES", "1");
        const build = planning.runBuild;
        vi.spyOn(planning, "runBuild").mockImplementation((prepared, options) => {
            const run = build(prepared, options);
            // Establish a successful default two-period measurement that a different phase must replace.
            return {...run, stability_check: {...run.stability_check, holds: true,
                actual_output_items: 16, repeat_window_cycles: 2, repeat_output_items: 32}};
        });
        return runAsBuiltCheck(config, windows, window_cycle_ticks, quiet, 1, undefined, 1).check;
    }
    const proof = exhaustiveStartPhases(config, windows, window_cycle_ticks, quiet);
    expect(merger).toHaveBeenCalledWith(expect.anything(), {}, expect.objectContaining({
        counter_ticks: window_cycle_ticks, bin_ticks: window_cycle_ticks * stride,
        can_merge: stride === 1, expected_per_bin: 16 * stride, tolerance: stride, stride_window_cycles: stride,
    }), false);
    return proof;
}

test.each([1, 2])("passes the target and tolerance to the proof at stride %s", async stride => {
    const outcome: ExhaustiveStartPhasesOutcome = {holds: true, phases_checked: window_cycle_ticks,
        proven: false, merged_phases: 0, unresolved_phases: 1, ticks: 1000};
    expect(await measuredPhases(stride, outcome)).toEqual(outcome);
});

test.each([false, true])("an exhaustive failed measurement clears the unrelated default repeat (cap=%s)", async cap => {
    const check = await measuredPhases(2, {
        holds: false, phases_checked: 2, failed_start_offset: 1, failed_output_items: 15.5,
        failed_target_production: {valid: false, shortfall: 1, output_items_per_window_cycle: 15.5, evidence: cap ? "sample" : "repeating-cycle"},
        failed_output_basis: "long-run mean", proven: !cap, unresolved_phases: cap ? 1 : 0, merged_phases: 0, ticks: 1000,
    }, true);
    expect(check).toMatchObject({holds: false, actual_output_items: 15.5,
        target_production: {valid: false, shortfall: 1, output_items_per_window_cycle: 15.5,
            evidence: cap ? "sample" : "repeating-cycle"}});
    expect(check).not.toHaveProperty("repeat_window_cycles");
    expect(check).not.toHaveProperty("repeat_output_items");
});

test("checks all clock starts of the archived build against its pre-removal result", async () => {
    const sample = await parseConfig(JSON.stringify(archivedConfig()));
    const config = {...sample, overrides: {...sample.overrides, lcm: 1, terminal_swing_count: 1}};
    const windows = new Map<string, OpenRange[]>(Object.entries(fixture.clock_windows as Record<string, {start: number; end: number}[]>)
        .map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    const result = exhaustiveStartPhases(config, windows, 96, quiet);
    expect(result).toEqual({"holds":true,"phases_checked":96,"proven":false,"unresolved_phases":96,"merged_phases":0,"ticks":446928});
});
