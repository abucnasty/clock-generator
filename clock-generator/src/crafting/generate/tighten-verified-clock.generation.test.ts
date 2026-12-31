import { createRequire } from "node:module";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { oneFoundry } from "../../../tests/configs/foundry-takers";
import { circuitWithSmallOutputHand } from "../../../tests/configs/small-builds";
import { readCommittedJson } from "../../../tests/committed-data.cjs";
import { expectNarrowed } from "../../../tests/crafting/narrowed-clock";
import { captureTightenSelectedInput, expectWorkerParity, expectWorkerParityOn } from "../../../tests/crafting/tighten-worker-parity";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { runTightenSelectedTask } from "../alternatives/alternatives-tasks";
import type { ClockAlternative, ClockAlternativesResult } from "../alternatives/alternatives-types";
import { quiet } from "../generate-blueprint-test-helpers";
import type { TightenSelectedInput } from "./tighten-selected-task";
import { MAX_TIGHTEN_CONFIRMS } from "./tighten-verified-clock-proposals";
import type { AsBuiltRun } from "../trial/trial-as-built";
import { disturbanceTrialOf } from "../trial/trial-long-run";
import { finishedClockOf } from "../trial/selected-clock-check";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

// The built engine calls these modules through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const pricing = requireBuilt("../../../dist/crafting/trial/priced-proof.js") as typeof import("../trial/priced-proof");
const proposals = requireBuilt("../../../dist/crafting/generate/tighten-verified-clock-proposals.js") as typeof import("./tighten-verified-clock-proposals");
const routing = requireBuilt("../../../dist/crafting/clock/enable-control-router.js") as typeof import("../clock/enable-control-router");
const checks = requireBuilt("../../../dist/crafting/trial/selected-clock-check.js") as typeof import("../trial/selected-clock-check");
const trials = requireBuilt("../../../dist/crafting/trial/trial.js") as typeof import("../trial/trial");
const trial_core = requireBuilt("../../../dist/crafting/trial/trial-core.js") as typeof import("../trial/trial-core");
const verification = requireBuilt("../../../dist/crafting/trial/trial-as-built.js") as typeof import("../trial/trial-as-built");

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
        config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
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

    it("goes on to the next clock where one falls short from some start, in a second tightening only", () => {
        const again = { ...input, checked_as: finishedClockOf(untightened)! };
        const asked: string[] = [];
        const answers: boolean[] = [];
        // No small build with a clock that passes the check of the selected clock and falls short from another start was found: 647 such
        // clocks on small gear builds held from every start. So the answer is given here. The check itself is tried on a clock that does
        // so in selected-clock-check.test.ts.
        const every = vi.spyOn(checks, "everyStartCheck").mockImplementation(() => clock => {
            asked.push(JSON.stringify(clock.clock_windows));
            return answers.shift() ?? true;
        });
        try {
            runTightenSelectedTask(config, input, options);
            expect(asked).toEqual([]);

            const shipped = (run: ReturnType<typeof runTightenSelectedTask>) => JSON.stringify((run!.merged_windows?.[0] ?? run!.alternatives[0]).result.clock_windows);
            const usual = shipped(runTightenSelectedTask(config, again, options));
            expect(asked.at(-1)).toBe(usual);

            asked.length = 0;
            answers.push(false);
            const next = runTightenSelectedTask(config, again, options);
            expect(new Set(asked).size).toBe(asked.length);
            if (next !== null) expect(shipped(next)).not.toBe(asked[0]);

            every.mockImplementation(() => () => false);
            expect(runTightenSelectedTask(config, again, options)).toBeNull();
        } finally {
            every.mockRestore();
        }
    });

    it("takes no step that the check of the selected clock gives no answer to, in a second tightening", () => {
        const check = vi.spyOn(checks, "checkFinishedClock").mockReturnValue({ answer: "none" });
        try {
            expect(runTightenSelectedTask(config, { ...input, checked_as: finishedClockOf(untightened)! }, options)).toBeNull();
            // the steps are refused before a clock is confirmed, so the check is asked with its own sample of starts only
            expect(check).toHaveBeenCalled();
            expect(check.mock.calls.every(args => args[4] === undefined)).toBe(true);
        } finally {
            check.mockRestore();
        }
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

// The windows with no wake-ups (circuits 1 to 8 and 241 to 248) do not recover: after a stop between two hands of cable the build stays at 8 of
// its 16 circuits in a window cycle. So the tightening keeps 7.5
it("matches stateless worker inputs to the CLI on a clock whose windows with no wake-ups do not recover", async () => {
    const config = await circuitWithSmallOutputHand();
    const { untightened, after } = expectWorkerParity("no recovery without wake-ups", config);
    const selected = after.alternatives[after.selected_index];
    expectNarrowed(untightened, selected);
    expect(selected.assessment.wake_ups_per_minute).toBe(7.5);
    const no_wake_ups = { ...selected.result.clock_windows, "inserter:4": [{ start: 1, end: 8 }, { start: 241, end: 248 }] };
    const cable = disturbanceTrialOf(config, no_wake_ups, 480, 16, quiet).losses.find(it => it.loss.kind === "supply" && it.loss.item.name === "copper-cable")!;
    expect(cable.trials.filter(it => !it.recovers).map(it => it.ends_in.slice(-2))).toEqual([[8, 8]]);
    expect(selected.description).toBe(untightened.description);
}, 60_000);

// ACCUMULATOR_320: a build where the second pass leaves fewer wakeups than the first. Its selected clock is the per-branch clock
// from Round-Robin Polling and the time division windows. The fixture is the input the tightening gets for it (`tightenSelectedInputOf`), so
// none of the three is made here. The build's job of the record makes them, tightens the clock and pins it
it("leaves fewer wakeups on the accumulator build with the second pass than with the first alone", async () => {
    const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
    const input = readCommittedJson<TightenSelectedInput>(path.join(__dirname, "../fixtures/accumulator-320-untightened-clock.json.zst"));
    expect(input.wake_ups).toBeGreaterThan(0);
    const wakeUpsOf = (run: ReturnType<typeof runTightenSelectedTask>) => run!.alternatives[0].assessment.wake_ups_per_minute;

    // the first pass alone: nothing is proposed from a clock it narrowed
    let first_pass: number | null;
    const propose = proposals.proposeTightenedWindows;
    const selected = JSON.stringify(input.clock_windows);
    let later_passes = 0;
    const firstOnly = vi.spyOn(proposals, "proposeTightenedWindows").mockImplementation((...args) => {
        if (JSON.stringify(args[0].selected.clock_windows) === selected) return propose(...args);
        later_passes++;
        return [];
    });
    try {
        first_pass = wakeUpsOf(runTightenSelectedTask(config, input, options));
        expect(first_pass).toBeGreaterThan(0);
        expect(first_pass).toBeLessThan(input.wake_ups);
        expect(later_passes).toBeGreaterThan(0);
    } finally {
        firstOnly.mockRestore();
    }

    const both = runTightenSelectedTask(config, input, options)!.alternatives[0];
    expect(both.verdict).toBe("stable");
    expect(both.assessment.wake_ups_per_minute).toBeCloseTo(44.444, 3);
    expect(both.assessment.wake_ups_per_minute).toBeLessThan(first_pass!);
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
