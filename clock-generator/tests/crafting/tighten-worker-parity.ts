// The worker-parity check of the tightening of the selected clock (tighten-verified-clock.ts): the stateless worker task, given the
// inputs the CLI hands it, makes the clock the CLI selects. Shared by tighten-verified-clock and tighten-worker-parity
// (*.generation.test.ts), which split its cases between them so that each file takes about half the time.
import { createRequire } from "node:module";
import { expect, vi } from "vitest";
import type { Config } from "../../src/config/schema";
import { generateClockAlternatives, runTightenSelectedTask, tightenSelectedInputOf, type ClockAlternativesResult } from "../../src/crafting/alternatives";
import { quiet } from "../../src/crafting/generate-blueprint-test-helpers";
import { tightenSelectedTaskOf } from "../../src/crafting/tighten-selected-task";
import { MAX_TIGHTEN_CONFIRMS, MAX_TIGHTEN_PASSES } from "../../src/crafting/tighten-verified-clock";
import type { AsBuiltRun } from "../../src/crafting/trial";

// The built engine calls these modules through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const routing = requireBuilt("../../dist/crafting/enable-control-router.js") as typeof import("../../src/crafting/enable-control-router");
const selectedTasks = requireBuilt("../../dist/crafting/tighten-selected-task.js") as typeof import("../../src/crafting/tighten-selected-task");
const trials = requireBuilt("../../dist/crafting/trial.js") as typeof import("../../src/crafting/trial");

const options = { logger: quiet };

/** The CLI's results on the config: before (its tightening of the selected clock suppressed once) and after */
export interface WorkerParity {
    before: ClockAlternativesResult;
    after: ClockAlternativesResult;
}

/**
 * Checks that the worker task matches the CLI on the config; on "accumulator" also that it refuses a narrowed clock that fails a
 * check. Returns the two CLI results it compared, so that a case can check them further without generating them again.
 */
export function expectWorkerParity(name: string, config: Config): WorkerParity {
    const suppress = vi.spyOn(selectedTasks, "tightenSelectedTaskOf").mockReturnValueOnce(null);
    let before: ClockAlternativesResult;
    try {
        before = generateClockAlternatives(config, options);
    } finally {
        suppress.mockRestore();
    }
    const selected = before.alternatives[before.selected_index];
    if (name === "Region Layer") expect(selected.maker).toBe("region-layer");
    const task = tightenSelectedTaskOf({ tightenInput: tightenSelectedInputOf(selected) })!;
    const checks = vi.spyOn(trials, "runAsBuiltCheck");
    let replacement: ReturnType<typeof runTightenSelectedTask>;
    let confirmed: Parameters<typeof trials.runAsBuiltCheck>[];
    let captures: Parameters<typeof trials.runAsBuiltCheck>[];
    try {
        replacement = runTightenSelectedTask(config, JSON.parse(JSON.stringify(task.input)), options);
    } finally {
        // read before the spy is restored, which clears its calls
        confirmed = checks.mock.calls.filter(it => it[4] === trials.FULL_CHECK_START_PHASES);
        captures = checks.mock.calls.filter(it => it.at(-1) === "long-run");
        checks.mockRestore();
    }
    // a clock with late openings runs its passes twice, without them and with them, each pass with its own limit
    expect(confirmed.length).toBeLessThanOrEqual(2 * MAX_TIGHTEN_CONFIRMS * MAX_TIGHTEN_PASSES);
    expect(confirmed.every(it => it[7] === undefined)).toBe(true);
    // the second pass reads the stock of the first pass's confirmation
    expect(captures.length).toBeLessThanOrEqual(1);
    const worker = replacement?.alternatives[0] ?? selected;
    const after = generateClockAlternatives(config, options);
    expect(after.alternatives[after.selected_index]).toMatchObject({
        id: worker.id, assessment: { wake_ups_per_minute: worker.assessment.wake_ups_per_minute },
        result: { clock_windows: worker.result.clock_windows },
    });
    if (name === "accumulator") {
        // the first pass narrows, the second reaches no wake-ups
        expect(confirmed).toHaveLength(MAX_TIGHTEN_PASSES);
        expect(captures).toHaveLength(1);
        expect(worker.assessment.wake_ups_per_minute).toBe(0);
        expect(worker.description).toBe(selected.description);

        const check = trials.runAsBuiltCheck;
        const reject = vi.spyOn(trials, "runAsBuiltCheck").mockImplementation((...args) => {
            const checked = Reflect.apply(check, undefined, args) as AsBuiltRun;
            return args[4] !== trials.FULL_CHECK_START_PHASES || checked === null ? checked
                : { ...checked, check: { ...checked.check, holds: false } };
        });
        try {
            expect(runTightenSelectedTask(config, task.input, options)).toBeNull();
            const refused = reject.mock.calls.filter(args => args[4] === trials.FULL_CHECK_START_PHASES);
            expect(refused.length).toBeGreaterThan(0);
            expect(refused.length).toBeLessThanOrEqual(2 * MAX_TIGHTEN_CONFIRMS);
        } finally {
            reject.mockRestore();
        }

        const proof = vi.spyOn(trials, "runAsBuiltCheck").mockImplementation((...args) => {
            const checked = Reflect.apply(check, undefined, args) as AsBuiltRun;
            if (checked === null || (args[4] !== 1 && args[4] !== trials.FULL_CHECK_START_PHASES)) return checked;
            return { ...checked, check: { ...checked.check, long_run_proven: args[4] === 1 } };
        });
        try {
            expect(runTightenSelectedTask(config, task.input, options)).toBeNull();
            expect(proof.mock.calls.some(args => args[4] === trials.FULL_CHECK_START_PHASES)).toBe(true);
        } finally {
            proof.mockRestore();
        }

        const loss = vi.spyOn(trials, "disturbanceTrialVerdictOf").mockReturnValue({ disturbance_trial: null });
        try {
            expect(runTightenSelectedTask(config, task.input, options)).toBeNull();
        } finally {
            loss.mockRestore();
        }

        const routes = vi.spyOn(routing, "entityRoutesOf").mockImplementation(() => {
            throw new routing.EntityRouteError("The narrowed clock cannot be routed.");
        });
        try {
            expect(runTightenSelectedTask(config, task.input, options)).toBeNull();
        } finally {
            routes.mockRestore();
        }
    }
    return { before, after };
}
