import { it } from "vitest";
import { blockedOutputClockCases, blockedOutputClockConfig } from "../../tests/game/builds/blocked-output-clock-fixtures";
import { expectWorkerParity } from "../../tests/crafting/tighten-worker-parity";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { withSearches } from "./generate-blueprint-test-helpers";

// The worker-parity cases of the tightening of the selected clock that tighten-verified-clock.generation.test.ts does not run: a file of
// its own so that the two files take about the same time
const blocked = blockedOutputClockCases().find(it => it.name === "blocked-output-turbo-stack-3")!;
const cases = [
    ["Region Layer", async () => withSearches(await loadConfigFromFile(ConfigPaths.UTILITY_SCIENCE_320_METERED_TAKERS))],
    ["planned whole tick", () => loadConfigFromFile(ConfigPaths.ELECTRIC_FURNACE_20)],
    ["late opening", () => loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT)],
    ["phase-shifted batch", async () => blockedOutputClockConfig(blocked)],
] as const;

it.each(cases)("matches stateless worker inputs to the CLI on %s", async (name, configOf) => {
    expectWorkerParity(name, await configOf());
}, 300_000);
