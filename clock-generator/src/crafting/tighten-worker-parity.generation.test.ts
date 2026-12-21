import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { blockedOutputClockCases, blockedOutputClockConfig } from "../../tests/game/builds/blocked-output-clock-fixtures";
import { expectWorkerParity, type WorkerParity } from "../../tests/crafting/tighten-worker-parity";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { tightenSelectedInputOf } from "./alternatives-tasks";
import { type ClockAlternative } from "./alternatives-types";
import { deciderGroupsOf } from "./installation";

// The worker-parity cases of the tightening of the selected clock that tighten-verified-clock.generation.test.ts does not run: a file of
// its own so that the two files take about the same time. The Region Layer case (Utility science 320 metered takers, with searches)
// shares the generation in region-layer.generation.test.ts rather than generating that config again here.
const blocked = blockedOutputClockCases().find(it => it.name === "blocked-output-turbo-stack-3")!;
const cases = [
    ["planned whole tick", () => loadConfigFromFile(config_paths.ELECTRIC_FURNACE_20)],
    ["late opening", () => loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT)],
    ["phase-shifted batch", async () => blockedOutputClockConfig(blocked)],
] as const;

const plannedOf = (clock: ClockAlternative) => {
    const input = tightenSelectedInputOf(clock)!;
    return deciderGroupsOf(input.clock_windows, input.wired_inserters, input.unplanned_inserter_clocks);
};

/** The checks of a case on the CLI's own clocks before and after tightening, which the parity check has already made */
const narrowing: Partial<Record<(typeof cases)[number][0], (parity: WorkerParity) => void>> = {
    // Processing Unit 80 narrows windows by a late opening and keeps the deciders and signals
    "late opening": ({ untightened, after }) => {
        const selected = after.alternatives[after.selected_index];
        expect(selected.verdict).toBe("stable");
        const wake_ups = selected.assessment.wake_ups_per_minute;
        expect(wake_ups).not.toBeNull();
        // below the strict safe ceiling of the M6 search
        expect(wake_ups!).toBeLessThan(1972.5);
        expect(plannedOf(selected)).toHaveLength(7);
        expect(plannedOf(untightened)).toHaveLength(7);
        expect(selected.deciders).toBe(untightened.deciders);
        expect(selected.assessment.signals_per_minute).toBe(1650);
        expect(untightened.assessment.signals_per_minute).toBe(1650);
    },
};

it("checks Region Layer worker parity on the shared generation in region-layer.generation.test.ts", () => {
    const source = fs.readFileSync(path.join(__dirname, "region-layer.generation.test.ts"), "utf8");
    expect(source).toContain("utility = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);");
    expect(source).toMatch(/captureTightenSelectedInput\(\(\) =>\s+generateClockAlternatives\(withSearches\(utility\),/);
    // the test as a plain it(): a skipped or commented-out test fails here too
    expect(source).toMatch(/\n {4}it\("matches stateless worker inputs to the CLI on Region Layer", \(\) => \{\n {8}expectWorkerParityOn\("Region Layer", withSearches\(utility\), generated, tighten_input\);/);
});

// late opening, the slowest case, takes 37 s on a desktop and up to 65 s on a loaded one; a GitHub runner takes 2.4 to 3.9 times as
// long (up to 253 s), so 600 s keeps each case under half its limit
it.each(cases)("matches stateless worker inputs to the CLI on %s", async (name, configOf) => {
    const parity = expectWorkerParity(name, await configOf());
    narrowing[name]?.(parity);
}, 600_000);
