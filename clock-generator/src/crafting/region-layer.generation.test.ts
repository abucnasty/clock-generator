import { createRequire } from "module";
import path from "path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateClockAlternatives, planClockAlternatives, type ClockAlternativeContext, type ClockAlternativesResult } from "./generate-blueprint";
import { loadConfigFromFile } from "../config/loader";
import { ConfigPaths } from "../config/config-paths";
import type { Config } from "../config/schema";
import type { MakerLogEvent } from "./maker-log";
import { quiet } from "./generate-blueprint-test-helpers";
import type { BuildRegions } from "./graph/build-regions";
import type { RegionOrbit } from "./graph/regions";

/** The first orbit of a detection that is not refused */
const firstOrbitOf = (regions: BuildRegions | undefined): RegionOrbit | undefined =>
    regions?.orbits?.flatMap(it => it.kind === "orbit" ? [it.orbit] : [])[0];

// the generation tests run the engine from dist/ (vitest.config.ts): the finder is watched on the module the engine calls
const regions = createRequire(__filename)(path.join(__dirname, "..", "..", "dist", "crafting", "graph", "regions.js"));

/**
 * The utility science 320 build has two repeated machine groups about the cryogenic plant. The planner can clock
 * them together and keeps the per-branch clock when the lift needs more wake-ups.
 */
describe("the repeated groups of machines of a build", () => {
    afterEach(() => vi.unstubAllEnvs());
    let utility: Config;
    let finder: ReturnType<typeof vi.spyOn>;
    let found_at_tasks: number | undefined;
    let context: ClockAlternativeContext | undefined;
    let generated: ClockAlternativesResult;
    let found_in_generation: number;
    const events: MakerLogEvent[] = [];
    // the calls of the finder with the whole build (a cut group has fewer machines)
    const wholeCalls = () => finder.mock.calls.filter(([config]: [Config]) => config.machines.length === utility.machines.length).length;
    beforeAll(async () => {
        utility = await loadConfigFromFile(ConfigPaths.UTILITY_SCIENCE_320_METERED_TAKERS);
        finder = vi.spyOn(regions, "regionOrbitsOfConfig");
        planClockAlternatives(utility, { logger: quiet }, given => { found_at_tasks = wholeCalls(); context = given; });
        finder.mockClear();
        generated = generateClockAlternatives(utility, { logger: quiet, maker_log: event => { events.push(event); } });
        found_in_generation = wholeCalls();
        finder.mockRestore();
    });

    it("are found once, before the primary clock is planned, and reach every planner", () => {
        expect(found_at_tasks).toBe(1);
        expect(firstOrbitOf(context?.regions)?.anchor[0]).toBe("machine:4");
        expect(context?.regions?.copies_conversion).toBe("not-repeated");
        expect(found_in_generation).toBe(1);
    });

    it("offer a lifted clock and recommend the cheaper whole-build clock", () => {
        const selected = generated.alternatives[generated.selected_index];
        expect([selected.maker, selected.verdict]).toEqual(["per-branch", "stable"]);
        expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(966.667, 3);
        expect(selected.result.schedule.inserter_combinators).toHaveLength(9);
        const lifted = generated.alternatives.find(clock => clock.id === "round_robin_polling_metered_takers_region")!;
        expect([lifted.maker, lifted.verdict]).toEqual(["region-layer", "stable"]);
        expect(lifted.assessment.wake_ups_per_minute).toBeCloseTo(3603.472, 3);
        expect(lifted.result.region_layer).toMatchObject({ region: "machine:4/region:1" });
    });

    it("give the notice of joined groups on no clock: the groups are found", () => {
        expect(generated.alternatives.flatMap(it => it.insights).filter(it => it.id.startsWith("repeated-groups-joined"))).toEqual([]);
    });

    it("count the region step even when it gets no stagger proposal", () => {
        expect(events.filter(it => it.event === "region_stagger")).toEqual([]);
        const seconds = events.find(it => it.event === "seconds") as unknown as { makers: Record<string, number> };
        expect(seconds.makers["region-layer"]).toBeGreaterThan(0);
    });

    it("log the stagger proposals when the legacy warm-up finds a candidate to stagger", () => {
        vi.stubEnv("CLOCK_ORBIT_JUDGING", "0");
        const legacy: MakerLogEvent[] = [];
        generateClockAlternatives(utility, { logger: quiet, maker_log: event => { legacy.push(event); } });
        const proposals = legacy.filter(it => it.event === "region_stagger");
        expect(proposals).toContainEqual(expect.objectContaining({ outcome: "taken" }));
        for (const proposal of proposals) {
            expect(proposal).toMatchObject({ region: "machine:4/region:1", outcome: expect.stringMatching(/^(taken|retained|not_reached)$/) });
            if (proposal.outcome === "retained") expect(proposal.reason).toEqual(expect.any(String));
        }
    }, 300_000);
});
