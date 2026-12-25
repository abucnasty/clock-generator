import {readFileSync} from "node:fs";
import path from "node:path";
import {afterEach, expect, test, vi} from "vitest";
import {parseConfig} from "../../config/loader";
import {OpenRange} from "../../data-types";
import * as phases from "./phase-crossings";
import * as planningBuild from "./unclocked-run-build";
import * as planningHelpers from "./unclocked-run-helpers";
import * as target from "../assessment";
import { exhaustiveCrossingKey } from "../trial/trial";
import { exhaustiveStartPhases } from "../trial/trial-start-phases";
import { runAsBuiltCheck } from "../trial/trial-as-built";
import {quiet} from "../generate-blueprint-test-helpers";

const fixture = JSON.parse(readFileSync(path.join(__dirname, "..", "fixtures/imp-sampled-output.json"), "utf8"));
/** The archived config with the infinite ends of its sulfur and coal lanes stated (belts 1 and 3); the file keeps its archived bytes */
function archivedConfig(): unknown {
    const config = structuredClone(fixture.config) as { belts: { id: number; lanes: { lane_end?: { kind: string } }[] }[] };
    for (const belt of config.belts) if (belt.id === 1 || belt.id === 3) belt.lanes[0].lane_end = { kind: "infinite" };
    return config;
}
const window_cycle_ticks = 96;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

// Synthetic phase measurements exercise the actual exhaustive acceptance/orbit paths. These tick counters and
// state keys deliberately isolate policy; they are not a native trajectory or a simulator-mechanics calibration.
async function measuredPhases(stride: number, bins: number[], cap: boolean, as_built = false) {
    const sample = await parseConfig(JSON.stringify(archivedConfig()));
    const config = {...sample, overrides: {...sample.overrides, lcm: 1, terminal_swing_count: 1}};
    const windows = new Map<string, OpenRange[]>(Object.entries(fixture.clock_windows as Record<string, {start: number; end: number}[]>)
        .map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    vi.spyOn(planningHelpers, "provenRepeatBin").mockReturnValue({ticks: window_cycle_ticks * stride, window_cycles: stride});
    vi.spyOn(phases, "phaseCrossings").mockImplementation((_config, _swings, start, bin, limit, _ids, exports) => {
        let dropped = 0;
        return Array.from({length: limit + 1}, (_, crossing) => {
            if (crossing) dropped += start === 0 ? 16 * stride : bins[(crossing - 1) % bins.length];
            const tick = start + crossing * bin;
            const state = start === 0 ? "valid unshifted orbit" : cap ? `unresolved ${start}:${crossing}` : `other orbit:${crossing % bins.length}`;
            return {tick, key: exhaustiveCrossingKey(state, tick), dropped, exports: exports.map(() => 0)};
        });
    });
    if (as_built) {
        vi.stubEnv("CLOCK_PROOF_PHASES", "1");
        const build = planningBuild.runBuild;
        vi.spyOn(planningBuild, "runBuild").mockImplementation((prepared, options) => {
            const run = build(prepared, options);
            // Establish a successful default two-period measurement that a different phase must replace.
            return {...run, stability_check: {...run.stability_check, holds: true,
                actual_output_items: 16, repeat_window_cycles: 2, repeat_output_items: 32}};
        });
        return runAsBuiltCheck(config, windows, window_cycle_ticks, quiet, 1, undefined, 1).check;
    }
    return exhaustiveStartPhases(config, windows, window_cycle_ticks, quiet)!;
}

test.each([
    {stride: 1, bins: [15], mean: 15},
    {stride: 2, bins: [31], mean: 15.5},
])("rejects a proven under-target phase and never reuses it (stride=$stride)", async ({stride, bins, mean}) => {
    const outcome = await measuredPhases(stride, bins, false);
    expect(outcome).toMatchObject({holds: false, phases_checked: 2, failed_start_offset: 1,
        failed_output_items: mean, proven: true, merged_phases: 0,
        failed_target_production: {valid: false, shortfall: 1, output_items_per_window_cycle: mean, evidence: "repeating-cycle"}});
});

test("rejects an unresolved cap sample's exact31/32 total without rounding15.5 to16", async () => {
    const outcome = await measuredPhases(2, [31], true);
    expect(outcome).toMatchObject({holds: false, failed_start_offset: 1, failed_output_items: 15.5,
        proven: false, unresolved_phases: 1,
        failed_target_production: {valid: false, shortfall: 1, output_items_per_window_cycle: 15.5, evidence: "sample"}});
});

test("keeps the complete15+17 repeat valid at mean16 and reuses only its proven valid orbit", async () => {
    const assessment = vi.spyOn(target, "assessTargetProduction");
    const outcome = await measuredPhases(1, [15, 17], false);
    expect(outcome).toMatchObject({holds: true, phases_checked: window_cycle_ticks, proven: true, merged_phases: window_cycle_ticks - 2});
    expect(assessment).toHaveBeenCalledWith({total: 32, expected_total: 32, output_items_per_window_cycle: 16}, true);
});

test.each([false, true])("an exhaustive failed measurement clears the unrelated default repeat (cap=%s)", async cap => {
    const check = await measuredPhases(2, [31], cap, true);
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
