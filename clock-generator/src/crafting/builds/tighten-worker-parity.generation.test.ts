import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { advancedCircuitLine } from "../../../tests/configs/small-builds";
import { expectNarrowed } from "../../../tests/crafting/narrowed-clock";
import { blockedOutputClockCases, blockedOutputClockConfig } from "../../../tests/game/builds/blocked-output-clock-fixtures";
import { expectWorkerParity, type WorkerParity } from "../../../tests/crafting/tighten-worker-parity";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import { runTightenSelectedTask, tightenSelectedInputOf } from "../alternatives/alternatives-tasks";
import { quiet } from "../generate-blueprint-test-helpers";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

// The built engine calls this module through the CommonJS exports that Node caches.
const proposals = createRequire(__filename)("../../../dist/crafting/generate/tighten-verified-clock-proposals.js") as typeof import("../generate/tighten-verified-clock-proposals");

// The worker-parity cases of the tightening of the selected clock that tighten-verified-clock.generation.test.ts does not run. The
// Region Layer case (two groups of a foundry and two assemblers, with searches) shares the generation in region-layer.generation.test.ts rather than generating that config again here.
const blocked = blockedOutputClockCases().find(it => it.name === "blocked-output-turbo-stack-3")!;
const cases = [
    ["planned whole tick", () => loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST)],
    ["late opening", advancedCircuitLine],
    ["phase-shifted batch", async () => blockedOutputClockConfig(blocked)],
] as const;

/** The checks of a case on the CLI's own clocks before and after tightening, which the parity check has already made */
const narrowing: Partial<Record<(typeof cases)[number][0], (parity: WorkerParity, config: Config) => void>> = {
    // a clock planned on whole ticks is narrowed, and keeps its deciders and signals
    "planned whole tick": ({ untightened, after }) => {
        const selected = after.alternatives[after.selected_index];
        expect(selected.maker).toBe("planned-belt-slack");
        expectNarrowed(untightened, selected);
    },
    // the clock with late openings has fewer wake-ups than the narrowest one without them
    "late opening": ({ untightened, after }, config) => {
        const selected = after.alternatives[after.selected_index];
        expectNarrowed(untightened, selected);
        const original = proposals.withLateOpenings;
        const late = vi.spyOn(proposals, "withLateOpenings").mockImplementation(groups => original(groups, false));
        try {
            const without = runTightenSelectedTask(config, tightenSelectedInputOf(untightened)!, { logger: quiet })!.alternatives[0];
            expect(late).toHaveBeenCalled();
            expect(without.assessment.wake_ups_per_minute!).toBeLessThan(untightened.assessment.wake_ups_per_minute!);
            expect(selected.assessment.wake_ups_per_minute!).toBeLessThan(without.assessment.wake_ups_per_minute!);
        } finally {
            late.mockRestore();
        }
    },
};

it("checks Region Layer worker parity on the shared generation in region-layer.generation.test.ts", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "alternatives", "region-layer.generation.test.ts"), "utf8");
    expect(source).toContain("build = await twoFoundries();");
    expect(source).toMatch(/captureTightenSelectedInput\(\(\) =>\s+generateClockAlternatives\(withSearches\(build\),/);
    // the test as a plain it(): a skipped or commented-out test fails here too
    expect(source).toMatch(/\n {4}it\("matches stateless worker inputs to the CLI on Region Layer", \(\) => \{\n {8}expectWorkerParityOn\("Region Layer", withSearches\(build\), generated, tighten_input\);/);
});

it.each(cases)("matches stateless worker inputs to the CLI on %s", async (name, configOf) => {
    const config = await configOf();
    const parity = expectWorkerParity(name, config);
    narrowing[name]?.(parity, config);
}, 120_000);
