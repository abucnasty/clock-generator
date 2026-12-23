import { createRequire } from "node:module";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { oneFoundry } from "../../tests/configs/foundry-takers";
import { circuitWithSmallOutputHand } from "../../tests/configs/small-builds";
import { expectNarrowed } from "../../tests/crafting/narrowed-clock";
import { captureTightenSelectedInput, expectWorkerParity, expectWorkerParityOn } from "../../tests/crafting/tighten-worker-parity";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import type { Config } from "../config/schema";
import { generateClockAlternatives } from "./alternatives";
import { runTightenSelectedTask } from "./alternatives-tasks";
import type { ClockAlternative, ClockAlternativesResult } from "./alternatives-types";
import { quiet } from "./generate-blueprint-test-helpers";
import type { TightenSelectedInput } from "./tighten-selected-task";
import { MAX_TIGHTEN_CONFIRMS } from "./tighten-verified-clock-proposals";
import type { AsBuiltRun } from "./trial-as-built";

// The built engine calls these modules through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const pricing = requireBuilt("../../dist/crafting/priced-proof.js") as typeof import("./priced-proof");
const routing = requireBuilt("../../dist/crafting/enable-control-router.js") as typeof import("./enable-control-router");
const trials = requireBuilt("../../dist/crafting/trial.js") as typeof import("./trial");
const trial_core = requireBuilt("../../dist/crafting/trial-core.js") as typeof import("./trial-core");
const verification = requireBuilt("../../dist/crafting/trial-as-built.js") as typeof import("./trial-as-built");

const options = { logger: quiet };
// The wake-ups, verdicts and loss trials of the samples as they are, after tightening, are the record's (clock-generator/record/config-*.json),
// and their other checks the per-job checks' (tests/game/builds/job-checks/samples.ts). The other worker-parity cases are in
// tighten-worker-parity.generation.test.ts.

describe("tightening of a selected Coordinated Sources clock", () => {
    let config: Config;
    let after: ClockAlternativesResult;
    let selected: ClockAlternative;
    let untightened: ClockAlternative;
    let input: TightenSelectedInput;
    let priced: Parameters<typeof pricing.priceClockLedger>[];

    beforeAll(async () => {
        config = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END);
        const price = vi.spyOn(pricing, "priceClockLedger").mockReturnValue(undefined);
        try {
            const captured = captureTightenSelectedInput(() => generateClockAlternatives(config, { ...options, prove_selected_clock: true }));
            after = captured.result;
            untightened = captured.untightened!;
            input = captured.input!;
            priced = [...price.mock.calls];
        } finally {
            price.mockRestore();
        }
        selected = after.alternatives[after.selected_index];
    }, 60_000);

    it("matches stateless worker inputs to the CLI and keeps the deciders and signals", () => {
        expect(selected.maker).toBe("per-branch");
        expectNarrowed(untightened, selected);
        expectWorkerParityOn("Coordinated Sources", config, after, input);
    });

    it("prices the final selected clock once after tightening its windows", () => {
        expect(selected.result.clock_windows).not.toEqual(untightened.result.clock_windows);
        expect(selected.assessment.proof_ledger).toBeDefined();
        expect(priced).toHaveLength(1);
        expect(priced[0][0]).toBe(selected.assessment.proof_ledger);
    });

    it("keeps the clock where the narrowed one fails a check", () => {
        const check = verification.verifiedCheck;
        const reject = vi.spyOn(verification, "verifiedCheck").mockImplementation((...args) => {
            const checked = Reflect.apply(check, undefined, args) as AsBuiltRun;
            return args[5] !== trial_core.FULL_CHECK_START_PHASES || checked === null ? checked
                : { ...checked, check: { ...checked.check, holds: false } };
        });
        try {
            expect(runTightenSelectedTask(config, input, options), "confirmation refused").toBeNull();
            const refused = reject.mock.calls.filter(args => args[5] === trial_core.FULL_CHECK_START_PHASES);
            expect(refused.length).toBeGreaterThan(0);
            // two passes, without late openings and with them
            expect(refused.length).toBeLessThanOrEqual(2 * 2 * MAX_TIGHTEN_CONFIRMS);
        } finally {
            reject.mockRestore();
        }

        const proof = vi.spyOn(verification, "verifiedCheck").mockImplementation((...args) => {
            const checked = Reflect.apply(check, undefined, args) as AsBuiltRun;
            if (checked === null || (args[5] !== 1 && args[5] !== trial_core.FULL_CHECK_START_PHASES)) return checked;
            return { ...checked, check: { ...checked.check, long_run_proven: args[5] === 1 } };
        });
        try {
            expect(runTightenSelectedTask(config, input, options), "long run no longer proven").toBeNull();
            expect(proof.mock.calls.some(args => args[5] === trial_core.FULL_CHECK_START_PHASES)).toBe(true);
        } finally {
            proof.mockRestore();
        }

        const loss = vi.spyOn(trials, "disturbanceTrialVerdictOf").mockReturnValue({ disturbance_trial: null });
        try {
            expect(runTightenSelectedTask(config, input, options), "no loss trial").toBeNull();
            expect(loss).toHaveBeenCalled();
        } finally {
            loss.mockRestore();
        }

        const routes = vi.spyOn(routing, "entityRoutesOf").mockImplementation(() => {
            throw new routing.EntityRouteError("The narrowed clock cannot be routed.");
        });
        try {
            expect(runTightenSelectedTask(config, input, options), "no route").toBeNull();
            expect(routes).toHaveBeenCalled();
        } finally {
            routes.mockRestore();
        }
    });
});

it("matches stateless worker inputs to the CLI on a clock tightened to no wake-ups", async () => {
    const { untightened, after } = expectWorkerParity("no wake-ups", await circuitWithSmallOutputHand());
    const selected = after.alternatives[after.selected_index];
    expectNarrowed(untightened, selected);
    expect(selected.assessment.wake_ups_per_minute).toBe(0);
    expect(selected.description).toBe(untightened.description);
}, 60_000);

it("narrows windows by a per-window opening delay and keeps the deciders and signals", async () => {
    const { untightened, after } = expectWorkerParity("per-window opening delay",
        await oneFoundry({ takers: 3, foundry_speed: 100, assembler_speed: 85 }));
    const selected = after.alternatives[after.selected_index];
    expectNarrowed(untightened, selected);
    // 120 without the delays of single windows, and 150 where a cut may split the inserters of one decider
    expect(selected.assessment.wake_ups_per_minute!).toBeLessThanOrEqual(110);
    // some inserter has one window that opens later while another of its windows opens as before
    const opensAt = (ranges: readonly { start: number }[]) => ranges.map(range => range.start);
    const delayed = Object.entries(untightened.result.clock_windows).filter(([id, ranges]) => {
        const starts = opensAt(selected.result.clock_windows[id]);
        const before = opensAt(ranges);
        return starts.length === before.length && starts.some((start, i) => start > before[i]) && starts.some((start, i) => start === before[i]);
    });
    expect(delayed.length).toBeGreaterThan(0);
}, 60_000);
