import { type PlanningOverrides, withPlanningPeriod } from "../../../config/planning-period";
import { describe, expect, it } from "vitest";
import { config_paths } from "../../../config/config-paths";
import type { WindowCycleChoice } from "../../../data-types/build-plan";
import { loadConfigFromFile } from "../../../config/loader";
import { productionScienceSharedPickup } from "../../generate-blueprint-test-helpers";
import { planOfConfig, planOfSample } from "../../../../tests/crafting/plan/plan-test-helpers";
import { otherSwingCountsOffered, swingCountsListed } from "./window-cycles";
import { gearSetpoint } from "../../../../tests/configs/fractional-setpoint";
import { validateConfig } from "../validate-config";

/** A choice as [swings, listed as, window cycle ticks, kept or the rule that prunes it] */
const brief = (choice: WindowCycleChoice) => [choice.swings, choice.listed_as, "window_cycle_ticks" in choice ? choice.window_cycle_ticks : null,
    "kept" in choice ? "kept" : choice.pruned.rule];

describe("the output swing counts listed beside the main clock", () => {
    it("every lower count, and the higher ones up to the planned count plus 3, the farthest only as a multiple of the planned", () => {
        expect(swingCountsListed(4, 4, false, 160)).toEqual({ lower: [3, 2, 1], higher: [5, 6] });
        // backed off to 1 from 2: 2, 3, 4, and 5 is no multiple of 2
        expect(swingCountsListed(1, 2, false, 54)).toEqual({ lower: [], higher: [2, 3, 4] });
        expect(swingCountsListed(3, 3, false, 72)).toEqual({ lower: [2, 1], higher: [4, 5, 6] });
    });

    it("no higher count above a main period of 2,400 ticks, and no other count at all where the config forces one", () => {
        expect(swingCountsListed(4, 4, false, 2401)).toEqual({ lower: [3, 2, 1], higher: [] });
        expect(swingCountsListed(3, 3, true, 72)).toEqual({ lower: [], higher: [] });
    });

    it("no higher count more than 3 above the main clock's where the plan backed off", () => {
        // backed off to 3 from a plan of 38 (steel): 6 is 3 above and listed, 7 to 40 are not
        expect(swingCountsListed(3, 38, false, 886)).toEqual({ lower: [2, 1], higher: [4, 5, 6] });
        // backed off to 2 from 3 (iron bacteria): 6, a multiple of the planned count, is 4 above and not listed
        expect(swingCountsListed(2, 3, false, 91)).toEqual({ lower: [1], higher: [3, 4, 5] });
        expect(swingCountsListed(4, 6, false, 288)).toEqual({ lower: [3, 2, 1], higher: [5, 6, 7] });
    });

    it("3 above as a multiple of the planned count is listed; the cap adds no count the planned count leaves out", () => {
        // 6 is a multiple of the planned 3 and 3 above the main clock's
        expect(swingCountsListed(3, 3, false, 72)).toEqual({ lower: [2, 1], higher: [4, 5, 6] });
        // 4 is a multiple of the planned 2 and 3 above; 5 is neither
        expect(swingCountsListed(1, 2, false, 54)).toEqual({ lower: [], higher: [2, 3, 4] });
        // 7 is 3 above the main clock's but no multiple of the planned 4
        expect(swingCountsListed(4, 4, false, 160)).toEqual({ lower: [3, 2, 1], higher: [5, 6] });
    });

    it("every count below the main clock's stays, however far the plan backed off", () => {
        expect(swingCountsListed(10, 38, false, 600).lower).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
        expect(swingCountsListed(10, 38, false, 600).higher).toEqual([11, 12, 13]);
    });
});

describe("the output swing counts that get a clock of their own", () => {
    it("are the listed ones without 3 and 5, above and below the main clock's", () => {
        expect(swingCountsListed(2, 2, false, 480).higher).toEqual([3, 4]);
        expect(otherSwingCountsOffered(2, 2, false, 480)).toEqual({ lower: [1], higher: [4] });
        expect(otherSwingCountsOffered(7, 7, false, 2401)).toEqual({ lower: [6, 4, 2, 1], higher: [] });
        expect(otherSwingCountsOffered(7, 7, true, 480)).toEqual({ lower: [], higher: [] });
    });
});

