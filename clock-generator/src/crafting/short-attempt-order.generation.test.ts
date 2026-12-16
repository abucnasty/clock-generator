import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { askingMembers } from "../../tests/core/core-backend";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import type { Config } from "../config";
import { generateClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";

type Step = "ordinary" | "holding ordinary" | "ordinary search done" | "short plan";

function recordOrder(config: Config) {
    const steps: Step[] = [];
    const generated = askingMembers({}, () => {}, () => generateClockAlternatives(config, {
        logger: quiet,
        on_clock_arrival: run => {
            for (const clock of run.alternatives) {
                if (clock.id === "short_period") continue;
                steps.push(clock.assessment.holds && clock.verdict !== "unstable" ? "holding ordinary" : "ordinary");
            }
        },
        on_progress: progress => {
            if (progress.step === "Done") steps.push("ordinary search done");
        },
    }), request => {
        if (request.options !== undefined) {
            const options = JSON.parse(request.options);
            if (options.plan === true && options.short_period === true) steps.push("short plan");
        }
        return false;
    });
    return { steps, generated };
}

it("waits for a holding ordinary clock when the first clock does not hold", async () => {
    const config = await loadConfigFromFile(ConfigPaths.PRODUCTION_SCIENCE_120_TWO_BELTS);
    const { steps } = recordOrder(config);

    expect(steps[0]).toBe("ordinary");
    expect(steps).toContain("short plan");
    expect(steps).toContain("holding ordinary");
    expect(steps.indexOf("short plan"), steps.join(", ")).toBeGreaterThan(steps.indexOf("holding ordinary"));
    expect(steps.indexOf("short plan")).toBeLessThan(steps.indexOf("ordinary search done"));
});

it("tries the short plan once after the ordinary search when no clock holds", async () => {
    const sample = await loadConfigFromFile(ConfigPaths.ACCUMULATOR_320);
    // One swing leaves a single prepare request per short attempt.
    const config = { ...sample, overrides: { ...sample.overrides, terminal_swing_count: 1 } };
    const requireBuilt = createRequire(__filename);
    const trials = requireBuilt("../../dist/crafting/trial.js") as typeof import("./trial");
    // Disallow holding listings while exercising the real search and short planner.
    const verdict = vi.spyOn(trials, "clockVerdictOf").mockImplementation(assessment => {
        assessment.holds = false;
        return "unstable";
    });
    try {
        const { steps, generated } = recordOrder(config);
        expect(generated.alternatives.length).toBeGreaterThan(0);
        expect(generated.alternatives.every(clock => !clock.assessment.holds)).toBe(true);
        expect(steps).toContain("ordinary");
        expect(steps).not.toContain("holding ordinary");
        expect(steps.filter(step => step === "short plan")).toHaveLength(1);
        expect(steps.slice(-2)).toEqual(["ordinary search done", "short plan"]);
    } finally {
        verdict.mockRestore();
    }
});
