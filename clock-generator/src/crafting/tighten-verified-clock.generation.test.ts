import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { expectWorkerParity } from "../../tests/crafting/tighten-worker-parity";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives } from "./alternatives";
import { tightenSelectedInputOf } from "./alternatives-tasks";
import { type ClockAlternative } from "./alternatives-types";
import { quiet } from "./generate-blueprint-test-helpers";
import { deciderGroupsOf } from "./installation";

// The built engine calls these modules through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const selected_tasks = requireBuilt("../../dist/crafting/tighten-selected-task.js") as typeof import("./tighten-selected-task");
const pricing = requireBuilt("../../dist/crafting/priced-proof.js") as typeof import("./priced-proof");

const options = { logger: quiet };
// The wake-ups, verdicts and loss trials of the samples as they are, after tightening, are the record's (clock-generator/record/config-*.json),
// and their other checks the per-job checks' (tests/game/builds/job-checks/samples.ts). The other worker-parity cases are in
// tighten-worker-parity.generation.test.ts.
const cases = [
    ["accumulator", () => loadConfigFromFile(config_paths.ACCUMULATOR_320)],
    ["Coordinated Sources", () => loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240)],
] as const;

it("prices the final selected clock once after tightening its windows", async () => {
    const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
    const suppress = vi.spyOn(selected_tasks, "tightenSelectedTaskOf").mockReturnValueOnce(null);
    const untightened = (() => {
        try {
            const result = generateClockAlternatives(config, options);
            return result.alternatives[result.selected_index];
        } finally {
            suppress.mockRestore();
        }
    })();
    const price = vi.spyOn(pricing, "priceClockLedger").mockReturnValue(undefined);
    try {
        const result = generateClockAlternatives(config, { ...options, prove_selected_clock: true });
        const selected = result.alternatives[result.selected_index];
        expect(selected.result.clock_windows).not.toEqual(untightened.result.clock_windows);
        expect(selected.assessment.wake_ups_per_minute).toBe(0);
        expect(selected.assessment.proof_ledger).toBeDefined();
        expect(price).toHaveBeenCalledOnce();
        expect(price.mock.calls[0][0]).toBe(selected.assessment.proof_ledger);
    } finally {
        price.mockRestore();
    }
}, 120_000);

it.each(cases)("matches stateless worker inputs to the CLI on %s", async (name, configOf) => {
    expectWorkerParity(name, await configOf());
}, 300_000);

it.each([
    ["per-window opening delay", config_paths.ROCKET_FUEL_60,
        (wake_ups: number) => expect(wake_ups).toBeLessThanOrEqual(509.063), 4, 402.1875],
] as const)("narrows windows by a %s and keeps the deciders and signals on %s", async (_kind, file, expectWakeUps, planned, signals) => {
    const config = await loadConfigFromFile(file);
    const suppress = vi.spyOn(selected_tasks, "tightenSelectedTaskOf").mockReturnValueOnce(null);
    const before = generateClockAlternatives(config, options);
    suppress.mockRestore();
    const after = generateClockAlternatives(config, options);
    const selected = after.alternatives[after.selected_index];
    const untightened = before.alternatives[before.selected_index];
    const plannedOf = (clock: ClockAlternative) => {
        const input = tightenSelectedInputOf(clock)!;
        return deciderGroupsOf(input.clock_windows, input.wired_inserters, input.unplanned_inserter_clocks);
    };
    expect(selected.verdict).toBe("stable");
    const wake_ups = selected.assessment.wake_ups_per_minute;
    expect(wake_ups).not.toBeNull();
    expectWakeUps(wake_ups!);
    expect(plannedOf(selected)).toHaveLength(planned);
    expect(plannedOf(untightened)).toHaveLength(planned);
    expect(selected.deciders).toBe(untightened.deciders);
    expect(selected.assessment.signals_per_minute).toBe(signals);
    expect(untightened.assessment.signals_per_minute).toBe(signals);
}, 300_000);
