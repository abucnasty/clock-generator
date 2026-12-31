import { createRequire } from "node:module";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { type ClockAlternativesResult } from "../alternatives/alternatives-types";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config/schema";
import { quiet, withSearches } from "../generate-blueprint-test-helpers";
import type { CutClock } from "../alternatives/region-layer";
import { shiftedWindows } from "../candidates/staggered-input-windows";
import { clockFromWindows } from "../plan/unclocked-run";
import { byRank } from "../search";
import { twoFoundries } from "../../../tests/configs/foundry-takers";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

// the generation tests run the engine from dist/ (vitest.config.ts): the lift is changed on the module the engine calls
const layer: typeof import("../alternatives/region-layer") = createRequire(__filename)("../../../dist/crafting/alternatives/region-layer.js");

const generate = (config: Config) => generateClockAlternatives(config, { logger: quiet });
const selectedOf = (generated: ClockAlternativesResult) => generated.alternatives[generated.selected_index];
const lifted = (generated: ClockAlternativesResult) => generated.alternatives.filter(it => it.maker === "region-layer");

describe("one group's clock on every repeated group of machines", () => {
    // The build's own clock is recommended where the group's best clock falls short on the whole build. A clock of the group that holds and
    // costs more is listed behind it.
    describe("where the group's best clock does not hold on the whole build", () => {
        let generated: ClockAlternativesResult;
        const holds: Record<string, boolean | undefined> = {};
        beforeAll(async () => {
            const lift = layer.liftedClockOf;
            // the group's recommended clock with two of the three turns of a taker: its assembler gets two thirds of the structures it needs
            const short = (clock: CutClock): CutClock => ({ ...clock, result: { ...clock.result,
                clock_windows: { ...clock.result.clock_windows, "inserter:5": clock.result.clock_windows["inserter:5"].slice(0, 2) } } });
            const spy = vi.spyOn(layer, "liftedClockOf").mockImplementation((whole, copies, region, clock, ...rest) => {
                const made = lift(whole, copies, region, clock.id === "coordinated_sources" ? short(clock) : clock, ...rest);
                holds[clock.id] = made?.result.stability_check.as_built?.holds;
                return made;
            });
            try {
                generated = generate(withSearches(await twoFoundries()));
            } finally {
                spy.mockRestore();
            }
        });

        it("leaves the build's own clock recommended", () => {
            expect(holds).toEqual({ coordinated_sources: false, round_robin_polling_metered_takers: true });
            expect(lifted(generated).map(it => it.id)).not.toContain("coordinated_sources_region");
            const selected = selectedOf(generated);
            expect([selected.id, selected.maker, selected.verdict]).toEqual(["coordinated_sources", "per-branch", "stable"]);
        });

        it("lists a clock of the group that holds and costs more behind it", () => {
            const selected = selectedOf(generated);
            const dearer = lifted(generated).filter(it => it.verdict === "stable");
            expect(dearer.map(it => it.id)).toEqual(["round_robin_polling_metered_takers_region"]);
            expect(dearer[0].assessment.wake_ups_per_minute!).toBeGreaterThan(selected.assessment.wake_ups_per_minute!);
            expect(byRank(selected.ranking, dearer[0].ranking)).toBeLessThan(0);
        });
    });

    it("moves the other group by the offset of the build's own clock where the groups take from one machine at once", async () => {
        const config = await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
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
        expect(spacing.explanation).toContain("The belt moves 14 tiles a period, so each hand lands on one of 14 tiles. With the inserters (1 and 2) that drop grenade as they stand (3 tiles apart), "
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
});
