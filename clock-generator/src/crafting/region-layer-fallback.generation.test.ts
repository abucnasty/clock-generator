import { resumeStaged } from "./staged";
import { describe, expect, it } from "vitest";
import { generateClockAlternatives } from "./alternatives";
import { type ClockAlternativesResult } from "./alternatives-types";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import type { Config } from "../config/schema";
import { quiet, withSearches } from "./generate-blueprint-test-helpers";
import { REGION_LAYER_LABEL } from "./region-layer-task";
import { regionOrbitsOfConfig } from "./graph/regions";
import { shiftedWindows } from "./candidates/staggered-input-windows";
import { clockFromWindows } from "./plan/unclocked-run";
import { byRank } from "./search";

const generate = (config: Config) => generateClockAlternatives(config, { logger: quiet });
const selectedOf = (generated: ClockAlternativesResult) => generated.alternatives[generated.selected_index];
const lifted = (generated: ClockAlternativesResult) => generated.alternatives.filter(it => it.maker === "region-layer");

describe("one group's clock on every repeated group of machines", () => {
    it("leaves the build's own clock recommended where no clock of the group holds on the whole build", async () => {
        // the utility science 320 build at the foundry and plant speeds the configuration was first read with
        const config = structuredClone(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS));
        config.machines.find(it => it.id === 3)!.crafting_speed = 185;
        config.machines.find(it => it.id === 4)!.crafting_speed = 148.7405;
        const generated = generate(withSearches(config));
        const selected = selectedOf(generated);
        expect([selected.id, selected.maker, selected.verdict]).toEqual(["coordinated_sources", "per-branch", "stable"]);
        expect(selected.assessment.wake_ups_per_minute).toBe(500);
        const tightened = selectedOf(resumeStaged(config, "optimize", { logger: quiet }).legacy);
        expect(tightened.id).toBe(selected.id);
        expect(Number(tightened.assessment.wake_ups_per_minute!.toFixed(2))).toBe(402.08);
        expect(selected.result.schedule.inserter_combinators.length).toBe(11);
        expect(lifted(generated).filter(it => it.verdict === "stable")).toEqual([]);
    });

    it("moves the other group by the offset of the build's own clock where the groups take from one machine at once", async () => {
        const config = await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
        const ordinary = generate(config);
        expect(ordinary.skipped_searches).toContain(REGION_LAYER_LABEL);
        expect(lifted(ordinary)).toEqual([]);
        const generated = generate(withSearches(config));
        const selected = selectedOf(generated);
        expect([selected.maker, selected.verdict]).toEqual(["region-layer", "stable"]);
        expect(selected.result.region_layer?.shift).toEqual({ "machine:3/region:2": -56 });
        expect(Number(selected.assessment.wake_ups_per_minute!.toFixed(2))).toBe(128.57);
        expect(selected.result.schedule.inserter_combinators.length).toBe(4);
        expect(selected.assessment.disturbance_trial?.recovered_after_window_cycles).toBe(2);
        // the drops onto the shared belt fit as they do on the build's own clock, and the lanes stay exactly full
        const spacing = selected.insights.find(it => it.id === "drop-spacing")!;
        expect(spacing.title).toBe("Drops onto the grenade belt fit between each other");
        expect(spacing.table?.rows).toEqual([["1 and 2", "14", "12", "14", "0", "0"], ["7 and 8", "14", "12", "14", "0", "0"]]);
        expect(spacing.explanation).toContain("The belt moves 14 tiles a window cycle, so each hand lands on one of 14 tiles. With the inserters (1 and 2) that drop grenade as they stand (3 tiles apart), "
            + "the copies fit 12, 16, 18, 20, 22 or 24 tiles apart; 13, 15, 17, 19, 23 or 25 apart only with a copy's inserters 7 tiles apart; 14 or 21 apart never. "
            + "The same holds at any of these spacings plus 14. Starting the inserter (inserter 2) that drops grenade 16, 32 or 48 ticks after the inserter (inserter 1) "
            + "that drops grenade also fits (a tile every 8 ticks).");
        expect(selected.insights.some(it => it.id === "lanes-exactly-full")).toBe(true);
        // with no shift, the same windows do not hold as built: both groups' plate arms take from the foundry at once
        const period = selected.result.simulation_duration.ticks;
        const unshifted = { ...selected.result.clock_windows };
        // the second group's drills and arms, and the foundry's plate arms into its assemblers
        for (const key of ["drill:3", "drill:4", "inserter:7", "inserter:8", "inserter:5", "inserter:6"]) if (unshifted[key] !== undefined) unshifted[key] = shiftedWindows(unshifted[key], 56, period);
        const on = { ...config, overrides: { ...config.overrides, terminal_swing_count: selected.result.used_terminal_swing_count, lcm: selected.result.used_lcm } };
        expect(clockFromWindows(on, unshifted, period, quiet).stability_check.as_built?.holds).toBe(false);
    });

    it("lists a clock of the group that holds on the whole build and costs more, and recommends the build's own", async () => {
        // chemical science 240 shared foundry: two lifted clocks hold as built and recover, and rank behind the build's
        // own Coordinated Sources clock (more signals a minute or slower recovery)
        const generated = generate(withSearches(await loadConfigFromFile(config_paths.CHEMICAL_SCIENCE_240_SHARED_FOUNDRY)));
        const selected = selectedOf(generated);
        expect(selected.maker).not.toBe("region-layer");
        const dearer = lifted(generated).filter(it => it.verdict === "stable");
        expect(dearer.length).toBeGreaterThan(0);
        for (const clock of dearer) {
            // as many wake-ups as the build's own clock (81.82 a minute), ranked behind it by signals or recovery
            expect(clock.assessment.wake_ups_per_minute!).toBeGreaterThanOrEqual(selected.assessment.wake_ups_per_minute!);
            expect(byRank(selected.ranking, clock.ranking)).toBeLessThan(0);
        }
    });

    it("is not tried on a build whose output belt names its output inserters among all copies", async () => {
        const config = await loadConfigFromFile(config_paths.MILITARY_SCIENCE_240);
        expect(config.output_belt).toBeDefined();
        expect(regionOrbitsOfConfig(config)?.some(it => it.kind === "orbit")).toBe(true);
        for (const options of [config, withSearches(config)]) {
            const generated = generate(options);
            expect(lifted(generated)).toEqual([]);
            expect(generated.skipped_searches).not.toContain(REGION_LAYER_LABEL);
        }
    });
});
