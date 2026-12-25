import { withPlanningPeriod } from "../../config/planning-period";
import { expect, it } from "vitest";
import { ConfigSchema } from "../../config/schema";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { recommendedForRegions, runRegionLayerTask } from "../alternatives/alternatives";
import { planClockAlternatives } from "../alternatives/alternatives-plan";
import { assertFeasible } from "../plan/feasibility/assert-feasible";
import { quiet } from "../generate-blueprint-test-helpers";
import { firstOrbitOf } from "../graph/build-regions";
import { combineClockAlternativeRuns } from "../search";

it("keeps whole-build candidates when equal arm counts give an infeasible shared-export cut", async () => {
    const build = structuredClone(await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT));
    const high = build.belts.find(belt => belt.id === 2)!;
    const low = structuredClone(high);
    low.id = 6;
    for (const lane of high.lanes) if ("consumption_per_second" in lane) lane.consumption_per_second = 36;
    for (const lane of low.lanes) if ("consumption_per_second" in lane) lane.consumption_per_second = 1;
    build.belts.push(low);
    for (const id of [16, 17]) {
        const arm = build.inserters.find(arm => arm.id === id)!;
        const second = structuredClone(arm);
        second.id = id + 9;
        second.sink.id = 6;
        second.position!.y += 1;
        if (id === 16) arm.stack_size = 4;
        else second.stack_size = 4;
        build.inserters.push(second);
    }
    // Fix the planning choices so this phase regression need not search for the primary clock's window cycle.
    build.overrides = { ...build.overrides, terminal_swing_count: 1, derive_clock_windows: false };
    const config = withPlanningPeriod(ConfigSchema.parse(build), 1);
    expect(() => assertFeasible(config)).not.toThrow();
    // Exercise the real primary planner and the same region phase entry used by generation and the worker.
    // The prior independent searches are unnecessary to decide whether this optional cut can be planned.
    const plan = planClockAlternatives(config, { logger: quiet });
    expect(firstOrbitOf(plan.context.regions!)?.shared_lanes).toEqual(["belt:2/lane:1", "belt:6/lane:1"]);
    const before = combineClockAlternativeRuns([plan.primary], clock => clock.ranking);
    expect(before.alternatives.length).toBeGreaterThan(0);
    const selected = before.alternatives[before.selected_index];
    const region = runRegionLayerTask(config, { regions: plan.context.regions!, recommended: recommendedForRegions(selected) }, { logger: quiet });
    expect(region).toBeNull();
    const after = combineClockAlternativeRuns([plan.primary, region], clock => clock.ranking);
    expect(after.alternatives).toEqual(before.alternatives);
    expect(after.alternatives[after.selected_index]).toBe(selected);
}, 30_000);
