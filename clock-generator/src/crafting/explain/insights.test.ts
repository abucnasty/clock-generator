import { beforeAll, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockForConfig } from "../generate/generate-clock";
import { type BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { clockInsights, deadlockRiskInsight, disturbanceTrialInsight } from "./insights";

let result: BlueprintGenerationResult;

beforeAll(async () => {
    const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    result = generateClockForConfig(config, { logger: quiet, verify_as_built: false });
});

it.each([
    { actual: 352, title: "This clock overproduces", why: "", explanation: "Use a clock marked Stable." },
    { actual: 320, title: "This clock underproduces", why: expect.stringContaining("so it is simulated"), explanation: expect.stringContaining("Use a clock marked Stable.") },
])("titles the unstable insight for $actual of 336 items", ({ actual, title, why, explanation }) => {
    const stability_check = {
        ...result.stability_check,
        holds: false,
        actual_output_items: 336,
        expected_output_items: 336,
        as_built: { holds: false, actual_output_items: actual, start_phases_checked: 1 },
    };
    const insight = clockInsights({ ...result, stability_check }, false, []).find(insight => insight.id === "unstable");

    expect(insight).toMatchObject({ title, what: expect.stringContaining(`moved ${actual} of 336 items`), why, explanation });
});

it("counts a fluid setpoint in fluid, in the unstable insight and in the one on a lost input", () => {
    const as_built = { holds: false, actual_output_items: 120, start_phases_checked: 1, repeat_window_cycles: 2, repeat_output_items: 250 };
    const plan = Object.assign(Object.create(Object.getPrototypeOf(result.output_cycle_plan)), result.output_cycle_plan, { fluid_per_cycle: 150 });
    const fluid = { ...result, output_cycle_plan: plan, stability_check: { ...result.stability_check, holds: false, expected_output_items: 150, as_built } };
    const what = clockInsights(fluid, false, []).find(insight => insight.id === "unstable")!.what;
    expect(what).toContain("moved 120 of 150 fluid");
    expect(what).toContain("250 of 300 fluid over them.");
    const lost = { survives: false, broken_by: ["steam stops arriving"], trials: [] } as unknown as Parameters<typeof disturbanceTrialInsight>[0];
    expect(disturbanceTrialInsight(lost, 150, "fluid").what).toContain("moves its 150 fluid every");
    expect(disturbanceTrialInsight(lost, 150).what).toContain("moves its 150 items every");
});

it("says of an inserter that holds a shared item that it takes nothing else, whatever it takes from", () => {
    expect(deadlockRiskInsight([]).why).toContain("While it holds it, it takes nothing else. If the machine then runs out");
});
