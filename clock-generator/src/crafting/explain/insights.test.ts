import { beforeAll, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockForConfig } from "../generate/generate-clock";
import { type BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { clockInsights } from "./insights";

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