describe("the main-period choices of a build", () => {
    it("military science: 4 swings of 160 ticks a cycle, every hand whole; the counts around it from today's cycle plan", async () => {
        const { plan } = await planOfSample(config_paths.MILITARY_SCIENCE_240);
        expect(plan.groups[0].window_cycles.map(brief)).toEqual([
            [4, "main", 160, "kept"],
            [5, "higher", 800, "kept"],
            [6, "higher", 480, "kept"],
            [3, "lower", 480, "kept"],
            [2, "lower", 160, "kept"],
            [1, "lower", 160, "kept"],
            [4, "fractional", 160, "kept"],
        ]);
    });

    it("pink science original plans 602 swings a cycle, 14,568,400 ticks a period: P-limit prunes it and every count down to 551, "
        + "and the main clock backs off to 550 swings, 242,000 ticks", async () => {
        const { plan } = await planOfSample(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED);
        const window_cycles = plan.groups[0].window_cycles;
        expect(window_cycles.slice(0, 3).map(brief)).toEqual([
            [602, "planned", 14_568_400, "P-limit"],
            [601, "backed-off", 14_544_200, "P-limit"],
            [600, "backed-off", 2_904_000, "P-limit"],
        ]);
        expect(window_cycles[0]).toMatchObject({ pruned: { rule: "P-limit", terms: { window_cycle_ticks: 14_568_400, limit_ticks: 500_000 } } });
        expect(window_cycles.filter(choice => choice.listed_as === "backed-off")).toHaveLength(51);
        expect(brief(window_cycles.find(choice => choice.listed_as === "main")!)).toEqual([550, "main", 242_000, "kept"]);
        expect(plan.composition!.over_limit_action).toMatchObject({ action: "swing-backoff", rule: "P-limit", terms: { requested_swings: 602 } });
        // no higher count above 2,400 ticks; the lower ones whose window cycle is over the limit are pruned too
        expect(window_cycles.filter(choice => choice.listed_as === "higher")).toEqual([]);
        expect(window_cycles.filter(choice => choice.listed_as === "lower")).toHaveLength(549);
    });

    it("an alternative's count whose cycle the cycle plan refuses is listed with its reason, as its run fails today", async () => {
        const { plan } = await planOfSample(config_paths.FLYING_ROBOT_FRAME_80);
        const fractional = plan.groups[0].window_cycles.find(choice => choice.listed_as === "fractional")!;
        expect(fractional).toMatchObject({ swings: null, fractional: true, pruned: { rule: "cycle-refused" } });
        expect("pruned" in fractional && fractional.pruned.rule === "cycle-refused" && fractional.pruned.terms.reason)
            .toMatch(/^Cannot satisfy fractional swing constraint/);
    });

    it("production science with one pickup for its two input items: whole swings are the main, and the fractional alternative is 3/2 swings a cycle", async () => {
        const { plan } = planOfConfig(productionScienceSharedPickup(await loadConfigFromFile(config_paths.PRODUCTION_SCIENCE_120_TWO_BELTS)));
        const [main, ...others] = plan.groups[0].window_cycles;
        expect(main).toMatchObject({ swings: 1, fractional: false, listed_as: "main" });
        expect(plan.composition!.listed_from).toEqual({ swings: 1, planned: 1, higher_up_to_ticks: 2400 });
        expect(others.map(choice => [choice.listed_as, choice.swings])).toEqual([["higher", 2], ["higher", 3], ["fractional", 1.5]]);
        expect(others[2]).toMatchObject({ swings_exact: { numerator: 3, denominator: 2 }, fractional: true, window_cycle_ticks: 336, kept: true });
    });
});

describe("the composition into the main period", () => {
    it("metallurgic science: 256/3 ticks a cycle and 25 cycles for whole hands, but a planner period of 5 sets 1280/3 ticks", async () => {
        const { plan } = planOfConfig(withPlanningPeriod(await loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45), 5));
        expect(plan.composition).toMatchObject({
            swings: 4,
            main_window_cycle: { exact: { numerator: 1280, denominator: 3 } },
            lcm_terms: { cycle_ticks: { numerator: 256, denominator: 3 }, group_cycles: [{ group: "group:1", cycles: 25 }], computed_lcm: 25,
                override_lcm: 5, effective_lcm: 5 },
            over_limit_action: { action: "none" },
        });
        // the planner period sets the group's window cycle too
        expect(plan.groups[0].window_cycles[0]).toMatchObject({ cycles: 5 });
    });
});


it("cancels a period denominator when composing the main window and refuses an oversized composition", () => {
    const config = gearSetpoint();
    config.overrides = { terminal_swing_count: 1, lcm: 4 } as PlanningOverrides;
    expect(planOfConfig(config).plan.composition?.main_window_cycle.exact).toEqual({ numerator: 105, denominator: 1 });
    const large = gearSetpoint({ numerator: 342857142857143, denominator: 150000000000000 });
    large.overrides = { terminal_swing_count: 1, lcm: 4 } as PlanningOverrides;
    expect(() => validateConfig(large)).toThrow(/precision|period.*exact/i);
});
