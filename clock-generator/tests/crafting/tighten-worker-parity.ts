// The worker-parity check of the tightening of the selected clock (tighten-verified-clock.ts): the stateless worker task, given the
// inputs the CLI hands it, makes the clock the CLI selects. Shared by tighten-verified-clock, tighten-worker-parity and
// region-layer (*.generation.test.ts), so each build is generated once and the worker task is compared against that CLI result.
import { createRequire } from "node:module";
import { expect, vi } from "vitest";
import type { Config } from "../../src/config/schema";
import { generateClockAlternatives } from "../../src/crafting/alternatives/alternatives";
import { runTightenSelectedTask } from "../../src/crafting/alternatives/alternatives-tasks";
import { type ClockAlternative, type ClockAlternativesResult } from "../../src/crafting/alternatives/alternatives-types";
import { quiet } from "../../src/crafting/generate-blueprint-test-helpers";
import type { TightenSelectedInput } from "../../src/crafting/generate/tighten-selected-task";
import { MAX_TIGHTEN_CONFIRMS } from "../../src/crafting/generate/tighten-verified-clock-proposals";
import { FREE_RUNNING_CHECK_TICKS } from "../../src/crafting/trial/trial-long-run";
import type { AsBuiltRun } from "../../src/crafting/trial/trial-as-built";

// The built engine calls these modules through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const routing = requireBuilt("../../dist/crafting/clock/enable-control-router.js") as typeof import("../../src/crafting/clock/enable-control-router");
const tasks = requireBuilt("../../dist/crafting/alternatives/alternatives-tasks.js") as typeof import("../../src/crafting/alternatives/alternatives-tasks");
const trials = requireBuilt("../../dist/crafting/trial/trial.js") as typeof import("../../src/crafting/trial/trial");
const trial_core = requireBuilt("../../dist/crafting/trial/trial-core.js") as typeof import("../../src/crafting/trial/trial-core");
const verification = requireBuilt("../../dist/crafting/trial/trial-as-built.js") as typeof import("../../src/crafting/trial/trial-as-built");

const options = { logger: quiet };

/** The CLI's results on the config from a single generation: the selected clock before tightening and the full result after */
export interface WorkerParity {
    untightened: ClockAlternative;
    after: ClockAlternativesResult;
}

/** Runs a CLI generation once and snapshots the untightened selection and serialized worker input handed to tightening before it runs. */
export function captureTightenSelectedInput<T>(run: () => T, onUntightened?: (untightened: ClockAlternative) => void): {
    result: T;
    untightened: ClockAlternative | undefined;
    input: TightenSelectedInput | undefined;
} {
    const project = tasks.tightenSelectedInputOf;
    const owners = new WeakMap<object, ClockAlternative>();
    const originalTighten = tasks.tightenSelectedOnBuild;
    const originalPreTighten = tasks.preTightenSelectedOnBuild;
    let untightened: ClockAlternative | undefined;
    let input: TightenSelectedInput | undefined;
    let saw_selected = false;
    // The planner receives a projection. Follow the exact input back to the rich CLI occurrence.
    const projection = vi.spyOn(tasks, "tightenSelectedInputOf").mockImplementation((clock, wait) => {
        const value = project(clock, wait);
        if (value) owners.set(value.clock_windows, clock);
        return value;
    });
    const tightenSpy = vi.spyOn(tasks, "tightenSelectedOnBuild").mockImplementation((config, task_input, opts) => {
        // Displaced-clock tightening carries `fewer_wake_ups_than`; ignore it so the selected clock's tightening stays captured.
        if (task_input.fewer_wake_ups_than === undefined) {
            saw_selected = true;
            untightened = owners.get(task_input.clock_windows);
            input = JSON.parse(JSON.stringify(task_input)) as TightenSelectedInput;
            if (untightened) onUntightened?.(untightened);
        }
        return originalTighten(config, task_input, opts);
    });
    const preSpy = vi.spyOn(tasks, "preTightenSelectedOnBuild").mockImplementation((config, task_input, opts) => {
        const res = originalPreTighten(config, task_input, opts);
        // When pre-tighten confirms a 0-wakeup clock and skips composition, it IS the selected clock's tightening.
        if (!saw_selected && res.run !== null) {
            untightened = owners.get(task_input.clock_windows);
            input = JSON.parse(JSON.stringify(task_input)) as TightenSelectedInput;
            if (untightened) onUntightened?.(untightened);
        }
        return res;
    });
    try {
        return { result: run(), untightened, input };
    } finally {
        projection.mockRestore();
        tightenSpy.mockRestore();
        preSpy.mockRestore();
    }
}

