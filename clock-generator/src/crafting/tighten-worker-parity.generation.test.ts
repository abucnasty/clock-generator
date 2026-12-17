import { expect, it } from "vitest";
import { blockedOutputClockCases, blockedOutputClockConfig } from "../../tests/game/builds/blocked-output-clock-fixtures";
import { expectWorkerParity, type WorkerParity } from "../../tests/crafting/tighten-worker-parity";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { tightenSelectedInputOf, type ClockAlternative } from "./alternatives";
import { withSearches } from "./generate-blueprint-test-helpers";
import { deciderGroupsOf } from "./tighten-verified-clock";

// The worker-parity cases of the tightening of the selected clock that tighten-verified-clock.generation.test.ts does not run: a file of
// its own so that the two files take about the same time
const blocked = blockedOutputClockCases().find(it => it.name === "blocked-output-turbo-stack-3")!;
const cases = [
    ["Region Layer", async () => withSearches(await loadConfigFromFile(ConfigPaths.UTILITY_SCIENCE_320_METERED_TAKERS))],
    ["planned whole tick", () => loadConfigFromFile(ConfigPaths.ELECTRIC_FURNACE_20)],
    ["late opening", () => loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT)],
    ["phase-shifted batch", async () => blockedOutputClockConfig(blocked)],
] as const;

const plannedOf = (clock: ClockAlternative) => {
    const input = tightenSelectedInputOf(clock)!;
    return deciderGroupsOf(input.clock_windows, input.wired_inserters, input.unplanned_inserter_clocks);
};

/** The checks of a case on the CLI's own clocks before and after tightening, which the parity check has already made */
const narrowing: Partial<Record<(typeof cases)[number][0], (parity: WorkerParity) => void>> = {
    // Processing Unit 80 narrows windows by a late opening and keeps the deciders and signals
    "late opening": ({ before, after }) => {
        const selected = after.alternatives[after.selected_index];
        const untightened = before.alternatives[before.selected_index];
        expect(selected.verdict).toBe("stable");
        const wakeUps = selected.assessment.wake_ups_per_minute;
        expect(wakeUps).not.toBeNull();
        // below the strict safe ceiling of the M6 search
        expect(wakeUps!).toBeLessThan(1972.5);
        expect(plannedOf(selected)).toHaveLength(7);
        expect(plannedOf(untightened)).toHaveLength(7);
        expect(selected.deciders).toBe(untightened.deciders);
        expect(selected.assessment.signals_per_minute).toBe(1650);
        expect(untightened.assessment.signals_per_minute).toBe(1650);
    },
};

it.each(cases)("matches stateless worker inputs to the CLI on %s", async (name, configOf) => {
    const parity = expectWorkerParity(name, await configOf());
    narrowing[name]?.(parity);
}, 300_000);