/** The selected clock before its tightening, from a CLI generation that ends there: the tightening and what follows it are not simulated */
export function selectedBeforeTightening(run: () => unknown): ClockAlternative {
    const reached = new Error("The generation reached the tightening");
    let untightened: ClockAlternative | undefined;
    try {
        captureTightenSelectedInput(run, clock => {
            untightened = clock;
            throw reached;
        });
    } catch (error) {
        if (error !== reached) throw error;
        return untightened!;
    }
    throw new Error("The generation did not end at a tightening");
}

/** Checks that the stateless worker task matches the CLI's tightened selection on an existing generation; on "accumulator" also checks refusals. */
export function expectWorkerParityOn(
    name: string,
    config: Config,
    after: ClockAlternativesResult,
    input: TightenSelectedInput | undefined,
): void {
    expect(input).toBeDefined();
    const task_input = input!;
    if (name === "Region Layer") expect(task_input.maker).toBe("region-layer");
    const checks = vi.spyOn(verification, "verifiedCheck");
    let replacement: ReturnType<typeof runTightenSelectedTask>;
    let confirmed: Parameters<typeof verification.verifiedCheck>[];
    let captures: Parameters<typeof verification.verifiedCheck>[];
    try {
        replacement = runTightenSelectedTask(config, JSON.parse(JSON.stringify(task_input)), options);
    } finally {
        // read before the spy is restored, which clears its calls
        confirmed = checks.mock.calls.filter(it => it[5] === trial_core.FULL_CHECK_START_PHASES);
        captures = checks.mock.calls.filter(it => it.at(-1) === "long-run");
        checks.mockRestore();
    }
    // a clock with late openings runs its two passes twice, without them and with them, each pass with its own limit; going back to
    // another clock of the first pass tightens once more
    expect(confirmed.length).toBeLessThanOrEqual(2 * 3 * MAX_TIGHTEN_CONFIRMS);
    expect(confirmed.every(it => it[8] === undefined || it[8].long_run_ticks === FREE_RUNNING_CHECK_TICKS)).toBe(true);
    // the second pass reads the stock of the first pass's screen
    expect(captures.length).toBeLessThanOrEqual(1);
    const expected = replacement === null
        ? { id: task_input.id, assessment: { wake_ups_per_minute: task_input.wake_ups }, result: { clock_windows: task_input.clock_windows } }
        : { id: replacement.alternatives[0].id, assessment: { wake_ups_per_minute: replacement.alternatives[0].assessment.wake_ups_per_minute },
            result: { clock_windows: replacement.alternatives[0].result.clock_windows } };
    expect(after.alternatives[after.selected_index]).toMatchObject(expected);
    if (name === "accumulator") {
        const worker = replacement!.alternatives[0];
        // the first pass narrows, the second reaches no wake-ups: only that last clock is confirmed
        expect(confirmed).toHaveLength(1);
        expect(captures).toHaveLength(1);
        expect(worker.assessment.wake_ups_per_minute).toBe(0);
        expect(worker.description).toBe(task_input.description);

        const check = verification.verifiedCheck;
        const reject = vi.spyOn(verification, "verifiedCheck").mockImplementation((...args) => {
            const checked = Reflect.apply(check, undefined, args) as AsBuiltRun;
            return args[5] !== trial_core.FULL_CHECK_START_PHASES || checked === null ? checked
                : { ...checked, check: { ...checked.check, holds: false } };
        });
        try {
            expect(runTightenSelectedTask(config, task_input, options)).toBeNull();
            const refused = reject.mock.calls.filter(args => args[5] === trial_core.FULL_CHECK_START_PHASES);
            expect(refused.length).toBeGreaterThan(0);
            // both passes, without late openings and with them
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
            expect(runTightenSelectedTask(config, task_input, options)).toBeNull();
            expect(proof.mock.calls.some(args => args[5] === trial_core.FULL_CHECK_START_PHASES)).toBe(true);
        } finally {
            proof.mockRestore();
        }

        const loss = vi.spyOn(trials, "disturbanceTrialVerdictOf").mockReturnValue({ disturbance_trial: null });
        try {
            expect(runTightenSelectedTask(config, task_input, options)).toBeNull();
        } finally {
            loss.mockRestore();
        }

        const routes = vi.spyOn(routing, "entityRoutesOf").mockImplementation(() => {
            throw new routing.EntityRouteError("The narrowed clock cannot be routed.");
        });
        try {
            expect(runTightenSelectedTask(config, task_input, options)).toBeNull();
        } finally {
            routes.mockRestore();
        }
    }
}

/**
 * Checks that the worker task matches the CLI on the config; on "accumulator" also that it refuses a narrowed clock that fails a
 * check. Returns the untightened selection and the CLI result it compared, so a case can check them further without generating again.
 */
export function expectWorkerParity(name: string, config: Config): WorkerParity {
    const { result: after, untightened, input } = captureTightenSelectedInput(() => generateClockAlternatives(config, options));
    expectWorkerParityOn(name, config, after, input);
    expect(untightened).toBeDefined();
    return { untightened: untightened!, after };
}
